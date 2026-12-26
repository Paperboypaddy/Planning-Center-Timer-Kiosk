package com.paperboypaddy.servicetimer.tv;

/** When the current snapshot's picture can next change without a new poll. */
final class ScreenRefresh {
    static final long DELAYED_AFTER = 2500;

    /** Zero means wait for a successful poll. All times are in milliseconds. */
    static long delay(DisplayTime time, boolean counting, long remaining,
                      long symbolsTtl, long codeTtl) {
        long age = time.age;
        if (time.lost)
            return 0;
        // The delayed status starts strictly after the threshold and then shows whole seconds.
        long next = age <= DELAYED_AFTER ? DELAYED_AFTER + 1 - age : 1000 - age % 1000;
        next = Math.min(next, time.untilLoss);
        if (counting) {
            // ceil(remaining / 1000) changes at the next lower whole second, including
            // in overtime. At exactly zero the danger color changes one ms later.
            long tick = Math.floorMod(remaining, 1000L);
            if (remaining == 0)
                tick = 1;
            next = Math.min(next, tick == 0 ? 1000 : tick);
        }
        if (symbolsTtl > time.promptAge)
            next = Math.min(next, symbolsTtl - time.promptAge);
        if (codeTtl > time.promptAge)
            next = Math.min(next, codeTtl - time.promptAge);
        return next;
    }
}
