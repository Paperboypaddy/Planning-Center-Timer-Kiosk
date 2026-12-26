package com.paperboypaddy.servicetimer.tv;

import java.util.ArrayList;
import java.util.Arrays;

final class HostProtocols {
    private HostProtocols() {}

    static String[] select(String[] supported) {
        // SSLServerSocket rejects the entire list if any version is unsupported.
        // Android 8 and 9 ship without TLS 1.3.
        ArrayList<String> protocols = new ArrayList<>(Arrays.asList("TLSv1.2", "TLSv1.3"));
        protocols.retainAll(Arrays.asList(supported));
        if (protocols.isEmpty())
            throw new IllegalStateException("The TV host requires TLS 1.2 or 1.3.");
        return protocols.toArray(new String[0]);
    }
}
