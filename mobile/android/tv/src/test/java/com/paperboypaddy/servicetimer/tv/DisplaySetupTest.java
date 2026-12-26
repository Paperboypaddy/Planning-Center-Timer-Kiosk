package com.paperboypaddy.servicetimer.tv;

import java.util.List;
import java.util.Map;

public final class DisplaySetupTest {
    private static void equal(Object expected, Object actual) {
        if (!java.util.Objects.equals(expected, actual))
            throw new AssertionError("Expected " + expected + ", got " + actual);
    }

    private static void invalid(DisplaySetup.Field field, Runnable check) {
        try {
            check.run();
            throw new AssertionError("Invalid input accepted");
        } catch (DisplaySetup.Invalid expected) {
            equal(field, expected.field);
        }
    }

    public static void main(String[] args) {
        equal("https://studio.local:8443", DisplaySetup.address(" HTTPS://studio.local:8443/ "));
        equal("https://[2001:db8::1]:443", DisplaySetup.address("https://[2001:db8::1]:443"));
        equal("https://192.0.2.1", DisplaySetup.address("https://192.0.2.1/"));
        for (String input : List.of("http://studio", "https://", "https://studio:", "https://studio:0",
                "https://studio:65536", "https://studio/app", "https://bad name", "https://name@studio",
                "https://studio?a=b", "https://studio#part"))
            invalid(DisplaySetup.Field.ADDRESS, () -> DisplaySetup.address(input));
        equal("a1".repeat(32), DisplaySetup.fingerprint("A1:".repeat(31) + "\nA1"));
        invalid(DisplaySetup.Field.FINGERPRINT, () -> DisplaySetup.fingerprint("a".repeat(63)));
        invalid(DisplaySetup.Field.FINGERPRINT, () -> DisplaySetup.fingerprint("a".repeat(63) + "z"));
        equal("0123456789abcdefabcd", DisplaySetup.code(" 01234-56789-ABCde FABcD "));
        invalid(DisplaySetup.Field.CODE, () -> DisplaySetup.code("12345"));
        invalid(DisplaySetup.Field.CODE, () -> DisplaySetup.code("x".repeat(20)));

        ServerSearch<Integer> search = new ServerSearch<>();
        search.found("Main", 1);
        search.found("Studio", 2);
        search.found("Studio", 3);
        equal(1, search.next());
        equal(null, search.next());
        search.lost("Main");
        search.found("Main", 4);
        search.complete("Main", 1, "192.0.2.1", 443);
        equal(2, search.next());
        // A duplicate callback cannot release the next resolution.
        search.complete("Main", 1, "192.0.2.1", 443);
        equal(null, search.next());
        search.complete("Studio", 2, "192.0.2.2", 8443);
        equal(4, search.next());
        search.complete("Main", 4, "2001:db8::3", 443);
        equal(null, search.next());
        equal(List.of(Map.entry("Studio", "https://192.0.2.2:8443"),
                      Map.entry("Main", "https://[2001:db8::3]:443")), search.results());
        search.lost("Studio");
        search.found("Room", 5);
        equal(5, search.next());
        search.complete("Room", 5, null, 0);
        search.found("Room", 6);
        equal(6, search.next());
        search.complete("Room", 6, "192.0.2.4", 0);
        equal(List.of(Map.entry("Main", "https://[2001:db8::3]:443")), search.results());
    }
}
