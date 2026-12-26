# Service Timer mobile

Flutter controller for Android and iOS. The kiosk owns the service order, timer and Planning Center credentials. The older Java app in `../android` is kept only to test moving its data to this app.

## Build and test

Use `tool/build-release.sh` for device builds. It installs locked dependencies and builds production bundles. Xcode Run and Archive use Release, while Test uses Debug. For Flutter simulator work, explicitly select Debug. Use `flutter run --release` only with a configured signing identity on a development device. Do not replace a Play or TestFlight installation with a local build.

- Use Flutter 3.50.1 (Dart 3.14), JDK 17, Android SDK 37, and Xcode for iOS. Dependencies are pinned in `pubspec.lock`.
- Android supports API 26 and later; the target SDK is 36. iOS supports iOS 15 and later.
- Run `android/test.sh` from this directory for the native Java unit tests. They need only JDK 17 or later.
- From this directory run:

```sh
flutter pub get --enforce-lockfile
flutter analyze
flutter test
flutter build appbundle --release
flutter build ios --release --no-codesign  # macOS only
```

Use the signed Play testing release on devices. Because its application ID matches the Java preview, updating an existing installation requires the existing signing identity; keep the previous build available during testing. The Flutter version migrates the Java preview pairings and sessions into encrypted storage when installed with the existing signing identity. It removes the plaintext legacy session store only after the encrypted write succeeds. A fresh installation needs pairing and sign-in. iOS clears previous app Keychain kiosk data on a fresh installation (including a one-time reset for Flutter preview installs created before the install marker). If an encrypted store cannot be read, the app preserves it, allows session-only use, and offers a confirmed recovery action that keeps readable pairings and retains a protected backup when available. iOS physical-device builds require a configured signing team. Production distribution requires owner-managed release signing.

## GitHub Android APKs

Run **Android APK** from the repository’s **Actions** tab to download an installable debug APK from the run’s **Artifacts** section. Pull requests that change the workflow or mobile app also build the debug APK. Publishing a GitHub release or prerelease builds the phone APK from its tag and attaches `ServiceTimer-Android.apk` to that release.

Before publishing, configure these GitHub Actions repository secrets:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64-encoded contents of the Android signing keystore |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Alias of the signing key in the keystore |
| `ANDROID_KEY_PASSWORD` | Signing key password |

Keep the same signing key across GitHub releases and increment the Android version code (the number after `+` in `pubspec.yaml`) for each update. Android requires the installed app and its update to share a signing identity. If Google Play signs the installed copy with a different key, the GitHub APK cannot update that copy in place.

## Automatic store uploads

The **Store uploads** workflow (`.github/workflows/stores.yml`) builds, signs and uploads every app to testers. It runs for each published release, or from the **Actions** tab. It never publishes to the public.

| App | Goes to |
| --- | --- |
| iPhone, with its widget and watch app | TestFlight, one internal group and, if set, one external group |
| Apple TV | The same |
| Mac remote | The same groups as the iPhone app. Both are one app at Apple |
| Mac kiosk | The same groups as the Apple TV app. Both are one app at Apple |
| Android phone and Wear OS | Google Play, `internal` and `wear:internal` |
| Android TV | Google Play, `internal` |

Build numbers go up by themselves. The version that people see (`version` in `pubspec.yaml`, `versionName` for the TV and watch, `MARKETING_VERSION` for Apple) is changed by hand, and Apple requires a new one after a version is public.

Each store needs only its own keys. To turn uploads on, create an environment named `stores` in the repository settings, under **Environments**, and limit it to the release tags and `main`. Add these to it:

| Variable | Value |
| --- | --- |
| `STORE_UPLOADS` | The stores to upload to: `google`, `apple` or `google apple`. Without it, the workflow does nothing |
| `TESTFLIGHT_GROUP`, `TESTFLIGHT_TV_GROUP` | Names of the internal TestFlight groups |
| `TESTFLIGHT_EXTERNAL_GROUP`, `TESTFLIGHT_TV_EXTERNAL_GROUP` | Optional. Names of external groups. Each build is then also sent to Apple's beta review, and those testers get it once Apple approves it |

