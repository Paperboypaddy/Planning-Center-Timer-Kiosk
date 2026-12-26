package com.paperboypaddy.servicetimer;

public final class BluetoothConnectTest {
    public static void main(String[] args) {
        var connection = new BluetoothConnect<String>();
        try {
            connection.start("denied", () -> { throw new SecurityException(); });
            throw new AssertionError("Permission failure must reach the caller");
        } catch (SecurityException expected) {
            // Flutter handles the error, then disconnects the unfinished link.
            if (connection.takeResult() != null) throw new AssertionError("Second reply on disconnect");
        }

        try {
            connection.start("unavailable", () -> null);
            throw new AssertionError("Missing GATT must fail immediately");
        } catch (IllegalStateException expected) {
            if (connection.isPending()) throw new AssertionError("Waiting on a missing GATT");
        }

        Object gatt = new Object();
        if (connection.start("retry", () -> gatt) != gatt || !connection.isPending()) {
            throw new AssertionError("Retry did not start");
        }
        if (!"retry".equals(connection.takeResult())) throw new AssertionError("Lost retry reply");
        if (connection.isPending() || connection.takeResult() != null) {
            throw new AssertionError("Already answered on completion");
        }
    }
}
