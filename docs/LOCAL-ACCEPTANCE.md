# Service Timer integration and acceptance

## Source and scope

The local branch `codex/kiosk-integration` descends directly from the signed
Apple review source `508d2d6`. Its history includes countdown modes
`53b0c07`, native TV displays `cbce377`, standalone TV hosts `0cb0804`,
beta preparation `4b8b7a2` and mobile QR beta `42c486c`. The separate
`2ab49a8` preparation branch is preserved. The two original design proposals
were copied verbatim in `e737c73`. They describe the project before this
integration. The SaaS proposal remains a later, optional initiative.

No generated store binaries, API credentials or live service data are
required for the synthetic suite. The store records below describe the original acceptance run. Check the PR for subsequent testing releases.

## Local results on 23 December 2026

| Check | Result |
| --- | --- |
| Desktop and shared TV runtime | 125 Node test entries passed on Node 20.19.0 (including helper files), zero failures and zero skipped |
| Mobile controllers | Flutter analysis clean and 38 Flutter tests passed |
| Phone and kiosk together | Three additional Flutter contracts passed through import, preview, start and disconnect during playback on computer, simulated Pi hotspot and shared TV runtime |
| Ubuntu 24.04 ARM64 | Fresh local VM passed install, autologin, control and Caddy services, QR identity and Chromium connection with one tab and no reboot at `3777dd0` |
| Windows | Unsigned x64 portable build passed the PE header checks. The packaged app archive matched the version, icon, certificate helper, main script, server and public files. |
| macOS | Both property lists, panel launcher syntax, repeat certificate provisioning and a real loopback HTTPS proxy passed with Caddy 2.11.9 |
| Nix | Formatting passed with nixfmt 1.5.0. Both package and module checks built on ARM64 and emulated x86_64 at `4a2b525`. |
| First-run screen | Six Chromium layouts passed with synthetic networking |
| Packaging | Shell syntax, desktop dependency comparison, offline production install, two synthetic first-boot identities and mocked Caddy branches passed |
| Recorded builds | Three Android bundles and two signed Apple archives matched the saved evidence |

The controlled checks cover the app code. They do not establish physical
network behavior, operating system permissions, live identity-provider access
or installation on physical systems. The Pi staging switch prepares
the kiosk portion of a clean template. No bootable disk image was produced.

## Local verification

Use Node 20 or newer, the locked Flutter toolchain and the local resource
broker for shared-machine work. Run these from a fresh checkout of this
branch. Use offline dependency resolution when the cache is populated.

```sh
agent-broker run io-heavy -- npm ci --offline --no-audit --no-fund
agent-broker run light -- node --test --test-concurrency=1
for script in kiosk/*.sh .github/scripts/install-test.sh; do bash -n "$script" || exit 1; done
(cd app && agent-broker run io-heavy -- npm ci --offline --dry-run --ignore-scripts --no-audit --no-fund)
(cd mobile && agent-broker run memory-heavy -- bash -ec '
  flutter pub get --offline
  flutter analyze --no-pub
  flutter test --no-pub --concurrency=1 -r expanded
  flutter test --no-pub tool/computer_contract_test.dart -r expanded
')
```

Each phone contract uses a test-only Node process, a synthetic certificate,
a real Dart HTTPS client and a simulated authorization session on loopback
port 3001. The setup QR addresses are mapped to loopback. Keep that port
available for the callback during the test. A live browser sign-in and
physical QR camera are separate checks. The Pi variant simulates NetworkManager
and reopens the saved pairing before sign-in. The TV variant bundles the same
JavaScript as the two TV applications and substitutes the native bridge,
including storage and provider responses. All three use the Flutter controller.

With Playwright 1.65.0 and its Chromium browser available locally, set
`NODE_PATH` to the containing node_modules directory if needed and run
`agent-broker run light -- node tools/check-onboarding.js`. This checks
rendered images, screen bounds and overlap at 1024×768, 1280×720 and
1920×1080 in both standard and simulated hotspot mode.

For a desktop dependency audit, copy both root package manifests to a
temporary directory and run `node nix/computer-dependencies.js <directory>`.
The two filtered files at this revision match the files at `0312eab` byte
for byte. A fresh offline production npm install succeeded on those files.
The separate guest check below also evaluates the module and builds the package.

## Platform checks

On macOS, use a local Caddy binary and run the following in the checkout.

```sh
agent-broker run light -- node tools/check-macos.js "$(command -v caddy)"
nixfmt --check flake.nix nix/*.nix
```

The Caddy check uses an isolated home, loopback, an ephemeral port and a
test server. It does not register a login item. The panel launcher is syntax
checked without opening the browser.

For the unsigned Windows check use a disposable checkout. On Apple Silicon
the bundled Intel makensis cannot run without translation. I used an extracted
ARM64 Homebrew makensis 3.13 bottle in scratch, with its share/nsis directory
copied to a temporary NSIS directory, bin/makensis copied to mac/makensis
there, and elevate.exe from electron-builder's NSIS 3.0.4.1 cache at its root.
Point ELECTRON_BUILDER_NSIS_DIR at that directory. Use a clean environment
with no signing or publishing credentials.

