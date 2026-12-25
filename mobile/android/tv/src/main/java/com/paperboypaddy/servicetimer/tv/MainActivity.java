package com.paperboypaddy.servicetimer.tv;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.text.Layout;
import android.text.TextUtils;
import android.util.TypedValue;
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
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import com.google.zxing.qrcode.encoder.ByteMatrix;
import com.google.zxing.qrcode.encoder.Encoder;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Draws the kiosk screen that server/display-view.js describes. public/kiosk.css is the reference look. */
public class MainActivity extends Activity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private Connection connection;
    private JSONObject snapshot;
    private long received, generation;
    private boolean active, busy;
    private float unit;
    private TextView eyebrow, title, clock, message, cue, next, symbolsLabel, symbols, detail, status;
    private ImageView largeCode, smallCode;
    private LinearLayout root;
    private FrameLayout frame;
    private Button settingsButton;
    private boolean settingsOpen, hostMode;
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
    // Sizes follow the screen like the --u unit in kiosk.css, so 720p, 1080p and 4K look alike.
    private int px(float units) {
        return Math.round(units * unit);
    }
    private TextView label(String value, float size, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(value);
        t.setTextSize(TypedValue.COMPLEX_UNIT_PX, px(size));
        t.setTextColor(color);
        t.setTypeface(bold ? Typeface.create("sans-serif", Typeface.BOLD)
                           : Typeface.create("sans-serif-medium", Typeface.NORMAL));
        t.setGravity(Gravity.CENTER);
        t.setBreakStrategy(Layout.BREAK_STRATEGY_BALANCED);
        return t;
    }
    private GradientDrawable shape(int fill, float radius, int stroke, float strokeWidth) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(fill);
        shape.setCornerRadius(px(radius));
        if (strokeWidth > 0)
            shape.setStroke(px(strokeWidth), stroke);
        return shape;
    }
    private StateListDrawable focusable(int fill, float radius, int stroke) {
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[] {android.R.attr.state_focused}, shape(fill, radius, KioskColors.ACCENT, .6f));
        states.addState(new int[0], shape(fill, radius, stroke, .2f));
        return states;
    }
    private void base() {
        android.util.DisplayMetrics display = getResources().getDisplayMetrics();
        unit = Math.min(display.heightPixels * .01f, display.widthPixels * .005625f);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        // Five percent on every side keeps text inside the TV-safe area.
        root.setPadding(px(9), px(5), px(9), px(5));
        root.setBackgroundColor(KioskColors.BACKGROUND);
        frame = new FrameLayout(this);
        frame.addView(root, new FrameLayout.LayoutParams(-1, -1));
        // The keyboard from the setup form would otherwise stay over the kiosk.
        ((InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE))
            .hideSoftInputFromWindow(getWindow().getDecorView().getWindowToken(), 0);
        setContentView(frame);
        settingsButton = null;
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }
    private void add(View v) {
        add(v, -2, 0);
    }
    private void add(View v, int height, float weight) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, height, weight);
        if (root.getChildCount() > 0)
            params.topMargin = px(1.7f);
        root.addView(v, params);
    }
    private EditText input(String hint) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setSingleLine(true);
        e.setTextSize(TypedValue.COMPLEX_UNIT_PX, px(3));
        e.setTextColor(KioskColors.TEXT);
        e.setHintTextColor(KioskColors.MUTED);
        e.setBackground(focusable(KioskColors.SURFACE, 1.2f, KioskColors.STROKE));
        e.setPadding(px(2.4f), px(1.6f), px(2.4f), px(1.6f));
        e.setInputType(android.text.InputType.TYPE_CLASS_TEXT
            | android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        return e;
    }
    private Button button(String label, boolean primary, View.OnClickListener action) {
        Button b = new Button(this);
        int fill = primary ? KioskColors.TEXT : KioskColors.SURFACE_RAISED;
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_PX, px(2.5f));
        b.setTextColor(primary ? KioskColors.BACKGROUND : KioskColors.TEXT);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        b.setBackground(focusable(fill, 10, fill));
        b.setStateListAnimator(null);
        b.setMinimumHeight(0);
        b.setMinHeight(0);
        b.setMinimumWidth(0);
        b.setMinWidth(0);
        b.setPadding(px(3.8f), px(1.9f), px(3.8f), px(1.9f));
        b.setOnClickListener(action);
        return b;
    }
    private LinearLayout row(View... views) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER);
        // A divider, unlike a margin, takes no room beside a hidden view.
        GradientDrawable gap = new GradientDrawable();
        gap.setSize(px(2), 1);
        row.setDividerDrawable(gap);
        row.setShowDividers(LinearLayout.SHOW_DIVIDER_MIDDLE);
        for (View view : views) row.addView(view, new LinearLayout.LayoutParams(-2, -2));
        return row;
    }
    private void startLocalHost() {
        hostMode = true;
        generation++;
        busy = false;
        connection = null;
        snapshot = null;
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
        add(label("Connect your TV", 6, KioskColors.TEXT, true));
        add(label("In the kiosk control panel, open Native TV displays and generate a setup code.",
            3, KioskColors.MUTED, false));
        address = input("HTTPS server address");
        pin = input("Server fingerprint (64 characters)");
        code = input("One-time setup code");
        add(address);
        add(pin);
        add(code);
        status = label(message, 3, KioskColors.ACCENT, false);
        add(status);
        add(row(button("Find servers", false, v -> discover()),
            button("Connect", true, v -> enroll()),
            button("Use TV as kiosk", false, v -> startLocalHost())));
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
        eyebrow = label("Service Timer", 3, KioskColors.MUTED, false);
        eyebrow.setSingleLine(true);
        eyebrow.setEllipsize(TextUtils.TruncateAt.END);
        title = label("", 6, KioskColors.TEXT, true);
        title.setMaxLines(2);
        title.setEllipsize(TextUtils.TruncateAt.END);
        clock = label("--:--", 26, KioskColors.STROKE, true);
        clock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        clock.setLetterSpacing(-.04f);
        clock.setIncludeFontPadding(false);
        clock.setMaxLines(1);
        message = label("", 3.3f, KioskColors.MUTED, false);
        cue = label("", 4.2f, KioskColors.ACCENT, true);
        cue.setMaxLines(3);
        cue.setEllipsize(TextUtils.TruncateAt.END);
        next = label("", 3.2f, KioskColors.TEXT, false);
        next.setSingleLine(true);
        next.setEllipsize(TextUtils.TruncateAt.END);
        symbolsLabel = label("Match on your phone", 3, KioskColors.TEXT, false);
        symbols = label("", 5, KioskColors.TEXT, false);
        detail = label(hostMode ? "Starting…" : "Connecting…", 2.3f, KioskColors.MUTED, false);
        largeCode = codeView();
        smallCode = codeView();

        FrameLayout stage = new FrameLayout(this);
        stage.addView(clock, new FrameLayout.LayoutParams(-1, -1));
        stage.addView(largeCode, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        LinearLayout footer = row(symbolsLabel, symbols, smallCode, detail);
        footer.setMinimumHeight(px(5));

        add(eyebrow);
        add(title);
        add(stage, 0, 1);
        add(message);
        add(cue);
        add(next);
        add(footer);
        for (View view : new View[] {title, clock, message, cue, next, symbolsLabel, symbols})
            view.setVisibility(View.GONE);
        root.setFocusableInTouchMode(true);
        root.requestFocus();
        settingsButton = button("Settings", true, v -> openSettings());
        FrameLayout.LayoutParams corner =
            new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        corner.setMargins(0, 0, px(9), px(5));
        frame.addView(settingsButton, corner);
        settingsButton.setVisibility(View.GONE);
    }
    private ImageView codeView() {
        ImageView view = new ImageView(this);
        view.setBackground(shape(Color.WHITE, 1.4f, 0, 0));
        view.setClipToOutline(true);
        // Keeps the code square when the space is smaller than the code.
        view.setAdjustViewBounds(true);
        view.setContentDescription("Scan in Service Timer");
        view.setVisibility(View.GONE);
        return view;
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
        if (hostMode)
            sheet("Kiosk settings",
                "This TV hosts Service Timer on your local network. Use the phone app to manage your service.",
                "Connect external kiosk", () -> setup(""));
        else
            sheet("Display settings", "This TV is paired to " + connection.address, "Forget display", () -> {
                Connection.forget(this);
                setup("Display disconnected.");
            });
    }
    private void sheet(String heading, String text, String action, Runnable run) {
        Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(px(4), px(4), px(4), px(4));
        panel.setBackground(shape(KioskColors.SURFACE, 2.6f, KioskColors.STROKE, .1f));
        TextView title = label(heading, 4, KioskColors.TEXT, true);
        TextView body = label(text, 2.5f, KioskColors.MUTED, false);
        title.setGravity(Gravity.START);
        body.setGravity(Gravity.START);
        body.setPadding(0, px(1.2f), 0, px(3));
        // Return has the focus, so a second press never leaves this kiosk by accident.
        Button back = button("Return", true, v -> dialog.dismiss());
        LinearLayout actions = row(button(action, false, v -> {
            dialog.dismiss();
            run.run();
        }), back);
        actions.setGravity(Gravity.START);
        panel.addView(title);
        panel.addView(body);
        panel.addView(actions);
        dialog.setContentView(panel);
        dialog.getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        dialog.getWindow().setDimAmount(.72f);
        dialog.getWindow().setLayout(px(76), -2);
        dialog.setOnDismissListener(d -> settingsOpen = false);
        settingsOpen = true;
        dialog.show();
        back.requestFocus();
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
                if (result.optJSONObject("view") == null)
                    result.put("view", legacyView(result));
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
                    } else if (snapshot == null)
                        detail.setText(local ? "Starting…" : "Reconnecting…");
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
        JSONObject view = snapshot.optJSONObject("view");
        boolean lost = age > 10000 && !hostMode;
        boolean timing = !lost && "timer".equals(view.optString("screen"));
        boolean running = !snapshot.isNull("deadline");
        long remaining = !timing ? 0
            : running        ? snapshot.optLong("deadline") - snapshot.optLong("now") - age
                             : snapshot.optLong("remaining");
        boolean over = timing && remaining < 0;
        boolean danger = timing && (over || snapshot.optBoolean("hold"));
        boolean warning = timing && remaining <= snapshot.optLong("warning", 60) * 1000;
        if (!lost && (timing || hostMode))
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        show(eyebrow, lost ? "Service Timer" : view.optString("eyebrow"));
        show(title, lost ? "Connection lost" : view.optString("title"));
        String overtime = over ? view.optString("overtime") : "";
        show(message, lost ? "Reconnecting to kiosk…" : overtime.isEmpty() ? view.optString("message") : overtime);
        message.setTextColor(danger ? KioskColors.DANGER : KioskColors.MUTED);
        show(cue, lost ? "" : view.optString("cue"));
        show(next, lost ? "" : view.optString("next"));
        show(detail, lost ? ""
                : age > 2500 ? (hostMode ? "Local update delayed · " : "Reconnecting · ") + age / 1000 + "s ago"
                             : view.optString("detail"));

        String value = timing ? countdown(remaining)
            : lost || "ready".equals(view.optString("screen")) ? "--:--" : "";
        if (!value.contentEquals(clock.getText()))
            // Long countdowns start smaller, and any countdown shrinks when cues need the room.
            clock.setAutoSizeTextTypeUniformWithConfiguration(
                px(8), px(value.length() > 6 ? 21 : 26), 2, TypedValue.COMPLEX_UNIT_PX);
        show(clock, value);
        clock.setTextColor(danger ? KioskColors.DANGER : warning ? KioskColors.WARNING
                : timing ? KioskColors.ACCENT : KioskColors.STROKE);

        String size = lost ? "" : view.optString("qr"), source = size.isEmpty() ? "" : codeSource(age);
        showCode(largeCode, 44, "large".equals(size) ? source : "");
        showCode(smallCode, 14, "small".equals(size) ? source : "");
        JSONObject pairing = snapshot.optJSONObject("pairing");
        String emojis = hostMode ? string(snapshot, "symbols") : pairing == null ? "" : string(pairing, "emojis");
        long ttl = hostMode ? snapshot.optLong("symbolsTtl") : pairing == null ? 0 : pairing.optLong("ttl");
        show(symbols, !lost && ttl > age ? emojis : "");
        symbolsLabel.setVisibility(symbols.getVisibility());
    }
    private static void show(TextView view, String text) {
        // Setting unchanged text would lay the screen out again on every tick.
        if (!text.contentEquals(view.getText()))
            view.setText(text);
        view.setVisibility(text.isEmpty() ? View.GONE : View.VISIBLE);
    }
    private static String string(JSONObject data, String key) {
        return data.isNull(key) ? "" : data.optString(key);
    }
    private static String countdown(long remaining) {
        long seconds = (long) Math.ceil(remaining / 1000.0), n = Math.abs(seconds);
        return (seconds < 0 ? "+" : "")
            + (n >= 3600 ? String.format(Locale.ROOT, "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60)
                         : String.format(Locale.ROOT, "%02d:%02d", n / 60, n % 60));
    }
    /** The same screen for an external kiosk that predates the shared view. */
    private static JSONObject legacyView(JSONObject s) throws JSONException {
        JSONObject view = new JSONObject().put("qr", "small");
        if (!s.optBoolean("active"))
            return view.put("screen", "ready").put("eyebrow", "Service Timer")
                .put("title", "Ready for service").put("message", "Choose a service on your phone");
        boolean held = s.optBoolean("hold"), paused = s.isNull("deadline");
        String next = string(s, "next");
        return view.put("screen", "timer").put("eyebrow", string(s, "name")).put("title", string(s, "title"))
            .put("message", held ? "Emergency hold · Stand by" : paused ? "Paused" : string(s, "mode"))
            .put("overtime", held || paused ? "" : "Overtime").put("cue", string(s, "cue"))
            .put("next", next.isEmpty() ? "" : "Next · " + next);
    }

    // This TV's own code is text to encode. An external kiosk sends finished rows of 0 and 1.
    private String codeSource(long age) {
        if (hostMode)
            return string(snapshot, "locator");
        JSONObject data = snapshot.optJSONObject("qr");
        JSONArray rows = data == null || data.optLong("ttl") <= age ? null : data.optJSONArray("rows");
        if (rows == null)
            return "";
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < rows.length(); i++) text.append(i == 0 ? "" : "\n").append(rows.optString(i));
        return text.toString();
    }
    private void showCode(ImageView view, float size, String source) {
        if (!source.isEmpty() && !source.equals(view.getTag())) {
            view.setTag(source);
            view.setImageBitmap(draw(source, px(size)));
        }
        view.setVisibility(source.isEmpty() || view.getDrawable() == null ? View.GONE : View.VISIBLE);
    }
    private Bitmap draw(String source, int side) {
        try {
            String[] rows = source.split("\n");
            ByteMatrix code = hostMode ? Encoder.encode(source, ErrorCorrectionLevel.M).getMatrix() : null;
            int count = code == null ? rows.length : code.getWidth();
            if (count < 21 || count > 177)
                return null;
            // Whole pixels per module and a four-module quiet zone keep the code easy to scan.
            int cell = Math.max(1, Math.round(side / (count + 8f))), start = cell * 4;
            side = cell * (count + 8);
            Bitmap image = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(image);
            canvas.drawColor(Color.WHITE);
            Paint black = new Paint();
            for (int y = 0; y < count; y++) {
                if (code == null && rows[y].length() != count)
                    return null;
                for (int x = 0; x < count; x++)
                    if (code == null ? rows[y].charAt(x) == '1' : code.get(x, y) == 1)
                        canvas.drawRect(start + x * cell, start + y * cell,
                            start + (x + 1) * cell, start + (y + 1) * cell, black);
            }
            return image;
        } catch (Exception error) {
            return null;
        }
    }
}
