package com.paperboypaddy.servicetimer.tv;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Addresses a phone can use to reach this TV. A failed scan must not stall local playback. */
final class HostAddresses {
    private HostAddresses() {}

    interface Scan {
        void collect(List<InetAddress> addresses) throws SocketException;
    }

    static List<String> current(int port) {
        return current(port, addresses -> {
            var interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                if (network.isUp() && !network.isLoopback())
                    addresses.addAll(Collections.list(network.getInetAddresses()));
            }
        });
    }

    static List<String> current(int port, Scan scan) {
        var addresses = new ArrayList<InetAddress>();
        try {
            scan.collect(addresses);
        } catch (SocketException unavailable) {
            // An adapter can disappear mid-scan. Retry on the next display poll.
            return Collections.emptyList();
        }
        var urls = new ArrayList<String>();
        for (InetAddress address : addresses) {
            if (address instanceof Inet4Address && !address.isLoopbackAddress() && !address.isLinkLocalAddress())
                urls.add("https://" + address.getHostAddress() + ":" + port);
        }
        return urls;
    }
}
