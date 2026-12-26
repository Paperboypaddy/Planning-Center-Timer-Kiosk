# ProPresenter cues and MIDI plans

Linux, Windows, Mac and Apple TV kiosks can run a ProPresenter macro,
start or stop a ProPresenter timer, or show or clear a stage message.
This is separate from **Stage cue**,
which puts text on Service Timer's own screens. The kiosk sends the commands
even with no remote connected. On Apple TV keep the hosting app open.
A TV following another kiosk only displays its timer. Android TV does not
send unencrypted HTTP commands.

## Setting it up

1. In ProPresenter turn on the HTTP interface under **Settings › Network**.
   Use a trusted private network. Anyone who can read traffic there can see
   the commands and stage text.
2. Load a service. If it was loaded before this feature was installed, reload
   it to get Planning Center item IDs.
3. As an administrator, save the ProPresenter computer's private IPv4 address
   and port on the kiosk. Add a cue for an item. A macro ID identifies the macro
   in ProPresenter. For timer actions, enter the ProPresenter timer ID.
   A stage message can have up to 180 characters.
4. **Send now** performs the saved action immediately, even while automation is
   switched off. Try this in rehearsal. It does not count as the automatic send.
5. An administrator or operator switches cues on for this run. Saving edits,
   changing the connection or loading a service switches cues off. Switching
   back on starts from the current position. Commands already sent cannot be
   recalled. Viewers can inspect the loaded service's cues and results.

Cues stay with the saved service and match Planning Center item IDs, even if
the order changes. A removed item leaves an unmatched cue. Removing the saved
service deletes its cues. A new load starts a fresh run.

If the saved delivery history is damaged, playback can resume but cues stay off.
Check the current item and any previous sends before switching cues on again.

## When a cue runs

| Trigger | Behavior |
| --- | --- |
| Item starts | Starting playback or advancing while running. Selecting a paused item waits for Start. |
| Time left | Cross a threshold from 1 to 86,400 seconds, including by shortening a running countdown. |
| Overtime | Reach zero. In automatic playback only the final timed item goes into overtime. |
| Hold starts or ends | The active item's hold or release cue. Hold suppresses normal cues and test sends. Release leaves playback paused. |

In **Full item length**, cues follow the countdown through sleep and clock
corrections. Changing the computer clock cannot shorten or extend the two
seconds allowed for a queued send.

A saved cue runs at most once per item per run, including after undo, reset, going back
or restarting the kiosk. A backward jump or undo never triggers the destination's
start cue. Joining a schedule considers only the current timed item. Automatic
playback skips excluded and untimed items. Pausing stops clock triggers.

The timer reports the next predictable cue and the ten most recent results,
newest first. A paused timer has no predicted time. **Sent** means the HTTP
request succeeded. **Missed** means more than two seconds late, for instance
after sleep, or canceled before sending by a hold, a stop or a settings
change. **Failed** includes interrupted requests with no confirmed reply.
Check ProPresenter before sending again. There are no automatic retries.

## ProPresenter

| Action | Request |
| --- | --- |
| Run a macro | `GET /v1/macro/{id}/trigger` |
| Start or stop a timer | `GET /v1/timer/{id}/start` or `GET /v1/timer/{id}/stop` |
| Show stage message | `PUT /v1/stage/message` with plain UTF-8 text |
| Clear stage message | `DELETE /v1/stage/message` |

Each [native bridge](DEVELOPMENT.md) accepts only these actions. A macro
or timer ID uses 1–80 ASCII letters, digits, hyphens or underscores. See the
[ProPresenter reference](https://openapi.propresenter.com/).

## Remote API

Check for `capabilities.cues === 1` on the timer. Its `automation` contains
`revision`, `configured`, `enabled`, `next` (null or `{cue, at}`) and `recent`
(entries with `cue`, `at` in epoch milliseconds and `status`). The cue revision
is separate from the playback revision. It changes on a new run, on edits and
on every stop request during a run, even when cues are already off. This
prevents a delayed request from turning them back on.

| Route | Body |
| --- | --- |
| GET /api/cues | Returns automation fields plus `serviceId` (local timer ID), `items`, `cues` and, for administrators, `connection` |
| POST /api/cues/enabled | `enabled` boolean and, when enabling, the current cue `revision` |
| POST /api/cues/connections | `revision` and `connection` with `address` and integer `port` (1–65535), or null to disconnect |
| POST /api/cues | `revision`, `serviceId` and the full `cues` list, at most 50 |
| POST /api/cues/test | `revision`, `serviceId` and saved cue `id` |

Every successful write returns the GET response. A stale edit returns 409.
Keep each cue's `id`, omitting it for a new cue. Set `itemId`, `when` (start,
remaining, overtime, hold or release), `seconds` for remaining, `action`
(macro, timerStart, timerStop, stage or clear) and `value` for the macro ID,
timer ID or stage text.

## How it runs

`server/cue-controller.js` checks timer commits and the native host clock
(four times per second) with `due()` in `server/cues.js`. It reserves each cue
in the timer file before starting any output. Undo does not restore that
ledger. If writing fails, nothing is sent. Automatic sends run in order, with
up to eight outstanding. The kiosk drops excess sends as failed instead of
delaying playback. Timing, restart and access tests use a fake clock and output.
The Linux transport tests use a local HTTP server.

## Future work

ProPresenter message triggers, native output on other kiosks and MIDI are
still planned. The proposed MIDI bridge lists devices with
`midiOutputs()` and sends one message with `midiSend(output, bytes)`. Start with
Note On and Off, Control Change, Program Change and MIDI Show Control "GO".

| Kiosk | Proposed output |
| --- | --- |
| macOS, Apple TV | Core MIDI, including network sessions |
| Windows | Windows MIDI (`Windows.Devices.Midi`) |
| Android TV | `android.media.midi`, USB |
| Linux | ALSA sequencer through `aseqsend` or `amidi` |

Try outputs in real services before considering MIDI input such as a foot
pedal. Pilot sites still need to identify their ProPresenter versions, lighting
consoles and any need to import cues from Planning Center notes.
