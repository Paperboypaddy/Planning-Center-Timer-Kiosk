# Service Timer production suite

> [!NOTE]
> Old record for version 0.7 of the phone app.

The v0.7 follow-up is based on merged mobile v0.6.0 (`cb60161`). The kiosk owns the live clock and service state; phone/watch clients must use the existing certificate-verified session path and revision-checked commands. No production rollout is part of this work.

| # | Capability | Acceptance evidence |
| --- | --- | --- |
| 1 | Multi-kiosk dashboard | Monitor independent paired kiosks concurrently; no credentials or commands cross identities. |
| 2 | Pre-service checklist | Current connectivity, TV, loaded plan and published start status, with actionable results. |
| 3 | Schedule variance | Server-derived expected start/finish vs actual timing, including holds and manual changes. |
| 4 | Exact durations | Live second-granularity command validated by server with revision guard. |
| 5 | Imported rehearsal | Fetch/choose current plans, run locally without live mutations or widget export. |
| 6 | Watches | Installable Apple Watch and Wear OS clients, verified paired-phone control and timer synchronization; disclose hardware/signing gaps. |
| 7 | Lock-screen countdowns | iOS Live Activity, Android ongoing notification, explicit enablement and stale-state semantics. |
| 8 | Emergency hold | Atomic pause, persistent hold and explicit release, visible on TV and mobile. |
| 9 | Stage cues | Authorized bounded text cues shown safely on TV and clearable. |
| 10 | Operator attribution | Server-authenticated identity and timestamps in recent durable events. |
| 11 | Roles | Administrator-managed accounts; server denies disallowed actions for viewers/operators. |
| 12 | Undo | Restore previous compatible timer state with revision validation, avoiding stale writes. |
| 13 | History and analytics | Persist service-run timing, report planned vs actual durations and learn after restart. |
| 14 | Plan changes | Fetch plan, compare canonical fingerprint against loaded revision, expose preview. |
| 15 | Reminders | Native scheduled local notifications, permission handling and cancel/reschedule. |
| 16 | Custom layouts | Persistent control order/visibility with essential lock/hold controls. |
| 17 | QR pairing | TV QR entry into certificate/symbol pairing, retaining explicit identity verification. |
| 18 | Keyboard/controller shortcuts | Confirmed mapped external key actions, no input capture during data entry, mutation guards. |
| 19 | Diagnostic export | Locally generated redacted report shared explicitly, no secrets. |
| 20 | Names and groups | Device-local names/group assignments with persistent multi-kiosk filters. |

## Implementation order

1. Backend capability contract, role enforcement, timer state transitions, durable journal, plan preview and TV display.
2. Mobile API/controller workflows and UX, including existing-server compatibility.
3. Android/iOS notifications/reminders/QR/diagnostics and watch companion integrations.
4. Test gates, native client and kiosk smoke checks, artifacts and review PR.

## Review evidence

The synthetic fixture uses the same host bundle as the native kiosks and mock Planning Center data, with TLS and native secure storage. No real Planning Center account or live kiosk is required for these checks.

| # | Implementation and verification |
| --- | --- |
| 1 | Dashboard polls each saved kiosk independently with certificate verification. Production Dart test covers two identities/sessions and changed identity handling. |
| 2 | Checklist shows connectivity, TV connection, selected plan, start and freshness in production tools. Real Android integration loads a synthetic service through the kiosk API. |
| 3 | Server variance uses planned starts and predicted finish. Backend tests include manual/scheduled timing; Android integration verifies returned variance. |
| 4 | Duration and adjustment accept seconds, bounded on the server. Backend and Android integration verify a 37-second countdown and a seven-second reduction. |
| 5 | Imported rehearsal runs with an isolated local API and no real kiosk credentials or commands. Dart production test exercises the rehearsal. |
| 6 | Native Wear OS and watchOS clients build, install and launch. Dart tests exercise fresh identity/revision, wrong identity, held and role guards. Paired transport and physical watch verification are separate device checks. |
| 7 | ActivityKit widget and Android notification channel/chronometer compiled with native apps. Native preference and display-payload tests cover opt-in and clearing. |
| 8 | Backend and Android integration exercise hold and release; TV browser verified the held clock and emergency indication. |
| 9 | Backend and Android integration exercise cue/clear; TV browser verified cue text in the rendered DOM. |
| 10 | Backend role/event test asserts authenticated actor, action and timestamp; Android integration reads durable events. |
| 11 | Backend tests verify operator/viewer permissions, role-change revocation and primary admin compatibility. Flutter tests verify viewer cannot issue mutating commands. |
| 12 | Server and Android integration verify restoring a previous duration with revision checks. |
| 13 | Backend tests verify durable history across restart and authoritative segment timing; Android integration reads the completed run history. |
| 14 | Backend verifies a changed plan hash prevents stale load. Android integration reads preview and loads using the verified hash. |
| 15 | Native permission-aware scheduling and cancellation implemented on both phones. Android reschedules pending future alarms after reboot. Dart tests verify preference persistence and scheduling/cancel decisions. |
| 16 | Reorderable controls and hidden panels persist in the device preferences; essential emergency hold remains visible. Dart production test covers persistence. |
| 17 | Local QR route verified by backend and browser; Dart production test verifies locator identity and keeps the existing symbol pairing. Android normal build displays the scan entry and integration exercises existing symbol pairing. |
| 18 | Flutter dispatches native keyboard, media and gamepad keys through the same live command and lock guards. |
| 19 | Dart production test verifies exported diagnostics exclude credentials and addresses. Native share sheet is user-initiated. |
| 20 | Dart production test verifies persisted custom names/groups and independent dashboard sessions. |

Platform limits: watch commands need a connected, active, unlocked phone and a fresh synchronized state. The lock-screen countdowns are local estimates of the last verified state while the app is suspended. Android reminders are best-effort, inexact alarms. Physical HDMI/CEC, live Planning Center accounts, commercial hardware-controller mappings, physical Apple provisioning, and store delivery require their respective devices or accounts.
