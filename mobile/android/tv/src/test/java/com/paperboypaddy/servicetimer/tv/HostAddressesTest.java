package com.paperboypaddy.servicetimer.tv;

import java.net.InetAddress;
import java.net.SocketException;
import java.util.List;

/** Run as a Java 17 program. All addresses are synthetic. */
public final class HostAddressesTest {
    public static void main(String[] args) throws Exception {
        var linkLocal = InetAddress.getByAddress(new byte[]{(byte)169, (byte)254, 1, 1});
        var loopback = InetAddress.getByAddress(new byte[]{127, 0, 0, 1});
        var ipv6 = InetAddress.getByAddress(new byte[16]);
        var wifi = InetAddress.getByAddress(new byte[]{(byte)192, 0, 2, 1});
        var ethernet = InetAddress.getByAddress(new byte[]{(byte)192, 0, 2, 2});

        var interrupted = HostAddresses.current(8443, found -> {
            found.add(wifi);
            throw new SocketException("Adapter disappeared");
        });
        if (!interrupted.isEmpty()) throw new AssertionError("Partial scan leaked an old address");
        var offline = HostAddresses.current(8443, found -> found.addAll(List.of(linkLocal, loopback, ipv6)));
        if (!offline.isEmpty()) throw new AssertionError("Unusable address advertised");
        var recovered = HostAddresses.current(9443, found -> found.addAll(List.of(loopback, ethernet)));
        if (!recovered.equals(List.of("https://192.0.2.2:9443"))) throw new AssertionError("Did not recover");
    }
}
