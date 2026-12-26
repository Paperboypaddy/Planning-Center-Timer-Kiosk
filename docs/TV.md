# Service Timer on a TV

The Apple TV app (tvOS 16 or later) and the Android TV app (Android 8 or later)
can work in two ways:

- **As a kiosk.** The TV runs the timer itself. No computer is needed. This is how
  the app starts.
- **Following another kiosk.** The TV shows the timer of a kiosk on a computer.

Press OK or Select once to show **Settings**, and again to open it. To build the
apps, see [DEVELOPMENT.md](DEVELOPMENT.md).

On Apple TV, VoiceOver reads the timer in hours, minutes and seconds and
distinguishes a countdown from overtime.

## Try the Apple TV demo

Choose **Try demo without an account** on the setup screen or in **Settings**
while idle. Use the remote to play the sample service, skip to the next item,
switch timing modes and practise holds and cues. The remote works offline.

To share control, put a phone on the same network and choose **Pair demo phone**.
Scan the code in Service Timer and create a temporary administrator. The phone
can also import and load the sample rehearsal. If the phone clears the timer
or removes the current plan, choose **Load sample** on the TV to start again.
**Exit demo** discards the temporary account, plans and history.

## Use the TV as a kiosk

1. Connect the TV and the phone to the same network. The TV uses its own network
   settings.
2. Open the app on the TV. In Service Timer on the phone, choose **Scan kiosk QR**
   and scan the TV. Create the administrator. The first phone does not have to
   compare symbols, because the code already identifies the TV.
3. Tap **Sign in to Planning Center** on the phone. The TV keeps the
   sign-in. The phone only passes on a one-time code. See
   [ACCOUNTS.md](ACCOUNTS.md).
4. [Import and review the plan](OPERATIONS.md#before-people-arrive) on the
   phone. Choose **Load on TV** and check the first item on the screen.

More phones pair by matching five symbols with the TV. The timer, holds, cues,
history and accounts work as on every other kiosk.

- **Leave the Apple TV app on the screen during a service.** It answers phones only
  while it is open. The Android TV app keeps answering in the background.
  It accepts TLS 1.2 connections and supports TLS 1.3 when the device offers it.
- Apple TV keeps the timer's files in a cache that tvOS may empty when storage is
  low. Accounts and the Planning Center sign-in are in the keychain and stay.
- On Android TV a slow import can keep the kiosk busy. A command still waiting
  to start after five seconds is dropped. A command already in progress may
  finish after the phone times out, so refresh before trying again.
- If an Android TV loses power during a save, reopen the app. It also checks
  for the backup Android 8–10 leave during a write, so Android can restore the
  previous settings, sign-in or timer.
- If Android TV cannot announce itself on the network, the local timer keeps
  running and the TV retries every three minutes. On the same network you can
  still connect by scanning the TV's code.

## Follow another kiosk

Set this up **between services**. Choosing an external kiosk stops the TV's
own host. To control the service, connect your phone to the computer that
will run it.

1. On that computer, or as an administrator in a Mac or Windows remote,
   open **Phones and displays**. Under **TV displays** choose **Add…**.
   Name this screen by location and create the code. Keep the **Address**,
   **Fingerprint** and **Setup code** visible. The code works once within
   five minutes.
2. On the TV choose **Settings › Connect external kiosk**. Enter the whole
   HTTPS address including its port. **Find servers** can fill in the
   address. Confirm it is the intended kiosk.
3. Enter the 64-character fingerprint shown by that kiosk and the one-time
   code. Select **Connect**. The TV checks the certificate before sending
   the code. Use a separate code for each TV.
4. Check that this display appears **Online** and shows the host's current
   item. After setup, the TV also shows the code and five symbols for pairing phones.
   Only the kiosk's own screen shows the code for creating the first administrator
   or setting up its network.

On Android TV, **Find servers** searches for five seconds. Choose a kiosk by
name and address. Cancel leaves your typed address alone. If no kiosk appears,
enter its HTTPS address and port by hand. The TV checks the address, fingerprint
and 20-character code before connecting. If you briefly switch away during
setup, return to the same screen and let it finish before requesting a new code.

The TV shows the current item and countdown, the next item, holds, overtime and
stage cues. If it hears nothing from the kiosk for about ten seconds, it hides the
countdown and says that the connection is lost. This also happens if the saved
kiosk is offline when Apple TV or Android TV starts. Both keep trying to
reconnect and show the service again when the kiosk responds.

Apple TV hides the pairing code when it expires. If the kiosk rejects a saved
pairing, Apple TV returns to **Connect your TV**. Use a new setup code or
choose **Use TV as kiosk**.


Both TVs count the ten seconds from the start of the request, including time
asleep. A late reply cannot bring an old countdown or cue back onto the screen.
During a service, Android TV keeps the screen awake while it reconnects.
It also counts the time spent waiting for a reply against the life of the
pairing code and symbols.

Android TV polls every 750 milliseconds when the previous request has finished.
Between replies, it schedules screen updates for the next countdown change,
expiring pairing prompts and connection warnings. A paused countdown can wait
for the next reply when nothing else is due.

A TV that follows a kiosk can only show the timer. It cannot control it, and it
cannot read accounts, history or the Planning Center sign-in. The kiosk stores
only a hash of the TV's credential. One kiosk can have 20 such TVs.

To retire a TV, choose **Remove** for that display under **Phones and displays**
on the host. On the TV choose **Settings › Forget display**. To run the TV
independently again, select **Use TV as kiosk** on the connection screen.
For connection errors, see [TV troubleshooting](TROUBLESHOOTING.md#a-second-tv-stops-following).
