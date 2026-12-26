package com.paperboypaddy.servicetimer.tv;

/** One monotonic time sample for the countdown, connection status and pairing prompts. */
final class DisplayTime {
    final long age;
    final boolean lost;
    final long promptAge, untilLoss;

    DisplayTime(boolean local, long requested, long sampledAt, long now) {
        age = Math.max(0, now - sampledAt);
        // The midpoint estimates countdown time. A prompt could be as old as the request.
        promptAge = local ? age : Math.max(0, now - requested);
        untilLoss = local ? Long.MAX_VALUE : Math.max(0, DisplayResponse.LOST_AFTER - promptAge);
        lost = untilLoss == 0;
    }

    long remaining(Long deadline, long kioskNow, long paused) {
        return deadline == null ? paused : deadline - kioskNow - age;
    }

    boolean visible(long ttl) {
        return !lost && promptAge < ttl;
    }
}
