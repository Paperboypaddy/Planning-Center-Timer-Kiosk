# Service Timer on native TVs

Android TV and Apple TV run dedicated display apps. They receive the authoritative timer from the local Service Timer server over HTTPS. The server can run without Chromium or any attached screen on an existing LAN computer. The TV apps do not run Express or import Planning Center plans directly. Existing phone and watch remotes continue to operate the server through its existing API.

## Build locally

- Android TV (`com.paperboypaddy.servicetimer.tv`, Android 8.0+): from `mobile/android`, run `./gradlew :tv:assembleDebug :tv:bundleRelease`. In a freshly cloned Flutter project, initialize the normal Android Gradle launcher and local SDK configuration first using Flutter tooling. The APK is in `mobile/build/tv/outputs/apk/debug`; the unsigned release AAB is in `mobile/build/tv/outputs/bundle/release`.
- Apple TV (`com.paperboypaddy.servicetimer.tv`, tvOS 16+): open `tvos/ServiceTimerTV.xcodeproj`. To test on a simulator, run `xcodebuild -project tvos/ServiceTimerTV.xcodeproj -scheme ServiceTimerTV -configuration Debug -sdk appletvsimulator -destination 'generic/platform=tvOS Simulator' CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Automatic build`. The simulator uses local ad-hoc signing so the Keychain can persist enrollment. For an unsigned device archive, use `xcodebuild -project tvos/ServiceTimerTV.xcodeproj -scheme ServiceTimerTV -configuration Release -destination 'generic/platform=tvOS' -archivePath ServiceTimerTV.xcarchive CODE_SIGNING_ALLOWED=NO archive`.

## Pair a TV

1. Run the server with TLS and open the HTTPS kiosk panel on an administrator's phone or laptop. To operate exclusively with native TVs, set `KIOSK_NATIVE_DISPLAYS_ONLY=1` when starting the control server. The existing `KIOSK_CERT`, `KIOSK_KEY`, `KIOSK_TLS` and `KIOSK_PANEL_PORT` settings govern HTTPS; the server may also be behind the existing TLS-only Caddy proxy.
2. In **Native TV displays**, choose a name and generate a setup code. The panel displays the server address, SHA-256 certificate fingerprint and single-use five-minute code. Use this trusted administrator panel when transferring the values to the TV.
3. Launch Service Timer TV. Enter the HTTPS address and fingerprint, or use **Find servers** to discover the address when `_servicetimer._tcp` is advertised. Enter the setup code and select **Connect** using the TV remote. The TV verifies the certificate before sending its code. It stores only its own display credential in platform-protected storage.
4. Open the existing Service Timer phone app and select the same server via discovery or manual address. The TV displays the existing phone-pairing symbols and QR prompt. Load a service from the phone and choose Full item length, End item on time, or automatic schedule. The display shows the current item and countdown, next item, emergency hold, overtime and stage cues. After approximately ten seconds without a verified snapshot it hides the stale countdown and reports the connection loss.
5. Use the panel to review connected displays and revoke access for a retired TV. Forgetting locally removes the TV credential from the device; revoke the server enrollment as well. Certificate rotation requires a new verified enrollment.

TV display credentials cannot operate the timer or view operator accounts, the Planning Center credentials, or history. The server stores credential hashes; setup codes expire and are one-use. Existing browser display pairing and browser/kiosk behavior remain available.

## Local QA

`node --test test/native-display.test.js` exercises a synthetic HTTPS server, enrollment, scoped access, schedule timing, hold, cues, pairing symbols/QR, restart and revocation. `node tvos/tool/synthetic-kiosk.js` provides an isolated actual server with synthetic plans at loopback ports 18456 (TV HTTPS) and 18457 (local operator). The Apple TV simulator's DEBUG build accepts `SERVICE_TIMER_QA_ADDRESS`, `SERVICE_TIMER_QA_FINGERPRINT` and `SERVICE_TIMER_QA_CODE` through a test launch environment, passing the same code through the normal pinned enrollment method. Release builds do not include this path.

## Distribution

The TV apps are independent store applications with their own TV identifier above. Register the tvOS identifier/profile in the Apple developer account, choose an available display name and sign an archive. Android needs an approved upload key and Play record with Android TV eligibility. The phone/widget/watch and original Android phone/Wear identifiers are already distinct from this TV identifier. Production signing and store processing need owner-managed credentials and approval.
