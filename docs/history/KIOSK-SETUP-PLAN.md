# Out-of-box setup plan: computer and TV kiosks

> [!NOTE]
> Old plan, kept as a record. Most of it is built. The current guides are
> [accounts](../ACCOUNTS.md), [network setup](../NETWORK-SETUP.md) and [TVs](../TV.md).

Status: proposal, 23 Dec 2026. Not built. Companion to [SAAS-PLAN.md](../SAAS-PLAN.md).

## Goal

Turn on a new kiosk, scan its QR code with the phone app, sign in to Planning
Center. No typing on the kiosk, no API key, no cloud account.

## The flow (same on every kiosk)

| Step | Kiosk screen | Phone |
| --- | --- | --- |
| 1. Network | "Connect me to Wi-Fi" (skipped if already online) | See per-platform notes |
| 2. Pair | QR code | **Scan kiosk QR** in the app |
| 3. Admin | "Setting up…" | Choose a username and password |
| 4. Planning Center | "Sign in on your phone" | Sign in and approve |
| 5. Plan | Planning Center organization and "Connected" | Pick the first service |
| 6. Done | Timer ready | Optional: **Connect to cloud** |

Each step is resumable. If the phone drops out, scanning again continues from
the last finished step.

## Pairing

Already in the code: the idle screen shows a `servicetimer://pair` QR with the
kiosk's addresses and certificate fingerprint (`server/pairing.js`), the app
scans it, and an emoji match confirms it.

Change for first run only:

- Add a random, single-use setup token to the QR. Expire and replace it every
  few minutes and after use.
- Require that token on `POST /api/auth/setup` from any non-loopback caller.
  Today anyone on the network can claim an unconfigured kiosk.
- The phone pins the fingerprint from the QR, so the emoji match is skipped.
  Seeing the token proves the person can see the screen.
- The QR stays readable only by the kiosk's own screen (`/api/pairing/qr` is
  already loopback-only). Never log the token.

Pairing more phones later works as it does today, emoji match included.

The app must be installed first: the QR is scanned from inside the app. Show a
"Get the app" line with store names on the setup screen. Scanning with the
phone's camera needs a web domain and universal links, which can come later.

## Planning Center sign-in

The registered app is public (no client secret). Client ID:
`fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079`.

1. The phone asks the paired kiosk to start a sign-in.
2. The kiosk creates the PKCE verifier and `state`, keeps the verifier, and
   returns the authorization URL.
3. The phone listens on its own `127.0.0.1:3001` and opens the URL in the
   system sign-in sheet (`ASWebAuthenticationSession` or Custom Tabs).
4. Planning Center returns to
   `http://127.0.0.1:3001/api/pco/oauth/callback`. The listener forwards the
   sheet to an app-only link, which closes it.
5. The phone sends the code and `state` to the kiosk over the pinned
   connection.
6. The kiosk exchanges the code, stores the tokens and refreshes them itself.

The phone never holds tokens, and the code is useless without the kiosk's
verifier. The callback address is the same for every church.

New kiosk routes, admin only: `POST /api/pco/oauth/start`,
`POST /api/pco/oauth/finish`, `DELETE /api/pco/oauth`, plus connection state in
`GET /api/pco/status`.

### Tokens

- Access tokens last 2 hours. Refresh before expiry, one refresh at a time.
- Each refresh returns a new refresh token. Save it before using the new
  access token.
- After 90 days without a refresh, ask the user to sign in again. A scheduled
  refresh prevents this while the kiosk is powered.
- Disconnect revokes the token, then deletes it.
- A pasted API key keeps working for existing installs.

## Computer kiosks (Linux, Raspberry Pi, Windows, macOS)

Keeps the existing Node server.

| Platform | Network step |
| --- | --- |
| Linux kiosk | Ethernet, or a phone chooses the Wi-Fi over Bluetooth or a hotspot. See [NETWORK-SETUP.md](../NETWORK-SETUP.md) |
| Other Linux | Ethernet, or Wi-Fi set during install |
| Windows, macOS | Already online through the operating system |

- Out of the box means a prepared install: ship a Pi image or installer that
  generates a unique certificate and key on first boot, never in the image.
- Tokens: a file readable only by the control service, apart from
  `config.json`, excluded from backups and `/api/state`. Use the OS key store
  where there is one (Electron `safeStorage` on Windows).
- `pcoApiKey()` becomes an asynchronous "current credential" call, used by
  `app.js`, `timer.js` and `scheduler.js`.

## TV kiosks (Apple TV, Android TV)

The TV app is the server. It is a new native app that implements the same
pairing, setup, timer and discovery interface, so the phone app treats both
kinds of kiosk alike.

| | Android TV (build first) | Apple TV |
| --- | --- | --- |
| Network step | TV's own Wi-Fi setup | TV's own Wi-Fi setup |
| App language | Kotlin or Flutter | Swift |
| Staying up | Foreground service | Must stay on screen with sleep disabled; Single App Mode recommended |
| Certificate and tokens | Android Keystore | Keychain |
| Discovery | Network Service Discovery | Bonjour |

A TV app must create its certificate on first launch. Reinstalling it means
pairing and signing in again.

## Cloud option

Offered after setup, never required. A cloud-linked kiosk keeps its own
Planning Center sign-in unless an admin switches it to the organization's
cloud connection, so unlinking never breaks plan loading.

## Proven and unproven

Tested on 23 Dec 2026 with the registered app, from a computer:

- Code exchange with PKCE, refresh and revoke all work with no secret, using
  the `127.0.0.1:3001` callback.
- Reading Planning Center data: verified by the owner on another account. The
  test account here got 403, so sign in with one that has Services access.
- Device sign-in (code on the TV, no phone app) is refused for this app. The
  flow above does not depend on it.

Still to test: the phone loopback step on real iOS and Android devices, and
network setup of a Linux kiosk over Bluetooth and its hotspot.

## Order

1. Add a `User-Agent` with a contact URL in `server/pco.js`.
2. Kiosk token storage, refresh and sign-in routes, with mock-server tests.
3. Setup token, first-run screen, and the app's setup steps.
4. Pi image and hotspot.
5. Android TV app, then Apple TV.

**Done when:** a factory-fresh kiosk goes from power on to a loaded plan using
only the phone app, and pairing and local playback work with no cloud account.
