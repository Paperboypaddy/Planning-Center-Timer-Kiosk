package com.paperboypaddy.servicetimer;

import java.util.function.LongConsumer;

/** The saved reminder is authoritative. A queued broadcast may describe an older schedule. */
final class ReminderAlarm {
    private final long fireAtMs;
    private final String title;

    ReminderAlarm(long fireAtMs, String title) {
        this.fireAtMs = fireAtMs;
        this.title = title;
    }

    static void restore(ReminderAlarm saved, long now, Runnable remove, LongConsumer arm) {
        if (saved == null || saved.fireAtMs <= now)
            remove.run();
        else
            arm.accept(saved.fireAtMs);
    }

    static String takeDue(ReminderAlarm saved, long now, Runnable remove) {
        if (saved == null || saved.fireAtMs > now)
            return null;
        // Android alarms can arrive late. Consume the current reminder once,
        // even if notifications have since been disabled.
        remove.run();
        return saved.title;
    }
}
