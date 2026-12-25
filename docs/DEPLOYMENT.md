# Deployment & security checklist

Pre-flight guide before putting a kiosk on a church wall. Run both checklists
on the *exact* hardware (SBC + TV) you will support. Treat early installs as a
controlled pilot until that hardware is validated.

The commands are for a dedicated Linux kiosk.

Related: [SETUP.md](SETUP.md) · [PLATFORMS.md](PLATFORMS.md) · [TV.md](TV.md)

---

## Security checklist

### Authentication

- [ ] A phone that is not signed in **cannot** see or change the timer:
      `curl -k https://<kiosk>:8443/api/timer` answers 401.
- [ ] The kiosk's own window needs no login on purpose. Anyone with a keyboard or
      mouse at the kiosk can open **Settings**. Keep them away from the public.
- [ ] Admin account created on first run with a **strong** password (8+ chars;
      change later under **Settings › Accounts**).
- [ ] Login rate limit works (5 failures / 60 s per IP → HTTP 429). Counters
      are in memory and **reset when the kiosk restarts** — expected.
- [ ] Sessions are in-memory — **every restart logs everyone out**.
- [ ] Password is not reused from another system.

### Secrets & data at rest

- [ ] `/var/lib/kiosk` is mode `0700` and its files are `0600`, owned by `kiosk`:
      `sudo ls -lR /var/lib/kiosk`.
- [ ] Planning Center is connected by signing in, not with an API key. Remove
      `KIOSK_PCO_API_KEY` and any key in `config.json` left from an older setup.
- [ ] Keep the credential file and temporary copies out of backups and images.
      Use a protected backup for configuration, which may contain a legacy key.

### Network exposure

- [ ] Only the kiosk's own ports are open: 8443, and one more on a kiosk that was
      moved from an older release. `sudo ss -tlnp` shows them.
- [ ] Apps check the kiosk's certificate against the QR code or the five symbols.
      A phone that shows different symbols than the screen must not be paired.
- [ ] Remote access uses a VPN, not port-forwarding.
- [ ] Consider allowing only trusted devices on the kiosk's network.

### Privileges

- [ ] The kiosk runs as the user `kiosk`, which has no password and no sudo.
      `/etc/polkit-1/rules.d/49-service-timer.rules` lists what else it may do:
      restart, Wi-Fi, and start the updater for a release version.
- [ ] Understand that **the updater runs as root**. It checks the SHA-256 of the
      package, but a compromised GitHub account, repository or workflow remains
      the residual trust boundary.
- [ ] On Ubuntu the installer adds Google Chrome from Google, only for sign-in on
      the kiosk. Without it, sign in with a phone.

### Platform ownership

- [ ] The computer is reserved for the kiosk. The installer turns the login screen
      off and takes the display.

### Network setup

- [ ] The installer did not say that NetworkManager leaves the Wi-Fi alone. If it
      did, set up the Wi-Fi in the system or use a cable.
- [ ] Turn the router off. After a minute the screen shows a code, and a phone can
      choose another network. Turn it on: the code goes away by itself.
- [ ] Passwords go to NetworkManager only (never stored/echoed by the kiosk);
      nmcli errors are scrubbed. Note: password is briefly visible in `ps`
      while `nmcli` runs. Connecting can drop the kiosk's network — operator
      should be on-site or follow the new network.

### Updates

- [ ] The update page shows progress while the kiosk restarts. Phones must sign in
      again when it finishes.
- [ ] A failed update says so and leaves the installed version running.

---

## Hardware acceptance checklist (pilot)

Run on the exact Raspberry Pi / SBC / Mini PC and TV after a fresh install:

- [ ] **Fresh install** — `install.sh` completes, `service-timer-kiosk` is active
      and the TV shows the setup code
- [ ] **Phone setup** — scan a fresh QR, create an administrator, sign in
      through the system browser and verify the intended organization.
- [ ] **Persistence** — reboot, sign back in to the kiosk and import another plan.
- [ ] **Service selection** — preview and load the service. Verify full-length,
      end-on-time and automatic timing, hold and stage cues.
- [ ] **TV power (CEC)** — on / off / status work from **Settings › This computer**
- [ ] **Auto-on** — with Planning Center connected, TV powers on before the next
      service/rehearsal
- [ ] **Reboot schedule** — cron a few minutes ahead; device reboots on time
- [ ] **Wi-Fi** (Pi + NetworkManager) — section appears; scan + WPA2 connect
      works
- [ ] **Crash recovery** — `sudo pkill -9 service-timer`; the TV returns to the
      active service
- [ ] **Power cut** — pull the plug during a running timer; it continues after
      the start
- [ ] **TV off at start** — start the computer with the TV off, then turn it on
- [ ] **Software update** — on staging, publish a release and install it from the
      settings; with **Offer beta versions** on, a beta installs

Log results per commissioned device so future pilots start from a known-good
baseline.

---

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

---

## Support boundaries for a pilot

- CEC behavior varies by TV / HDMI adapter; test on the actual display.
- Treat first deployments as **supported pilots** with clear on-call
  boundaries.
- Collect logs before expanding sites:
  `journalctl -u service-timer-kiosk`
