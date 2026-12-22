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

    KioskClient(Context context) throws Exception {
        int id = context.getResources().getIdentifier("kiosk", "raw", context.getPackageName());
        try (InputStream in = context.getResources().openRawResource(id)) {
            identity = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(in);
        }
        KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null);
        store.setCertificateEntry("paired", identity);
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(store);
        SSLContext ssl = SSLContext.getInstance("TLS");
        ssl.init(null, factory.getTrustManagers(), null);
        sockets = ssl.getSocketFactory();
        prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE);
        cookieKey = android.util.Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256")
                .digest(identity.getEncoded()), android.util.Base64.NO_WRAP);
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
        HttpsURLConnection c = (HttpsURLConnection) new URL(origin + "/api/" + path).openConnection();
        try {
            c.setSSLSocketFactory(sockets);
            c.setHostnameVerifier(this::paired);
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(3000);
            c.setReadTimeout(path.startsWith("pco/") || body != null ? 30000 : 5000);
            String session = prefs.getString(cookieKey, "");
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
            if (status == 401 || path.equals("auth/logout")) forget();
            else if (cookie != null && cookie.startsWith("kiosk_session="))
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
