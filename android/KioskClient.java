package com.paperboypaddy.servicetimer;

import android.content.Context;
import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.cert.*;
import javax.net.ssl.*;
import org.json.*;

final class KioskClient {
    static final class ApiError extends IOException {
        final int status;
        ApiError(int status, String message) { super(message); this.status = status; }
    }

    private final X509Certificate identity;
    private final SSLSocketFactory sockets;
    private final android.content.SharedPreferences prefs;
    private final String cookieKey;

    // Read the advertised endpoint's certificate without completing TLS.
    // No HTTP request, credentials or session are sent during discovery.
    private static final class Inspect implements X509TrustManager {
        X509Certificate leaf;
        public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
            throw new CertificateException("Unexpected client certificate");
        }
        public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
            if (chain != null && chain.length > 0) leaf = chain[0];
            throw new CertificateException("Inspection only");
        }
    }

    static KioskClient inspect(Context context, String origin) throws Exception {
        URL url = new URL(origin);
        Inspect probe = new Inspect();
        SSLContext ssl = SSLContext.getInstance("TLS");
        ssl.init(null, new TrustManager[]{probe}, null);
        try (SSLSocket socket = (SSLSocket) ssl.getSocketFactory().createSocket()) {
            socket.connect(new java.net.InetSocketAddress(url.getHost(),
                url.getPort() == -1 ? 443 : url.getPort()), 2500);
            socket.setSoTimeout(3000);
            try { socket.startHandshake(); }
            catch (IOException e) { if (probe.leaf == null) throw e; }
        }
        if (probe.leaf == null) throw new CertificateException("No identity");
        probe.leaf.checkValidity();
        return new KioskClient(context, probe.leaf);
    }

    private KioskClient(Context context, X509Certificate cert) throws Exception {
        identity = cert;
        KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null);
        store.setCertificateEntry("paired", identity);
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(store);
        SSLContext ssl = SSLContext.getInstance("TLS");
        ssl.init(null, factory.getTrustManagers(), null);
        sockets = ssl.getSocketFactory();
        prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE);
        byte[] hash = java.security.MessageDigest.getInstance("SHA-256").digest(identity.getEncoded());
        cookieKey = android.util.Base64.encodeToString(hash, android.util.Base64.NO_WRAP);
    }

    String emojis(String nonce) throws Exception {
        java.security.MessageDigest hash = java.security.MessageDigest.getInstance("SHA-256");
        hash.update(identity.getEncoded());
        byte[] bytes = hash.digest(android.util.Base64.decode(nonce, android.util.Base64.DEFAULT));
        String alphabet = "🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕";
        java.util.ArrayList<Integer> pool = new java.util.ArrayList<>();
        alphabet.codePoints().forEach(pool::add);
        StringBuilder result = new StringBuilder();
        for (int i=0; i<5; i++) {
            if (i>0) result.append(' ');
            result.appendCodePoint(pool.remove((bytes[i] & 255) % pool.size()));
        }
        return result.toString();
    }

    String id() { return cookieKey; }
    boolean known() { return prefs.contains("paired:"+cookieKey); }
    void pair(String name, String origin) {
        prefs.edit().putString("paired:"+cookieKey,name).putString("url:"+cookieKey,origin).apply();
    }
    static void unpair(Context context, String id) {
        context.getSharedPreferences("session", Context.MODE_PRIVATE).edit()
                .remove("paired:"+id).remove("url:"+id).remove(id).apply();
    }

    // Discovery supplies routing only. Require the exact paired leaf, including
    // its validity interval, before sending a password or session to any address.
    private boolean paired(String address, SSLSession session) {
        try {
            identity.checkValidity();
            return identity.equals(session.getPeerCertificates()[0]);
        } catch (CertificateException | SSLPeerUnverifiedException e) { return false; }
    }

    JSONObject request(String origin, String path, JSONObject body) throws Exception {
        boolean pairing = path.equals("pairing/start") || path.equals("pairing/finish");
        if (!pairing && !known()) throw new SSLPeerUnverifiedException("Pair first");
        identity.checkValidity();
        HttpsURLConnection c = (HttpsURLConnection) new URL(origin + "/api/" + path).openConnection();
        try {
            c.setSSLSocketFactory(sockets);
            c.setHostnameVerifier(this::paired);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(3000);
            c.setReadTimeout(path.startsWith("pco/") || (body != null && !pairing) ? 30000 : 5000);
            String session = pairing ? "" : prefs.getString(cookieKey, "");
            if (!session.isEmpty()) c.setRequestProperty("Cookie", session);
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setFixedLengthStreamingMode(bytes.length);
                c.setDoOutput(true);
                try (OutputStream out = c.getOutputStream()) { out.write(bytes); }
            }
            int status = c.getResponseCode();
            String cookie = c.getHeaderField("Set-Cookie");
            if (!pairing && (status == 401 || path.equals("auth/logout"))) forget();
            else if (!pairing && cookie != null && cookie.startsWith("kiosk_session="))
                prefs.edit().putString(cookieKey, cookie.split(";", 2)[0]).apply();
            if (status >= 300 && status < 400) throw new IOException("Unexpected redirect");
            InputStream stream = status >= 400 ? c.getErrorStream() : c.getInputStream();
            if (stream == null) throw new ApiError(status, "Kiosk unavailable");
            StringBuilder text = new StringBuilder();
            try (Reader in = new InputStreamReader(stream, StandardCharsets.UTF_8)) {
                char[] buf = new char[4096];
                int count;
                while ((count = in.read(buf)) >= 0) text.append(buf, 0, count);
            }
            JSONObject result = new JSONObject(text.toString());
            if (status >= 400) throw new ApiError(status, result.optString("error", "Request failed"));
            return result;
        } finally { c.disconnect(); }
    }

    void forget() { prefs.edit().remove(cookieKey).apply(); }
}
