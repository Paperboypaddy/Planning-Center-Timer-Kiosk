package com.paperboypaddy.servicetimer.tv;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.nio.charset.StandardCharsets;
import java.util.function.BooleanSupplier;

/** Run as a Java 17 program, without an Android device or a network. */
public final class DisplayResponseTest {
    public static void main(String[] args) throws IOException {
        long sent = 3_000_000_000L;
        check(DisplayResponse.sampledAt(true, sent, sent + 20000) == sent + 20000, "no queue time charged twice");
        check(DisplayResponse.sampledAt(false, sent, sent + 500) == sent + 250, "estimate network transit");
        check(!DisplayResponse.expired(sent, sent + 9999), "within window");
        check(DisplayResponse.expired(sent, sent + 10000), "at cutoff");
        check(DisplayResponse.expired(sent, sent + 3600000), "wake after sleep");

        // A 3-second gap never trips a 4-second read timeout. Stop this request
        // anyway so the worker can poll again and draw the new service.
        SlowReply slow = new SlowReply("old service", 3000);
        expectAbort(slow, () -> !DisplayResponse.expired(sent, sent + slow.elapsed));
        check(slow.elapsed == 12000, "no extra reads after deadline");

        SlowReply lateEnd = new SlowReply("{}", 3500);
        expectAbort(lateEnd, () -> !DisplayResponse.expired(sent, sent + lateEnd.elapsed));
        check(lateEnd.elapsed == 10500, "expired while waiting for end of body");

        SlowReply superseded = new SlowReply("old session", 20);
        expectAbort(superseded, () -> superseded.elapsed < 20);
        check(superseded.elapsed == 20, "stop reading a replaced session");

        String json = "{\"title\":\"New song 🎵\"}";
        SlowReply fresh = new SlowReply(json, 10);
        check(json.equals(DisplayResponse.read(fresh,
            () -> !DisplayResponse.expired(sent, sent + fresh.elapsed))), "fresh fragmented UTF-8");

        check(DisplayResponse.read(new ByteArrayInputStream(new byte[128000]), () -> true).length() == 128000,
            "response at byte limit");
        try {
            DisplayResponse.read(new ByteArrayInputStream(new byte[128001]), () -> true);
            throw new AssertionError("response over byte limit");
        } catch (IOException expected) {
            check(!(expected instanceof InterruptedIOException), "size error distinct from cancellation");
        }
    }

    private static void expectAbort(SlowReply reply, BooleanSupplier current) throws IOException {
        try {
            DisplayResponse.read(reply, current);
            throw new AssertionError("accepted an obsolete reply");
        } catch (InterruptedIOException expected) {
            // Expected cancellation.
        }
    }

    private static final class SlowReply extends ByteArrayInputStream {
        private final int delay;
        long elapsed;

        SlowReply(String value, int delay) {
            super(value.getBytes(StandardCharsets.UTF_8));
            this.delay = delay;
        }

        @Override
        public int read(byte[] buffer, int offset, int count) {
            elapsed += delay;
            return super.read(buffer, offset, Math.min(count, 1));
        }
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
}
