package com.paperboypaddy.servicetimer;

import android.app.Activity;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;

public class MainActivity extends Activity {
    private WebView page;

    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        String host = getPreferences(0).getString("host", "");
        if (host.isEmpty()) setup();
        else connect(host);
    }

    private void setup() { setup(""); }

    private void setup(String error) {
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(48, 96, 48, 48);
        TextView label = new TextView(this);
        label.setText("Service Timer\n\nEnter the kiosk HTTPS hostname or IP address");
        label.setTextSize(20);
        form.addView(label);
        if (!error.isEmpty()) {
            TextView message = new TextView(this);
            message.setText(error);
            message.setPadding(0, 32, 0, 32);
            form.addView(message);
        }
        EditText field = new EditText(this);
        field.setSingleLine();
        field.setHint("kiosk.local");
        field.setText(getPreferences(0).getString("host", ""));
        form.addView(field);
        Button open = new Button(this);
        open.setText(error.isEmpty() ? "Connect" : "Retry");
        open.setOnClickListener(v -> {
            String host = field.getText().toString().trim().replaceFirst("^https://", "").replaceFirst("/$", "");
            if (!host.matches("[A-Za-z0-9.-]+(:[0-9]{1,5})?")) {
                field.setError("Use a hostname or IP, optionally followed by a port");
                return;
            }
            getPreferences(0).edit().putString("host", host).apply();
            connect(host);
        });
        form.addView(open);
        setContentView(form);
    }

    private void connect(String host) {
        page = new WebView(this);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setDomStorageEnabled(true);
        page.getSettings().setAllowFileAccess(false);
        page.setWebChromeClient(new WebChromeClient());
        page.setWebViewClient(new WebViewClient() {
            private void fail(WebView view, String message) {
                view.post(() -> {
                    if (page != view) return;
                    page = null;
                    setup(message);
                    view.destroy();
                });
            }

            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler,
                    android.net.http.SslError error) {
                handler.cancel();
                fail(view, "Cannot verify the certificate for " + host +
                    ". Check the address and the kiosk certificate.");
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request,
                    WebResourceError error) {
                if (request.isForMainFrame()) fail(view, "Could not connect to " + host +
                    ". Check Wi-Fi and the kiosk address. " + error.getDescription());
            }

            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri dest = request.getUrl();
                return !"https".equals(dest.getScheme()) || !host.equalsIgnoreCase(dest.getAuthority());
            }
        });
        setContentView(page);
        page.loadUrl("https://" + host + "/timer.html");
    }

    public void onBackPressed() {
        if (page == null) super.onBackPressed();
        else {
            WebView old = page;
            page = null;
            setup();
            old.destroy();
        }
    }
}
