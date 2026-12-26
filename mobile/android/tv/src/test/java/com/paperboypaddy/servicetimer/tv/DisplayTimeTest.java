package com.paperboypaddy.servicetimer.tv;

public final class DisplayTimeTest {
    public static void main(String[] args) {
        // A saved kiosk can be offline before the first poll. Use elapsed time
        // since opening the screen, not time since the TV booted.
        long opened = 1_500_000;
        check(!new DisplayTime(false, opened, opened, opened + 9_999).lost, "initial wait");
        DisplayTime lost = new DisplayTime(false, opened, opened, opened + 10_000);
        check(lost.lost, "timeout on the first connection");
        check(!lost.visible(60_000), "hide prompts even with time left");

        // The server uses a wall clock unrelated to Android's elapsed time.
        long sent = opened + 12_000;
        long sample = DisplayResponse.sampledAt(false, sent, sent + 600);
        DisplayTime back = new DisplayTime(false, sent, sample, sent + 800);
        check(!back.lost && back.age == 500, "recover with transit and render delay");
        long kioskNow = 1_800_000_000_000L;
        check(back.remaining(kioskNow + 3_000, kioskNow, 0) == 2_500, "running");
        check(back.remaining(kioskNow + 300, kioskNow, 0) == -200, "enter overtime");
        check(back.remaining(null, kioskNow, -700) == -700, "paused in overtime");
        check(back.visible(801) && !back.visible(800), "expire prompts at their own deadline");
        check(new DisplayTime(false, sent, sample, sent + 10_000).lost, "expire from request start");

        DisplayTime local = new DisplayTime(true, sent, sample, sample + 20_000);
        check(!local.lost, "a delayed local host is not an external kiosk");
        check(!local.visible(15_000), "local pairing symbols still expire");
        check(local.remaining(kioskNow + 40_000, kioskNow, 0) == 20_000, "keep local time");
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
}
