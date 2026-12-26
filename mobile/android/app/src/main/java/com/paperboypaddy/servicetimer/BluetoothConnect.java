package com.paperboypaddy.servicetimer;

import java.util.function.Supplier;

/** Main-thread handoff from starting a GATT connection to its first completion. */
final class BluetoothConnect<R> {
    private R pending;

    <T> T start(R result, Supplier<T> connectGatt) {
        // The caller replies immediately on an exception or a null GATT.
        // Only a started connection can be completed by a callback or timeout.
        T gatt = connectGatt.get();
        if (gatt == null) throw new IllegalStateException("Bluetooth connection failed to start");
        pending = result;
        return gatt;
    }

    boolean isPending() {
        return pending != null;
    }

    R takeResult() {
        R result = pending;
        pending = null;
        return result;
    }
}
