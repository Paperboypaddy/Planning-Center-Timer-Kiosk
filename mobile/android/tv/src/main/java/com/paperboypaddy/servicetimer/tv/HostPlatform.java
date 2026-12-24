package com.paperboypaddy.servicetimer.tv;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.*;
import javax.security.auth.x500.X500Principal;
import java.math.BigInteger;
import org.json.*;

/** Native calls available exclusively to the bundled host runtime. */
final class HostPlatform {
    private static final String TLS_KEY = "service-timer-host-tls-v3";
    private static final String DATA_KEY = "service-timer-host-data-v1";
    private static final String ALPHABET = "🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕";
    private final Context context;
    private final KeyStore keys;
    private final SecureRandom random = new SecureRandom();
    private final byte[] certificate;
    private final boolean qaPco;

    HostPlatform(Context context, boolean qaPco) throws Exception {
        this.context = context.getApplicationContext();
        this.qaPco = BuildConfig.DEBUG && qaPco;
        keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (!keys.containsAlias(TLS_KEY)) {
            Calendar now = Calendar.getInstance(); now.add(Calendar.DAY_OF_YEAR, -1);
            Calendar expiry = Calendar.getInstance(); expiry.add(Calendar.YEAR, 10);
            KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(TLS_KEY,
                KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(new java.security.spec.ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512)
                .setCertificateSubject(new X500Principal("CN=Service Timer TV"))
                .setCertificateSerialNumber(new BigInteger(128, random).add(BigInteger.ONE))
                .setCertificateNotBefore(now.getTime()).setCertificateNotAfter(expiry.getTime()).build());
            generator.generateKeyPair();
        }
        certificate = keys.getCertificate(TLS_KEY).getEncoded();
    }

    SSLServerSocketFactory tls() throws Exception {
        final PrivateKey privateKey = (PrivateKey) keys.getKey(TLS_KEY, null);
        final java.security.cert.X509Certificate leaf = (java.security.cert.X509Certificate) keys.getCertificate(TLS_KEY);
        X509ExtendedKeyManager manager = new X509ExtendedKeyManager() {
            @Override public String[] getServerAliases(String keyType, Principal[] issuers) { return keyType.startsWith("EC") ? new String[] { TLS_KEY } : null; }
            @Override public String chooseServerAlias(String keyType, Principal[] issuers, Socket socket) { return keyType.startsWith("EC") ? TLS_KEY : null; }
            @Override public String chooseEngineServerAlias(String keyType, Principal[] issuers, SSLEngine engine) { return chooseServerAlias(keyType, issuers, null); }
            @Override public String[] getClientAliases(String keyType, Principal[] issuers) { return null; }
            @Override public String chooseClientAlias(String[] keyType, Principal[] issuers, Socket socket) { return null; }
            @Override public java.security.cert.X509Certificate[] getCertificateChain(String alias) { return TLS_KEY.equals(alias) ? new java.security.cert.X509Certificate[] { leaf } : null; }
            @Override public PrivateKey getPrivateKey(String alias) { return TLS_KEY.equals(alias) ? privateKey : null; }
        };
        SSLContext ssl = SSLContext.getInstance("TLS");
        ssl.init(new KeyManager[] { manager }, null, random);
        return ssl.getServerSocketFactory();
    }

    private byte[] bytes(int count) {
        if (count < 1 || count > 1024) throw new IllegalArgumentException();
        byte[] result = new byte[count]; random.nextBytes(result); return result;
    }
    private static byte[] digest(byte[] data) throws Exception { return MessageDigest.getInstance("SHA-256").digest(data); }
    private static String b64(byte[] data) { return Base64.encodeToString(data, Base64.NO_WRAP); }
    private static String b64url(byte[] data) { return Base64.encodeToString(data, Base64.NO_WRAP | Base64.URL_SAFE | Base64.NO_PADDING); }
    private static String hex(byte[] data) {
        StringBuilder value = new StringBuilder();
        for (byte b : data) value.append(String.format(Locale.ROOT, "%02x", b & 255));
        return value.toString();
    }
    private String symbols(String nonce) throws Exception {
        ArrayList<Integer> pool = new ArrayList<>();
        ALPHABET.codePoints().forEach(pool::add);
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        hash.update(certificate);
        byte[] data = hash.digest(Base64.decode(nonce, Base64.DEFAULT));
        StringJoiner result = new StringJoiner(" ");
        for (int i = 0; i < 5; i++) result.add(new String(Character.toChars(pool.remove((data[i] & 255) % pool.size()))));
        return result.toString();
    }

