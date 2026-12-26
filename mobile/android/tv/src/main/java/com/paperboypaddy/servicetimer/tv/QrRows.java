package com.paperboypaddy.servicetimer.tv;

import java.util.function.IntFunction;

/** Reuse the image's existing tag when a following TV receives the same code again. */
final class QrRows {
    static String join(String previous, int count, IntFunction<String> rowAt) {
        if (count < 21 || count > 177)
            return "";
        int length = count * (count + 1) - 1;
        if (previous != null && previous.length() == length && matches(previous, count, rowAt))
            return previous;
        StringBuilder text = new StringBuilder(length);
        for (int i = 0; i < count; i++) {
            String row = rowAt.apply(i);
            if (row.length() != count)
                return "";
            if (i > 0)
                text.append('\n');
            text.append(row);
        }
        return text.toString();
    }

    private static boolean matches(String previous, int count, IntFunction<String> rowAt) {
        for (int i = 0; i < count; i++) {
            String row = rowAt.apply(i);
            if (row.length() != count || !previous.startsWith(row, i * (count + 1)))
                return false;
        }
        return true;
    }
}
