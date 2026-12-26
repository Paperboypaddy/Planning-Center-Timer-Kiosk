package com.paperboypaddy.servicetimer;

public final class CountdownFormatTest {
    public static void main(String[] args) {
        expect(3_599_999, "1:00:00");
        expect(60_001, "01:01");
        expect(60_000, "01:00");
        expect(59_999, "01:00");
        expect(1, "00:01");
        expect(0, "00:00");
        expect(-999, "00:00");
        expect(-1_000, "+00:01");
        expect(-60_001, "+01:00");
        expect(-3_599_999, "+59:59");
        expect(-3_600_000, "+1:00:00");
    }

    private static void expect(long remainingMs, String expected) {
        String actual = CountdownFormat.format(remainingMs);
        if (!actual.equals(expected)) {
            throw new AssertionError(remainingMs + "ms: expected " + expected + ", got " + actual);
        }
    }
}
