package com.paperboypaddy.servicetimer.tv;

import java.util.function.Consumer;
import java.util.function.Supplier;

/** One optional network announcement, managed on the kiosk's worker thread. */
final class HostAdvertisement<T> {
    private T active;

    void ensure(Supplier<T> register) {
        if (active != null) return;
        try {
            active = register.get();
        } catch (RuntimeException unavailable) {
            // The listener and local timer still work. The next refresh retries.
        }
    }

    void ended(T listener) {
        // A callback from before a restart must not clear the new registration.
        if (active == listener) active = null;
    }

    void stop(Consumer<T> unregister) {
        if (active == null) return;
        T listener = active;
        active = null;
        try {
            unregister.accept(listener);
        } catch (RuntimeException unavailable) {
            // Discovery can go away before the host is stopped.
        }
    }
}
