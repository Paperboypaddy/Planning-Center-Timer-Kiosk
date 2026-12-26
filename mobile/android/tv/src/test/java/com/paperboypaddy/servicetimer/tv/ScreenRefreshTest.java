package com.paperboypaddy.servicetimer.tv;

import java.util.Arrays;

/** Standalone JVM checks for TV updates between polls. */
public final class ScreenRefreshTest {
    private static void check(boolean ok, String description) {
        if (!ok)
            throw new AssertionError(description);
    }

    private static long delay(long age, boolean local, boolean counting, long remaining,
                              long symbolsTtl, long codeTtl) {
        return ScreenRefresh.delay(new DisplayTime(local, 0, 0, age), counting, remaining, symbolsTtl, codeTtl);
    }

    private static void ticks() {
        for (long left = -2500; left <= 2500; left++) {
            long delay = delay(0, true, true, left, 0, 0);
            check(delay > 0 && delay <= 1000, "tick must be in the next second");
            check(sameClock(left, left - delay + 1), "early tick at " + left);
            check(!sameClock(left, left - delay), "late tick at " + left);
        }
        check(delay(0, true, false, 3, 0, 0) == 2501, "paused clock");
        check(delay(2500, false, false, 0, 0, 0) == 1, "delayed threshold");
        check(delay(2501, false, false, 0, 0, 0) == 499, "reconnecting seconds");
        check(delay(9999, false, true, -500, 0, 0) == 1, "lost threshold");
        check(delay(10000, false, true, -500, 0, 0) == 0, "lost until poll");
        check(delay(10001, true, true, -500, 0, 0) == 500, "host keeps timing");
        // The countdown starts at the midpoint, but prompt and connection expiry
        // start at the request. A slow response must not delay either tick.
        DisplayTime slow = new DisplayTime(false, 0, 300, 800);
        check(ScreenRefresh.delay(slow, false, 0, 900, 0) == 100, "expire symbols from request");
        check(ScreenRefresh.delay(slow, true, 450, 0, 801) == 1, "expire QR before next tick");
        DisplayTime late = new DisplayTime(false, 0, 300, 9900);
        check(ScreenRefresh.delay(late, true, 450, 0, 0) == 100, "disconnect from request");
        check(delay(300, true, true, 900, 361, 0) == 61, "symbols expire");
        check(delay(300, false, true, 900, 361, 301) == 1, "code expires first");
        check(delay(361, false, true, 900, 361, 301) == 900, "expired prompts");
    }

    private static boolean sameClock(long a, long b) {
        return (a < 0) == (b < 0) && Math.ceil(a / 1000.0) == Math.ceil(b / 1000.0);
    }

    // Immediate responses to the existing 750 ms poll. New snapshots replace pending ticks.
    private static int renders(boolean running) {
        int total = 0;
        for (long poll = 0; poll < 60000; poll += 750) {
            long age = 0;
            while (age < 750) {
                total++;
                age += delay(age, false, running, 60400 - poll - age, 0, 0);
            }
        }
        return total;
    }

    private static void codes() {
        for (int size : new int[] {21, 57, 177}) {
            String[] rows = new String[size];
            Arrays.fill(rows, "1".repeat(size));
            String first = QrRows.join(null, size, i -> rows[i]);
            check(first.equals(String.join("\n", rows)), "code rows");
            check(first == QrRows.join(first, size, i -> rows[i]), "unchanged code reused");
            for (int row : new int[] {0, size / 2, size - 1}) {
                rows[row] = "0".repeat(size);
                String changed = QrRows.join(first, size, i -> rows[i]);
                check(changed.equals(String.join("\n", rows)), "changed code must replace old image");
                rows[row] = "1".repeat(size);
            }
            rows[size - 1] = "1";
            check(QrRows.join(first, size, i -> rows[i]).isEmpty(), "invalid row must hide old code");
        }
        check(QrRows.join(null, 20, i -> "").isEmpty(), "too small");
        check(QrRows.join(null, 178, i -> "").isEmpty(), "too large");
    }

    public static void main(String[] args) {
        ticks();
        codes();
        check(renders(false) == 80, "idle should render only on polls");
        check(renders(true) == 140, "running adds one tick per second");
        System.out.println("Android TV refresh checks passed");
    }
}
