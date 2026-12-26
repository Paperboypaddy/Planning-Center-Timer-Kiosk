package com.paperboypaddy.servicetimer.tv;

/** Lowercase hex for the host and following TV. HexFormat needs newer Android versions. */
final class Hex {
    private static final String DIGITS = "0123456789abcdef";

    static String encode(byte[] bytes) {
        char[] result = new char[bytes.length * 2];
        int index = 0;
        for (byte b : bytes) {
            result[index++] = DIGITS.charAt((b & 255) >>> 4);
            result[index++] = DIGITS.charAt(b & 15);
        }
        return new String(result);
    }
}