```sh
node installer/windows/stage.js
(cd app && agent-broker run io-heavy -- npm ci --ignore-scripts --no-audit --no-fund &&
  agent-broker run io-heavy -- env CSC_IDENTITY_AUTO_DISCOVERY=false \
    node node_modules/electron-builder/cli.js --win portable --x64 --publish never \
    -c.win.signAndEditExecutable=false -c.npmRebuild=false)
node installer/windows/verify.js
```

The normal Windows build script uses the same staging and verification steps.
It additionally edits the executable and builds the Inno installer on Windows.
The cross-build omits these steps. The verifier extracts the embedded
app.asar, compares it byte for byte with the unpacked archive and checks the
packaged files against the source tree.

On Apple Silicon, use QEMU with HVF, coreutils timeout and the official
Ubuntu Noble ARM64 server image in a local scratch directory. Save its matching
SHA256SUMS line as `checksums`. The tested image digest is
`988fa609ca9078ab9374d7574adb0c86ff108340a1afd24e1131018dcf9fb6c5`.
The guest reads the committed desktop source at HEAD. Its overlay and console stay in
scratch. No ports are forwarded. The guest needs network access for packages.

```sh
agent-broker run memory-heavy simulator -- tools/ubuntu-smoke.sh "$scratch"
agent-broker run memory-heavy simulator -- tools/ubuntu-smoke.sh "$scratch" nix
```

The first installer rehearsal stopped during dummy X setup when a login prompt
appeared on the serial console. The repeat used a fresh overlay, stopped the
serial login service, enabled APT retries and captured package failures.
It passed the repository install assertions. The separate Nix mode uses a
clean guest with Nix 2.30.2, the repository flake lock and a temporary store.
ARM64 passed flake check. The original Noble QEMU 8.2 emulator crashed
starting x86_64 Node. A fresh guest using the standalone QEMU 10.2.1
binary from Ubuntu Resolute passed the x86_64 package and module builds too.
Only desktop inputs are exported into each guest. Neither runs a NixOS desktop.

## Recorded beta evidence

Run `agent-broker run io-heavy -- python3 tools/verify-beta.py /Volumes/Ugreen`
on the artifact Mac. The check is offline and reads the signed archives and
their saved delivery reports. It verifies archive integrity and hashes, Android
track and package readbacks and Apple component versions. It cannot establish
current store status or installation on a tester device.

| Product | Recorded build | Last saved delivery evidence |
| --- | --- | --- |
| Android phone | 0.7.1 (8) | Internal track completed |
| Wear OS | 0.7.1 (100008) | Wear internal track completed |
| Android TV | 0.1.0 (1) | Internal track completed, one tester recorded |
| iPhone, widget, Apple Watch | 0.7.2 (9) | External review submitted |
| Apple TV | 0.1.1 (2) | External review submitted |

All five archived builds matched the saved reports. The Android TV app
sources at the QR beta descend from the TV host commit. Build-time signing
inputs were kept outside Git. The approval, reviewer contact and tester
records remain in their original systems.

## Remaining work in dependency order

1. **Partial — installation and recovery.** Ubuntu installation, Nix package
   checks, the unsigned Windows portable build and the temporary Mac proxy
   passed. Run the native platform checks below before field use.
2. **Blocked on authorized equipment and accounts — onboarding.** Use an
   approved Services account and the intended phone and kiosk builds. Verify
   the first phone can reach a running plan and a second can join it.
3. **Blocked on devices and distribution approval — pilot.** Rehearse before
   expanding any audience. Previously recorded beta delivery does not include
   the new computer and Pi work.

### Acceptance criteria by environment

| Dependency | Pass criteria |
| --- | --- |
| NixOS | Confirm on-system boot into Cage, QR certificate permissions and automatic startup on both architectures. |
| Windows and macOS | Build and install on a clean system. Confirm first claim, sign-in, credential persistence, reboot, upgrade without re-pairing and uninstall behavior. Windows packaging and source jobs run on push or manual dispatch, not PR events. |
| Pi hardware | Boot two clean installations, compare fingerprints, test wired bypass and hotspot join, wrong password, restart during handover, second phone, HDMI/CEC and scheduled restart. Verify the service user can manage NetworkManager without interactive prompts. |
| Live phone and kiosk matrix | Test iOS and Android each with Apple TV, Android TV and computer. Verify real scan, sign-in callback, correct organization, import, offline playback, refresh, disconnect, additional pairing and restart. |
| Physical TV remotes and watches | Confirm two presses reveal then open Settings, external-display mode, sleep/wake, multicast rediscovery, Apple Watch and Wear commands, lock-screen freshness, reminders and physical accessibility. |
| Stores and pilot | Recheck both Apple decisions, existing tester membership, Android TV listing and opt-in eligibility. Verify actual installs and upgrades. Run a full rehearsal with two operators, a late start, cue, hold, interrupted LAN, manual timing and automatic follow. Record device models, OS, build, expected and observed results. |

These checks require separate platform access or authorization. No software
publication, branch merge, audience change or live account operation is part
of this local verification.
