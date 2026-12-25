# Mobile rebuild roadmap

> [!NOTE]
> Old record. The Express server it names is gone.

1. Preserve the Java controller and document the existing JSON API and certificate pairing flow.
2. Implement a shared Dart client with exact certificate identity checks, secure per-kiosk sessions, timer models, and reconnect-safe request coordination.
3. Implement Android DNS-SD/Keystore and iOS Bonjour/Keychain bridges, including local-network permissions and active-screen behavior.
4. Build responsive Flutter discovery, pairing, login, timer, services, scheduling, and settings screens with accessible controls.
5. Add automated model, network, controller and widget tests. Run formatting, static analysis, and both platform builds.
6. Smoke-test each available simulator, report remaining physical-device/LAN checks, and keep the Java reference until parity is accepted.

The existing Node/Express API remains the source of truth. No cloud service or public distribution is required.

## Completion status

- Steps 1–5 complete: Flutter code and platform bridges, mobile feature parity, secure storage and migration, responsive UI, unit and widget coverage, and reproducible builds.
- Step 6 simulator verification complete: Android API 36 and iOS 27.2 passed integration tests against the real Express API using synthetic display and Planning Center fixtures. Android legacy migration and both native recovery implementations were exercised. Normal debug applications also launched on both simulators.
- Release compilation complete: Android AAB and unsigned iOS device application built.
- Production readiness checks remain: physical Android/iOS devices, live LAN DNS-SD and permission behavior, real kiosk and Planning Center pilot, physical screen-reader and performance verification, and owner-managed release signing.
- Independent Claude review and corrections recorded in `REVIEW.md` and `REVIEW-MANIFESTS.txt`.

The owner requested that all initial visual decisions be treated as functional mockups. Astra subsequently rebuilt the visual identity, responsive screens, countdown console, navigation, service and settings panels, accessibility behavior, and platform launch assets independently. The revised UI passed 17 Flutter tests and the full 21-state screenshot walkthrough on each platform. The earlier native integration and release compilation checks covered the unchanged core and the previous UI. Final visual acceptance and reviewer testing are pending.

## Operator enhancements (v0.6.0)

Twenty owner-approved mobile improvements build on the Astra interface: focus mode, haptics, control lock, customizable increments, timeline, observer view, widgets, onboarding, demo, search and filters, favorites, appearance, landscape, accessibility, connection quality, reconnection, biometrics, diagnostics, adaptive polling, and localization. The existing API is unchanged. The live timer only supports whole-minute increments; subminute controls are available in the isolated demo. Home-screen widgets display an explicitly shared latest snapshot and cannot advance the server timer or perform live background polling. Physical-device testing and distribution signing remain necessary before production rollout.
