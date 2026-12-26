package com.paperboypaddy.servicetimer.tv;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketAddress;

/**
 * Accepts phones without waiting for any of them. The web server asks for a
 * connection's input on its only accepting thread. On older TVs a TLS socket
 * answers that after the handshake, so one silent device would hold up all
 * others. Here the connection's own thread waits, at its first read.
 */
final class HostSockets extends ServerSocket {
    private final ServerSocket server;

    HostSockets(ServerSocket server) throws IOException { this.server = server; }

    @Override public Socket accept() throws IOException { return new Client(server.accept()); }
    @Override public void bind(SocketAddress address) throws IOException { server.bind(address); }
    @Override public void bind(SocketAddress address, int backlog) throws IOException { server.bind(address, backlog); }
    @Override public void setReuseAddress(boolean on) throws java.net.SocketException { server.setReuseAddress(on); }
    @Override public int getLocalPort() { return server.getLocalPort(); }
    @Override public boolean isBound() { return server.isBound(); }
    @Override public boolean isClosed() { return server.isClosed(); }
    @Override public void close() throws IOException { server.close(); }

    private static final class Client extends Socket {
        private final Socket socket;

        Client(Socket socket) { this.socket = socket; }

        @Override public InputStream getInputStream() {
            return new InputStream() {
                @Override public int read() throws IOException { return socket.getInputStream().read(); }
                @Override public int read(byte[] bytes, int from, int length) throws IOException {
                    return socket.getInputStream().read(bytes, from, length);
                }
                @Override public int available() throws IOException { return socket.getInputStream().available(); }
                @Override public void close() throws IOException { socket.close(); }
            };
        }
        @Override public OutputStream getOutputStream() throws IOException { return socket.getOutputStream(); }
        @Override public InetAddress getInetAddress() { return socket.getInetAddress(); }
        @Override public void setSoTimeout(int timeout) throws java.net.SocketException { socket.setSoTimeout(timeout); }
        @Override public boolean isClosed() { return socket.isClosed(); }
        @Override public void close() throws IOException { socket.close(); }
    }
}
