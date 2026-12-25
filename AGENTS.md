# AGENTS.md

Developer guide for humans and coding agents working in this repo. Read this
before changing behavior.

---

## What this is

Service Timer runs a local clock from imported Planning Center Services plans.
A kiosk hosts the timer and shows it. Phones, remotes and the web panel
control it. Every kiosk uses the same timer, sign-in, pairing and screen logic.

See [platforms](docs/PLATFORMS.md), [setup](docs/SETUP.md), [TV hosts](docs/TV-HOST-MODE.md)
and [local acceptance](docs/LOCAL-ACCEPTANCE.md). The original proposals
record design intent and historical status. Cloud management remains optional.

---

## Architecture

| Path | Role |
| --- | --- |
| `server/` | Shared logic (timer, accounts, pairing, Planning Center) and the Linux Express server |
| `tv-host/` | Bundles the shared logic for native kiosks, with a small platform bridge |
| `design/` | Colors (`tokens.json`) and app icons. `node design/build.js` writes the colors for every platform |
| `public/` | Linux kiosk screen (`kiosk.*`), settings and web panel (`panel.*`). No build step |
| `kiosk/` | Linux launcher, installer and systemd units |
| `apple/` | Swift shared by macOS and Apple TV: `Host/` runs the bundle, `Shared/` draws the screen |
| `macos/` | Mac kiosk and remote. `Controls/` is used by both |
| `tvos/` | Apple TV app |
| `windows/` | Windows kiosk and remote (WinUI 3) |
| `mobile/` | Flutter phone app, watch companions and the Android TV app |

Three rules keep the platforms alike:

- **Screen wording and state** come from `server/display-view.js`. A kiosk
  screen draws the `view` it is given and decides nothing itself.
- **API routes** used by every kiosk live in `server/host-routes.js`. Modules
  bundled by `tv-host/` must not use Node features beyond its shims.
- **Colors** come from `design/tokens.json`. Never edit the generated files.

---

## Key concepts

- **Kiosk screen** — `/kiosk` on Linux polls `/api/display`. Native kiosks read
  the same snapshot from the bundle with `serviceTimerDisplay`.
- **Desktop kiosks** — with `TVNativeDesktop` set, the bundle also has
  `serviceTimerDispatchLocal` for the app's own windows. The network listener
  must never call it.
- **Timer** — `server/timer.js` owns playback, holds and timing modes.
  Phones send revision-checked commands. Native TV hosts reuse this module.
- **Scheduler** (`server/scheduler.js`) — CEC auto-on before next
  service/rehearsal; daily reboot via `cron-parser` (platform-aware reboot
  command).
- **PCO importer** (`server/pco.js`) — Services v2 API, read-only. OAuth is the default
  everywhere. An API key from an older setup works until someone signs in. `KIOSK_PCO_API_BASE` for tests.

---

## Authentication

Auth lives **inside the app** on every platform (no Caddy `basic_auth`).
`server/auth.js`:

- Cookie sessions (`kiosk_session`, HttpOnly, SameSite=Lax, Secure on HTTPS;
  server-side token Map).
- First-run LAN setup requires the transient QR token for `POST /api/auth/setup`.
  Only the local screen receives the claim QR. The computer adapter in
  `server/computer-setup.js` shares `server/kiosk-setup.js` with TV hosts.
  Use the async current credential for imports, timer loads and scheduling.
- Credentials in `config.json` as `admin: { username, passwordHash }`
  (bcrypt). `GET /api/state` exposes only `adminConfigured`.
- `requireAuth` mounts **after** `/api/auth/*`, so auth routes are public.
- **The kiosk's own screen needs no login.** On Linux that is same-origin
  loopback. For a loopback peer,
  `clientAddress` uses the **rightmost** `X-Forwarded-For` entry (what Caddy
  appended) so LAN clients through the proxy are never mistaken for
  loopback. Direct non-loopback peers never consult `X-Forwarded-For`.
- Linux: Caddy is TLS-only → `127.0.0.1:3001`. Native kiosks run their own
  HTTPS listener and pass requests to the bundle.
- `app.set('trust proxy', 1)` so `req.secure` reflects TLS behind Caddy.

> [!IMPORTANT]
> New `/api/*` routes are automatically behind `requireAuth` (loopback
> exempt). Public endpoints go under `/api/auth/` or register **before** the
> middleware. Deliberate exception: `GET /api/update/progress` (registered
> early) so the panel can poll across a server restart that wipes sessions —
> it only exposes update state.

---

## Config (`config.json`)

