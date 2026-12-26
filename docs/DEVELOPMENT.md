# How the kiosks are built

For people who change the code. Start with [AGENTS.md](../AGENTS.md), which has the
rules, the folder list and the workflows.

The [Apple CI workflow](../.github/workflows/apple.yml) runs the Mac checks on
macOS 15 Intel with Xcode 26.3 and the Apple TV checks on macOS 26 Intel.
The Intel runners avoid the ARM64 capacity constraints. The Mac UI tests have
hit accessibility query timeouts on macOS 26 Intel.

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
- The native bridge supplies `elapsedMs` for measuring intervals. It must
  advance during sleep and ignore wall-clock changes. Its origin need only
  stay the same while the host is running. Display connections and one-time
  TV setup codes expire by this clock.
- The port is part of the code on the screen and of the mDNS announcement.

| Platform | Where secrets are kept |
| --- | --- |
| Linux | Files that only the kiosk's account can read |
| Windows | `.dat` files, encrypted for the Windows account |
| macOS, Apple TV | Keychain |
| Android TV | Encrypted with a key in Android Keystore |

`node tv-host/build.js <file>` builds the minified bundle. Add `linux` for the
Linux one. Every app's build does this by itself. The file includes the QR
generator's license and, where used, the bcryptjs license.

Windows runs `node design/icons.js <folder> kiosk --ico-only` (or `remote`)
to draw just its executable and tray icon. Omit `--ico-only` to also generate
the Mac icon. The Linux build uses `node design/icons.js <folder> linux`.

Linux, Windows and Android TV release builds append `--release` to omit the
synthetic Planning Center and TV demo responses. The Linux and Windows installers
check for test data before packaging. Android TV generates separate assets for
each build variant, so building debug and release together keeps the test data
in the debug app only.

### Apple cue bridge

The Mac and Apple TV hosts use a dedicated ephemeral URL session and return
results to JavaScriptCore on its serial queue. Stopping a host cancels its
cue clock. A late network reply cannot update a replacement host. Check the
request builder and synthetic HTTP responses without an Apple device:

```sh
swiftc apple/Host/PresenterOutput.swift tools/check-presenter.swift -o node_modules/check-presenter
node_modules/check-presenter
```

When several operators open the plan picker or import at once, the kiosk shares
the current Planning Center catalog request. It discards the result after
answering, so reopening the picker will reflect changes to the plans.

Removing a loaded service saves the service list before closing the timer.
If saving history fails, the kiosk tries to restore the list. Each file is
replaced separately. A power loss between the writes can leave the timer
running with no saved entry. Import the plan again to restore the entry.

The Mac remote uses the network round trip to estimate the age of playback
replies. Loading a plan can include a long import. If a poll overlaps a load,
the remote reads the timer again so a late response cannot rewind playback.
Automatic transitions can keep the same revision.

Both Mac apps run in the App Sandbox, which TestFlight requires. `macos/Mac.entitlements`
lets them use the network and nothing else. Debug builds can also use `/private/tmp`,
for test data.

## Languages

The display bundle reads `TVNativeLanguage` on each local snapshot. Set it to
`es` for Spanish or `en` for English before running the bundle. A following TV
selects its own language with `Accept-Language`. English is the fallback.
Keep the display's wording in `server/display-view.js` and add Spanish entries
to `server/display-es.json`. Do not translate imported names, item titles or cues.

