# Countdown modes

The kiosk has two manual countdown modes, and can also follow the schedule by itself. The logic is in `server/timer.js`.

- Full item length: each item's countdown starts at its actual transition with the full planned length. Pausing freezes the countdown. Selecting this mode again keeps any adjustments or custom duration. Switching to it before the first item keeps the countdown to that item. Advance manually when ready.
- End item on time: select a published Planning Center service time. The current item's deadline is the selected service start plus the cumulative planned lengths through that item, with pre-service time subtracted and excluded items skipped. Starting early gives more time; starting late gives less. A missed deadline becomes overtime and does not auto-advance the operator's selected item. Pausing freezes the display; resuming recomputes against the same absolute deadline. Manual navigation uses the destination's planned deadline. Duration overrides require explicitly switching to full item length.
- Automatic scheduled playback remains a separate action that follows the absolute clock and advances timed items. A service time needs at least one timed item after exclusions. If a new time has none, the current countdown continues unchanged.

This behavior follows Planning Center Services LIVE's Full Item Length and End Item on Time settings. Planning Center also offers an End Service on Time display that counts to the overall service end; the kiosk's schedule-aligned item countdown preserves the planned item deadlines without changing automatically in manual operation.

References: https://help.planningcenter.com/en/139479-what-is-services-live-.html and https://www.planningcenter.com/blog/live-3

## Choosing a service time

When you load a plan, the kiosk suggests the most recently started service
that is still in progress. Otherwise it looks for the next service whose
pre-service items have begun, then the closest published start. It uses the
offsets in Planning Center's times, so two starts at the same local hour
when the clocks go back are distinct. Excluded items do not count, and the
kiosk skips times with no timed items. Post-service items do not extend a
service. You can still choose a different time.

On Windows and Mac, the countdown menu includes the local date and UTC
offset. For example, in New York the first 1:30 AM when clocks go back has
offset −04:00 and the second has offset −05:00.

Before automatic playback begins, the kiosk says **Pre-service starts in**
when it is counting down to the warmup. An emergency hold leaves automatic
playback and pauses on the current item. The service order keeps its planned
start times. Release the hold and press **Start** to resume manually, or
choose **Follow scheduled time** again to catch up.

In **End item on time**, choosing the same time again while paused keeps
the display frozen. The estimated finish uses the deadline you would get
by resuming now. A pause before the deadline therefore does not add delay
to the estimate. Time past the deadline counts as overtime.

If you join automatic playback partway through an item and then switch
to **Full item length**, only time actually played on that item comes
off its length. This includes any time you spent playing the same item
manually immediately before joining. Pauses and holds do not count.

When you advance manually from a running service to a post-service item,
the finish time stays at that transition. Walkout music can continue
without changing how early or late you finished. Returning to the service
order before the walkout restores the running estimate.

## Undo and the next service

Undo restores the last playback or display change, including after a restart.
In Full item length, undoing a pause, reset or move to another item resumes
the time left on the original item, including overtime. Undoing a cue or
display setting leaves playback running. End item on time keeps the published
deadline. If you undo switching to automatic playback, any time it spent on
the original item still counts. History counts only the time each item actually ran.

If you pause or jump during automatic playback, **Undo** rejoins the item
scheduled for the current time. Switching to **Full item length** then
counts only the time that item actually played, even if it was due to start
during the pause or the kiosk clock changed while you had manual control.

