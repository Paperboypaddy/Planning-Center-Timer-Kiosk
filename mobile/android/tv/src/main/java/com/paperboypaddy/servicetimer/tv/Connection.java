package com.paperboypaddy.servicetimer.tv;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.InputStream;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.function.BooleanSupplier;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.X509TrustManager;
import org.json.JSONObject;

final class Connection {
    final String address, pin, token;
    private static final String KEY = "service-timer-display";
    Connection(String address, String pin, String token) {
        this.address = DisplaySetup.address(address);
        this.pin = DisplaySetup.fingerprint(pin);
        this.token = token;
    }
    JSONObject request(String path, JSONObject body, String language, BooleanSupplier current) throws Exception {
        X509TrustManager trust = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
            public void checkClientTrusted(X509Certificate[] chain, String type)
                throws java.security.cert.CertificateException {
                throw new java.security.cert.CertificateException();
            }
            public void checkServerTrusted(X509Certificate[] chain, String type)
                throws java.security.cert.CertificateException {
                try {
                    if (chain.length == 0)
                        throw new SecurityException();
                    chain[0].checkValidity();
                    byte[] digest =
                        MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                    if (!pin.equals(Hex.encode(digest)))
                        throw new SecurityException();
                } catch (Exception error) {
                    throw new java.security.cert.CertificateException(
                        "Server identity could not be verified", error);
                }
            }
        };
        SSLContext ssl = SSLContext.getInstance("TLS");
        ssl.init(null, new X509TrustManager[] {trust}, null);
        URL url = new URL(address + "/api/tv-display/" + path);
        HttpsURLConnection connection = (HttpsURLConnection) url.openConnection(Proxy.NO_PROXY);
        connection.setSSLSocketFactory(ssl.getSocketFactory());
        // The explicitly configured certificate pin authenticates this exact endpoint.
        connection.setHostnameVerifier((host, session) -> host.equalsIgnoreCase(url.getHost()));
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(3500);
        connection.setReadTimeout(4000);
        connection.setRequestProperty("Cache-Control", "no-store");
        connection.setRequestProperty("Accept-Language", language);
        if (token != null)
            connection.setRequestProperty("Authorization", "Bearer " + token);
        try {
            if (body != null) {
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                try (java.io.OutputStream out = connection.getOutputStream()) {
                    out.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = connection.getResponseCode();
            if (status == 401)
                throw new Unauthorized();
            if (status == 409 && body != null)
                throw new DisplayLimit();
            if (status != 200)
                throw new IllegalStateException("Server returned HTTP " + status);
            try (InputStream input = connection.getInputStream()) {
                return new JSONObject(DisplayResponse.read(input, current));
            }
        } finally {
            connection.disconnect();
        }
    }
    static final class Unauthorized extends Exception {}
    static final class DisplayLimit extends Exception {}
    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(KEY)) {
            KeyGenerator generator =
                KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec
                    .Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(KEY, null);
    }
    void save(Context context) throws Exception {
        JSONObject data =
            new JSONObject().put("address", address).put("pin", pin).put("token", token);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        String value = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "."
            + Base64.encodeToString(
                cipher.doFinal(data.toString().getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!context.getSharedPreferences(KEY, 0).edit().putString("session", value).commit())
            throw new IllegalStateException("Could not save pairing");
    }
    static Connection restore(Context context) {
        try {
            String stored = context.getSharedPreferences(KEY, 0).getString("session", null);
            if (stored == null)
                return null;
            String[] pieces = stored.split("\\.");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(),
                new GCMParameterSpec(128, Base64.decode(pieces[0], Base64.NO_WRAP)));
            JSONObject data = new JSONObject(new String(
                cipher.doFinal(Base64.decode(pieces[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
            return new Connection(
                data.getString("address"), data.getString("pin"), data.getString("token"));
        } catch (Exception error) {
            return null;
        }
    }
    static void forget(Context context) {
        context.getSharedPreferences(KEY, 0).edit().remove("session").apply();
    }
}
