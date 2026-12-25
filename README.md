# Service Timer for Planning Center

[![CI](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml/badge.svg)](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)

Service Timer shows a countdown for every item of a church service on a TV. A
**kiosk** runs the timer and shows it. Phones and remote control apps on the same
network control it. The service order and the times come from Planning Center.

Once a service is loaded, the timer runs without internet. No cloud account is
needed.

> [!IMPORTANT]
> These guides describe the native apps, which are not in a published release yet.
> The published releases, 2026.8.4 and 2026.8.5-beta.2, are the older kiosk with a
> web panel. Follow the README of that release to install one of them.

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

1. Start the kiosk. A Linux kiosk without a network can
   [get its Wi-Fi from a phone](docs/SETUP.md#give-the-kiosk-a-network).
2. Join the kiosk's network with a phone. In Service Timer, choose **Scan kiosk
   QR**, scan the screen and create the administrator. Planning Center sign-in then
   opens by itself. On Linux, Windows and macOS you can also do this on the
   kiosk itself.
3. Choose **Choose service**, select an upcoming plan and load it. The first item
   starts paused.
4. Choose how the timer runs:
   - **Follow scheduled time** runs by itself. The first item of the service starts at
     the chosen time, and each timed item starts when the one before it ends.
     Items before the service count back from that time. Joining late goes
     straight to the current item.
   - **Start** leaves every step to you.

Pausing, adjusting or jumping takes over from the schedule. Choose the same time to
join it again. See [countdown modes](docs/COUNTDOWN-MODES.md).

More phones pair by matching five symbols with the kiosk screen, and then sign in.
A restart of the kiosk brings the timer back. Showing the idle screen ends it.
Load the plan again to get changes from Planning Center.

## Features

- **Roles:** administrators, operators and viewers, with kiosk accounts or
  [Planning Center accounts](docs/ACCOUNTS.md).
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

## API for paired apps

Every kiosk answers the same routes over TLS. All need a login, except those for
signing in, pairing and connecting a TV.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET`, `POST` | `/api/auth/*` | Status, setup, login, logout. See [ACCOUNTS.md](docs/ACCOUNTS.md) |
| `POST` | `/api/pairing/start`, `/finish`, `/showqr` | Symbols for pairing a phone. `showqr` shows the code again and needs a login |
| `GET`, `POST` | `/api/timer` | Current timer, and commands with a revision |
| `GET` | `/api/timer/events`, `/history`, `/history/summary` | Who did what, and planned against actual times |
| `GET`, `POST` | `/api/timer/plan`, `/plan/check` | Preview a plan and look for changes |
| `POST` | `/api/deselect` | Return to the idle screen |
| `GET` | `/api/state`, `/api/health` | Saved services, settings and what the kiosk can do |
| `POST` | `/api/services/remove` | Remove a saved service |
| `GET`, `POST`, `DELETE` | `/api/pco/*` | Planning Center status, sign-in, plans, import |
| `GET`, `POST` | `/api/operators`, `/api/displays` | Accounts, and TVs that follow this kiosk |
| `GET` | `/api/tv/status` | TV power, where the kiosk can read it |

Only on Linux:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/settings` | TV, restart and update settings |
| `POST` | `/api/tv/on`, `/api/tv/off` | TV power over HDMI-CEC |
| `GET`, `POST` | `/api/network`, `/api/network/join` | [Network setup](docs/NETWORK-SETUP.md) |
| `GET`, `POST` | `/api/wifi/status`, `/networks`, `/connect` | Wi-Fi, where NetworkManager runs it |
| `GET`, `POST` | `/api/update/status`, `/progress`, `/api/update` | Look for an update and install it |

## Docs

| For using it | |
| --- | --- |
| [SETUP.md](docs/SETUP.md) | Set up a Linux kiosk, its network and its options |
| [PLATFORMS.md](docs/PLATFORMS.md) | Every kiosk and remote, NixOS and macOS |
| [WINDOWS.md](docs/WINDOWS.md) | Windows kiosk and remote |
| [TV.md](docs/TV.md) | Apple TV and Android TV |
| [ACCOUNTS.md](docs/ACCOUNTS.md) | Pairing, roles and Planning Center sign-in |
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
| [CUES-PLAN.md](docs/CUES-PLAN.md) | MIDI and ProPresenter cues |

Old plans and test records are in [docs/history](docs/history/README.md).

## License

[AGPL-3.0](LICENSE)
