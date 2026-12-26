package com.paperboypaddy.servicetimer.tv;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** One Find servers pass. Older Android releases can resolve only one service at a time. */
final class ServerSearch<T> {
    private final Map<String, T> pending = new LinkedHashMap<>();
    private final Map<String, String> resolved = new LinkedHashMap<>();
    private T resolving;

    void found(String name, T service) {
        if (pending.size() + resolved.size() < 64 && !resolved.containsKey(name))
            pending.putIfAbsent(name, service);
    }

    void lost(String name) {
        pending.remove(name);
        resolved.remove(name);
    }

    T next() {
        if (resolving != null || pending.isEmpty())
            return null;
        resolving = pending.values().iterator().next();
        return resolving;
    }

    void complete(String name, T service, String host, int port) {
        if (resolving != service)
            return;
        resolving = null;
        // A lost service may have come back under the same name at another address.
        if (pending.get(name) != service)
            return;
        pending.remove(name);
        if (host == null || host.isEmpty() || port < 1 || port > 65535)
            return;
        if (host.contains(":"))
            host = "[" + host + "]";
        resolved.put(name, "https://" + host + ":" + port);
    }

    List<Map.Entry<String, String>> results() {
        return new ArrayList<>(resolved.entrySet());
    }
}
