package com.paperboypaddy.servicetimer.wear;

import java.util.Objects;
import java.util.UUID;

/** The phone can publish snapshots while it is still handling a watch command. */
final class WatchCommands {
    private String phone, kiosk, pending;
    private boolean taggedReplies;

    void update(String source, String identity, boolean taggedReplies) {
        if (!Objects.equals(phone, source) || !Objects.equals(kiosk, identity))
            pending = null;
        phone = source;
        kiosk = identity;
        this.taggedReplies = taggedReplies;
    }

    boolean pending() {
        return pending != null;
    }

    boolean enabled(boolean controls, boolean held, long syncedAt, long now) {
        return controls && !held && fresh(syncedAt, now) && !pending()
            && phone != null && kiosk != null && !kiosk.isEmpty();
    }

    static boolean fresh(long syncedAt, long now) {
        // Clock skew is possible, but a far-future timestamp should not keep controls active.
        return syncedAt > 0 && syncedAt >= now - 15_000 && syncedAt <= now + 15_000;
    }

    String begin() {
        if (pending() || phone == null || kiosk == null) throw new IllegalStateException();
        pending = UUID.randomUUID().toString();
        return pending;
    }

    boolean finish(String source, String id) {
        if (!pending() || !phone.equals(source)) return false;
        // Old phones have no command id in their replies.
        if (!pending.equals(id) && (taggedReplies || !id.isEmpty())) return false;
        pending = null;
        return true;
    }
}
