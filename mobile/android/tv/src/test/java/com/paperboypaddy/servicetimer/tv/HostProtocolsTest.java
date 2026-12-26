package com.paperboypaddy.servicetimer.tv;

import java.util.Arrays;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;

public final class HostProtocolsTest {
    public static void main(String[] args) throws Exception {
        expect(new String[] {"TLSv1", "TLSv1.1", "TLSv1.2"}, "TLSv1.2");
        expect(new String[] {"TLSv1.3", "TLSv1.2", "TLSv1.1"}, "TLSv1.2", "TLSv1.3");
        expect(new String[] {"TLSv1.3"}, "TLSv1.3");
        try {
            HostProtocols.select(new String[] {"TLSv1", "TLSv1.1"});
            throw new AssertionError("Expected the host to reject a legacy-only provider");
        } catch (IllegalStateException expected) {
            // No fallback to an older protocol.
        }

        // Exercise the same API as NanoHTTPD without binding to a port.
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, null, null);
        try (SSLServerSocket socket = (SSLServerSocket) tls.getServerSocketFactory().createServerSocket()) {
            socket.setEnabledProtocols(HostProtocols.select(tls.getSupportedSSLParameters().getProtocols()));
        }
    }

    private static void expect(String[] supported, String... expected) {
        String[] actual = HostProtocols.select(supported);
        if (!Arrays.equals(expected, actual))
            throw new AssertionError(Arrays.toString(supported) + " selected " + Arrays.toString(actual));
    }
}