Linux only. `KIOSK_CONFIG`, default `./config.json`:

```json
{
  "activeServiceId": null,
  "tv": { "autoOn": false, "leadMinutes": 30 },
  "reboot": { "cron": null },
  "admin": { "username": null, "passwordHash": null },
  "update": { "includePrereleases": false },
  "services": [{ "id": "", "name": "", "serviceId": "", "serviceTypeId": null }],
  "pco": { "apiKey": null }
}
```

When adding a field: update `defaults()` **and** `normalize()` in
`server/config.js`. Saves are atomic (`.tmp` + rename).

Versions are date-based (`YYYY.M.D` / `YYYY.M.D-beta`). Updater uses `/releases/latest` unless
`includePrereleases` is on. `release.yml` attaches Windows artifacts + source
tarball when a release is published.

---

## Commands

```bash
npm install          # use --include=dev if NODE_ENV=production omits devDeps
npm start            # http://127.0.0.1:3001
npm run kiosk        # Linux kiosk screen in Chromium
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
| `ci.yml` | Node tests, the Linux kiosk in a browser, and the Nix package |
| `install-test.yml` | A full Linux install on a clean Ubuntu machine |
| `apple.yml` | Mac kiosk, Mac remote and Apple TV |
| `windows.yml` | Windows kiosk, remote and installers |
| `mobile.yml` | Phones, watches and Android TV |
| `release.yml` | Runs when a release is published |

---

## Tests

`test/` uses `node:test` only — never a real browser or network:

| Helper | Role |
| --- | --- |
| `helpers/tv-fixture.js` | Runs the native host bundle with a fake platform |
| `helpers/mock-pco.js` | Fake Planning Center API |
| `createApp()` | Injectable `cec` / `logger`; `runScheduler` false in tests |

Tests hit `127.0.0.1` (loopback-exempt). Auth is covered in `test/auth.test.js`
and `test/auth-api.test.js`. Add tests with new routes/features.

---

## Sharp edges

- `selfsigned` v5 is **async** (`await selfsigned.generate(...)`).
- `gen-cert.js` skips regeneration when certs exist (phones keep trusting
  them). Pass `--force` to rotate.
- Sessions expire after 24h, wipe on password change, and die on server
  restart (in-memory).
- Planning Center sign-in uses the phone browser callback. A computer kiosk
  does not require a signed-in browser profile for local playback.
- Version strings must match in `package.json`, `nix/package.nix`,
  `installer/windows/` and the macOS project. Covered by `test/packaging.test.js`.
- Auth middleware on the HTTPS path must use raw Node
  (`res.setHeader` / `res.statusCode`), not Express `res.set()` /
  `res.status()`.
- Never start the Windows kiosk elevated. Its installer and app stay
  non-elevated so that files belong to the signed-in user.
- Debug builds of the Mac apps accept `SERVICE_TIMER_QA_DATA=<folder>`, which
  replaces the keychain and keeps the listener on this Mac, and
  `SERVICE_TIMER_QA_SYNTHETIC_PCO=1`, which replaces Planning Center. Release
  builds have neither.

---

## Packaging quick reference

| Platform | Entry |
| --- | --- |
| **Linux** | `sudo ./kiosk/install.sh` — packages, lightdm session, unprivileged control user, TLS-only Caddy, optional Tailscale. Units use `@DEST@` / `@NODE_BIN@` / … placeholders resolved by install. |
| **NixOS** | `nix/` module `services.planningcenter-timer-kiosk` — pin a release tag, `nixos-rebuild switch`. |
| **Windows** | See [WINDOWS.md](docs/WINDOWS.md). |
| **macOS** | `macos/ServiceTimerMac.xcodeproj`, schemes `ServiceTimer` and `ServiceTimerRemote`. |

## Unattended work and owner decisions

Work independently within authorized scope. Reuse prior decisions, investigate missing facts, choose sensible reversible defaults and resolve routine failures without prompting. Ask only when essential information, a material choice or required permission genuinely needs the owner. Continue independent work while waiting. Pass this rule to subagents and handoffs.

Route all necessary owner questions and approval requests through **Adminifender Inbox**. Use the authenticated project route in `/Volumes/Ugreen/Adminifender/docs/PRODUCER-HANDOFF.md` on the owner’s Mac. Include the decision, recommended option and impact. Combine related questions and exclude secrets and private data. Use the actual project and track the original request through its receipt. If routing is unavailable, retain the pending decision and retry safely. Never duplicate a request or infer consent from silence. Honor required platform permission checks separately.
