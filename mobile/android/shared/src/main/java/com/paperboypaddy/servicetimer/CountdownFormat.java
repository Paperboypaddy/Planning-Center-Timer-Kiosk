package com.paperboypaddy.servicetimer;

import java.util.Locale;

public final class CountdownFormat {
    private CountdownFormat() {}

    public static String format(long remainingMs) {
        // Round the signed time as the Flutter console does, before separating overtime.
        long seconds = (long) Math.ceil(remainingMs / 1000.0);
        long n = Math.abs(seconds);
        return (seconds < 0 ? "+" : "")
            + (n >= 3600 ? String.format(Locale.ROOT, "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60)
                         : String.format(Locale.ROOT, "%02d:%02d", n / 60, n % 60));
    }
}
