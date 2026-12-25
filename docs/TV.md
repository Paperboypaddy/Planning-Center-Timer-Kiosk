# Service Timer on a TV

The Apple TV app (tvOS 16 or later) and the Android TV app (Android 8 or later)
can work in two ways:

- **As a kiosk.** The TV runs the timer itself. No computer is needed. This is how
  the app starts.
- **Following another kiosk.** The TV shows the timer of a kiosk on a computer.

Press OK or Select once to show **Settings**, and again to open it. To build the
apps, see [DEVELOPMENT.md](DEVELOPMENT.md).

## Use the TV as a kiosk

1. Connect the TV and the phone to the same network. The TV uses its own network
   settings.
2. Open the app on the TV. In Service Timer on the phone, choose **Scan kiosk QR**
   and scan the TV. Create the administrator. The first phone does not have to
   compare symbols, because the code already identifies the TV.
3. Planning Center sign-in opens on the phone by itself. The TV keeps the
   sign-in. The phone only passes on a one-time code. See
   [ACCOUNTS.md](ACCOUNTS.md).
4. Choose a plan on the phone and load it.

More phones pair by matching five symbols with the TV. The timer, holds, cues,
history and accounts work as on every other kiosk.

- **Leave the Apple TV app on the screen during a service.** It answers phones only
  while it is open. The Android TV app keeps answering in the background.
- Apple TV keeps the timer's files in a cache that tvOS may empty when storage is
  low. Accounts and the Planning Center sign-in are in the keychain and stay.

## Follow another kiosk

1. On the kiosk, or in a remote control app, open **Phones and displays** as an
   administrator. Enter a name and create a setup code. The page shows the
   kiosk's address, its certificate fingerprint and a code that works once,
   within five minutes.
2. On the TV, open **Settings** and choose **Connect external kiosk**.
3. Enter the address and the fingerprint, or choose **Find servers** to find the
   address. Then enter the code and choose **Connect**. The TV checks the
   certificate before it sends the code.
4. Use a phone with the kiosk as usual. The TV also shows the code and the symbols
   for pairing.

The TV shows the current item and countdown, the next item, holds, overtime and
stage cues. If it hears nothing from the kiosk for about ten seconds, it hides the
countdown and says that the connection is lost.

A TV that follows a kiosk can only show the timer. It cannot control it, and it
cannot read accounts, history or the Planning Center sign-in. The kiosk stores
only a hash of the TV's credential. One kiosk can have 20 such TVs.

To retire a TV, revoke it under **Phones and displays** on the kiosk. Forgetting the
kiosk on the TV is not enough.