Showing the idle screen ends the run and clears custom durations. See
[Display settings](#display-settings) for what carries over.

## Sleep and clock corrections

Full item length counts elapsed time, including sleep. Correcting the kiosk clock
while the app is running keeps that countdown on track. End item on time and
automatic playback still follow the published times. An automatic service can
therefore move to an earlier or later item. Pauses and emergency holds stay frozen.

The kiosk saves a corrected deadline without logging an operator action or
changing the revision. A headless Linux kiosk also checks its clock on each
scheduler tick while all screens are offline. If storage is unavailable it keeps
counting in memory and retries on the next timer update after five seconds. After a restart only
the saved clock times are available. The kiosk counts time away using the wall
clock, treating a restart before the last saved command as zero time away. A computer
without a clock battery starts with a slow clock. If a time server corrects it
within ten minutes, before anyone changes the timer, the kiosk counts the whole
time away again from the saved times.

## After a restart

The kiosk reads the last committed timer and ignores unfinished temporary writes.
It can rebuild the selected items offline from the saved service order and item
positions, or from the automatic schedule. A damaged undo record or history
checkpoint does not prevent playback. A screen can still show the timer if its
saved name, warning, or cue is unreadable. A manual countdown whose published time
is missing switches to Full item length and keeps its current countdown.

If the file is unreadable or incomplete, or the selection cannot be recovered,
the kiosk starts idle and leaves the file in place. If the read error was
temporary, restarting can recover the saved countdown. Loading a plan replaces
the file.

## How history measures a service

Planned lengths in history reflect the service order in use. A plan loaded
in **Full item length** includes every row. The suggested time alone does
not remove any of them. Choosing a service time applies its exclusions,
which remain in effect if you switch back to **Full item length**.

In automatic playback the kiosk credits each timed item from the point you join,
including time that passes between commands. Untimed notes and excluded
items receive no scheduled time. Overtime belongs to the last timed item
even when the service order ends with notes.

## Remote protocol

Send the timer revision you saw with each command, including `POST /api/deselect`.
On a 409 conflict, read the timer again and check the current item before retrying.
Clearing the screens while a plan is loading cancels that load, even if the
screens were idle. Cancelled loads do not appear in the run history.

GET /api/timer reports capabilities.timingModes=1, timingMode=duration or schedule, planTimeId, revision, index, now, deadline and remaining. The existing schedule field indicates active automatic playback, not the manually advancing schedule-aligned mode. In a running timer or display snapshot, `remaining` is `deadline - now` in milliseconds, negative in overtime. Pausing or holding freezes it and clears `deadline`. A client should continue displaying the server-provided deadline (or frozen remaining) and must not implement an independent clock schedule.

POST /api/timer with action=timingMode, mode=duration or schedule, optional timeId (required if there is no selected service time for schedule mode), current revision and indexAtClick changes the shared mode. The revision is updated and persisted. Switching to schedule reanchors the active item. Switching back to duration subtracts actual running time already spent on the active item. The kiosk rejects explicit duration overrides while schedule-aligned.

Every kiosk screen, remote and watch shows the selected mode and uses the kiosk's deadline.
During automatic playback the TV previews the next timed item, skipping untimed notes.
The event log records the item on screen when the command takes effect, even after a restart.

## Display settings

The warning threshold and **Show the next item** stay with the
kiosk across plan changes, the idle screen and restarts. Ending a service
clears its stage cue and undo history.

## Service history

Actual time includes overtime and excludes pauses and emergency holds. Loading
another plan or choosing the idle screen closes the current run. The history
summary counts the last 100 closed runs. The kiosk also keeps the last 250
operator actions. If the clock moves back, automatic playback counts each
scheduled interval only once. Taking manual control or resuming a paused
timer starts measuring immediately at the corrected time.

When an older kiosk has a timer but no history, the first start after the
upgrade saves a partial run. Measurement begins then and survives restarts
even if nobody touches the controls. If storage is temporarily unavailable,
the timer keeps running and the next successful command saves the partial run.
The countdown keeps its original deadline. If the operator had taken manual
control of a filtered service, the kiosk matches the saved items to a service
time so that history credits each item in the original plan.

## Finish estimates

The expected finish is the published start plus the in-service items for that
time. Pre-service and post-service items do not extend the service. When following
the clock, the finish stays fixed once post-service playback starts. Without a
post-service item, overtime on the last service item still counts as time behind.

## Verification

`test/timer.test.js` and `test/production-suite.test.js` cover early, on-time and late starts, missed deadlines, deliberate backward/forward navigation, pauses/resumes, exclusion and pre-service mapping, mode switching, hold/release, restart, service replacement and automatic follow.
