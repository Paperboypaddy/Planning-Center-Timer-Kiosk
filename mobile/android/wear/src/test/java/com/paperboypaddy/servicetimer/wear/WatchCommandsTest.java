package com.paperboypaddy.servicetimer.wear;

public final class WatchCommandsTest {
    public static void main(String[] args) {
        WatchCommands commands = new WatchCommands();
        long now = 1_800_000_000_000L;
        check(!commands.enabled(true, false, now, now), "no phone");
        commands.update("phone", "stage", true);
        check(!commands.enabled(false, false, now, now), "phone has disabled controls");
        check(!commands.enabled(true, true, now, now), "hold");
        check(!commands.enabled(true, false, now - 15_001, now), "stale");
        check(!commands.enabled(true, false, now + 15_001, now), "clock too far ahead");
        check(commands.enabled(true, false, now + 750, now), "ordinary clock skew");
        check(commands.enabled(true, false, now - 15_000, now), "last fresh instant");

        String first = commands.begin();
        commands.update("phone", "stage", true);
        check(!commands.enabled(true, false, now, now), "a snapshot is not a reply");
        check(!commands.finish("other", first), "different phone");
        check(!commands.finish("phone", ""), "missing id from a new phone");
        check(commands.finish("phone", first), "matching reply");
        String second = commands.begin();
        check(!commands.finish("phone", first), "old timeout or duplicate reply");
        check(commands.pending(), "keep waiting for the second command");
        check(commands.finish("phone", second), "second reply");
        check(!commands.finish("phone", second), "no extra reply after completion");

        String third = commands.begin();
        commands.update("phone", "lobby", true);
        check(!commands.finish("phone", third), "ignore old kiosk");
        commands.begin();
        commands.update(null, null, false);
        check(!commands.pending(), "stop waiting on disconnect");
        commands.update("older phone", "lobby", false);
        commands.begin();
        check(!commands.finish("older phone", first), "old timeout cannot pass as legacy");
        check(commands.finish("older phone", ""), "legacy phone replies without an id");
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
}
