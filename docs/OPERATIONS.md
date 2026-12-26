# Run a service from your phone

Use an [operator or administrator account](ACCOUNTS.md). Agree who will press
**Next**. Everyone connected to the same kiosk sees the same timer.

**If the service must stop now**, tap **Emergency hold**. Check the TV for
**Emergency hold · Stand by**. [Releasing the hold](#pause-or-hold) leaves the
timer paused.

## Practice without changing the TV

- **No kiosk or account needed.** Tap **Try the demo** on the welcome screen
  or kiosk list. Under **Practice mode**, try **Start**, **Next**, **Pause**
  and **Reset** with the sample service.
- **For today's order**, open the plan for review as described below and tap
  **Rehearse privately**. Look for **Imported rehearsal**. This phone runs
  its own copy while the kiosk continues independently.

Tap **Exit demo** (×) when done. Check the kiosk name and the actual TV before
touching the controls again. The live kiosk has more timing options.

## Before people arrive

1. Join the kiosk's network and open it in Service Timer. On a phone, hold it
   upright and exit **Focus mode** to see the full controls.
   If [One controller at a time](ACCOUNTS.md#one-controller-at-a-time) is on,
   tap **Take control** and check for **You have control** before loading a plan.
2. Tap **Choose service**, or the current service name if one is already loaded.
   If yours is missing, tap **Import from Planning Center**, check the date and
   service type, then select the plan. Back in the saved list, tap its name.
3. In **Review service plan**, check the order and lengths. **Load on TV**
   immediately replaces any current run, even if you load the same plan again.
   Load only when ready. Look for **Paused** and check the first item on the TV.
4. Check the countdown mode and the date, local time and time zone of the
   intended service. A rehearsal may have its own time in the same plan.
   A previous run's timing preference can carry over.
5. Open **Settings › Production tools › Pre-service checklist**. **Check for
   plan changes** compares the loaded plan with Planning Center. To take
   changes, review and load the plan again. Check each physical screen too.

Import, preview, checking for edits and loading need access to Planning Center.
Once loaded, the kiosk can run without internet. Keep the local network up
for phones and [TVs following the kiosk](TV.md#follow-another-kiosk).

## Decide who advances the items

Suppose Welcome starts at 09:00 and lasts two minutes. You join at 09:01.

| What you want | On the phone | What happens |
| --- | --- | --- |
| Give Welcome two full minutes | **Countdown mode › Full item length**, then **Start** on the fresh item | You see 02:00. Tap **Next** when ready. |
| Finish Welcome at 09:02 | **Countdown mode › End item on time**, choose 09:00, then **Start** | You see 01:00. You still press **Next**, even in overtime. |
| Let the kiosk advance | **Follow scheduled time**, choose 09:00 and confirm **Follow** | You see 01:00. At 09:02 it moves to the next timed item automatically. |

On Linux, Windows and Mac, the last two choices are **End items on time** and
**Follow the clock**. With no published time, use **Full item length**.

Automatic playback counts back for pre-service items and skips untimed items.
**Pause** or a jump returns control to you. Choose **Follow scheduled time**
again to catch up to the clock. This can skip ahead. See
[countdown modes](COUNTDOWN-MODES.md) for the timing rules.

## During the service

- **Next**, **Back** and tapping an item in **Service order** move immediately.
  A running timer stays running. If paused, tap **Start** when ready.
- In **Full item length**, use + or − to adjust the current countdown, or
  **Set duration › Set countdown** for an exact amount of time remaining.
  **Reset** pauses the current item and restores its planned length in this mode.
- **Stage cue › Send cue** puts your message on the TV. Keep it short. Open
  **Stage cue** again and tap **Clear cue** when the message is no longer needed.
- If you make a mistake, check the last operator and action before using
  **Undo**. It restores one shared change when available. Another operator
  may already have made the next change.

### Pause or hold

**Pause** freezes the display. With **End item on time**, resuming still uses
the planned deadline. **Emergency hold** also blocks playback changes and
clearing the timer for everyone. You can still send or clear a cue.

When cleared to continue, tap **Release emergency hold › Release**. Check the
item. Tap **Start** for manual control, or choose **Follow scheduled time** to
rejoin the clock.

### Change operators or recover a connection

Have the next operator verify the kiosk, item and mode on their phone.
With **One controller at a time** enabled, tap **Release control** on your
phone and have the next operator tap **Take control** on theirs. The countdown
keeps running during the handoff. Then tap **Lock controls** on your phone
to prevent stray taps. The lock applies only to this device.

If you see **Reconnecting…**, the phone is showing the last sync. Tap to retry.
Check the TV and **Settings › Production tools › Operator activity** before
repeating a command. A second **Next** could skip an item. If a panel is
missing, check **Settings › Production tools › Control layout**.

## Finish

The last timed item can run into overtime. When the team is done, choose
**Settings › Show idle screen › Clear timer** to end the run. To hand off a
running service, leave the timer loaded and use **Settings › Sign out** instead.

Open **Settings › Production tools › Service history** and expand the run to
compare planned and actual times by item.
