package com.redpanda.app;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.function.Consumer;

/** Owns the staged file from picker confirmation through output close. */
final class BackupCopy {
    interface Destination {
        OutputStream open() throws IOException;
    }

    static void start(File staged, String legacy, Destination destination, Consumer<Boolean> complete) {
        new Thread(() -> {
            boolean success = true;
            try (InputStream input = staged != null
                        ? new FileInputStream(staged)
                        : Base64.getMimeDecoder().wrap(new ByteArrayInputStream(legacy.getBytes(StandardCharsets.US_ASCII)));
                    OutputStream output = destination.open()) {
                if (output == null) throw new IOException("openFailed");
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                }
            } catch (IOException | RuntimeException error) {
                success = false;
            } finally {
                if (staged != null) staged.delete();
            }
            // A provider can first report a write failure on close.
            complete.accept(success);
        }, "red-panda-backup").start();
    }

    private BackupCopy() {}
}
