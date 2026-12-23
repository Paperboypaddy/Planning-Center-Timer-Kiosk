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
required for the synthetic suite. New changes have not been distributed.

## Local results on 23 December 2026

| Check | Result |
| --- | --- |
| Desktop and shared TV runtime | 124 Node tests passed, zero failures and zero skipped |
| Mobile controllers | Flutter analysis clean and 38 Flutter tests passed |
| Phone and computer together | One additional Flutter contract test passed through import, preview, start and disconnect during local playback |
| First-run screen | Six Chromium layouts passed with synthetic networking |
| Packaging | Shell syntax, desktop dependency comparison, offline production install, Windows dependency dry run, two synthetic first-boot identities and mocked Caddy branches passed |
| Recorded builds | Three Android bundles and two signed Apple archives matched the saved evidence |

The controlled checks cover the app code. They do not establish physical
network behavior, operating system permissions, live identity-provider access
or installation on target operating systems. The Pi staging switch prepares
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

The phone contract uses a test-only Node process, a synthetic certificate,
a real Dart HTTPS client and a simulated authorization session on loopback
port 3001. The setup QR addresses are mapped to loopback. Keep that port
available for the callback during the test. A live browser sign-in and
physical QR camera are separate checks.

With Playwright 1.65.0 and its Chromium browser available locally, set
`NODE_PATH` to the containing node_modules directory if needed and run
`agent-broker run light -- node tools/check-onboarding.js`. This checks
rendered images, screen bounds and overlap at 1024×768, 1280×720 and
1920×1080 in both standard and simulated hotspot mode.

For a desktop dependency audit, copy both root package manifests to a
temporary directory and run `node nix/computer-dependencies.js <directory>`.
The two filtered files at this revision match the files at `0312eab` byte
for byte. A fresh offline production npm install succeeded on those files.
This comparison does not evaluate the Nix module or build the derivation.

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

## Acceptance work requiring a different environment

| Dependency | Pass criteria |
| --- | --- |
| Ubuntu ARM64 and NixOS | Run the fresh install smoke job including the new QR assertion. Verify Caddy starts, the panel works, Chromium connects and the controller can read its public certificate. Run the flake checks on both Linux architectures. |
| Windows and macOS | Build and install on a clean system. Confirm first claim, sign-in, credential persistence, reboot, upgrade without re-pairing and uninstall behavior. Windows packaging and source jobs run on push or manual dispatch, not PR events. |
| Pi hardware | Boot two clean installations, compare fingerprints, test wired bypass and hotspot join, wrong password, restart during handover, second phone, HDMI/CEC and scheduled restart. Verify the service user can manage NetworkManager without interactive prompts. |
| Live phone and kiosk matrix | Test iOS and Android each with Apple TV, Android TV and computer. Verify real scan, sign-in callback, correct organization, import, offline playback, refresh, disconnect, additional pairing and restart. |
| Physical TV remotes and watches | Confirm two presses reveal then open Settings, external-display mode, sleep/wake, multicast rediscovery, Apple Watch and Wear commands, lock-screen freshness, reminders and physical accessibility. |
| Stores and pilot | Recheck both Apple decisions, existing tester membership, Android TV listing and opt-in eligibility. Verify actual installs and upgrades. Run a full rehearsal with two operators, a late start, cue, hold, interrupted LAN, manual timing and automatic follow. Record device models, OS, build, expected and observed results. |

These checks require separate platform access or authorization. No software
publication, branch merge, audience change or live account operation is part
of this local verification.
