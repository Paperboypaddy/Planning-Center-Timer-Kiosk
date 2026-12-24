# Planning Center Countdown Kiosk

[![CI](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml/badge.svg)](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)

## Production builds

Run `mobile/tool/build-release.sh` from the repository root to build the Android
phone, TV and Wear OS bundles plus iPhone, watch, widget and Apple TV artifacts
on macOS. Other hosts build Android only. Pass `android` or `apple` to select a
platform. See [mobile prerequisites](mobile/README.md) and [TV setup](docs/TV-HOST-MODE.md).
This command compiles Release artifacts without publishing or installing them.
Sign store artifacts with the distribution credentials for the existing app IDs.
Use the existing Play testing and TestFlight tracks for device installation.

## Local timer and mobile controller (preview)

The kiosk can run its own clock and TV display. Planning Center supplies the
service order, durations and scheduled starts. Once a plan is loaded, the
timer works without internet. Keep the kiosk powered and the controller on
the same LAN. The kiosk clock should be set correctly.

1. Run this version of the server with the existing kiosk browser and HTTPS
   panel. An older installed kiosk needs updating or rebuilding first.
   For local development run `npm ci`, `npm start` and, in another terminal,
   `npm run kiosk`. Open http://127.0.0.1:3001 on that computer.
2. Join the kiosk network with Service Timer on Android or iPhone. Tap
   **Scan kiosk QR** and create the first administrator. Sign in to Planning
   Center on your phone. Existing API-key installations still work.
3. Pair additional phones by matching the five emojis and signing in. See
   [phone setup](docs/SETUP.md), [mobile builds](mobile/README.md) and
   [standalone Apple TV and Android TV](docs/TV-HOST-MODE.md).
4. Tap **Choose service** or the current service name, select a saved service
   or import an upcoming plan,
   and confirm the load. The first item starts paused. **Settings** includes
   display preferences, Show on TV, the idle screen and sign-out.
   The backup browser controller is at `/timer.html` and the TV view at
   `/timer.html?tv`.
5. Choose **Follow scheduled time** to run automatically. The first during-service
   item starts at the selected time. Pre-service items count back from that
   time. Each timed item begins when the previous one ends. The timer skips
   excluded and untimed items and shows overtime after the last timed item.
   Joining late goes straight to the current item. Pause, adjust, reset or
   jump to take manual control. Choose the same time to rejoin the schedule.
   Press **Start** instead for manual advancement from the beginning.
   Adjust the warning threshold or hide the next title in display settings.

The current plan and deadline are saved beside the config in a
`.timer.json` file. Restarting restores the timer. Showing the idle screen clears it.
Reload a plan to pick up edits.

### Native mobile controller and LAN discovery

Flutter renders the controls and countdown on Android and iOS. The kiosk owns
the clock and order. Phones poll the JSON API, use server time plus elapsed
device time and send commands with a revision. Losing a phone leaves playback
running. The app keeps a kiosk session in private storage. Planning Center
credentials stay on the host.

The Linux installer publishes `_servicetimer._tcp` on the panel port (default 443) via Avahi.
To enable this on an existing Pi, copy `kiosk/service-timer.service` to
`/etc/avahi/services/` and enable avahi-daemon. This is a DNS-SD record,
not a systemd unit. Discovery requires multicast DNS between devices and
a reachable HTTPS port. Guest Wi-Fi isolation or separate VLANs may require
network changes. The last verified address is retried alongside discovery.
An address can also be entered manually.

Pairing uses the kiosk's public HTTPS certificate. Discovery checks the
certificate without sending an HTTP request. The first administrator uses the one-time setup QR. Later pairing uses a fresh random
nonce. Phone and display independently derive the same five symbols from
the certificate and nonce. Matching helps identify the screen. It grants
no access to timer controls. Each certificate has a separate local pairing
and kiosk login session. Use unique certificates, keys and hostnames.
After replacing a certificate, verify the emojis again. No APK rebuild
is required. Renew expired certificates and check device clocks if a
kiosk is missing. Kiosks without an accessible certificate file at
`/etc/caddy/kiosk-cert.pem` can set `KIOSK_CERT` to its public certificate
path. For existing Debian kiosks install `fonts-noto-color-emoji` and
restart Chromium for color emoji support.

A LAN client can request a temporary prompt before signing in. Use a
trusted network. Only one prompt is active at a time. Requests are limited
to five per two minutes. Cancellation, confirmation or expiry clears the
prompt. The display endpoint is available only to the local kiosk.

The Flutter app is in [`mobile/`](mobile/). Build and test with the pinned
Flutter toolchain described in [mobile/README.md](mobile/README.md).

The original Android Java controller remains in `android/` as a migration
reference. Its legacy Windows build uses JDK 17, Android platform 34 and
build tools 34.0.0:

```powershell
./android/build.ps1
```

Legacy output is `android/build/ServiceTimer.apk`. Keep its debug signing key for
upgrades. The APK contains no kiosk-specific certificates or credentials.

