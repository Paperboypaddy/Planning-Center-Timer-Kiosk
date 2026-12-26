package com.paperboypaddy.servicetimer;

import java.util.HashMap;
import java.util.Map;

public final class ReminderAlarmTest {
    public static void main(String[] args) {
        Map<String, ReminderAlarm> saved = new HashMap<>();
        Map<String, Long> rearmed = new HashMap<>();
        long now = 1_800_000_000_000L;
        saved.put("morning", new ReminderAlarm(now - 1, "Morning"));
        saved.put("noon", new ReminderAlarm(now, "Noon"));
        saved.put("evening", new ReminderAlarm(now + 1, "Evening"));
        saved.put("unreadable", null);
        for (String id : new HashMap<>(saved).keySet()) {
            ReminderAlarm.restore(saved.get(id), now, () -> saved.remove(id),
                time -> rearmed.put(id, time));
        }
        check(rearmed.equals(Map.of("evening", now + 1)), "restore only future alarms on reboot");
        check(saved.keySet().equals(rearmed.keySet()), "remove missed or unreadable entries");

        // The same id is reused when a service moves. The first alarm might
        // already be queued by the time the operator reschedules it.
        saved.put("evening", new ReminderAlarm(now + 100, "New service name"));
        Runnable remove = () -> saved.remove("evening");
        check(ReminderAlarm.takeDue(saved.get("evening"), now + 1, remove) == null, "ignore old alarm");
        check(saved.containsKey("evening"), "preserve the new time for reboot");
        String delivered = ReminderAlarm.takeDue(saved.get("evening"), now + 100, remove);
        check("New service name".equals(delivered), "use current title at the deadline");
        check(ReminderAlarm.takeDue(saved.get("evening"), now + 101, remove) == null, "no duplicate");

        saved.put("evening", new ReminderAlarm(now + 300, "Canceled"));
        remove.run();
        check(ReminderAlarm.takeDue(saved.get("evening"), now + 300, remove) == null, "no canceled alert");
        saved.put("evening", new ReminderAlarm(now + 500, "Inexact"));
        check("Inexact".equals(ReminderAlarm.takeDue(saved.get("evening"), now + 1_500, remove)),
            "deliver late Android wakeups");
        check(saved.isEmpty(), "remove delivered reminder");
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
}
