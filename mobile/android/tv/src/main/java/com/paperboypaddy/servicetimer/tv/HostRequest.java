package com.paperboypaddy.servicetimer.tv;

import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** A slow import can occupy the TV's only JavaScript worker. Don't play a
 * queued command much later, after the remote has already seen a failure. */
final class HostRequest {
    private HostRequest() {}

    static <T> T run(Executor worker, long queueMillis, Callable<T> action)
            throws InterruptedException, ExecutionException, TimeoutException {
        CompletableFuture<Void> started = new CompletableFuture<>();
        FutureTask<T> task = new FutureTask<>(action);
        long submitted = System.nanoTime();
        worker.execute(() -> {
            // The caller and worker race to claim this request. If cancellation
            // wins, draining the queue later must have no side effects.
            if (started.complete(null))
                task.run();
        });
        try {
            started.get(queueMillis, TimeUnit.MILLISECONDS);
        } catch (InterruptedException error) {
            started.cancel(false);
            throw error;
        } catch (TimeoutException error) {
            if (started.cancel(false))
                throw error;
        }
        // Once inside QuickJS, never interrupt a command or an atomic save.
        long left = TimeUnit.SECONDS.toNanos(45) - (System.nanoTime() - submitted);
        return task.get(left, TimeUnit.NANOSECONDS);
    }
}
