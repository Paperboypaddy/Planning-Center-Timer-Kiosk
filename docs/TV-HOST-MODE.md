# Native kiosk host

Android TV and Apple TV can host a Service Timer kiosk directly. Existing display-only enrollment remains available under Settings > Connect external kiosk. On either TV, press Select once to reveal Settings and again to open it.

## First-run setup

1. Connect the TV and phone to the same local network. Launch the TV app, open Service Timer on the phone, and scan the TV's setup QR in the app.
2. The phone checks the QR certificate fingerprint against the TV's TLS certificate. The rotating, one-use setup token is submitted only to that pinned TV when creating its administrator. No emoji confirmation is needed for this first claim. Subsequent pairing uses the existing emoji flow.
3. Planning Center sign-in opens in the phone's system browser by itself. The TV generates and retains PKCE state and verifier. The phone's temporary IPv4 loopback listener handles the registered callback and relays the code/state to the authenticated TV. The TV alone exchanges and refreshes tokens. An administrator can disconnect the Planning Center account from Production tools.
4. Choose an upcoming plan on the phone, preview and load it. Local timer playback, duration mode, schedule deadlines, hold, cues, history and operator sessions use the same modules on every kiosk. No cloud account is involved.

## Native implementation

- `tv-host/` bundles the shared JavaScript host and platform bridge. The Windows, macOS and Linux kiosks use the same bundle. Android uses QuickJS and a foreground TLS service with NSD discovery. tvOS uses JavaScriptCore and a Network.framework TLS/Bonjour listener while the app is on screen. Both bind an available port and advertise that port in the QR and mDNS.
- Android keys and credential encryption use Android Keystore. Apple TV uses Keychain for the generated TLS identity, administrator data and OAuth tokens. The TV keeps the tokens separate from the timer state. On Apple TV, timer files are stored in app caches, which tvOS can evict under storage pressure. The TV clock continues using its latest received local snapshot during transient delays. Leave the Apple TV app on-screen during services.
- The shared host only exposes local HTTPS control APIs. The QR, setup verifier, and provider credentials are never returned as timer state or exposed through a LAN display endpoint. The TV view accesses its own display state directly.

### Linux

`linux/` is one Rust program. `linux/build.rs` puts the bundle into it, so a
kiosk needs no Node.js.

| Folder | Role |
| --- | --- |
| `linux/src/host/` | Runs the bundle with QuickJS on its own thread, and gives it storage, TLS, HTTPS, Bluetooth, mDNS and time |
| `linux/src/ui/` | The kiosk screen and the settings, with GTK 4 and libadwaita |
| `tv-host/linux/` | TV power, restart schedule, network setup and updates, only in the Linux bundle |
| `linux/data/` | Desktop entry, systemd units, session script and polkit rules |

- `node tv-host/build.js <file> linux` builds the Linux bundle. Without `linux`
  it builds the one for every other platform.
- The bridge has one more call than on other platforms: `TVNative.run(name, json)`
  starts a program and returns a promise. `linux/src/host/commands.rs` has the
  complete list of programs with their arguments. There is no shell, and a value
  from a request is only ever one checked argument.
- The listener has the same limits as `apple/Host/HostRuntime.swift`. It passes
  only `/api/` requests to `serviceTimerDispatch`. The settings window uses
  `serviceTimerDispatchLocal`, which the listener cannot reach.
- `tv-host/linux/network.js` decides when a phone may choose the network. The
  rules are in [NETWORK-SETUP.md](NETWORK-SETUP.md). Bluetooth carries the same
  TLS connection as the network, so a request takes the same way through
  `linux/src/host/server.rs` with the same limits.
- TLS uses rustls with AWS-LC. It picks X25519MLKEM768 whenever a client offers
  it, in any position. Outgoing HTTPS offers it first.
- Files keep the names of older releases (`config.json`,
  `config.json.pco-credentials`, `config.json.timer.json`, `tls/`). All are
  readable by the kiosk's account only.
- Debug builds, and builds with the `qa` feature, accept
  `SERVICE_TIMER_QA_DATA=<folder>` (listens on this computer only),
  `SERVICE_TIMER_QA_SYNTHETIC_PCO=1` (a synthetic church),
  `SERVICE_TIMER_QA_NETWORK=<file>` (its lines, such as `wlan0 192.0.2.4`, stand
  in for the network cards) and `SERVICE_TIMER_QA_WITHOUT=<card>` (that card does
  not count). Releases have none of them.

## Local builds

Install root npm dependencies (`npm ci`, including dev dependencies), Flutter mobile dependencies (`cd mobile && flutter pub get`), Android SDK 37 (the TV module targets API 36) and the normal Android toolchain. The Gradle `:tv:assembleRelease` and `:tv:bundleRelease` tasks build the shared host automatically. The Android phone's `:app:assembleRelease` includes the new QR and OAuth flow.

Open `tvos/ServiceTimerTV.xcodeproj` and build the `ServiceTimerTV` scheme. The bundle build phase requires Node, npm dependencies and access to the repository sources. Local command-line builds use `ENABLE_USER_SCRIPT_SANDBOXING=NO`. A simulator build using normal Xcode local signing provides its simulated application-identifier entitlement for Keychain. Unsigned device archives can be created with `CODE_SIGNING_ALLOWED=NO`. For simulator-only debugging, build the Flutter phone on an iOS simulator with `flutter build ios --simulator --debug --no-codesign -d <device-id>` (the companion target requires a selected device).

## Verification

- `.github/workflows/linux.yml` tests the Linux host over real TLS, then drives
  the real app with `linux/qa/drive.py`: setup, sign-in on the computer, the
  timer, every settings page and a kiosk without a network. It uploads the
  pictures.
- `.github/workflows/linux-radio.yml` sets up a kiosk over real BlueZ and
  NetworkManager with virtual radios: `linux/qa/radio.py`.
- `node --test test/tv-host-setup.test.js test/tv-host-runtime.test.js` tests token lifetime, admin setup, PKCE, state and refresh rotation, revocation, and the exact bundled route/timer runtime using synthetic data.
- `cd mobile && flutter test` tests the phone's QR identity check, token persistence boundaries and the actual loopback HTTP callback using a simulated browser callback, along with existing controller/UI tests.
- The native host test uses a debug-only synthetic Planning Center fixture: Android launches the TV QA Activity with `--ez qaSyntheticPco true`. tvOS launches the simulator with `SIMCTL_CHILD_SERVICE_TIMER_QA_LOCAL_HOST=1` and `SIMCTL_CHILD_SERVICE_TIMER_QA_SYNTHETIC_PCO=1`. The fixture has separate credential/config/timer storage and cannot be enabled in a release build. Scan the displayed QR, verify the actual server certificate pin, and create a synthetic administrator. The fixture accepts code `fixture-code` with the state returned by OAuth start, returns a synthetic organization and service, and allows testing load and timer actions without contacting Planning Center. The two native emulator/simulator workflows were exercised through their local TLS listeners, including control commands, restart and retained identity/state.

Physical phone browser callbacks, TV discovery and sleep behavior remain open.
Signed TV beta artifacts and their recorded submission status are covered in
[local acceptance](LOCAL-ACCEPTANCE.md).
