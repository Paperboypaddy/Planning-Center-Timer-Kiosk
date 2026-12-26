# Browser remote

The remote runs on the operator's computer. It connects to one configured
kiosk over HTTPS using the same network API as the phone. Native kiosks
still serve only their APIs. There is no web server to enable on the kiosk.

## Identify the kiosk

Use the address and SHA-256 certificate fingerprint from the kiosk screen.
In the pairing QR link, these are the decoded `address` and `id` fields
(see [Pairing](ACCOUNTS.md#pairing)). Read the code locally. The remote accepts
the base64 id or the 64 hexadecimal digits, with or without colons.
Keep only those two fields. Never paste a setup link or a setup token into
a command.

The remote checks the certificate on every connection before sending a
request. It verifies the kiosk and checks setup before showing the sign-in
form. If the certificate changes, check the address and read the identity again
from the intended kiosk. Installing a system-wide certificate is unnecessary.

## Session and connection

Use the remote on a trusted computer. Its listener binds to a random port on
`127.0.0.1`. Sign in with an existing kiosk account in each tab. The kiosk
cookie stays in the local Node process. Reloading the page loses that tab's
sign-in. Sign out before closing the tab so the kiosk can end the session.
If the kiosk asks you to wait before signing in, the remote shows the wait
when the kiosk supplies it. Enter the password again when ready. The remote
never submits it again for you.

The remote reads the timer once a second. It counts down between updates
using the kiosk's deadline. It discards timer replies that take five seconds
or longer, even if the tab was asleep. Loading a service allows 30 seconds.
During an interruption it keeps the last snapshot,
blocks controls and retries reads with delays up to 15 seconds. The banner
shows the time of the last kiosk reading and the next retry. **Retry now**
starts a fresh read. If the local process restarted, use its new link.
A certificate mismatch stops automatic retries. A kiosk restart or expired session may
require signing in again.

Playback commands carry the timer revision and item you saw. The remote never
queues changes for later or repeats a command after a lost reply. Check the
current item and time after reconnecting before deciding whether to try again.

## Hand off the timer

When [one controller at a time](ACCOUNTS.md#one-controller-at-a-time) is enabled
on the kiosk, choose **Take control** before loading a service or running the
timer. Each tab has its own session, even under the same account. Choose
**Release control** to hand playback to another tab or device. The timer keeps
running. Administrators can release another device after confirming its name.

Any operator can start an emergency hold. Only the controller can release it.
If a tab stops reading the timer for 30 seconds, another device can take over.

## Sample kiosk

The sample runs the same JavaScript host with synthetic plans and temporary
accounts. Its first published start is two to three minutes after launch.
Choose **Timing** and **Follow scheduled time** to try it. The two other
plans include a pre-service item and an untimed note. Use the operator to
change playback or the viewer to watch. Restart the process to discard
the sample session.

## Run it

From this repository with Node.js 18 or later, install the locked packages
with `npm ci` for the sample or the tests. The remote itself uses Node's
built-in modules. Try the sample first with

```sh
node web/remote.js --demo
```

For a configured kiosk, substitute its address and fingerprint in

```sh
node web/remote.js 'https://192.0.2.4:8443' 'SHA256_FINGERPRINT'
```

Open the printed link on this computer. Stop the remote with **Ctrl+C**.
The remote uses kiosk usernames and passwords. Use a native app for initial
setup, account management and connecting the kiosk to Planning Center.

## Run a service

- **Choose service** lists saved services. **Browse Planning Center** and
  **Import plan** save a new service without interrupting playback. **Preview
  plan** reads the latest order. Check it before **Load service** or
  **Replace timer**. These steps require the kiosk to reach Planning Center.
- **Start** and **Pause** affect the shared timer. Use **Previous**, **Next**
  or an item in **Service order** to jump. **Timing** chooses a
  [countdown mode](COUNTDOWN-MODES.md). Published times are shown in this
  computer's time zone. **Set time** accepts seconds, minutes:seconds or
  hours:minutes:seconds. **Display** controls the warning and next item.
- **Emergency hold** stops playback immediately. You can still send a stage
  cue. **Release hold** leaves the countdown paused. **End service** returns
  the screen to idle after confirmation.
- Below the countdown, check the most recent action and who made it before
  using **Undo** on a shared timer. When the kiosk sends a forecast,
  **Service order** shows the estimated finish and how far ahead or behind
  the service is.
- **Service report** compares recorded and planned time by item. Use
  **Refresh report** for a new reading. In a narrow window or with larger
  text, planned and actual times appear below each item. Viewers can read
  the timer and reports. Only operators and administrators see controls.

Use Tab to reach the clock for its spoken value or move between controls.
Use Enter or Space to press a button and Escape to close a dialog.
Item and status changes are announced separately so the countdown does
not interrupt every second.