**Platforms:** Linux (Debian/Ubuntu, Raspberry Pi, Orange Pi, x86 Mini PCs),
[NixOS](docs/PLATFORMS.md#nixos-declarative-cagewayland), Windows, and macOS.
See [docs/PLATFORMS.md](docs/PLATFORMS.md) for setup and feature differences.

---

## Install on a device

| Platform | Command / build |
| --- | --- |
| **Linux** | `sudo ./kiosk/install.sh` |
| **NixOS** | Flake module — see [PLATFORMS.md](docs/PLATFORMS.md#nixos-declarative-cagewayland) |
| **Windows** | `installer\windows\build-windows.ps1` → portable exe + installer |
| **macOS** | `./kiosk/install-macos.sh` |

Full walkthrough: **[docs/SETUP.md](docs/SETUP.md)** · platform matrix:
**[docs/PLATFORMS.md](docs/PLATFORMS.md)** · pilot checklist:
**[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**. See [local acceptance](docs/LOCAL-ACCEPTANCE.md) for reproducible checks and remaining device work.

For a computer-free setup, launch Service Timer on Apple TV or Android TV and scan its QR. Press OK once to reveal Settings and again to open it. Select **Connect external kiosk** to use an existing server instead.

---

## Features

### TV power, auto-on, reboot

On Linux with HDMI-CEC (`cec-utils`):

- Manual TV on / off / status from the panel
- **Auto-on** before the next service or rehearsal (requires a Planning Center connection)
- **Reboot schedule** via simple presets or a 5-field cron expression

### Wi-Fi (Raspberry Pi)

Scan and connect from the panel when NetworkManager (`nmcli`) is available.
Passwords go straight to NetworkManager and are never stored by the kiosk.

### Import from Planning Center

Connect a read-only personal access token (or `app_id:secret`) and pull
upcoming plans into the service list — no manual plan IDs.

<details>
<summary><strong>Configuration & environment</strong></summary>

Config lives in one JSON file (`KIOSK_CONFIG`, default `./config.json`; under
systemd: `/var/lib/kiosk/config.json`):

```json
{
  "activeServiceId": null,
  "tv": { "autoOn": false, "leadMinutes": 30 },
  "reboot": { "cron": null },
  "services": [
    { "id": "…", "name": "Sunday 9am", "serviceId": "90197325", "displayType": "", "serviceTypeId": "…" }
  ],
  "pco": { "apiKey": null }
}
```

| Env var | Default | Purpose |
| --- | --- | --- |
| `KIOSK_PORT` | `3001` | Control-server port (localhost) |
| `KIOSK_PANEL_PORT` | `443` | HTTPS panel port (Caddy / installers) |
| `KIOSK_CONFIG` | `./config.json` | Config file path |
| `KIOSK_CDP_HOST` | `127.0.0.1` | Chromium CDP host |
| `KIOSK_CDP_PORT` | `9222` | Chromium remote-debugging port |
| `KIOSK_PCO_API_KEY` | — | PCO token; overrides config-file key |

</details>

<details>
<summary><strong>REST API</strong></summary>

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/state` | Full state |
| `GET` | `/api/health` | Liveness + kiosk connection |
| `PUT` | `/api/settings` | TV, reboot and update preferences |
| `GET` / `POST` | `/api/tv/status` · `/on` · `/off` | HDMI-CEC TV power |
| `POST` / `PUT` / `DELETE` | `/api/services` · `/:id` | Manage services |
| `GET` / `POST` | `/api/timer` | Current timer and revision-checked commands |
| `POST` | `/api/deselect` | Return to idle |
| `GET` / `PUT` / `POST` | `/api/pco/*` | Status, key, plans, import |
| `GET` / `POST` | `/api/wifi/*` | Status, scan, connect (SBCs) |
| `GET` | `/api/update/progress` | Update progress (public across restarts) |


</details>

---

## Resilience

- **Browser crash** — systemd (or the tray/supervisor) restarts Chromium with
  the same profile; the server reconnects over CDP and re-navigates.
- **Server restart** — state reloads from `config.json`; the kiosk re-syncs on
  the next CDP connect.
- **Reconnect loop** — if Chromium is down, the server retries every ~5s.

---

## Continuous integration & updates

CI (`.github/workflows/ci.yml`) runs tests, Nix flake checks, a Windows build,
and a source tarball on every push/PR.

Releases are **manual** from the GitHub Releases page:

| Kind | Tag example | Notes |
| --- | --- | --- |
| Stable | `2026.8.4` | Shown to all panels |
| Beta | `2026.8.5-beta` | Opt-in via **Include prereleases** |

> [!IMPORTANT]
> Bump `package.json` and `app/package.json` to match the tag before
> publishing. The updater refuses mismatches as a downgrade guard.

Publishing a release attaches the Windows artifacts, source tarball, and
`checksums.txt`. Linux panels can apply updates in-place; Windows/macOS link
to the release for a manual reinstall. NixOS: bump the flake input and
`nixos-rebuild switch`.

---

## Security

- CDP and the control server bind to **127.0.0.1** only.
- The panel is HTTPS (Caddy or in-server TLS) with **cookie sessions** and a
  first-run admin setup. Loopback (kiosk window) skips auth; LAN clients must
  log in.
- The control user is unprivileged; sudo is limited to reboot (+ update on
  Linux).
- Keep the panel on a trusted LAN. Prefer
  `KIOSK_PCO_API_KEY` over storing the key in config when possible.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the full pre-flight checklist.

---

## Docs

| Doc | Contents |
| --- | --- |
| [SETUP.md](docs/SETUP.md) | Install, PCO login, mDNS, troubleshooting |
| [PLATFORMS.md](docs/PLATFORMS.md) | Feature matrix + per-platform packaging |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Security & hardware acceptance checklists |
| [AGENTS.md](AGENTS.md) | Architecture notes for contributors / agents |

## License

[AGPL-3.0](LICENSE)