For known failures the host can return `localizedError` alongside `error` and
`code`. Use it for display only. The settings window uses the host language and
network requests use their own `Accept-Language`. Localization leaves shared
responses unchanged. Add new errors to `server/errors-es.json` and the
[phone catalog](../mobile/README.md#phone-and-android-languages) for phones
paired to earlier hosts. Timer events mark a local actor with `local: true` so
apps can label it without guessing from the username. Check the catalogs and
the bundled runtime with `node --test test/localization.test.js test/tv-host-runtime.test.js`.

## Linux

`linux/` is one Rust program. `linux/build.rs` puts the bundle into it, so a
kiosk needs no Node.js.

| Folder | Role |
| --- | --- |
| `linux/src/host/` | Runs the bundle on its own thread, and gives it storage, TLS, HTTPS, Bluetooth, mDNS and time |
| `linux/src/ui/` | The kiosk screen and the settings, with GTK 4 and libadwaita |
| `tv-host/linux/` | TV power, restart schedule, network setup and updates, only in the Linux bundle |
| `linux/data/` | Desktop entry, systemd units, session script and polkit rules |

- The host, kiosk screen and timer controls use `CLOCK_BOOTTIME`. After
  suspend, the windows count the time asleep when they update a running
  countdown or expire pairing symbols between snapshots.
- `TVNative.run(name, json)` runs slow work on a separate thread and returns
  a promise. `linux/src/host/commands.rs` has the
  complete list of programs with their arguments. There is no shell, and a value
  from a request is only ever one checked argument.
- The host checks `serviceTimerCueTick` every 250 ms, even without a screen.
  `TVNative.cueHttp(address, port, method, path, body)` uses a separate HTTP
  client on a worker thread. `linux/src/host/cues.rs` checks the private IPv4
  address and the [ProPresenter action](CUES-PLAN.md#propresenter). It sends no
  credentials, skips proxies, refuses redirects and gives up after two seconds.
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

### Build a Linux package

Build on the target architecture. From a clean checkout use Node 24 and npm,
Rust 1.92 or newer with Cargo, a C/C++ build toolchain, pkg-config and the
GTK and libadwaita development headers. On Ubuntu 24.04 the Linux workflow
uses `libgtk-4-dev`, `libadwaita-1-dev` and `dpkg-dev` for the package job.

Run from the repository root with Cargo's normal target directory and no
QA features. The build script bundles the JavaScript host using esbuild,
so include the locked dev dependencies even on a build server.

```bash
npm ci --include=dev
cargo build --release --locked --manifest-path linux/Cargo.toml
bash linux/build-deb.sh out
dpkg-deb --info out/service-timer_*.deb
```

Use an empty output directory for a single package. The file name contains
the app version and `dpkg --print-architecture`. The package includes the
systemd units, session, installer and `service-timer-status` helper. Building
it leaves the host unchanged apart from build output and caches. See
[installing a local package](SETUP.md#use-a-local-package).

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
the local operator. All four plans include items and service times. In the
first Weekend plan, the rehearsal starts 30 seconds before the fixture starts,
and the service starts two minutes after. The second plan includes a pre-service
countdown and a walk-out item. The Midweek plan has an untimed note.

Run the operator journeys on their own in a shell that expands wildcards with
`node --test test/e2e-*.test.js test/fixture-kiosk.test.js`. These tests build
the bundles and use synthetic clients, local sockets and simulated devices.
The HTTPS rehearsal uses the fixture certificate and a loopback listener.
Other tests dispatch directly into the bundle to control time, interrupt saves
and pause responses between two operators' commands.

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

## Compare kiosk performance

Run these synthetic checks from the root of each checkout after `npm ci`.
Use the same Node version and the same scripts for both runs. If the older
checkout predates the scripts, point `node` at their absolute paths in the
newer one. Each script loads the code from the current working directory.

```sh
node tools/bench-host.js
node --min-semi-space-size=8 --max-semi-space-size=8 tools/bench-timer.js
node tools/bench-history.js
node --expose-gc tools/bench-import.js
```

- The host check measures both bundle sizes and polls a Linux host through
  a simulated native bridge with 20 TVs.
- The timer check separates display reads, controller polls and polls including
  JSON encoding. The flags keep the young generation size comparable across runs.
- The history check uses a prepared schedule and excludes disk writes.
- The import check samples live heap between pages after garbage collection.
  It also times selection from an in-memory catalog, excluding network delays.

Compare repeated runs on the same machine. Native engines and devices can
have different timings. Keep wall-clock thresholds out of the test suite.
