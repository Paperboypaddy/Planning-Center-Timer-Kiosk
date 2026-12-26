package com.paperboypaddy.servicetimer.tv;

import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;

public final class HostSocketsTest {
    /** Like TLS on Android 9, a connection has no input before its first byte. */
    private static final class Handshake extends ServerSocket {
        Handshake() throws IOException {}
        @Override public Socket accept() throws IOException {
            Socket socket = new Socket() {
                @Override public InputStream getInputStream() throws IOException {
                    InputStream input = super.getInputStream();
                    if (input.read() != 1) throw new IOException("No handshake");
                    return input;
                }
            };
            implAccept(socket);
            return socket;
        }
    }

    public static void main(String[] args) throws Exception {
        try (HostSockets host = new HostSockets(new Handshake())) {
            host.setReuseAddress(true);
            host.bind(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0));
            if (host.getLocalPort() <= 0 || !host.isBound()) throw new AssertionError("The port is unknown");
            try (Socket silent = new Socket(InetAddress.getLoopbackAddress(), host.getLocalPort());
                 Socket phone = new Socket(InetAddress.getLoopbackAddress(), host.getLocalPort())) {
                Socket first = host.accept();
                first.setSoTimeout(200);
                InputStream waiting = first.getInputStream(); // Must not wait for the silent device.
                Socket second = host.accept();
                InputStream input = second.getInputStream();
                phone.getOutputStream().write(new byte[] { 1, 42 });
                if (input.read() != 42) throw new AssertionError("The phone was not served");
                try {
                    waiting.read();
                    throw new AssertionError("A silent device needs a time limit");
                } catch (java.net.SocketTimeoutException expected) { }
                if (!first.getInetAddress().isLoopbackAddress()) throw new AssertionError("The address is unknown");
                waiting.close();
                if (!first.isClosed()) throw new AssertionError("The silent device stayed connected");
                second.close();
            }
            host.close();
            if (!host.isClosed()) throw new AssertionError("The port stayed open");
        }
    }
}
