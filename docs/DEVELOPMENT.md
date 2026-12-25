# How the kiosks are built

For people who change the code. Start with [AGENTS.md](../AGENTS.md), which has the
rules, the folder list and the workflows.

## One bundle, five kiosks

`tv-host/` puts the shared JavaScript of `server/` into one file. Every kiosk runs
that file inside a native app:

| Kiosk | Runs the bundle with | Listens on |
| --- | --- | --- |
| Linux | QuickJS | 8443, and more ports if set |
| Windows | V8 | 443, or else 8443, or else any free port |
| macOS | JavaScriptCore | 8443, or else any free port |
| Apple TV | JavaScriptCore | any free port |
| Android TV | QuickJS, in a foreground service | any free port |

- The bundle opens no sockets. The app owns TLS, the listener, mDNS, storage, keys
  and time, and gives them to the bundle through `tv-host/native-bridge.js`.
- `serviceTimerDispatch` answers requests from the network.
  `serviceTimerDispatchLocal` answers the app's own windows and needs no login.
  The listener must never call it.
- `serviceTimerDisplay` gives the app the picture for its own screen. The code on
  the screen, the PKCE verifier and tokens never leave through a network route.
- The port is part of the code on the screen and of the mDNS announcement.

| Platform | Where secrets are kept |
| --- | --- |
| Linux | Files that only the kiosk's account can read |
| Windows | `.dat` files, encrypted for the Windows account |
| macOS, Apple TV | Keychain |
| Android TV | Encrypted with a key in Android Keystore |

`node tv-host/build.js <file>` builds the bundle. Add `linux` for the Linux one.
Every app's build does this by itself.

Both Mac apps run in the App Sandbox, which TestFlight requires. `macos/Mac.entitlements`
lets them use the network and nothing else. Debug builds can also use `/private/tmp`,
for test data.

## Linux

`linux/` is one Rust program. `linux/build.rs` puts the bundle into it, so a
kiosk needs no Node.js.

| Folder | Role |
| --- | --- |
| `linux/src/host/` | Runs the bundle on its own thread, and gives it storage, TLS, HTTPS, Bluetooth, mDNS and time |
| `linux/src/ui/` | The kiosk screen and the settings, with GTK 4 and libadwaita |
| `tv-host/linux/` | TV power, restart schedule, network setup and updates, only in the Linux bundle |
| `linux/data/` | Desktop entry, systemd units, session script and polkit rules |

- The bridge has one more call than on other platforms: `TVNative.run(name, json)`
  starts a program and returns a promise. `linux/src/host/commands.rs` has the
  complete list of programs with their arguments. There is no shell, and a value
  from a request is only ever one checked argument.
- The listener has the same limits as `apple/Host/HostRuntime.swift`, and passes on
  only `/api/` requests.
- `tv-host/linux/network.js` decides when a phone may choose the network. The
  rules are in [NETWORK-SETUP.md](NETWORK-SETUP.md). Bluetooth carries the same
  TLS connection as the network, so a request takes the same way through
  `linux/src/host/server.rs` with the same limits.
- TLS uses rustls with AWS-LC. It picks X25519MLKEM768 whenever a client offers
  it, in any position. Outgoing HTTPS offers it first.
- Files keep the names of older releases (`config.json`,
  `config.json.pco-credentials`, `config.json.timer.json`, `tls/`).

## Build the TV apps

GitHub Actions builds and tests every app. To build a TV app yourself, first run
`npm ci` in the root folder.

**Android TV** needs Flutter and Android SDK 37. In a fresh clone, run
`flutter pub get` in `mobile/` and one Flutter Android build, which creates the
Gradle launcher. Then, in `mobile/android`:

```sh
./gradlew :tv:assembleRelease :tv:bundleRelease
```

The unsigned files are in `mobile/build/tv/outputs/`.

**Apple TV:** open `tvos/ServiceTimerTV.xcodeproj` and build the `ServiceTimerTV`
scheme. For a simulator, on the command line:

```sh
xcodebuild -project tvos/ServiceTimerTV.xcodeproj -scheme ServiceTimerTV \
  -configuration Release -sdk appletvsimulator \
  -destination 'generic/platform=tvOS Simulator' ENABLE_USER_SCRIPT_SANDBOXING=NO \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Automatic build
```

The simulator needs this local signing, or the keychain does not work. For an
unsigned archive for a device, run `mobile/tool/build-release.sh apple`.

## Test without a church or a real network

`node tools/fixture-kiosk.js 18457 18456` runs a whole kiosk with synthetic plans on
this computer only. TVs and apps connect to port 18456 with HTTPS, and 18457 is for
the local operator.

Test builds of the apps read these variables. Release builds do not have them.

| Variable | Builds | Effect |
| --- | --- | --- |
| `SERVICE_TIMER_QA_DATA=<folder>` | Linux, macOS, Windows | Uses this folder for all data. Linux and macOS also listen on this computer only |
| `SERVICE_TIMER_QA_SYNTHETIC_PCO=1` | Linux, macOS, Windows, Apple TV | A synthetic church instead of Planning Center |
| `SERVICE_TIMER_QA_NETWORK=<file>` | Linux | The lines of the file, such as `wlan0 192.0.2.4`, stand in for the network cards |
| `SERVICE_TIMER_QA_WITHOUT=<card>` | Linux | This network card does not count |
| `SERVICE_TIMER_QA_LOCAL_HOST=1` | Apple TV | Ignores a saved external kiosk, so the TV starts as a kiosk |
| `SERVICE_TIMER_QA_ADDRESS`, `_FINGERPRINT`, `_CODE` | Apple TV | Follow this kiosk without typing |

For the Apple TV simulator, put `SIMCTL_CHILD_` before the name. On Android TV,
start the QA activity with `--ez qaSyntheticPco true`. In the synthetic church, the
code from Planning Center is always `fixture-code`.

| Check | Covers |
| --- | --- |
| `npm test` | The shared logic and the bundle of every kiosk, with a fake platform |
| `linux/qa/drive.py` | The real Linux app: setup, sign-in, timer, every settings page and no network |
| `linux/qa/radio.py` | Network setup over real BlueZ and NetworkManager with virtual radios |
| `cd mobile && flutter test` | The phone app. See [mobile/README.md](../mobile/README.md) |

These checks do not replace real phones, TVs and networks.
[DEPLOYMENT.md](DEPLOYMENT.md) lists what to try on real devices.