| Secret | Value |
| --- | --- |
| `PLAY_KEYSTORE_BASE64`, `PLAY_KEYSTORE_PASSWORD`, `PLAY_KEY_ALIAS` | The Google Play upload key. One password for the store and the key |
| `GOOGLE_SERVICE_ACCOUNT` | JSON key of a service account that may release to testing tracks |
| `APPLE_CERTIFICATE_BASE64`, `APPLE_CERTIFICATE_PASSWORD` | The Apple Distribution certificate as a `.p12` file |
| `APPLE_INSTALLER_BASE64`, `APPLE_INSTALLER_PASSWORD` | The Mac installer certificate (`MAC_INSTALLER_DISTRIBUTION`) as a `.p12` file |
| `APPLE_PROFILES_BASE64` | A zip of the App Store profiles for the iPhone app, its widget, the watch app and the TV app |
| `APPLE_MAC_PROFILES_BASE64` | The same for both Mac apps. One secret would be too small for all |
| `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_PRIVATE_KEY` | An App Store Connect API key |

`tool/store-apple.sh phone 1 --no-upload` tests the Apple signing on a Mac that has the certificate. `test/stores.test.js` covers the store requests.

## Test on the local network

1. Start a kiosk on the same network. It announces itself as `_servicetimer._tcp`. The [HTTPS port varies by platform](../docs/DEVELOPMENT.md#one-bundle-five-kiosks). Use the port the kiosk actually shows. On iOS grant Local Network permission when prompted.
2. Connect the phone to the kiosk LAN. On a fresh kiosk use **Scan kiosk QR** and check the address that the app shows, and create the administrator. Then tap **Sign in to Planning Center** and choose a service. A Linux kiosk without a network gets its Wi-Fi first; see [below](#give-a-kiosk-its-wi-fi).
3. For a configured kiosk choose a discovered device or enter its HTTPS address. Compare the five pairing symbols with the TV and sign in.
4. Choose or import a Planning Center service. Confirm loading. Verify start/pause, reset, back/next, arbitrary item selection, ±1 minute, schedule following, display preferences, idle and TV identification.
5. Test loss of Wi-Fi, background/resume, multiple phones, a changed kiosk IP and certificate replacement. Confirm that playback stays on the kiosk and a changed leaf requires a new pairing.
6. Repeat on a real Android phone and iPhone; simulator LAN and multicast behavior can differ from physical devices.

## Give a kiosk its Wi-Fi

A computer that is only a kiosk offers this when it has no network. The rules and the messages are in [Getting a kiosk onto a network](../docs/NETWORK-SETUP.md).

- **With a screen:** tap **Scan kiosk QR**. The app connects over Bluetooth, shows the networks that the kiosk sees and asks for the password. It then continues with the administrator, Planning Center and a service. A kiosk that already has an administrator needs no password for this.
- **Without Bluetooth:** the kiosk opens its own setup Wi-Fi. Join it with the phone's camera, then scan the second code in the app. The setup Wi-Fi closes when the kiosk joins the chosen network, so the phone has to join that network too. The app then finds the kiosk by itself. If the kiosk could not join, its setup Wi-Fi returns and the app shows why.
- **Pairing:** none is needed. If an iPhone asks to pair with the kiosk, tap **Cancel**.
- **Without a screen:** tap **Set up a kiosk without a screen** next to the kiosk. A new kiosk accepts this for 15 minutes after it starts. For a kiosk with an administrator, the app asks for that account first, and only on a phone that has used the kiosk before.
- **A paired kiosk that does not answer:** tap it in the list to scan its code or to find it nearby.

`BluetoothBridge.swift` and `BluetoothBridge.kt` carry bytes to and from the kiosk and decide nothing. `lib/src/bluetooth.dart` opens a listener on `127.0.0.1` and passes its bytes through, so the ordinary pinned TLS client in `api.dart` does the rest. That address is never saved. `lib/src/network_setup.dart` has the flow. When the phone can reach the kiosk on its network, the app closes Bluetooth. If a Bluetooth transfer fails or notifications stop on iPhone, the app drops that connection and tries to reconnect on the next request.

If Android cannot start a Bluetooth connection, the phone reports the failure immediately so you can retry. The phone asks for Bluetooth permission at the first use. Android 11 and older ask for the location instead, because they allow no Bluetooth search without it. The app never reads the location. Bluetooth hardware is optional. The app does not log or save Wi-Fi passwords or the tokens in a code.

If Android reports a failed Bluetooth write, the phone closes that link. Stay beside the kiosk and try again. The next request opens a new connection. The phone does not resend the failed request by itself.

The tests cover the bridge with a fake radio and real TLS, and every step with fake kiosks. `tool/computer_contract_test.dart` runs each way against the real kiosk code, with stand-ins for its radios. The two native bridges can only be compiled on a runner. Test them with a phone and a Linux kiosk before a release.

## Architecture

`lib/src/models.dart` contains the pairing algorithm and timer model. `api.dart` verifies TLS certificate possession without an HTTP request and uses an isolated TLS trust context with the paired certificate identity for every request. `controller.dart` coordinates discovery, secure saved devices, requests, timer polling, lifecycle and reconnect. `main.dart` hosts the Flutter app and `lib/ui/` contains the responsive screens, design system, and dialogs.

Android uses NsdManager and Android Keystore-backed AES-GCM storage. iOS uses Bonjour and device-only Keychain storage. Both use a narrow Flutter platform bridge. Sessions never leave the device except as the intended HTTPS session cookie. Pairing verifies the server identity and does not perform authentication. Certificate rotation requires fresh verification.

The app uses the existing `/api/pairing/start`, `/api/pairing/reveal`, `/api/pairing/finish`, `/api/pairing/showqr`, `/api/auth/*`, `/api/state`, `/api/timer`, `/api/pco/plans`, `/api/pco/import` and `/api/deselect` endpoints. It extrapolates the countdown using monotonic time and sends the current revision and item index with commands. It does not retry an unconfirmed mutation automatically.

On first launch the app asks how to sign in: **Sign in with Planning Center** or **Continue local only**. **App preferences > Account** shows the choice and changes it. An install that already has kiosks stays local only until the person chooses. With a Planning Center account, tapping a kiosk that belongs to a church signs in through the browser. Scanning its code waits for you to tap **Continue with Planning Center**, even for a saved kiosk. The kiosk username and password always work too. If a session ends, the browser opens again only after a tap. The app keeps the person's name, their church and both ids in secure storage, and no Planning Center token. Signing out also removes the kiosk sessions that the account opened on this phone. The rules are in [Accounts and sign-in](../docs/ACCOUNTS.md).

Anyone can make a code, so before the app contacts a kiosk that a code would set up, it shows the address and asks. Scanning never opens Planning Center by itself: an administrator of a kiosk that is not connected taps **Sign in to Planning Center**. If the app locks during sign-in, unlock it to finish and choose a service. A kiosk without a network gets its Wi-Fi first.

The app does not register `servicetimer://pair` as a system link. A first-run code skips the symbol check and leads to a sign-in that is relayed to the kiosk it names, so it must come from the in-app scanner. A web page or another app could otherwise open such a link, and another app could claim the same scheme and receive the setup token.

The automated suite uses fake controllers, plus loopback TLS tests with synthetic self-signed fixtures. The fixture keys are deliberately public test data and must never be used for a kiosk.

## Simulator integration test

The real kiosk host can be exercised with a synthetic Planning Center and TV simulator. From the repository root, run `npm ci`, then run `node mobile/tool/simulator_kiosk.js` in a terminal. It binds only to loopback and keeps its settings in memory.

In a second terminal, from `mobile/`:

```sh
adb -s <emulator-id> reverse tcp:18443 tcp:18443
flutter test integration_test/simulator_test.dart -d <emulator-id>
adb -s <emulator-id> reverse --remove tcp:18443
flutter test integration_test/simulator_test.dart -d <ios-simulator-id>
```

Stop the synthetic kiosk with Ctrl-C when finished. The fixture creates an administrator on loopback before the test starts. Restart it for fresh pairing and plan import. Run `flutter test tool/computer_contract_test.dart` separately for the first-claim flow with a computer kiosk, a kiosk on its setup hotspot and a TV. The test uses the native Keystore/Keychain and verifies pairing, login, persistence, import, scheduling, playback, display settings, logout and unpairing.

To exercise migration on a disposable Android emulator, install a debug Service Timer APK first and run `python3 tool/seed_legacy_test.py <emulator-id>`. With the synthetic kiosk running and `adb reverse` configured, run `flutter test integration_test/simulator_test.dart -d <emulator-id> --dart-define=VERIFY_LEGACY_MIGRATION=true`. The seed uses only synthetic values and refuses to overwrite an existing nonempty Java store. The Flutter integration runner may uninstall its test app during teardown.

For release compilation without publishing, run `flutter build appbundle --release` and `flutter build ios --release --no-codesign`. Use the normal Flutter build commands so the Android generated plugin registry is regenerated for each build mode. Physical-device installation requires the owner's signing setup.

The [Mobile workflow](../.github/workflows/mobile.yml) runs the analyzer and tests, builds the phone, Wear OS, Android TV and unsigned iOS apps, and opens the debug TV app on an Android TV emulator. `tool/tv_screens.js` walks that app through setup, sign-in, ready, timer and external-kiosk screens. Download the `tv-screens` and `android-apps` artifacts from the workflow run.

## Phone and Android languages

Choose **App preferences → Language → Español** or leave **System** selected
to use the first supported phone language. English is the fallback. The phone
translates its controls, feedback and practice examples. Imported plans, cues
and names keep their original wording. For new labels, use `context.tr` or
`context.phrase` with named values, then update `lib/ui/spanish.dart` and
`lib/ui/localization.dart`. From the repository root, run
`node --test test/mobile-localization.test.js` to check the catalogs.
After `flutter pub get --enforce-lockfile` in `mobile/`, run
`dart tool/check_languages.dart` for a device-free check of language selection,
formatting and fallback.

Android widgets and notifications use the phone app's saved language, or the
device language when set to **System**. Wear OS and Android TV follow their own
device languages. They support Spanish and fall back to English. An Android TV
following a kiosk requests its own display language. Older kiosks may still
send their own labels. Keep native strings in each module's `res/values` and
`res/values-es`. Run `node --test test/android-localization.test.js` from the
repository root to check keys and formatting arguments.

## Operator tools (v0.6.0)

- **Stage and timeline:** Enter focus mode for a distraction-free countdown with essential transport controls. The service timeline shows item progress, planned durations, and an estimated finish. A wide phone layout and tablet layout keep the current item and service order visible.
- **Safe controls:** Control Lock prevents timer mutations on this device. Observer mode provides a local read-only console. Production-suite kiosks also enforce account roles on the server. Haptics distinguish confirmed commands, low time, and overtime. Live time adjustments support 1, 2, and 5 minutes. Production-suite kiosks accept exact second-level adjustments. For earlier kiosks, larger changes use sequential revision-checked minute adjustments that stop on conflict, item change, or failure. The isolated demo also supports 15- and 30-second changes.
- **Discover and practice:** Guided setup explains LAN discovery and TV-symbol verification. Favorites are stored on this device. Search and filter saved/importable plans. Demo mode uses an isolated, synthetic, in-memory kiosk and does not contact the LAN, use real credentials, or publish widget data.
- **Appearance and accessibility:** System, light, dark, and AMOLED themes; English, Spanish and Korean localization with device-local date/time formatting; reduced motion, non-color status cues, focus/semantics improvements, and large-text layouts.
- **Reliability:** Connection quality and synchronization time are based on measured kiosk API round-trip time. Polling adapts to running, paused, idle, and recovery states; transient failures keep the current view and disable unconfirmed changes. Repeated failures rediscover the verified kiosk. Diagnostics display connection/storage status without addresses, credentials, or session tokens.
- **Biometric app unlock:** Enable only after successful enrollment and authentication. A configured app locks when backgrounded and on relaunch; the OS can use device credentials for recovery. The kiosk's own credentials and session validation remain separate.
- **Home-screen widgets:** Explicitly enable widget sharing from preferences, then add the Service Timer widget through the operating system's widget picker. It displays the most recent synced item, estimated countdown and next item. The app does not retain a live kiosk connection while backgrounded, so the widget labels the last synchronization and requires opening the app to refresh after a change. No commands or session credentials are exposed. Sharing is cleared when disabled or the app is biometrically locked. Android uses an AppWidget and native Chronometer; iOS uses a WidgetKit extension. Configure the `group.com.paperboypaddy.servicetimer` App Group for both iOS targets under the distribution owner's signing team before signing a device build.


## Production suite (v0.7.0)

Use **Production tools** for the grouped multi-kiosk dashboard, pre-service readiness checks, operator activity, service history, reminders, control layout, diagnostic export and companion preferences. Set each saved kiosk's custom name and group from the connection screen. The matching kiosk version adds administrator, operator and viewer accounts, schedule variance, exact countdowns, emergency hold, stage messages, revision-checked undo and plan-change detection. Review a plan before loading it or start an isolated rehearsal that leaves the live kiosk untouched. The idle kiosk screen shows a pairing QR code. On a kiosk that already has an administrator, a new phone still compares the five symbols after scanning it.

### One controller at a time

On a [kiosk with this option](../docs/ACCOUNTS.md), an administrator can turn on **Settings › One controller at a time**. Tap **Take control** before choosing a service or running the timer. The timer shows who has control, including in focus mode.

Tap **Release control** to hand over to another operator, then have that operator tap **Take control**. Release before using Observer mode or locking the controls if someone else needs to run the timer. An administrator can also release another controller. Operators can put the service on emergency hold or switch off automatic cues even when someone else has control.

### ProPresenter cues

After loading a service on a [kiosk with cue output](../docs/CUES-PLAN.md), open **ProPresenter cues** below the timer. The kiosk sends the cues, so you can close the app during a service.

1. As an administrator, open **ProPresenter connection**. Save the private IPv4 address and port shown in ProPresenter’s network settings. Only use a trusted network because these messages travel unencrypted.
2. Choose **Add cue**, a service item, a trigger and an action. To start or stop a timer in ProPresenter, choose **Start timer** or **Stop timer** and enter its **Timer ID**. You can also run a macro by ID, show a stage message or clear it. After a plan change, **Edit cue** can match a missing item to a new one or remove the cue.
3. During rehearsal, **Send now** asks for confirmation and runs that saved action once, even with automatic cues off. Emergency hold blocks this test.
4. An operator or administrator can switch **Automatic cues** on or off directly on the timer, including in focus mode. With **One controller at a time**, take control before enabling or testing cues. Check the switch after loading a service or saving changes. Both turn it off. Viewers can see the next cue and recent results.

### Notifications and companion apps

On iPhone, the widget and Live Activity use the same paused time as the phone, including hours and a plus sign for overtime. The widget keeps the timer value available to VoiceOver. The Dynamic Island icon identifies a running timer, a pause or an emergency hold for VoiceOver.

Wear OS waits up to five seconds for a command reply. New countdown snapshots
from the same kiosk keep the buttons disabled while a command is pending.
Update both apps to match each reply to its command. If no reply arrives,
check the phone before trying again.

Android checks the saved reminder when an alarm arrives. Canceling a reminder
silences a queued alarm. Moving the reminder to a later time keeps the new
schedule even if the phone has already queued the earlier alarm.

Phone notifications and companion apps require explicit enablement. The watch receives the last verified countdown from its paired phone through WatchConnectivity or Wear OS Data Layer. Its Start/Pause and Back/Next commands require a reachable, active and unlocked phone with a fresh matching timer snapshot and operator privileges. Lock-screen countdowns display the most recent synchronization time and estimate the remaining time locally in the background. The app refreshes when foregrounded. Android reminders are inexact wakeup alarms and are restored after reboot. iOS uses local notifications. Delivery follows operating-system notification settings.

Wear OS, Android TV, and paused Android widgets and notifications round the countdown like the phone console. They show `00:01` through the last fraction of a second and `+00:01` after one full second of overtime.

Build the phone and Wear OS bundles from the mobile directory:

```sh
flutter pub get
flutter build appbundle --release
(cd android && ./gradlew :wear:bundleRelease)
```

Both delivered apps must be signed with the same key, and their package identifier must match for Wear OS Data Layer communication. For Apple simulators, create an iPhone/watch simulator pair and run `flutter build ios --simulator -d <iphone-udid>`. The iPhone Runner app embeds the watch app and the Live Activity widget extension. Physical Apple installations require owner-team signing and provisioning, including the existing App Group.

The [production-suite record](../docs/history/PRODUCTION-SUITE.md) has the original feature list and test evidence for version 0.7.
