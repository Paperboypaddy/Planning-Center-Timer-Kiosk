# Service Timer for Planning Center

[![CI](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml/badge.svg)](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)

Service Timer shows a countdown for every item of a church service on a TV. A
**kiosk** runs the timer and shows it. Phones and remote control apps on the same
network control it. The service order and the times come from Planning Center.

Once a service is loaded, the timer runs without internet. No cloud account is
needed.

> [!IMPORTANT]
> These instructions are for the native apps in this branch. Check that you
> have the matching apps before you start. Releases 2026.8.4 and
> 2026.8.5-beta.2 use the older web panel. For those, use the guide at
> the release tag.

**Running a service?** Open the [operator guide](docs/OPERATIONS.md).
For connection, sign-in or display problems, use
[troubleshooting](docs/TROUBLESHOOTING.md).

## Choose a kiosk

| Kiosk | Guide | Remote control app |
| --- | --- | :---: |
| Linux: Ubuntu, Debian, Raspberry Pi OS | [SETUP.md](docs/SETUP.md) | |
| NixOS | [PLATFORMS.md](docs/PLATFORMS.md#nixos) | |
| Windows | [WINDOWS.md](docs/WINDOWS.md) | ✅ |
| macOS | [PLATFORMS.md](docs/PLATFORMS.md#macos) | ✅ |
| Apple TV, Android TV | [TV.md](docs/TV.md) | |

iPhones and Android phones control every kiosk. See
[PLATFORMS.md](docs/PLATFORMS.md) for the differences.

## Start

1. Start the kiosk and join its network on the phone. A dedicated Linux
   kiosk can [get Wi-Fi from a phone](docs/SETUP.md#give-the-kiosk-a-network).
   Have internet access on both devices for Planning Center.
2. On a new phone, **Continue local only** is enough to set up a kiosk.
   [Signing in to the phone app](docs/ACCOUNTS.md#first-launch-of-a-remote)
   is optional. To practice on the phone alone, choose **Try the demo**.
3. Choose **Scan kiosk QR** in Service Timer and scan the kiosk screen.
   Check the address and create the kiosk administrator. Save this separate username and password
   for offline use. You can also set up Linux, Windows or Mac on the computer.
4. Tap **Sign in to Planning Center** on the phone. Sign in through the
   browser to connect the kiosk. Check
   that the kiosk shows the right church and **Ready for service**.
5. In **Choose service**, tap **Import from Planning Center**. Select the
   upcoming plan, tap it again in the saved list and review it. **Load on TV**
   replaces the current run and leaves the first item paused.

Use **Start** for manual control or **Follow scheduled time** to advance
automatically. See [which mode to choose](docs/OPERATIONS.md#decide-who-advances-the-items).
Additional phones [match five symbols](docs/ACCOUNTS.md#pairing) and sign in.

A restart of the kiosk brings the timer back. Showing the idle screen ends it.
Load the plan again to get changes from Planning Center. If the kiosk cannot
read the new plan or its times, the current countdown keeps running. Try loading
again when Planning Center is available. A plan without published times can
still be run manually.

The countdown and Linux TV wake schedule use every page of service times.
If either the service order or its times exceed 100 pages, the kiosk refuses
the incomplete plan. Reordering an item’s list of excluded times alone does not
count as a plan change.

If Planning Center takes more than 20 seconds to send a plan or the list of
services, the kiosk discards the late result. The current timer stays loaded.
Try again when the connection is back. A network request already in progress
may take longer to report the error.

## Features

- **Roles:** administrators, operators and viewers, with kiosk accounts or
  [Planning Center accounts](docs/ACCOUNTS.md).
- **Operator handoff:** [one controller at a time](docs/ACCOUNTS.md#one-controller-at-a-time)
  on kiosks that choose it. Shared control is the default.
- **[ProPresenter cues](docs/CUES-PLAN.md)** on Linux, Windows, Mac and Apple TV.
  Trigger macros, stage messages or timers from the service countdown.
- **During a service:** emergency hold, stage cues, exact times, undo, and planned
  against actual times.
- **More screens:** a TV can [follow another kiosk](docs/TV.md#follow-another-kiosk).
- **On Linux with HDMI-CEC:** TV on and off, TV on by itself before the next service or
  rehearsal, and a restart schedule.
- **Phone extras:** watch apps, lock-screen countdowns, widgets, reminders and a
  rehearsal mode. See [mobile/README.md](mobile/README.md).

## Security

- A kiosk answers the network with TLS only. Every phone, TV and remote must pair
  or sign in first. Only the kiosk's own screen and settings skip this.
- Each app remembers the certificate of its kiosk and talks to no other.
- Planning Center passwords are typed only into Planning Center's own page. The
  kiosk keeps the resulting tokens and never sends them to a phone or remote.
- The dedicated Linux kiosk runs as an ordinary user. It may restart the computer,
  manage its Wi-Fi and start its own updater, and nothing else as an administrator.
- Keep the kiosk on a network you trust.

Go through [DEPLOYMENT.md](docs/DEPLOYMENT.md) before you depend on a kiosk.

## Optional browser remote

Run the [web remote](docs/WEB-REMOTE.md) on a computer with Node.js to
control a configured kiosk or try a sample service. The remote serves the
page on that computer only.

## API for paired apps

Kiosks answer over HTTPS. Most routes require a signed-in account with the
[appropriate role](docs/ACCOUNTS.md). Sign-in, pairing and TV enrollment
have their own checks. Linux also supports [nearby network setup](docs/NETWORK-SETUP.md).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET`, `POST` | `/api/auth/*` | Status, setup, login, logout. See [ACCOUNTS.md](docs/ACCOUNTS.md) |
| `POST` | `/api/pairing/start`, `/reveal`, `/finish`, `/showqr` | Symbols for pairing a phone. `showqr` shows the code again and needs a login |
| `GET`, `POST` | `/api/timer` | Current timer, and commands with a revision |
| `POST` | `/api/timer/control` | [One controller at a time](docs/ACCOUNTS.md#one-controller-at-a-time) |
| `GET` | `/api/timer/events`, `/history`, `/history/summary` | Who did what, and planned against actual times |
| `GET`, `POST` | `/api/timer/plan`, `/plan/check` | Preview a plan and look for changes |
| `POST` | `/api/deselect` | Return to the idle screen |
| `GET` | `/api/state`, `/api/health` | Saved services, settings and what the kiosk can do |
| `POST` | `/api/services/remove` | Remove a saved service |
| `GET`, `POST`, `DELETE` | `/api/pco/*` | Planning Center status, sign-in, plans, import |
| `GET`, `POST` | `/api/operators` | List or create kiosk accounts |
| `GET` | `/api/displays` | List following TVs |
| `POST` | `/api/displays/enroll`, `/api/displays/revoke` | Create a one-time code or revoke a TV |
| `POST` | `/api/tv-display/enroll` | Exchange a code for a TV credential |
| `GET` | `/api/tv-display/snapshot` | Read the display with the TV credential |
| `GET` | `/api/tv/status` | TV power, where the kiosk can read it |

When clearing the screen or removing a saved service, send the `timerRevision`
from `GET /api/state` as `revision` in the request body. If the timer has
changed, the kiosk returns HTTP 409. Refresh and confirm the action again.
Older clients can still omit the field.

On kiosks with `capabilities.cues`, see the [ProPresenter API](docs/CUES-PLAN.md#remote-api).

Only on Linux:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/settings` | TV, restart and update settings |
| `POST` | `/api/tv/on`, `/api/tv/off` | TV power over HDMI-CEC |
| `GET`, `POST` | `/api/network`, `/api/network/join` | [Network setup](docs/NETWORK-SETUP.md) |
| `GET`, `POST` | `/api/wifi/status`, `/networks`, `/connect` | Wi-Fi, where NetworkManager runs it |
| `GET` | `/api/update/status`, `/api/update/progress` | Check for updates and read installation progress |
| `POST` | `/api/update` | Start an update on a dedicated kiosk with the updater installed |

## Docs

| For using it | |
| --- | --- |
| [OPERATIONS.md](docs/OPERATIONS.md) | Rehearse, run the timer, hand off and finish |
| [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Recover a phone, plan or TV connection during a service |
| [SETUP.md](docs/SETUP.md) | Check and set up a Linux kiosk, its network and its options |
| [PLATFORMS.md](docs/PLATFORMS.md) | Every kiosk and remote, NixOS and macOS |
| [WINDOWS.md](docs/WINDOWS.md) | Windows kiosk and remote |
| [TV.md](docs/TV.md) | Apple TV and Android TV |
| [ACCOUNTS.md](docs/ACCOUNTS.md) | Pairing, roles and Planning Center sign-in |
| [CUES-PLAN.md](docs/CUES-PLAN.md) | ProPresenter automation and MIDI plans |
| [COUNTDOWN-MODES.md](docs/COUNTDOWN-MODES.md) | How the countdown is worked out |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Checks before you depend on a kiosk |

| For changing it | |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Rules, folders, workflows and releases. Start here |
| [DEVELOPMENT.md](docs/DEVELOPMENT.md) | How the kiosks are built and tested |
| [NETWORK-SETUP.md](docs/NETWORK-SETUP.md) | Contract for network setup between kiosk and phone |
| [mobile/README.md](mobile/README.md) | Phone, watch and widget apps |

| Plans, not built | |
| --- | --- |
| [SAAS-PLAN.md](docs/SAAS-PLAN.md) | Optional cloud management, and kiosks sold ready to use |

Old plans and test records are in [docs/history](docs/history/README.md).

## License

[AGPL-3.0](LICENSE)
