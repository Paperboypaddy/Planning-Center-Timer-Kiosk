package com.paperboypaddy.servicetimer.tv;

import java.util.ArrayDeque;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

public final class HostRequestTest {
    public static void main(String[] args) throws Exception {
        var blocked = new ArrayDeque<Runnable>();
        var calls = new AtomicInteger();
        try {
            HostRequest.run(blocked::add, 1, calls::incrementAndGet);
            throw new AssertionError("Expected a queue timeout");
        } catch (TimeoutException expected) {
            blocked.remove().run();
            if (calls.get() != 0) throw new AssertionError("Timed-out command ran later");
        }
        try {
            Thread.currentThread().interrupt();
            HostRequest.run(blocked::add, 5000, calls::incrementAndGet);
            throw new AssertionError("Expected an interrupted wait");
        } catch (InterruptedException expected) {
            blocked.remove().run();
            if (calls.get() != 0) throw new AssertionError("Abandoned command ran later");
        }

        var worker = Executors.newSingleThreadExecutor();
        try {
            if (HostRequest.run(worker, 5000, calls::incrementAndGet) != 1)
                throw new AssertionError("Next command should run exactly once");
            try {
                HostRequest.run(worker, 5000, () -> { throw new IllegalStateException(); });
                throw new AssertionError("Host error was hidden");
            } catch (ExecutionException expected) {
                if (!(expected.getCause() instanceof IllegalStateException)) throw expected;
            }
        } finally {
            worker.shutdownNow();
        }
    }
}
