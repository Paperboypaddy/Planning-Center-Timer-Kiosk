# Service Timer mobile

Flutter controller for Android and iOS. The local kiosk server owns the service order, timer and Planning Center credentials. The Java controller in `../android` remains the reference during migration.

## Build and test

- Use Flutter 3.50.1 (Dart 3.14), JDK 17, Android SDK 36, and Xcode for iOS. Dependencies are pinned in `pubspec.lock`.
- Android supports API 26 and later; the target SDK is 36. iOS supports iOS 15 and later.
- From this directory run:

```sh
flutter pub get --enforce-lockfile
flutter analyze
flutter test
flutter build apk --debug
flutter build ios --simulator
flutter devices
flutter run -d <device-id>
```

Install the debug APK from `build/app/outputs/flutter-apk/app-debug.apk`. Because its application ID matches the Java preview, updating an existing installation requires the existing signing identity; keep the previous build available during testing. The Flutter version migrates the Java preview pairings and sessions into encrypted storage when installed with the existing signing identity. It removes the plaintext legacy session store only after the encrypted write succeeds. A fresh installation needs pairing and sign-in. iOS clears previous app Keychain kiosk data on a fresh installation (including a one-time reset for Flutter preview installs created before the install marker). If an encrypted store cannot be read, the app preserves it, allows session-only use, and offers a confirmed recovery action that keeps readable pairings and retains a protected backup when available. iOS physical-device builds require a configured signing team. Production distribution requires owner-managed release signing.

## Test on the local network

1. Start the matching kiosk branch with HTTPS and an accessible public certificate. Enable Avahi `_servicetimer._tcp` on port 443 for automatic discovery. On iOS grant Local Network permission when prompted.
2. Connect the phone to the kiosk LAN. Choose a discovered kiosk or enter its HTTPS hostname/IP and optional port.
3. Compare the five pairing symbols with the TV. Confirm before the prompt expires, then use the kiosk account. The first-run flow creates the administrator when necessary.
4. Choose or import a Planning Center service. Confirm loading. Verify start/pause, reset, back/next, arbitrary item selection, ±1 minute, schedule following, display preferences, idle and TV identification.
5. Test loss of Wi-Fi, background/resume, multiple phones, a changed kiosk IP and certificate replacement. Confirm that playback stays on the kiosk and a changed leaf requires a new pairing.
6. Repeat on a real Android phone and iPhone; simulator LAN and multicast behavior can differ from physical devices.

## Architecture

`lib/src/models.dart` contains the pairing algorithm and timer model. `api.dart` verifies TLS certificate possession without an HTTP request and uses an isolated TLS trust context with the paired certificate identity for every request. `controller.dart` coordinates discovery, secure saved devices, requests, timer polling, lifecycle and reconnect. `main.dart` hosts the Flutter app and `lib/ui/` contains the responsive screens, design system, and dialogs.

Android uses NsdManager and Android Keystore-backed AES-GCM storage. iOS uses Bonjour and device-only Keychain storage. Both use a narrow Flutter platform bridge. Sessions never leave the device except as the intended HTTPS session cookie. Pairing verifies the server identity and does not perform authentication. Certificate rotation requires fresh verification.

The app uses the existing `/api/pairing/start`, `/api/pairing/finish`, `/api/auth/*`, `/api/state`, `/api/timer`, `/api/pco/plans`, `/api/pco/import` and `/api/deselect` endpoints. It extrapolates the countdown using monotonic time and sends the current revision and item index with commands. It does not retry an unconfirmed mutation automatically.

The automated suite uses fake controllers, plus loopback TLS tests with synthetic self-signed fixtures. The fixture keys are deliberately public test data and must never be used for a kiosk.

## Simulator integration test

The real Express server can be exercised with a synthetic Planning Center and TV simulator. From the repository root, install the server dependencies using `npm ci`, then run `node mobile/tool/simulator_kiosk.js` in a terminal. It binds only to loopback and uses a temporary config.

In a second terminal, from `mobile/`:

```sh
adb -s <emulator-id> reverse tcp:18443 tcp:18443
flutter test integration_test/simulator_test.dart -d <emulator-id>
adb -s <emulator-id> reverse --remove tcp:18443
flutter test integration_test/simulator_test.dart -d <ios-simulator-id>
```

Stop the synthetic kiosk with Ctrl-C when finished. Restart the fixture before each run to exercise first-run account creation and fresh plan import. The test uses the native Keystore/Keychain and verifies pairing, login, persistence, import, scheduling, playback, display settings, logout and unpairing.

To exercise migration on a disposable Android emulator, install a debug Service Timer APK first and run `python3 tool/seed_legacy_test.py <emulator-id>`. With the synthetic kiosk running and `adb reverse` configured, run `flutter test integration_test/simulator_test.dart -d <emulator-id> --dart-define=VERIFY_LEGACY_MIGRATION=true`. The seed uses only synthetic values and refuses to overwrite an existing nonempty Java store. The Flutter integration runner may uninstall its test app during teardown.

For release compilation without publishing, run `flutter build appbundle --release` and `flutter build ios --release --no-codesign`. Use the normal Flutter build commands so the Android generated plugin registry is regenerated for each build mode. Physical-device installation requires the owner's signing setup.
