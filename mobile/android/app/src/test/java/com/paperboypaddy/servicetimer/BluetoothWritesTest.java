package com.paperboypaddy.servicetimer;

import java.util.ArrayList;
import java.util.List;

public final class BluetoothWritesTest {
    private final BluetoothWrites<String> writes = new BluetoothWrites<>(this::lost);
    private final List<String> events = new ArrayList<>();

    private void lost() {
        String request = writes.take();
        if (request != null) events.add("failed " + request);
        events.add("lost");
    }

    private void check(String... expected) {
        if (!events.equals(List.of(expected))) throw new AssertionError(events.toString());
        events.clear();
    }

    private void run() {
        try {
            writes.start("refused", () -> false);
            throw new AssertionError("Expected immediate failure");
        } catch (IllegalStateException expected) {
            check("lost");
        }
        try {
            writes.start("revoked", () -> { throw new SecurityException(); });
            throw new AssertionError("Expected a permission error");
        } catch (SecurityException expected) {
            check("lost");
        }

        writes.start("interrupted", () -> true);
        writes.complete(false, events::add);
        writes.complete(false, events::add);
        check("failed interrupted", "lost");
        writes.start("retry", () -> true);
        try {
            writes.start("overlap", () -> { throw new AssertionError("Concurrent radio write"); });
            throw new AssertionError("Overlapping write accepted");
        } catch (IllegalStateException expected) {
            check();
        }
        writes.complete(true, events::add);
        writes.complete(true, events::add);
        check("retry");
        writes.start("disconnected", () -> true);
        lost();
        writes.complete(true, events::add);
        check("failed disconnected", "lost");
    }

    public static void main(String[] args) {
        new BluetoothWritesTest().run();
    }
}
