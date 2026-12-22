package com.paperboypaddy.servicetimer;

import android.content.Context;
import android.net.nsd.*;
import android.os.*;
import java.util.ArrayDeque;
import java.util.function.BiConsumer;

final class Discovery implements NsdManager.DiscoveryListener {
    private final NsdManager nsd;
    private final BiConsumer<String,String> found;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ArrayDeque<NsdServiceInfo> queue = new ArrayDeque<>();
    private boolean stopped, resolving;

    Discovery(Context context, BiConsumer<String,String> callback) {
        nsd = context.getSystemService(NsdManager.class);
        found = callback;
    }
    void start() {
        nsd.discoverServices("_servicetimer._tcp.", NsdManager.PROTOCOL_DNS_SD, this);
    }
    public void onServiceFound(NsdServiceInfo info) {
        main.post(() -> { queue.add(info); resolveNext(); });
    }
    private void resolveNext() {
        if (stopped || resolving || queue.isEmpty()) return;
        resolving = true;
        nsd.resolveService(queue.remove(), new NsdManager.ResolveListener() {
            public void onResolveFailed(NsdServiceInfo service, int error) {
                main.post(() -> { resolving = false; resolveNext(); });
            }
            public void onServiceResolved(NsdServiceInfo service) {
                main.post(() -> {
                    resolving = false;
                    if (stopped) return;
                    String host = service.getHost().getHostAddress();
                    if (host.contains(":")) host = "[" + host + "]";
                    found.accept("https://" + host + ":" + service.getPort(), service.getServiceName());
                    resolveNext();
                });
            }
        });
    }
    void stop() {
        stopped = true;
        try { nsd.stopServiceDiscovery(this); } catch (IllegalArgumentException ignored) {}
    }
    public void onStartDiscoveryFailed(String type, int error) { stop(); }
    public void onStopDiscoveryFailed(String type, int error) {}
    public void onDiscoveryStarted(String type) {}
    public void onDiscoveryStopped(String type) {}
    public void onServiceLost(NsdServiceInfo info) {}
}
