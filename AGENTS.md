# AGENTS.md

Developer guide for humans and coding agents working in this repo. Read this
before changing behavior.

---

## What this is

Service Timer runs a local clock from imported Planning Center Services plans.
A kiosk hosts the timer and shows it. Phones and remotes control it. Every kiosk uses the same timer, sign-in, pairing and screen logic.

[DEVELOPMENT.md](docs/DEVELOPMENT.md) explains how the kiosks are built and tested.
The [README](README.md#docs) lists every guide. Files in `docs/history/` are old
records, not instructions. Cloud management is only a plan and stays optional.

When you change behavior, change its guide in the same commit. Keep each fact in
one guide and link to it from the others.

---

## Architecture

| Path | Role |
| --- | --- |
| `server/` | Shared logic: timer, accounts, pairing, Planning Center. Not a server of its own |
| `tv-host/` | Bundles the shared logic for native kiosks, with a small platform bridge. `linux/` in it is only for Linux |
| `design/` | Colors (`tokens.json`) and app icons. `node design/build.js` writes the colors for every platform |
| `linux/` | Linux kiosk in Rust with GTK 4: `src/host/` runs the bundle, `src/ui/` draws, `data/` has the units |
| `kiosk/` | Linux installer, which is also the updater |
| `apple/` | Swift shared by macOS and Apple TV: `Host/` runs the bundle, `Shared/` draws the screen |
| `macos/` | Mac kiosk and remote. `Controls/` is used by both |
| `tvos/` | Apple TV app |
| `windows/` | Windows kiosk and remote (WinUI 3) |
| `mobile/` | Flutter phone app, watch companions and the Android TV app |
| `nix/` | NixOS package and module |
| `installer/` | Windows installers |
| `tools/` | A kiosk with synthetic data, and the Apple TV check |
| `scripts/` | Sets the version of a release |
| `android/` | The first Android app, in Java. Kept only to test moving its data to the Flutter app |

Three rules keep the platforms alike:

- **Screen wording and state** come from `server/display-view.js`. A kiosk
  screen draws the `view` it is given and decides nothing itself.
- **API routes** used by every kiosk live in `server/host-routes.js`. Modules
  bundled by `tv-host/` must not use Node features beyond its shims.
- **Colors** come from `design/tokens.json`. Never edit the generated files.

---

## Key concepts

- **Kiosk screen** — every kiosk reads its picture from the bundle with
  `serviceTimerDisplay`.
- **Desktop kiosks** — with `TVNativeDesktop` set, the bundle also has
  `serviceTimerDispatchLocal` for the app's own windows. The network listener
  must never call it.
- **Timer** — `server/timer.js` owns playback, holds and timing modes.
  Phones send revision-checked commands. See [countdown modes](docs/COUNTDOWN-MODES.md).
- **Linux scheduler** (`tv-host/linux/scheduler.js`) — turns the TV on before the
  next service or rehearsal, and restarts the computer on a cron schedule.
- **Linux commands** (`linux/src/host/commands.rs`) — the complete list of
  programs that the bundle may start. Never add a shell or a free argument.
- **PCO importer** (`server/pco.js`) — Services v2 API, read-only. OAuth is the default
  everywhere. An API key from an older setup works until someone signs in. Tests replace `api.planningcenteronline.com` in their stand-in for the platform.

---

## Authentication

Auth lives **inside the bundle** on every platform, in `server/auth.js`:

- Cookie sessions (`kiosk_session`, HttpOnly, SameSite=Lax, Secure).
- First-run setup needs the short-lived token from the QR code for
  `POST /api/auth/setup`. Only the kiosk's own screen shows that code.
- Passwords are stored as bcrypt hashes. No route returns them.
- `requireAuth` mounts **after** `/api/auth/*`, so auth routes are public.
- **The kiosk's own windows need no login.** They call
  `serviceTimerDispatchLocal`, which the network listener never does. Nothing in
  a request can claim to be local.

> [!IMPORTANT]
> New `/api/*` routes are automatically behind `requireAuth`. Public endpoints go
> under `/api/auth/` or into the list of public routes in `server/host-routes.js`.

---

## Config and versions

`config.json` is on Linux only: `/var/lib/kiosk/config.json`, or `~/.local/share/service-timer` on a
desktop. `tv-host/linux/config.js` reads files from every older release and
drops what it does not know. Add a new field there, with a test in
`test/linux-config.test.js`. Saves replace the file in one step.

### Releases

Versions are date-based: `YYYY.M.DNN`, for example `2026.12.2500`. `NN` counts that
day's releases from `00`. A beta ends in `-beta`. Phone, watch and TV apps have
their own version numbers.

1. Run `npm run bump`, or `npm run bump -- beta`, and commit the result. It sets the
   version in every file that needs it. `test/packaging.test.js` checks that they match.
2. Publish the release by hand on GitHub, with the version as its tag. The updater
   refuses a version that does not match.
3. `release.yml` attaches the Linux packages, the Windows installers, the Mac
   apps, the source tarball and the checksums.

Dedicated Linux kiosks install updates from their settings. They see betas only with
**Offer beta versions** on. Windows, macOS and desktop Linux are updated by hand. On
NixOS, change the flake input. `mobile/tool/build-release.sh` builds the unsigned
phone, watch and TV apps for the stores.

---

## Commands

```bash
npm install          # use --include=dev if NODE_ENV=production omits devDeps
npm test             # node --test (mock Planning Center, no network)
npm run design       # regenerate colors after editing design/tokens.json
node tools/fixture-kiosk.js   # a whole kiosk with synthetic data
```

### Builds

Build and test on GitHub Actions, not on a developer's Mac. Push your branch and
read the run with `gh run watch`. Each workflow uploads its apps and pictures of the main
screens.

| Workflow | Covers |
| --- | --- |
| `ci.yml` | Node tests, and the Nix package and module |
| `linux.yml` | Linux kiosk: tests, a full run through the real app, and the `.deb` packages |
| `linux-radio.yml` | Network setup over real BlueZ and NetworkManager with virtual radios |
| `install-test.yml` | `kiosk/install.sh` over an older kiosk on Ubuntu |
| `apple.yml` | Mac kiosk, Mac remote and Apple TV |
| `windows.yml` | Windows kiosk, remote and installers |
| `mobile.yml` | Phones, watches and Android TV |
| `android.yml` | Phone APK. On a release, signs it and attaches it. Needs the [signing secrets](mobile/README.md#github-android-apks) |
| `stores.yml` | Uploads the phone, watch, TV and Mac apps to testers on a release. Off until it is [set up](mobile/README.md#automatic-store-uploads) |
| `release.yml` | Runs when a release is published |

---

## Tests

`test/` uses `node:test` only — never a real browser or network:

| Helper | Role |
| --- | --- |
| `helpers/kiosk.js` | Runs the host bundle of any kiosk with a fake platform |
| `helpers/tv-fixture.js` | The same, for TVs |
| `helpers/mock-pco.js` | Fake Planning Center API |

Add tests with new routes/features. The Rust tests are beside their code and
start the real bundle. `linux/qa/drive.py` works the real app through
accessibility, so keep button names stable or change them there too.

---

## Sharp edges

- A kiosk's certificate is made once. Phones and TVs trust exactly that one, so
  never replace it.
- Sessions expire after 24h, wipe on password change, and die when the kiosk
  restarts (in-memory).
- Planning Center sign-in uses the phone browser callback. A computer kiosk
  does not require a signed-in browser profile for local playback.
- `release.yml` must keep attaching `planningcenter-timer-kiosk.tar.gz` and a
  `checksums.txt` that lists only that file. Linux kiosks on 2026.8 and older
  update from them.
- Linux must build with GTK 4.14 and libadwaita 1.5 (Ubuntu 24.04).
- Never start the Windows kiosk elevated. Its installer and app stay
  non-elevated so that files belong to the signed-in user.
- Test builds accept `SERVICE_TIMER_QA_*` variables, for example for synthetic
  data. Release builds must have none of them. The list is in
  [DEVELOPMENT.md](docs/DEVELOPMENT.md#test-without-a-church-or-a-real-network).

---

## Packaging quick reference

| Platform | Entry |
| --- | --- |
| **Linux** | `linux/build-deb.sh` makes the package. `kiosk/install.sh` installs it as a dedicated kiosk and moves older kiosks. |
| **NixOS** | `nix/` module `services.planningcenter-timer-kiosk` — pin a release tag, `nixos-rebuild switch`. |
| **Windows** | See [WINDOWS.md](docs/WINDOWS.md). |
| **macOS** | `macos/ServiceTimerMac.xcodeproj`, schemes `ServiceTimer` and `ServiceTimerRemote`. |
| **TVs** | See [DEVELOPMENT.md](docs/DEVELOPMENT.md#build-the-tv-apps). |

## Unattended work and owner decisions

Work independently within authorized scope. Reuse prior decisions, investigate missing facts, choose sensible reversible defaults and resolve routine failures without prompting. Ask only when essential information, a material choice or required permission genuinely needs the owner. Continue independent work while waiting. Pass this rule to subagents and handoffs.

Route all necessary owner questions and approval requests through **Adminifender Inbox**. On the owner’s Mac, use the `ask_owner` tool of the `adminifender` MCP server, or `~/bin/adminifender ask` where that tool is missing. Include the decision, recommended option and impact. Combine related questions and exclude secrets and private data. Use the actual project name and keep the question id until it is answered. If routing is unavailable, retain the pending decision and retry safely. Never duplicate a request or infer consent from silence. Honor required platform permission checks separately.
