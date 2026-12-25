# Service Timer for Planning Center

[![CI](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml/badge.svg)](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)

## Production builds

Run `mobile/tool/build-release.sh` from the repository root to build the Android
phone, TV and Wear OS bundles plus iPhone, watch, widget and Apple TV artifacts
on macOS. Other hosts build Android only. Linux, Windows and macOS desktop apps
are covered in [platforms](docs/PLATFORMS.md). Pass `android` or `apple` to select a
platform. See [mobile prerequisites](mobile/README.md) and [TV setup](docs/TV-HOST-MODE.md).
This command compiles Release artifacts without publishing or installing them.
Sign store artifacts with the distribution credentials for the existing app IDs.
Use the existing Play testing and TestFlight tracks for device installation.

## Local timer and mobile controller (preview)

The kiosk can run its own clock and TV display. Planning Center supplies the
service order, durations and scheduled starts. Once a plan is loaded, the
timer works without internet. Keep the kiosk powered and the controller on
the same LAN. The kiosk clock should be set correctly.

1. Start a kiosk. See [install](#install-on-a-device).
2. Join the kiosk network with Service Timer on Android or iPhone. Tap
   **Scan kiosk QR** and create the first administrator. Planning Center
   sign-in then opens by itself. On Linux, Windows and macOS you can also choose
   **Sign in on this computer** on the kiosk screen.
3. Pair additional phones by matching the five emojis and signing in. See
   [phone setup](docs/SETUP.md), [mobile builds](mobile/README.md) and
   [standalone Apple TV and Android TV](docs/TV-HOST-MODE.md).
4. Tap **Choose service** or the current service name, select a saved service
   or import an upcoming plan,
   and confirm the load. The first item starts paused. **Settings** includes
   display preferences, Show on TV, the idle screen and sign-out.
5. Choose **Follow scheduled time** to run automatically. The first during-service
   item starts at the selected time. Pre-service items count back from that
   time. Each timed item begins when the previous one ends. The timer skips
   excluded and untimed items and shows overtime after the last timed item.
   Joining late goes straight to the current item. Pause, adjust, reset or
   jump to take manual control. Choose the same time to rejoin the schedule.
   Press **Start** instead for manual advancement from the beginning.
   Adjust the warning threshold or hide the next title in display settings.

The kiosk saves the current plan and deadline. Restarting restores the timer. Showing the idle screen clears it.
Reload a plan to pick up edits.

### Native mobile controller and LAN discovery

Flutter renders the controls and countdown on Android and iOS. The kiosk owns
the clock and order. Phones poll the JSON API, use server time plus elapsed
device time and send commands with a revision. Losing a phone leaves playback
running. The app keeps a kiosk session in private storage. Planning Center
credentials stay on the host.

Every kiosk announces `_servicetimer._tcp` on the local network. Discovery
requires multicast DNS between devices and a reachable port, which is 8443 on
Linux. Guest Wi-Fi isolation or separate VLANs may require network changes. The
last verified address is retried alongside discovery. An address can also be
entered manually.

Pairing uses the kiosk's public HTTPS certificate. Discovery checks the
certificate without sending an HTTP request. The first administrator uses the one-time setup QR. Later pairing uses a fresh random
nonce. Phone and display independently derive the same five symbols from
the certificate and nonce. Matching helps identify the screen. It grants
no access to timer controls. Each certificate has a separate local pairing
and kiosk login session. Use unique certificates, keys and hostnames.
After replacing a certificate, verify the emojis again. No APK rebuild
is required.

A LAN client can request a temporary prompt before signing in. Use a
trusted network. Only one prompt is active at a time. Requests are limited
to five per two minutes. Cancellation, confirmation or expiry clears the
prompt. The display endpoint is available only to the local kiosk.

The Flutter app is in [`mobile/`](mobile/). Build and test with the pinned
Flutter toolchain described in [mobile/README.md](mobile/README.md).

In a Windows checkout, `./android/build.ps1` builds the Flutter phone release bundle.
The Java migration reference requires `./android/build.ps1 -LegacyDebug`,
JDK 17, Android platform 34 and build tools 34.0.0. Its debug APK is for
isolated migration tests only.

**Platforms:** Linux (Ubuntu 24.04, Debian 13 and Raspberry Pi OS based on it, or
newer), [NixOS](docs/PLATFORMS.md#nixos), Windows, and macOS.
See [docs/PLATFORMS.md](docs/PLATFORMS.md) for setup and feature differences.

---

## Install on a device

| Platform | Command / build |
| --- | --- |
| **Linux** | `install.sh` for a kiosk, or the `.deb` for a desktop. See [SETUP.md](docs/SETUP.md) |
| **NixOS** | Flake module — see [PLATFORMS.md](docs/PLATFORMS.md#nixos) |
| **Windows** | Kiosk and remote control apps — see [WINDOWS.md](docs/WINDOWS.md) |
| **macOS** | Kiosk and remote control apps — see [PLATFORMS.md](docs/PLATFORMS.md#macos) |

Full walkthrough: **[docs/SETUP.md](docs/SETUP.md)** · platform matrix:
**[docs/PLATFORMS.md](docs/PLATFORMS.md)** · pilot checklist:
**[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**. See [local acceptance](docs/LOCAL-ACCEPTANCE.md) for reproducible checks and remaining device work.

For a computer-free setup, launch Service Timer on Apple TV or Android TV and scan its QR. Press OK once to reveal Settings and again to open it. Select **Connect external kiosk** to use an existing server instead.

---

## Features

### TV power, auto-on, reboot

On Linux with HDMI-CEC (`cec-utils`):

- Manual TV on / off / status from the settings
- **Auto-on** before the next service or rehearsal (requires a Planning Center connection)
- **Reboot schedule** at a time of day or with a 5-field cron expression

### Network setup with a phone (Linux kiosks)

A kiosk without a network shows a code. A phone gives it the Wi-Fi over
Bluetooth, or over a hotspot that the kiosk opens. This also works for a kiosk
without a screen. See
[SETUP.md](docs/SETUP.md#give-the-kiosk-a-network). Passwords go straight to
NetworkManager and are never stored by the kiosk.

### Import from Planning Center

Sign in with a Planning Center account from a phone, a remote or the kiosk
itself, then choose an upcoming plan. The kiosk only reads Services. A kiosk
set up earlier with an API key keeps working until someone signs in.

<details>
<summary><strong>Linux configuration</strong></summary>

A dedicated kiosk reads `/etc/default/service-timer`. Restart it to use a change:
`sudo systemctl restart service-timer-kiosk`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SERVICE_TIMER_PORTS` | `8443` | Ports to answer on. Phones are told the first |
| `SERVICE_TIMER_SETUP` | `auto` | How a phone gives the kiosk its Wi-Fi: `auto` (Bluetooth, or else a hotspot), `bluetooth`, `hotspot` or `off` |
| `SERVICE_TIMER_DATA` | `/var/lib/kiosk` | Settings, accounts and the certificate |
| `KIOSK_PCO_API_KEY` | — | Deprecated. Used only until someone signs in to Planning Center |

</details>

<details>
<summary><strong>API for paired apps</strong></summary>

Every kiosk answers the same routes, over TLS and after a login. Linux adds TV
power, Wi-Fi, restarts and updates.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` / `POST` | `/api/timer` | Current timer and revision-checked commands |
| `POST` | `/api/deselect` | Return to idle |
| `GET` | `/api/state` | Saved services and preferences |
| `POST` | `/api/services/remove` | Remove a saved service |
| `GET` / `POST` | `/api/pco/*` | Status, sign-in, plans, import |
| `PUT` | `/api/settings` | TV, restart and update preferences (Linux) |
| `GET` / `POST` | `/api/tv/status` · `/on` · `/off` | HDMI-CEC TV power (Linux) |
| `GET` / `POST` | `/api/network`, `/api/network/join` | Network setup. See [NETWORK-SETUP.md](docs/NETWORK-SETUP.md) |
| `GET` / `POST` | `/api/wifi/*` | Status, scan, connect, where NetworkManager runs the Wi-Fi |
| `GET` | `/api/update/progress` | Update progress (Linux, public across restarts) |

</details>

---

## Resilience

- **A crash or restart** — a dedicated Linux kiosk starts again by itself.
  Accounts, services and the running timer are restored.
- **No internet** — a loaded service keeps running.

---

## Continuous integration & updates

CI runs the tests, Nix checks, and the Linux, macOS, Apple TV and Windows builds.

Releases are **manual** from the GitHub Releases page:

| Kind | Tag example | Notes |
| --- | --- | --- |
| Stable | `2026.8.4` | Shown to all kiosks |
| Beta | `2026.8.5-beta` | Opt-in via **Offer beta versions** |

> [!IMPORTANT]
> Bump the version in `package.json`, `nix/package.nix`, `linux/Cargo.toml`,
> `linux/Cargo.lock`, `installer/windows/` and the macOS project to match the tag before publishing. The updater refuses mismatches as a downgrade guard.

Publishing a release attaches the Linux packages, the Windows and Mac apps, the
source tarball and the checksums. Dedicated Linux kiosks install updates from
their settings. Windows and macOS link to the release for a manual install.
NixOS: bump the flake input and `nixos-rebuild switch`.

---

## Security

- A kiosk answers the network with TLS only, and paired apps only. The Linux
  kiosk serves no web pages.
- Every network client must sign in. Only the kiosk's own screen and settings
  window skip this.
- Planning Center passwords are typed only into Planning Center's own page. The
  kiosk keeps the resulting tokens and never sends them to a phone or remote.
- The Linux kiosk runs as an ordinary user. It may restart the computer, join
  Wi-Fi and start its own updater, and nothing else as an administrator.
- Keep the kiosk on a trusted LAN.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the full pre-flight checklist.

---

## Docs

| Doc | Contents |
| --- | --- |
| [SETUP.md](docs/SETUP.md) | Install, PCO login, mDNS, troubleshooting |
| [PLATFORMS.md](docs/PLATFORMS.md) | Every kiosk and remote, and how they differ |
| [WINDOWS.md](docs/WINDOWS.md) | Windows kiosk and remote |
| [CUES-PLAN.md](docs/CUES-PLAN.md) | Plan for MIDI and ProPresenter cues |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Security & hardware acceptance checklists |
| [AGENTS.md](AGENTS.md) | Architecture notes for contributors / agents |

## License

[AGPL-3.0](LICENSE)
