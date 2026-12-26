package com.paperboypaddy.servicetimer.tv;

import android.app.Activity;
import android.app.AlertDialog;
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
import android.graphics.text.LineBreaker;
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
import com.paperboypaddy.servicetimer.CountdownFormat;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Draws the kiosk screen that server/display-view.js describes. The sizes match apple/Shared/KioskScreen.swift. */
public class MainActivity extends Activity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private Connection connection;
    private JSONObject snapshot;
    private long sampledAt, requested;
    private volatile long generation;
    private boolean active, busy;
    private float unit;
    private TextView eyebrow, title, clock, message, cue, next, symbolsLabel, symbols, detail, status;
    private ImageView largeCode, smallCode;
    private LinearLayout root;
    private FrameLayout frame;
    private Button settingsButton;
    private boolean settingsOpen, hostMode;
    private EditText address, pin, code;
    private Discovery discovery;
    private AlertDialog serverList;
    private Button findServers;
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
        // Recheck freshness before drawing the frame left over from sleep.
        ticker.run();
        handler.post(poller);
    }
    @Override
    public void onPause() {
        active = false;
        // Discard old polls, but a successful enrollment uses up a one-time
        // code. Keep that request alive through a temporary interruption.
        if (hostMode || connection != null) {
            generation++;
            busy = false;
        }
        handler.removeCallbacks(ticker);
        handler.removeCallbacks(poller);
        handler.removeCallbacks(hideSettings);
        hideSettings.run();
        if (discovery != null || serverList != null) {
            stopDiscovery();
            status.setText(R.string.search_stopped);
        }
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        super.onPause();
    }
    @Override
    public void onDestroy() {
        generation++;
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
        t.setBreakStrategy(LineBreaker.BREAK_STRATEGY_BALANCED);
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
        stopDiscovery();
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
        add(label(getString(R.string.connect_tv), 6, KioskColors.TEXT, true));
        add(label(getString(R.string.setup_instructions),
            3, KioskColors.MUTED, false));
        address = input(getString(R.string.server_address));
        pin = input(getString(R.string.fingerprint));
        code = input(getString(R.string.setup_code));
        add(address);
        add(pin);
        add(code);
        status = label(message, 3, KioskColors.ACCENT, false);
        add(status);
        findServers = button(getString(R.string.find_servers), false, v -> discover());
        add(row(findServers,
            button(getString(R.string.connect), true, v -> enroll()),
            button(getString(R.string.use_tv), false, v -> startLocalHost())));
        address.requestFocus();
    }
    private void discover() {
        stopDiscovery();
        status.setText(R.string.searching);
        try {
            discovery = new Discovery();
            handler.postDelayed(discovery.finish, 5000);
            discovery.nsd.discoverServices("_servicetimer._tcp.", NsdManager.PROTOCOL_DNS_SD, discovery);
        } catch (Exception e) {
            status.setText(getString(R.string.discovery_failed));
            stopDiscovery();
        }
    }
    private final class Discovery implements NsdManager.DiscoveryListener {
        final NsdManager nsd = getSystemService(NsdManager.class);
        final ServerSearch<NsdServiceInfo> search = new ServerSearch<>();
        NsdManager.ResolveListener resolving;
        final Runnable finish = () -> {
            if (discovery != this)
                return;
            stopDiscovery();
            var servers = search.results();
            if (servers.isEmpty()) {
                status.setText(R.string.no_kiosks);
                return;
            }
            status.setText("");
            String[] labels = new String[servers.size()];
            for (int i = 0; i < labels.length; i++)
                labels[i] = servers.get(i).getKey() + " · " + servers.get(i).getValue();
            serverList = new AlertDialog.Builder(MainActivity.this)
                .setTitle(R.string.choose_kiosk)
                .setItems(labels, (dialog, index) -> {
                    if (dialog != serverList)
                        return;
                    address.setText(servers.get(index).getValue());
                    status.setText(R.string.check_fingerprint);
                    pin.requestFocus();
                })
                .setNegativeButton(android.R.string.cancel, null)
                .setOnDismissListener(dialog -> {
                    if (serverList == dialog)
                        serverList = null;
                }).show();
        };
        public void onDiscoveryStarted(String type) {}
        public void onDiscoveryStopped(String type) {}
        public void onStopDiscoveryFailed(String type, int error) {}
        public void onStartDiscoveryFailed(String type, int error) {
            runOnUiThread(() -> {
                if (discovery == this) {
                    stopDiscovery();
                    status.setText(R.string.discovery_failed);
                }
            });
        }
        public void onServiceLost(NsdServiceInfo service) {
            runOnUiThread(() -> search.lost(service.getServiceName()));
        }
        public void onServiceFound(NsdServiceInfo service) {
            runOnUiThread(() -> {
                if (discovery == this) {
                    search.found(service.getServiceName(), service);
                    resolveNext();
                }
            });
        }
        private void resolveNext() {
            NsdServiceInfo service = search.next();
            if (service == null)
                return;
            try {
                resolving = new NsdManager.ResolveListener() {
                    public void onResolveFailed(NsdServiceInfo info, int error) {
                        runOnUiThread(() -> resolved(this, service, null));
                    }
                    public void onServiceResolved(NsdServiceInfo info) {
                        runOnUiThread(() -> resolved(this, service, info));
                    }
                };
                nsd.resolveService(service, resolving);
            } catch (RuntimeException e) {
                resolved(resolving, service, null);
            }
        }
        private void resolved(NsdManager.ResolveListener listener, NsdServiceInfo service, NsdServiceInfo result) {
            if (discovery != this || resolving != listener)
                return;
            resolving = null;
            search.complete(service.getServiceName(), service,
                result == null || result.getHost() == null ? null : result.getHost().getHostAddress(),
                result == null ? 0 : result.getPort());
            resolveNext();
        }
    }
    private void stopDiscovery() {
        if (discovery != null) {
            Discovery previous = discovery;
            discovery = null;
            handler.removeCallbacks(previous.finish);
            if (android.os.Build.VERSION.SDK_INT >= 34 && previous.resolving != null) {
                try {
                    previous.nsd.stopServiceResolution(previous.resolving);
                } catch (RuntimeException ignored) {}
            }
            try {
                previous.nsd.stopServiceDiscovery(previous);
            } catch (Exception ignored) {
            }
        }
        if (serverList != null) {
            serverList.dismiss();
            serverList = null;
        }
    }
    private void enrolling(boolean value) {
        busy = value;
        // Keep focus on Connect so a repeat press cannot switch to host mode.
        for (View field : new View[] {address, pin, code, findServers})
            field.setEnabled(!value);
    }
    private void enroll() {
        if (busy)
            return;
        stopDiscovery();
        final Connection candidate;
        final String setupCode;
        try {
            candidate = new Connection(address.getText().toString(), pin.getText().toString(), null);
            setupCode = DisplaySetup.code(code.getText().toString());
        } catch (DisplaySetup.Invalid error) {
            status.setText(switch (error.field) {
                case ADDRESS -> R.string.invalid_address;
                case FINGERPRINT -> R.string.invalid_fingerprint;
                case CODE -> R.string.invalid_code;
            });
            return;
        }
        final long attempt = ++generation;
        enrolling(true);
        status.setText(getString(R.string.verifying));
        io.execute(() -> {
            try {
                JSONObject result =
                    candidate.request("enroll", new JSONObject().put("code", setupCode),
                        getString(R.string.display_language), () -> generation == attempt);
                Connection saved =
                    new Connection(candidate.address, candidate.pin, result.getString("token"));
                runOnUiThread(() -> {
                    if (generation != attempt || isFinishing())
                        return;
                    try {
                        saved.save(this);
                    } catch (Exception e) {
                        enrolling(false);
                        status.setText(getString(R.string.save_failed));
                        return;
                    }
                    busy = false;
                    connection = saved;
                    screen();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (generation == attempt && !isFinishing()) {
                        enrolling(false);
                        status.setText(e instanceof Connection.Unauthorized
                                ? getString(R.string.code_rejected)
                                : e instanceof Connection.DisplayLimit
                                ? getString(R.string.display_limit)
                                : getString(R.string.connection_failed));
                    }
                });
            }
        });
    }
    private void screen() {
        // A restored pairing may never receive its first response. Start timing
        // when this screen opens, independently of failed attempts and retries.
        requested = sampledAt = SystemClock.elapsedRealtime();
        base();
        eyebrow = label(getString(R.string.brand), 3, KioskColors.MUTED, false);
        eyebrow.setSingleLine(true);
        eyebrow.setEllipsize(TextUtils.TruncateAt.END);
        title = label("", 6, KioskColors.TEXT, true);
        title.setMaxLines(2);
        title.setEllipsize(TextUtils.TruncateAt.END);
        clock = label("--:--", 26, KioskColors.STROKE, true);
        clock.setFontFeatureSettings("tnum");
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
        symbolsLabel = label(getString(R.string.match_symbols), 3, KioskColors.TEXT, false);
        symbols = label("", 5, KioskColors.TEXT, false);
        detail = label(getString(hostMode ? R.string.starting : R.string.connecting), 2.3f, KioskColors.MUTED, false);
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
        settingsButton = button(getString(R.string.settings), true, v -> openSettings());
        FrameLayout.LayoutParams corner =
            new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        corner.setMargins(0, 0, px(9), px(5));
        frame.addView(settingsButton, corner);
        settingsButton.setVisibility(View.GONE);
        ticker.run();
    }
    private ImageView codeView() {
        ImageView view = new ImageView(this);
        view.setBackground(shape(Color.WHITE, 1.4f, 0, 0));
        view.setClipToOutline(true);
        // Keeps the code square when the space is smaller than the code.
        view.setAdjustViewBounds(true);
        view.setContentDescription(getString(R.string.scan_code));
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
            sheet(getString(R.string.kiosk_settings),
                getString(R.string.kiosk_explanation),
                getString(R.string.connect_external), () -> setup(""));
        else
            sheet(getString(R.string.display_settings), getString(R.string.paired, connection.address),
                getString(R.string.forget_display), () -> {
                    Connection.forget(this);
                    setup(getString(R.string.disconnected));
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
        Button back = button(getString(R.string.return_to_timer), true, v -> dialog.dismiss());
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
            // A previous request may have occupied the worker through several resumes.
            if (attempt != generation)
                return;
            try {
                long sent = SystemClock.elapsedRealtime();
                JSONObject result = local ? HostRuntime.display() : current.request("snapshot", null,
                    getString(R.string.display_language),
                    () -> attempt == generation && !DisplayResponse.expired(sent, SystemClock.elapsedRealtime()));
                if (result.optJSONObject("view") == null)
                    result.put("view", legacyView(result));
                long stamp = DisplayResponse.sampledAt(local, sent, SystemClock.elapsedRealtime());
                runOnUiThread(() -> {
                    if (attempt != generation || !active)
                        return;
                    busy = false;
                    if (!local && DisplayResponse.expired(sent, SystemClock.elapsedRealtime()))
                        return;
                    snapshot = result;
                    requested = sent;
                    sampledAt = stamp;
                    render();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (attempt != generation || !active)
                        return;
                    busy = false;
                    if (e instanceof Connection.Unauthorized) {
                        Connection.forget(this);
                        setup(getString(R.string.expired));
                    } else if (snapshot == null)
                        detail.setText(local ? R.string.starting : R.string.reconnecting);
                });
            }
        });
    }
    private final Runnable ticker = () -> {
        if (active && (connection != null || hostMode))
            render();
    };
    private void render() {
        handler.removeCallbacks(ticker);
        long started = SystemClock.uptimeMillis();
        DisplayTime time = new DisplayTime(hostMode, requested, sampledAt, SystemClock.elapsedRealtime());
        if (snapshot == null) {
            if (time.lost) {
                show(title, getString(R.string.connection_lost));
                show(message, getString(R.string.reconnecting_kiosk));
                show(clock, "--:--");
                show(detail, "");
            } else if (!hostMode) {
                // A restored display may never receive a first snapshot.
                handler.postAtTime(ticker, started + time.untilLoss);
            }
            return;
        }
        long age = time.age;
        JSONObject view = snapshot.optJSONObject("view");
        boolean lost = time.lost;
        boolean service = "timer".equals(view.optString("screen"));
        boolean timing = !lost && service;
        Long deadline = snapshot.isNull("deadline") ? null : snapshot.optLong("deadline");
        long remaining = timing ? time.remaining(deadline, snapshot.optLong("now"), snapshot.optLong("remaining")) : 0;
        boolean over = timing && remaining < 0;
        boolean danger = timing && (over || snapshot.optBoolean("hold"));
        boolean warning = timing && remaining <= snapshot.optLong("warning", 60) * 1000;
        // A network outage during a service must not send the TV to sleep.
        int keepOn = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
        boolean awake = service || hostMode;
        if (awake != ((getWindow().getAttributes().flags & keepOn) != 0))
            getWindow().setFlags(awake ? keepOn : 0, keepOn);

        show(eyebrow, lost ? getString(R.string.brand) : view.optString("eyebrow"));
        show(title, lost ? getString(R.string.connection_lost) : view.optString("title"));
        String overtime = over ? view.optString("overtime") : "";
        show(message, lost ? getString(R.string.reconnecting_kiosk) : overtime.isEmpty() ? view.optString("message") : overtime);
        color(message, danger ? KioskColors.DANGER : KioskColors.MUTED);
        show(cue, lost ? "" : view.optString("cue"));
        show(next, lost ? "" : view.optString("next"));
        show(detail, lost ? ""
                : age > ScreenRefresh.DELAYED_AFTER ? getString(hostMode ? R.string.local_delay : R.string.remote_delay, age / 1000)
                             : view.optString("detail"));

        String value = timing ? CountdownFormat.format(remaining)
            : lost || "ready".equals(view.optString("screen")) ? "--:--" : "";
        if ((value.length() > 6) != (clock.length() > 6)
            || clock.getAutoSizeTextType() == TextView.AUTO_SIZE_TEXT_TYPE_NONE)
            // Long countdowns start smaller, and any countdown shrinks when cues need the room.
            clock.setAutoSizeTextTypeUniformWithConfiguration(
                px(8), px(value.length() > 6 ? 21 : 26), 2, TypedValue.COMPLEX_UNIT_PX);
        show(clock, value);
        color(clock, danger ? KioskColors.DANGER : warning ? KioskColors.WARNING
                : timing ? KioskColors.ACCENT : KioskColors.STROKE);

        String size = lost ? "" : view.optString("qr"), source = size.isEmpty() ? "" : codeSource(time);
        showCode(largeCode, 44, "large".equals(size) ? source : "");
        showCode(smallCode, 14, "small".equals(size) ? source : "");
        JSONObject pairing = snapshot.optJSONObject("pairing");
        String emojis = hostMode ? string(snapshot, "symbols") : pairing == null ? "" : string(pairing, "emojis");
        long ttl = hostMode ? snapshot.optLong("symbolsTtl") : pairing == null ? 0 : pairing.optLong("ttl");
        show(symbols, time.visible(ttl) ? emojis : "");
        symbolsLabel.setVisibility(symbols.getVisibility());

        // A poll replaces any outstanding tick, even if the countdown has just paused.
        JSONObject qr = hostMode || source.isEmpty() ? null : snapshot.optJSONObject("qr");
        long delay = ScreenRefresh.delay(time, timing && deadline != null, remaining, ttl,
            qr == null ? 0 : qr.optLong("ttl"));
        if (delay > 0)
            handler.postAtTime(ticker, started + delay);
    }
    private static void color(TextView view, int color) {
        if (view.getCurrentTextColor() != color)
            view.setTextColor(color);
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
    /** The same screen for an external kiosk that predates the shared view. */
    private JSONObject legacyView(JSONObject s) throws JSONException {
        JSONObject view = new JSONObject().put("qr", "small");
        if (!s.optBoolean("active"))
            return view.put("screen", "ready").put("eyebrow", getString(R.string.brand))
                .put("title", getString(R.string.ready)).put("message", getString(R.string.choose_service));
        boolean held = s.optBoolean("hold"), paused = s.isNull("deadline");
        String next = string(s, "next");
        String mode = string(s, "mode");
        switch (mode) {
            case "Automatic schedule": mode = getString(R.string.mode_automatic); break;
            case "End item on time": mode = getString(R.string.mode_on_time); break;
            case "Full item length": mode = getString(R.string.mode_full); break;
        }
        return view.put("screen", "timer").put("eyebrow", string(s, "name")).put("title", string(s, "title"))
            .put("message", held ? getString(R.string.emergency_hold) : paused ? getString(R.string.paused) : mode)
            .put("overtime", held || paused ? "" : getString(R.string.overtime)).put("cue", string(s, "cue"))
            .put("next", next.isEmpty() ? "" : getString(R.string.next, next));
    }

    // This TV's own code is text to encode. An external kiosk sends finished rows of 0 and 1.
    private String codeSource(DisplayTime time) {
        if (hostMode)
            return string(snapshot, "locator");
        JSONObject data = snapshot.optJSONObject("qr");
        JSONArray rows = data == null || !time.visible(data.optLong("ttl")) ? null : data.optJSONArray("rows");
        if (rows == null)
            return "";
        ImageView visible = largeCode.getVisibility() == View.VISIBLE ? largeCode : smallCode;
        return QrRows.join((String) visible.getTag(), rows.length(), rows::optString);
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
