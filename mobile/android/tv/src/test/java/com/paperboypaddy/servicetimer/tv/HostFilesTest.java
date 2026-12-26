package com.paperboypaddy.servicetimer.tv;

import java.nio.file.Files;
import java.nio.file.Path;

public final class HostFilesTest {
    public static void main(String[] args) throws Exception {
        Path root = Files.createTempDirectory("host-files");
        try {
            for (String name : new String[] {"host.config", "host.oauth", "host.timer.json"}) {
                Path base = root.resolve(name), backup = root.resolve(name + ".bak");
                Path staging = root.resolve(name + ".new");
                try {
                    if (HostFiles.exists(base.toFile())) throw new AssertionError("Fresh install");
                    Files.writeString(staging, "uncommitted");
                    if (HostFiles.exists(base.toFile())) throw new AssertionError("Interrupted first save");
                    Files.move(staging, base);
                    if (!HostFiles.exists(base.toFile())) throw new AssertionError("Saved " + name);
                    Files.move(base, backup);
                    if (!HostFiles.exists(base.toFile())) throw new AssertionError("Lost backup of " + name);
                    if (!Files.exists(backup)) throw new AssertionError("Only AtomicFile should restore");
                } finally {
                    Files.deleteIfExists(staging);
                    Files.deleteIfExists(base);
                    Files.deleteIfExists(backup);
                }
            }
        } finally {
            Files.delete(root);
        }
    }
}
