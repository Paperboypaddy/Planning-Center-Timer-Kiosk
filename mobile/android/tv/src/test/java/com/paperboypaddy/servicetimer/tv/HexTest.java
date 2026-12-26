package com.paperboypaddy.servicetimer.tv;

import java.util.Locale;

/** Check the Android TV encoder against the previous formatter for every byte. */
public final class HexTest {
    public static void main(String[] args) {
        for (int size : new int[] {0, 32, 256}) {
            byte[] bytes = new byte[size];
            StringBuilder expected = new StringBuilder();
            for (int i = 0; i < size; ++i) {
                bytes[i] = (byte) i;
                expected.append(String.format(Locale.ROOT, "%02x", i));
            }
            if (!expected.toString().equals(Hex.encode(bytes)))
                throw new AssertionError("Unexpected hex output for " + size + " bytes");
        }
        System.out.println("Android TV hex checks passed");
    }
}
