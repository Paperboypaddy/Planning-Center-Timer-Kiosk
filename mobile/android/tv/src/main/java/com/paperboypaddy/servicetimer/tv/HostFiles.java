package com.paperboypaddy.servicetimer.tv;

import java.io.File;

final class HostFiles {
    private HostFiles() {}

    static boolean exists(File base) {
        // On Android 8–10, AtomicFile moves the last good file to .bak
        // before opening the replacement. A power cut can leave only that
        // backup. Leave restoration to AtomicFile.readFully(), even after
        // an OS upgrade. A newer .new file alone is never a committed save.
        return base.exists() || new File(base.getPath() + ".bak").exists();
    }
}
