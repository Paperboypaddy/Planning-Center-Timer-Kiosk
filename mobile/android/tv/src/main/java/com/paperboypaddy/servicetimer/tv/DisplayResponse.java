package com.paperboypaddy.servicetimer.tv;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.nio.charset.StandardCharsets;
import java.util.function.BooleanSupplier;

/** Bound the lifetime of a snapshot even if data keeps trickling in between read timeouts. */
final class DisplayResponse {
    static final long LOST_AFTER = 10_000;

    private DisplayResponse() {}

    static long sampledAt(boolean local, long sent, long received) {
        // Local requests may queue behind a plan load. The host reads its clock
        // at the end of that wait. Only network requests have a return trip.
        return local ? received : sent + (received - sent) / 2;
    }

    static boolean expired(long sent, long now) {
        return now - sent >= LOST_AFTER;
    }

    static String read(InputStream input, BooleanSupplier current) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        while (current.getAsBoolean()) {
            int size = input.read(buffer);
            if (size == -1) {
                if (!current.getAsBoolean())
                    break;
                return out.toString(StandardCharsets.UTF_8.name());
            }
            if (out.size() + size > 128000)
                throw new IOException("Response too large");
            out.write(buffer, 0, size);
        }
        throw new InterruptedIOException("Display request expired");
    }
}
