package com.paperboypaddy.servicetimer.tv;

import java.util.ArrayList;
import java.util.List;

public final class HostAdvertisementTest {
    public static void main(String[] args) {
        var advertisement = new HostAdvertisement<Object>();
        Object first = new Object(), second = new Object();
        var closed = new ArrayList<Object>();

        advertisement.ensure(() -> null); // No discovery service on this TV.
        advertisement.ensure(() -> { throw new IllegalStateException("Network unavailable"); });
        advertisement.ensure(() -> first);
        advertisement.ensure(() -> { throw new AssertionError("Duplicate registration"); });
        advertisement.ended(first); // Delayed failure callback.
        advertisement.ensure(() -> second);
        advertisement.ended(first);
        advertisement.stop(closed::add);
        advertisement.stop(closed::add);
        if (!closed.equals(List.of(second))) throw new AssertionError("Lost new registration");

        advertisement.ensure(() -> first);
        advertisement.stop(listener -> { throw new IllegalArgumentException("Already unregistered"); });
        advertisement.ensure(() -> second);
        advertisement.stop(closed::add);
        if (!closed.equals(List.of(second, second))) throw new AssertionError("Restart did not advertise");
    }
}
