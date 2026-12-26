# Troubleshooting Service Timer

**During a service, check the kiosk screen first.** If the countdown is right,
leave it running. Use another signed-in controller while you reconnect. Avoid
**Show idle screen** and **Load on TV** during recovery. The first ends the run
and the second replaces it.

The menu paths below use the phone app in English. Hold the phone upright.
If **Settings** is missing from a loaded timer, tap **Exit focus mode**.

## The phone cannot find the kiosk

1. Check that Service Timer is running on the device hosting the timer. On
   Apple TV keep it on screen. If the kiosk says **No network**, restore its
   Wi-Fi or Ethernet first. See [Linux network setup](SETUP.md#give-the-kiosk-a-network).
2. Join the same local network. Allow Service Timer local network access on
   iPhone. On **Choose a kiosk**, tap **Search again**. For a saved kiosk,
   **Offline · Tap for help** offers a new scan or search.
3. Try **Scan kiosk QR** at the kiosk. For a configured kiosk you can also
   choose **Enter an address**, then tap the kiosk in the list. Include the
   actual port, for example `192.0.2.4:8443`. A bare hostname or IP uses HTTPS
   port 443. The [port varies by platform](DEVELOPMENT.md#one-bundle-five-kiosks).
4. If the address works but search fails, ask the network administrator about
   local discovery (`_servicetimer._tcp`). If neither works, check whether guest
   Wi-Fi isolates devices. Internet access alone cannot connect a phone to a kiosk.

## Pairing stops

- **The setup code has expired or is invalid.** Go back to the kiosk list.
  Scan the code currently on the screen in Service Timer. If someone already
  created the administrator, pair and sign in with an existing account.
- **No QR during a countdown.** An operator already signed in on another phone
  can choose **Settings › Production tools › Show pairing QR**. It appears for
  one minute without clearing the timer.
- **Another phone is pairing** or **Please wait before pairing again.** Finish
  one phone at a time. After repeated attempts, wait two minutes before retrying.
- **Waiting for the TV** or missing symbols. Check the kiosk's own screen.
  A TV following a Linux kiosk can also show the symbols. Tap **Cancel** if
  any symbol differs or is out of order.
- **Identity changed** on the dashboard. Check the address and confirm with the administrator
  that the kiosk was replaced or set up again. If the change is expected,
  [pair again](ACCOUNTS.md#pairing) at the screen. Keep the saved pairing if
  you are unsure.

## Sign-in fails or plans are missing

| What you see | What to do |
| --- | --- |
| The kiosk asks for a password again | Sign in again. Kiosk sessions expire after 24 hours and end on kiosk restart. For offline access use a kiosk account. Enter a Planning Center password only on Planning Center's own page. |
| **Too many sign-in attempts** | Wait a minute and check which account you are using before retrying. |
| **The phone sign-in port is busy** or the browser callback expired | Finish or cancel the other sign-in on that device. Start a fresh attempt in the app and finish in the browser on that same device. |
| **This kiosk belongs to another church** or **Your account has no access** | Check the account and church in the browser. Ask the kiosk administrator to [check your access](ACCOUNTS.md#what-each-person-can-do). Avoid **Disconnect Planning Center** as a fix. It clears the kiosk's church and its people. |
| Signed in on the phone but the kiosk still asks for Planning Center | A kiosk administrator can connect the kiosk under **Settings › Production tools › Sign in to Planning Center**. Check that the kiosk has internet access and the account can read Services. |
| **No new upcoming plans** | Return to **Choose service** and look in the saved list. Already imported plans are hidden from the import list. Clear the search and date or type filters. For a missing new plan check that it is upcoming and its service type is active. |
| **Planning Center rate limit reached** | Pause imports and plan checks. Wait before trying again from one device. The loaded timer can keep running. |

## The timer or service order looks wrong

- **Reconnecting…** Tap the notice to retry. The phone is showing its last
  update. Compare the item and time with the kiosk before sending a command again.
- **Timer changed. Check the current item and retry.** Another operator or the
  schedule may have moved on. Open **Settings › Connection details › Sync now**.
  Only repeat the action if the current item still needs it.
- **Observer mode** can mean a viewer account or a phone preference. Check
  **Settings › App preferences › Observer mode** and your [role](ACCOUNTS.md).
  For **Controls locked**, tap the notice and confirm **Unlock**.
- **Planning Center edits are missing.** Use the [pre-service checklist](OPERATIONS.md#before-people-arrive)
  to compare the loaded plan with Planning Center. The check leaves the countdown
  alone. If the plan changed during review, open the saved service again and
  check the updated order. Only reload at a safe break.
- **Emergency hold** blocks changes to playback. Coordinate with the person
  who called the hold before [releasing it](OPERATIONS.md#pause-or-hold).

## A second TV stops following

Check that the host still has the right timer. **TV connected** on the phone
doesn't confirm that every screen is receiving updates. Check the individual TV
under **Phones and displays** as an administrator on the computer kiosk or
desktop remote.

- **Connection lost** — restore the TV's local network and check that the host
  is reachable at the same address. Leave the app open while it retries.
- **Display access expired or was revoked** or a rejected setup code — have an
  administrator confirm this TV should still follow, then [create a fresh TV
  code](TV.md#follow-another-kiosk). Use the address and fingerprint from that
  kiosk together with the new code.

## What to send to support

Note the time, app versions, affected devices, exact error and whether the kiosk
screen kept counting. On the phone open **Connection details** from **Settings**
on the timer or **App preferences** on the kiosk list. Check **Local discovery**
and **Secure storage**. While connected, note **Last synchronized** and **Missed
updates**.

**Production tools › Export diagnostics** opens the phone's share sheet. Review
the report and share privately with your support contact. Leave out passwords,
pairing links, QR images, sign-in URLs, setup codes, service details and raw
logs or settings files.
