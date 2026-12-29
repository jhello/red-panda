package com.redpanda.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Run on the host JDK, with no device, Android classes or external test framework. */
public final class BackupCopyTest {
    private static void check(boolean condition, String detail) {
        if (!condition) throw new AssertionError(detail);
    }

    private static void copy(Path stage, String legacy, BackupCopy.Destination target, boolean expected,
                             AtomicInteger closed) throws Exception {
        Thread caller = Thread.currentThread();
        AtomicReference<Thread> worker = new AtomicReference<>();
        AtomicReference<Boolean> result = new AtomicReference<>();
        AtomicInteger calls = new AtomicInteger();
        CountDownLatch signal = new CountDownLatch(1);
        BackupCopy.start(stage == null ? null : stage.toFile(), legacy, () -> {
            check(Thread.currentThread() != caller, "provider opened on caller thread");
            if (stage != null) check(Files.exists(stage), "staged file released before write");
            return target.open();
        }, ok -> {
            calls.incrementAndGet();
            worker.set(Thread.currentThread());
            if (closed != null) check(closed.get() == 1, "notified before close");
            if (stage != null) check(!Files.exists(stage), "staged file leaked");
            result.set(ok);
            signal.countDown();
        });
        check(signal.await(5, TimeUnit.SECONDS), "missing callback");
        worker.get().join(5000);
        check(!worker.get().isAlive() && calls.get() == 1, "callback count");
        check(result.get() == expected, "unexpected result");
    }

    private static Path stage(byte[] data) throws IOException {
        return Files.write(Files.createTempFile("backup-test-", ".rpd"), data);
    }

    public static void main(String[] args) throws Exception {
        byte[] data = new byte[256 * 1024 + 11];
        for (int i = 0; i < data.length; i++) data[i] = (byte) (i % 251);
        for (boolean legacy : new boolean[] { false, true }) {
            AtomicInteger closed = new AtomicInteger();
            ByteArrayOutputStream destination = new ByteArrayOutputStream() {
                @Override public void close() { closed.incrementAndGet(); }
            };
            copy(legacy ? null : stage(data), legacy ? Base64.getEncoder().encodeToString(data) : null,
                    () -> destination, true, closed);
            check(Arrays.equals(data, destination.toByteArray()), "backup bytes changed");
        }
        copy(stage(data), null, () -> null, false, null);
        copy(stage(data), null, () -> { throw new IOException("cannot open"); }, false, null);
        for (boolean onClose : new boolean[] { false, true }) {
            AtomicInteger closed = new AtomicInteger();
            copy(stage(data), null, () -> new OutputStream() {
                @Override public void write(int b) throws IOException {
                    if (!onClose) throw new IOException("no space left");
                }
                @Override public void close() throws IOException {
                    closed.incrementAndGet();
                    if (onClose) throw new IOException("cannot close");
                }
            }, false, closed);
        }
    }
}
