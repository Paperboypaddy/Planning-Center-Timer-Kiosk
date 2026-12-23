package com.paperboypaddy.servicetimer.tv;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.*;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final int background = Color.rgb(10, 16, 27), white = Color.rgb(246, 248, 251),
                      mint = Color.rgb(97, 231, 191), muted = Color.rgb(159, 180, 202);
    private Connection connection;
    private JSONObject snapshot;
    private long received, generation;
    private boolean active, busy;
    private TextView plan, clock, title, mode, cue, next, status, symbols;
    private ImageView qr;
    private LinearLayout root;
    private FrameLayout frame;
    private Button settingsButton;
    private boolean settingsOpen, hostMode;
    private String hostQr;
    private EditText address, pin, code;
    private NsdManager nsd;
    private NsdManager.DiscoveryListener discovery;
    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        connection = Connection.restore(this);
        if (connection == null)
            startLocalHost();
        else
            screen();
    }
    @Override
    public void onResume() {
        super.onResume();
        active = true;
        handler.post(ticker);
        handler.post(poller);
    }
    @Override
    public void onPause() {
        active = false;
        generation++;
        busy = false;
        handler.removeCallbacks(ticker);
        handler.removeCallbacks(poller);
        handler.removeCallbacks(hideSettings);
        hideSettings.run();
        stopDiscovery();
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        super.onPause();
    }
    @Override
    public void onDestroy() {
        io.shutdownNow();
        super.onDestroy();
    }
    private int dp(float n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }
    private TextView label(String value, float size, int color) {
        TextView t = new TextView(this);
        t.setText(value);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        return t;
    }
    private void base() {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(dp(36), dp(24), dp(36), dp(24));
        root.setBackgroundColor(background);
        frame = new FrameLayout(this);
        frame.addView(root, new FrameLayout.LayoutParams(-1, -1));
        setContentView(frame);
        settingsButton = null;
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }
    private void add(View v) {
        root.addView(v, new LinearLayout.LayoutParams(-1, -2));
    }
    private EditText input(String hint) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setSingleLine(true);
        e.setTextSize(17);
        e.setTextColor(white);
        e.setHintTextColor(muted);
        e.setInputType(android.text.InputType.TYPE_CLASS_TEXT
            | android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        return e;
    }
    private Button button(String label, View.OnClickListener action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(16);
        b.setOnClickListener(action);
        return b;
    }
    private void startLocalHost() {
        hostMode = true;
        generation++;
        busy = false;
        connection = null;
        snapshot = null;
        hostQr = null;
        screen();
        android.content.Intent hostIntent = new android.content.Intent(this, HostService.class);
        if (BuildConfig.DEBUG && getIntent().getBooleanExtra("qaSyntheticPco", false)) hostIntent.putExtra("qaSyntheticPco", true);
        startForegroundService(hostIntent);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
    private void setup(String message) {
        hostMode = false;
        stopService(new android.content.Intent(this, HostService.class));
        generation++;
        busy = false;
        snapshot = null;
        connection = null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        base();
        add(label("Connect your TV", 32, white));
        add(label("In the kiosk control panel, open Native TV displays and generate a setup code.",
            16, muted));
        address = input("HTTPS server address");
        pin = input("Server fingerprint (64 characters)");
        code = input("One-time setup code");
        add(address);
        add(pin);
        add(code);
        status = label(message, 15, mint);
        add(status);
        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.CENTER);
        actions.addView(button("Find servers", v -> discover()));
        actions.addView(button("Connect", v -> enroll()));
        actions.addView(button("Use TV as kiosk", v -> startLocalHost()));
        add(actions);
        address.requestFocus();
    }
    private void discover() {
        stopDiscovery();
        nsd = (NsdManager) getSystemService(Context.NSD_SERVICE);
        status.setText("Searching the local network…");
        discovery = new NsdManager.DiscoveryListener() {
            public void onDiscoveryStarted(String type) {}
            public void onDiscoveryStopped(String type) {}
            public void onStartDiscoveryFailed(String type, int error) {
                runOnUiThread(
                    () -> status.setText("Discovery unavailable. Enter the address manually."));
            }
            public void onStopDiscoveryFailed(String type, int error) {}
            public void onServiceLost(NsdServiceInfo service) {}
            public void onServiceFound(NsdServiceInfo service) {
                if (discovery != this)
                    return;
                nsd.resolveService(service, new NsdManager.ResolveListener() {
                    public void onResolveFailed(NsdServiceInfo info, int error) {}
                    public void onServiceResolved(NsdServiceInfo info) {
                        runOnUiThread(() -> {
                            if (connection == null && discovery != null && info.getHost() != null) {
                                String host = info.getHost().getHostAddress();
                                if (host.contains(":"))
                                    host = "[" + host + "]";
                                address.setText("https://" + host + ":" + info.getPort());
                                status.setText("Found " + info.getServiceName()
                                    + ". Check the fingerprint in the panel.");
                                stopDiscovery();
                            }
                        });
                    }
                });
            }
        };
        try {
            nsd.discoverServices("_servicetimer._tcp.", NsdManager.PROTOCOL_DNS_SD, discovery);
        } catch (Exception e) {
            status.setText("Discovery unavailable. Enter the address manually.");
            stopDiscovery();
        }
    }
    private void stopDiscovery() {
        if (discovery != null) {
            try {
                nsd.stopServiceDiscovery(discovery);
            } catch (Exception ignored) {
            }
            discovery = null;
        }
    }
    private void enroll() {
        if (busy)
            return;
        final String endpoint = address.getText().toString(),
                     fingerprint = pin.getText().toString(),
                     setupCode = code.getText().toString().trim();
        final long attempt = ++generation;
        busy = true;
        status.setText("Verifying server and enrolling TV…");
        io.execute(() -> {
            try {
                Connection candidate = new Connection(endpoint, fingerprint, null);
                JSONObject result =
                    candidate.request("enroll", new JSONObject().put("code", setupCode));
                Connection saved =
                    new Connection(candidate.address, candidate.pin, result.getString("token"));
                runOnUiThread(() -> {
                    if (generation != attempt || !active)
                        return;
                    try {
                        saved.save(this);
                    } catch (Exception e) {
                        busy = false;
                        status.setText("Could not securely save pairing.");
                        return;
                    }
                    busy = false;
                    stopDiscovery();
                    connection = saved;
                    screen();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (generation == attempt) {
                        busy = false;
                        status.setText(e instanceof Connection.Unauthorized
                                ? "Setup code was rejected. Generate a new one."
                                : "Connection failed. Check address, fingerprint and Wi-Fi.");
                    }
                });
            }
        });
    }
    private void screen() {
        base();
        plan = label("SERVICE TIMER", 22, muted);
        title = label("Waiting for service", 32, white);
        clock = label("--:--", 100, mint);
        clock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        mode = label("", 17, muted);
        cue = label("", 27, mint);
        next = label("", 21, white);
        status = label("Connecting…", 16, muted);
        symbols = label("", 30, white);
        qr = new ImageView(this);
        qr.setVisibility(View.GONE);
        symbols.setVisibility(View.GONE);
        add(plan);
        add(title);
        root.addView(clock, new LinearLayout.LayoutParams(-1, 0, 1));
        add(mode);
        add(cue);
        add(next);
        LinearLayout foot = new LinearLayout(this);
        foot.setGravity(Gravity.CENTER);
        foot.addView(symbols);
        foot.addView(qr, new LinearLayout.LayoutParams(dp(94), dp(94)));
        add(foot);
        add(status);
        root.setFocusableInTouchMode(true);
        root.requestFocus();
        settingsButton = button("Settings", v -> openSettings());
        FrameLayout.LayoutParams corner =
            new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        corner.setMargins(dp(24), dp(24), dp(38), dp(36));
        frame.addView(settingsButton, corner);
        settingsButton.setVisibility(View.GONE);
    }
    private final Runnable hideSettings = () -> {
        if (settingsButton != null) {
            settingsButton.setVisibility(View.GONE);
            root.requestFocus();
        }
    };
    private void revealSettings() {
        if (settingsButton == null)
            return;
        settingsButton.setVisibility(View.VISIBLE);
        settingsButton.requestFocus();
        handler.removeCallbacks(hideSettings);
        handler.postDelayed(hideSettings, 6000);
    }
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        boolean select = key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER
            || key == KeyEvent.KEYCODE_NUMPAD_ENTER || key == KeyEvent.KEYCODE_BUTTON_A;
        if (settingsButton != null && !settingsOpen && select) {
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) {
                if (settingsButton.getVisibility() == View.VISIBLE)
                    openSettings();
                else
                    revealSettings();
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }
    private void openSettings() {
        handler.removeCallbacks(hideSettings);
        hideSettings.run();
        settingsOpen = true;
        if (hostMode) {
            android.app.AlertDialog dialog = new android.app.AlertDialog.Builder(this)
                .setTitle("Kiosk settings")
                .setMessage("This TV hosts Service Timer on your local network. Use the phone app to manage your service.")
                .setNegativeButton("Return", null)
                .setPositiveButton("Connect external kiosk", (d, w) -> setup(""))
                .create();
            dialog.setOnDismissListener(d -> settingsOpen = false);
            dialog.show();
            return;
        }
        android.app.AlertDialog dialog =
            new android.app.AlertDialog.Builder(this)
                .setTitle("Display settings")
                .setMessage("This TV is paired to " + connection.address)
                .setNegativeButton("Return", null)
                .setPositiveButton("Forget display",
                    (d, which) -> {
                        Connection.forget(this);
                        setup("Display disconnected.");
                    })
                .create();
        dialog.setOnDismissListener(d -> settingsOpen = false);
        dialog.show();
    }
    private final Runnable poller = new Runnable() {
        public void run() {
            if (!active)
                return;
            if ((connection != null || hostMode) && !busy)
                poll();
            handler.postDelayed(this, 750);
        }
    };
    private void poll() {
        Connection current = connection;
        boolean local = hostMode;
        long attempt = generation;
        busy = true;
        io.execute(() -> {
            try {
                long sent = SystemClock.elapsedRealtime();
                JSONObject result = local ? HostRuntime.display() : current.request("snapshot", null);
                long stamp = sent + (SystemClock.elapsedRealtime() - sent) / 2;
                runOnUiThread(() -> {
                    if (attempt != generation || !active)
                        return;
                    snapshot = result;
                    received = stamp;
                    busy = false;
                    render();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (attempt != generation || !active)
                        return;
                    busy = false;
                    if (e instanceof Connection.Unauthorized) {
                        Connection.forget(this);
                        setup("Display access expired or was revoked.");
                    } else if (status != null)
                        status.setText("Reconnecting…");
                });
            }
        });
    }
    private final Runnable ticker = new Runnable() {
        public void run() {
            if (!active)
                return;
            if (connection != null || hostMode)
                render();
            handler.postDelayed(this, 200);
        }
    };
    private void render() {
        if (snapshot == null || clock == null)
            return;
        long age = Math.max(0, SystemClock.elapsedRealtime() - received);
        if (age > 10000 && !hostMode) {
            clock.setText("--:--");
            title.setText("Connection lost");
            cue.setText("");
            next.setText("");
            mode.setText("");
            symbols.setVisibility(View.GONE);
            qr.setVisibility(View.GONE);
            status.setText("Reconnecting to kiosk…");
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            return;
        }
        status.setText(age > 2500 ? (hostMode ? "Local update delayed · " : "Reconnecting · Last update ") + (age / 1000) + "s ago"
                                  : snapshot.optString("display", "Connected"));
        boolean loaded = snapshot.optBoolean("active"), running = !snapshot.isNull("deadline"),
                held = snapshot.optBoolean("hold");
        if (loaded || hostMode)
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        plan.setText(snapshot.optString("name", "SERVICE TIMER"));
        title.setText(snapshot.optString("title", "Waiting for service"));
        long remaining = running ? snapshot.optLong("deadline") - snapshot.optLong("now") - age
                                 : snapshot.optLong("remaining");
        long seconds = (long) Math.ceil(remaining / 1000.0);
        long n = Math.abs(seconds);
        String value = (seconds < 0 ? "+" : "")
            + (n >= 3600 ? String.format(Locale.ROOT, "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60)
                         : String.format(Locale.ROOT, "%02d:%02d", n / 60, n % 60));
        clock.setText(loaded ? value : "--:--");
        clock.setTextColor(held || remaining < 0 ? Color.rgb(255, 117, 120)
                : loaded && remaining <= snapshot.optLong("warning", 60) * 1000
                ? Color.rgb(255, 208, 109)
                : mint);
        mode.setText(loaded ? (held                   ? "EMERGENCY HOLD · STAND BY"
                                      : !running      ? "PAUSED"
                                      : remaining < 0 ? "OVERTIME"
                                                      : snapshot.optString("mode"))
                            : "Select a service on your phone");
        cue.setText(snapshot.isNull("cue") ? "" : snapshot.optString("cue"));
        next.setText(snapshot.isNull("next") ? "" : "Next · " + snapshot.optString("next"));
        if (hostMode) {
            renderHostSetup(loaded);
            return;
        }
        JSONObject pairing = snapshot.optJSONObject("pairing");
        boolean showSymbols =
            pairing != null && pairing.optLong("ttl") > age && pairing.has("emojis");
        symbols.setVisibility(showSymbols ? View.VISIBLE : View.GONE);
        if (showSymbols)
            symbols.setText("Match on phone  " + pairing.optString("emojis"));
        JSONObject qrData = snapshot.optJSONObject("qr");
        boolean showQr = qrData != null && qrData.optLong("ttl") > age;
        qr.setVisibility(showQr ? View.VISIBLE : View.GONE);
        if (showQr && qr.getTag() != qrData) {
            qr.setTag(qrData);
            displayQr(qrData.optJSONArray("rows"));
        }
    }
    private void renderHostSetup(boolean loaded) {
        boolean setup = snapshot.optBoolean("setupRequired");
        String locator = snapshot.isNull("locator") ? "" : snapshot.optString("locator", "");
        String pairing = snapshot.isNull("symbols") ? "" : snapshot.optString("symbols", "");
        symbols.setVisibility(pairing.isEmpty() ? View.GONE : View.VISIBLE);
        symbols.setText("Match on phone  " + pairing);
        qr.setVisibility(locator.isEmpty() ? View.GONE : View.VISIBLE);
        qr.getLayoutParams().width = dp(setup ? 210 : 94);
        qr.getLayoutParams().height = dp(setup ? 210 : 94);
        qr.requestLayout();
        if (!locator.isEmpty() && !locator.equals(hostQr)) {
            try {
                com.google.zxing.common.BitMatrix matrix = new com.google.zxing.qrcode.QRCodeWriter()
                    .encode(locator, com.google.zxing.BarcodeFormat.QR_CODE, 512, 512);
                Bitmap bitmap = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888);
                int[] pixels = new int[512 * 512];
                for (int y=0;y<512;y++) for(int x=0;x<512;x++) pixels[y*512+x] = matrix.get(x,y) ? Color.BLACK : Color.WHITE;
                bitmap.setPixels(pixels,0,512,0,0,512,512);
                qr.setImageBitmap(bitmap); hostQr = locator;
            } catch (Exception ignored) { qr.setVisibility(View.GONE); }
        }
        clock.setVisibility(setup ? View.GONE : View.VISIBLE);
        if (setup) {
            title.setText(locator.isEmpty() ? "Connect this TV to Wi-Fi" : "Scan with Service Timer");
            mode.setText("Open the phone app and choose Scan kiosk QR");
            status.setText("Get Service Timer on the App Store or Google Play");
        } else if (!loaded) {
            title.setText("Ready for service");
            mode.setText(snapshot.optBoolean("pcoConnected") ? "Choose a service on your phone" : "Sign in to Planning Center on your phone");
            status.setText(snapshot.optBoolean("pcoConnected") ? snapshot.optString("organization", "Planning Center") + " · Connected" : "Local TV kiosk · connected");
        }
    }
    private void displayQr(JSONArray rows) {
        if (rows == null || rows.length() < 21 || rows.length() > 177)
            return;
        int size = rows.length(), scale = 4, width = (size + 8) * scale;
        Bitmap image = Bitmap.createBitmap(width, width, Bitmap.Config.ARGB_8888);
        image.eraseColor(Color.WHITE);
        for (int y = 0; y < size; y++) {
            String row = rows.optString(y);
            if (row.length() != size)
                return;
            for (int x = 0; x < size; x++)
                if (row.charAt(x) == '1')
                    for (int dy = 0; dy < scale; dy++)
                        for (int dx = 0; dx < scale; dx++)
                            image.setPixel((x + 4) * scale + dx, (y + 4) * scale + dy, Color.BLACK);
        }
        qr.setImageBitmap(image);
    }
}
