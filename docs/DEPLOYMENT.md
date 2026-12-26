# Check a kiosk before the first service

Use the intended hardware and a test plan in a maintenance window. Arrange
a backup clock and a way to reach the technician. Keep the service-day
[operator guide](OPERATIONS.md) and [troubleshooting guide](TROUBLESHOOTING.md)
available offline. Stop the rehearsal if a screen disagrees with the kiosk or
the operator can't regain control.

## Acceptance checklist

- [ ] **Identity** — Confirm which device hosts the clock. Label any
  [following TVs](TV.md#follow-another-kiosk) by location. Check the local
  date, time zone and clock on each device.
- [ ] **Access** — Keep the kiosk keyboard and pointer under staff control.
  The computer kiosk's own settings need no sign-in. Store a unique kiosk
  administrator password privately. Verify the [role](ACCOUNTS.md) of each
  operator and the default for new Planning Center users.
- [ ] **Pairing** — From the venue network pair a phone at the screen.
  Stop on any symbol mismatch. Check the church and service date before
  loading. Keep the kiosk on a trusted network and avoid internet port forwarding.
- [ ] **Readability** — Check the first and next item from the back of the
  room. Try a long title, an overtime countdown, a stage cue and an emergency
  hold. Check each TV physically. Release the hold, then resume deliberately.
- [ ] **Timing** — Try the [three timing choices](OPERATIONS.md#decide-who-advances-the-items)
  at a known start time. Confirm who advances the items. Have a second operator
  take over without loading the plan again.
- [ ] **Offline playback** — With a test service already loaded, use a test
  network without internet. Keep the local network up. Check playback on
  the kiosk and control it with a kiosk account. Restore internet before
  requesting a fresh plan.
- [ ] **Recovery** — Restart the app between rehearsals with a test timer
  running. Confirm the expected timer returns. Check the paired phone can
  sign back in and the TVs reconnect. Recheck the actual item and countdown.
- [ ] **Finish** — Clear the test timer, check the recorded run in service
  history, and clear any temporary restart or power schedule. Hand the next
  operator a list of what worked and what still needs attention.

## Dedicated Linux checks

Use these on a [dedicated installation](SETUP.md#dedicated-kiosk).
NixOS uses [different units and storage](PLATFORMS.md#check-the-installation).

```bash
service-timer --version
service-timer-status
systemctl show service-timer-kiosk -p User -p UMask -p Restart -p AmbientCapabilities
id kiosk
sudo find /var/lib/kiosk -maxdepth 2 -printf '%m %u:%g %p\n'
```

- [ ] Expect a running service as `kiosk`, a private umask (`0077`) and
  `Restart=always`. Check the service starts at boot. Review any existing
  `kiosk` account on upgrades. It should have no general sudo access.
- [ ] Check that the state directory is private (700) and that configuration,
  credentials and private keys are readable only by the kiosk user (600).
  Never copy an initialized kiosk into a [disk image](SETUP.md#prepare-a-disk-image).
  Keep backups private. Retire legacy API keys after verifying the new connection.
- [ ] Check the [actual port](SETUP.md#when-something-is-wrong) against
  `SERVICE_TIMER_PORTS` and the local firewall. If the app selected a fallback,
  repeat `service-timer-status` with that port. Verify access from a paired
  phone separately. The temporary callback on port 3001 stays on the device
  running the browser.
- [ ] If the kiosk uses phone-assisted Wi-Fi, test [setup and recovery](SETUP.md#give-the-kiosk-a-network)
  on an isolated test network. Disconnect only the test device. Check that
  a failed join can be retried and the timer stays visible. Keep Ethernet
  available as a fallback.

### Optional hardware and scheduling

Use **Settings › This computer**. Test each feature that you plan to use.

| Feature | How to verify it |
| --- | --- |
| HDMI-CEC | With the TV's own remote nearby, try **TV over HDMI › Turn Off** and **Turn On**. The controls indicate that the app found `cec-client`. Confirm the TV responds. Some TVs do not report power state. |
| Automatic wake | Save a plan with an upcoming service or rehearsal time. Enable **Turn the TV on before a service**, set **Minutes before** and leave the kiosk on with internet. Allow time for the plan lookup, which can be cached for five minutes. Watch for the TV to turn on. |
| Daily restart | In **Restart at**, enter a local time like `04:00` and apply. Choose a test time more than two minutes after boot and outside any service. After the restart, clear and apply the field or restore the previous schedule. |
| Display detected late | Start with the TV off. Turn it on and check that the picture appears. If the session started without a display, switching to the local screen restarts the app. |

### Updates

The dedicated installer gives the kiosk permission to request an update.
The updater runs as root. Use only a trusted release source. Verify the
software and backups on a spare kiosk before changing a working one.

- [ ] On a test kiosk with a newer approved release available, use **Check for
  Updates**. Confirm the intended version before using **Install…**. Leave
  **Offer beta versions** off unless testing a beta.
- [ ] Expect a short interruption when the app restarts. Sign in again,
  check the installed version, and repeat the local and phone checks.
- [ ] On failure, read the [update journal](SETUP.md#when-something-is-wrong).
  Verify which version is running before planning recovery. There is no
  guarantee of automatic rollback.

## Still to prove on real devices

Automated tests use synthetic data, virtual radios, simulators and emulators. No
result on real equipment is recorded yet for these:

- [ ] **Phones** — an iPhone and an Android phone, each with a computer kiosk, an
      Apple TV and an Android TV: scan, sign in, right church, import, offline
      timer, disconnect, a second phone, restart.
- [ ] **Raspberry Pi** — two fresh installations have different certificates. Network
      setup over Bluetooth and over the hotspot, a wrong password, a restart while
      joining, HDMI-CEC and the restart schedule.
- [ ] **NixOS** — starts into the kiosk screen by itself, on x86 and on ARM.
- [ ] **Windows and macOS** — on a clean computer: install, first sign-in, restart,
      upgrade without pairing again, uninstall.
- [ ] **TVs** — remote buttons, sleep and wake, found again on the network, and
      following another kiosk.
- [ ] **Watches and lock screens** — commands, fresh times and reminders.
- [ ] **Full rehearsal** — two operators, a late start, a cue, a hold, a broken
      network, manual timing and following the schedule.
