package com.paperboypaddy.servicetimer;

import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** One acknowledged GATT write at a time. The main thread owns all transitions. */
final class BluetoothWrites<R> {
    private final Runnable lost;
    private R pending;

    BluetoothWrites(Runnable lost) {
        this.lost = lost;
    }

    void start(R result, BooleanSupplier submit) {
        if (pending != null) throw new IllegalStateException("A write is already pending");
        try {
            if (!submit.getAsBoolean()) throw new IllegalStateException("Bluetooth write refused");
        } catch (RuntimeException error) {
            // The caller reports this failure directly. Disconnect before the
            // next request, but leave no pending reply for cleanup to send.
            lost.run();
            throw error;
        }
        pending = result;
    }

    void complete(boolean sent, Consumer<R> success) {
        if (pending == null) return;
        if (sent) success.accept(take());
        else lost.run(); // The disconnect handler fails the pending write.
    }

    R take() {
        R result = pending;
        pending = null;
        return result;
    }
}