    private AtomicFile file(String name) {
        if (!Arrays.asList("host.config", "host.oauth", "host.timer.json", "host.timer.json.tmp").contains(name)) throw new IllegalArgumentException();
        return new AtomicFile(new File(context.getNoBackupFilesDir(), (qaPco ? "qa-" : "") + name));
    }
    private SecretKey dataKey() throws Exception {
        Key key = keys.getKey(DATA_KEY, null);
        if (key instanceof SecretKey) return (SecretKey) key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(DATA_KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    private String read(String name) throws Exception {
        AtomicFile f = file(name); if (!f.getBaseFile().exists()) return null;
        byte[] data = f.readFully();
        if (name.equals("host.oauth") || name.equals("host.config")) {
            if (data.length < 28) throw new IOException();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, dataKey(), new GCMParameterSpec(128, data, 0, 12));
            data = cipher.doFinal(data, 12, data.length - 12);
        }
        return new String(data, StandardCharsets.UTF_8);
    }
    private void write(String name, String text) throws Exception {
        byte[] data = text.getBytes(StandardCharsets.UTF_8);
        if (name.equals("host.oauth") || name.equals("host.config")) {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, dataKey());
            byte[] encoded = cipher.doFinal(data); byte[] iv = cipher.getIV();
            data = new byte[iv.length + encoded.length]; System.arraycopy(iv, 0, data, 0, iv.length); System.arraycopy(encoded, 0, data, iv.length, encoded.length);
        }
        AtomicFile f = file(name); FileOutputStream out = f.startWrite();
        try { out.write(data); f.finishWrite(out); } catch (Exception e) { f.failWrite(out); throw e; }
    }
    private JSONObject http(JSONObject args) throws Exception {
        URI uri = URI.create(args.getString("url"));
        if (!"https".equals(uri.getScheme()) || !"api.planningcenteronline.com".equals(uri.getHost()) ||
            (uri.getPort() != -1 && uri.getPort() != 443) || uri.getUserInfo() != null || uri.getFragment() != null) throw new IOException();
        String method = args.getString("method");
        if (!(method.equals("GET") || method.equals("POST"))) throw new IOException();
        HttpsURLConnection connection = (HttpsURLConnection) uri.toURL().openConnection();
        connection.setConnectTimeout(10000); connection.setReadTimeout(20000); connection.setInstanceFollowRedirects(false); connection.setRequestMethod(method);
        JSONObject headers = args.getJSONObject("headers");
        for (Iterator<String> it = headers.keys(); it.hasNext();) { String key = it.next(); connection.setRequestProperty(key, headers.getString(key)); }
        try {
            if (method.equals("POST")) {
                connection.setDoOutput(true);
                try (OutputStream out = connection.getOutputStream()) { out.write(args.getString("body").getBytes(StandardCharsets.UTF_8)); }
            }
            int status = connection.getResponseCode();
            JSONObject resultHeaders = new JSONObject();
            String retry = connection.getHeaderField("Retry-After"); if (retry != null) resultHeaders.put("retry-after", retry);
            InputStream in = status < 400 ? connection.getInputStream() : connection.getErrorStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) try (InputStream stream = in) { byte[] chunk = new byte[8192]; int n; while ((n=stream.read(chunk)) != -1) { if (out.size()+n > 4_000_000) throw new IOException(); out.write(chunk,0,n); } }
            return new JSONObject().put("status", status).put("headers", resultHeaders).put("body", out.toString("UTF-8"));
        } finally { connection.disconnect(); }
    }
    public String call(String method, String raw) {
        try {
            JSONObject a = new JSONObject(raw); Object value = JSONObject.NULL;
            switch (method) {
                case "qaPco": value = qaPco; break;
                case "read": { String data = read(a.getString("name")); if(data!=null) value = new JSONObject(data); break; }
                case "save": write(a.getString("name"), a.getJSONObject("value").toString()); break;
                case "remove": file(a.getString("name")).delete(); break;
                case "exists": value = file(a.getString("name")).getBaseFile().exists(); break;
                case "readText": value = read(a.getString("name")); break;
                case "writeText": write(a.getString("name"), a.getString("text")); break;
                case "rename": { String from = a.getString("from"), to = a.getString("to"); write(to, read(from)); file(from).delete(); break; }
                case "randomBytes": { JSONArray array = new JSONArray(); for (byte b : bytes(a.getInt("count"))) array.put(b & 255); value = array; break; }
                case "randomToken": value = b64url(bytes(32)); break;
                case "challenge": value = b64url(digest(a.getString("text").getBytes(StandardCharsets.UTF_8))); break;
                case "equal": value = MessageDigest.isEqual(a.getString("a").getBytes(StandardCharsets.UTF_8), a.getString("b").getBytes(StandardCharsets.UTF_8)); break;
                case "sha256Hex": value = hex(digest(a.getString("text").getBytes(StandardCharsets.UTF_8))); break;
                case "uuid": value = UUID.randomUUID().toString(); break;
                case "fingerprint": value = b64(digest(certificate)); break;
                case "fingerprintHex": value = hex(digest(certificate)); break;
                case "symbols": value = symbols(a.getString("nonce")); break;
                case "http": value = http(a); break;
                default: throw new IllegalArgumentException();
            }
            return new JSONObject().put("ok", true).put("value", value).toString();
        } catch (Exception e) { return "{\"ok\":false}"; }
    }
}
