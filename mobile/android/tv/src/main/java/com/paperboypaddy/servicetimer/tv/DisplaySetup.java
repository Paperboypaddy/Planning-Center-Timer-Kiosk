package com.paperboypaddy.servicetimer.tv;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/** Validate the fields before spending a one-time code or opening a connection. */
final class DisplaySetup {
    private DisplaySetup() {}

    enum Field { ADDRESS, FINGERPRINT, CODE }

    static final class Invalid extends IllegalArgumentException {
        private static final long serialVersionUID = 1L;
        final Field field;
        Invalid(Field field) { this.field = field; }
    }

    static String address(String value) {
        try {
            URI uri = new URI(value.trim());
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
                && uri.getUserInfo() == null && uri.getQuery() == null && uri.getFragment() == null
                && (uri.getPath().isEmpty() || uri.getPath().equals("/"))
                && !uri.getRawAuthority().endsWith(":") && uri.getPort() != 0 && uri.getPort() <= 65535)
                return new URI("https", null, uri.getHost(), uri.getPort(), null, null, null).toString();
        } catch (URISyntaxException ignored) {
            // Show the same guidance for malformed and incomplete addresses.
        }
        throw new Invalid(Field.ADDRESS);
    }

    static String fingerprint(String value) {
        String pin = value.replaceAll("[\\s:|-]", "").toLowerCase(Locale.ROOT);
        if (!pin.matches("[a-f0-9]{64}"))
            throw new Invalid(Field.FINGERPRINT);
        return pin;
    }

    static String code(String value) {
        String code = value.replaceAll("[\\s-]", "").toLowerCase(Locale.ROOT);
        if (!code.matches("[a-f0-9]{20}"))
            throw new Invalid(Field.CODE);
        return code;
    }
}
