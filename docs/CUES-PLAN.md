# Plan: MIDI and ProPresenter cues

Not built yet. This plan says what cues will do and where they fit, so that
later work does not need to change the timer.

## What it does

A cue is one action that runs when something happens on the timer.

| When | Examples |
| --- | --- |
| An item starts | Trigger a ProPresenter macro when "Message" starts |
| Time left reaches a value | Send a MIDI note one minute before the end |
| An item goes over time | Show a stage message |
| Hold starts or ends | Turn a lighting scene on or off |

The first version only sends cues. A later version can also receive them, for
example a MIDI foot pedal that goes to the next item.

## Rules

1. **The kiosk sends cues, never a phone or remote.** Losing a controller must
   not lose a cue, and two controllers must not send it twice.
2. **The timer never waits.** A cue that fails is reported and dropped. It must
   not delay the countdown.
3. **A cue runs once.** Restarting the kiosk, reconnecting or loading the same
   state again must not repeat it. Undo and going back do not send the cues of
   the items they pass.
4. **A late cue is dropped.** After sleep or a restart, a cue more than two
   seconds late is recorded as missed.
5. **Cues can be switched off at once** with one control on every remote.
   Emergency hold pauses all cues except those set for hold.

## Where it fits

```mermaid
flowchart LR
  Timer["server/timer.js<br/>commit()"] --> Cues["server/cues.js<br/>decides what is due"]
  Clock["Clock check<br/>4 times a second"] --> Cues
  Cues --> Pro["ProPresenter<br/>HTTP"]
  Cues --> Midi["MIDI<br/>native output"]
```

`server/cues.js` is a new shared module, like `server/timer.js`. Every kiosk
runs it, inside the native host bundle.

- **Manual changes** all pass through `commit()` in `server/timer.js`. It gets
  one `onCommit(state, action)` callback.
- **Changes caused by time** do not pass through `commit()`. A countdown
  reaching one minute, or the next item starting in *Follow the clock*, is only
  worked out when someone reads the timer. So `cues.js` also compares the
  timer's position with the previous check four times a second.
- Both paths go into one pure function, `due(before, after)`, which returns the
  cues to send. It holds all the rules above and can be tested without a clock.
- The keys of cues already sent (`run id`, `item`, `cue id`) are saved with the
  timer, so a restart does not repeat them.

Cues belong to a saved service and match items by Planning Center item ID.
They survive a reload when the order changes. If an item is gone, its cues stay
listed as unmatched instead of moving to another item.

## ProPresenter

ProPresenter has an HTTP interface that is switched on under **Settings ›
Network**. The kiosk needs the computer's address and port. See the
[official reference](https://openapi.propresenter.com/).

| Cue | Request |
| --- | --- |
| Run a macro | `GET /v1/macro/{id}/trigger` |
| Show a message | `POST /v1/message/{id}/trigger` |
| Stage message on or off | `PUT` or `DELETE /v1/stage/message` |
| Start or stop a timer | `GET /v1/timer/{id}/start` or `/stop` |

Macros are the main choice. One macro can change looks, clear layers and
trigger slides, and the ProPresenter operator keeps control of what it does.

This interface has no encryption, so the native hosts need a second, narrow
network path. Today they may only reach Planning Center over HTTPS, and on Linux
GitHub for updates. The new
`cueHttp` bridge method allows one saved private network address and only the
paths above. It never carries kiosk or Planning Center credentials.

## MIDI

MIDI goes through the kiosk's own system. The shared code only decides which
message to send.

| Kiosk | Output |
| --- | --- |
| macOS, Apple TV | Core MIDI, including network sessions |
| Windows | Windows MIDI (`Windows.Devices.Midi`) |
| Android TV | `android.media.midi`, USB |
| Linux | ALSA sequencer through `aseqsend` or `amidi` |

The bridge gets two methods: `midiOutputs()` lists devices, and
`midiSend(output, bytes)` sends one message. The first version sends Note On and
Off, Control Change, Program Change and MIDI Show Control "GO".

ProPresenter also accepts MIDI, so a church can start with either path.

## Setting it up

Administrators edit cues, operators switch them on or off, viewers see them.

- **Connections**: add ProPresenter or a MIDI output, with a **Test** button.
- **Cues** on each service item: when, what and a **Send now** button.
- The timer page lists the next cue and any that failed.

New routes stay behind the normal sign-in: `cues`, `cues/connections`,
`cues/test` and `cues/enabled`.

## Order of work

1. `cues.js` with `due()` and tests for every rule, using a fake output.
2. ProPresenter macros and stage messages, tested against a fake server.
3. Setup pages on the phone and in the Linux, Mac and Windows apps.
4. MIDI output on macOS and Windows, then Linux and the TVs.
5. MIDI input, only after the outputs have been used in real services.

## Open questions

- Which ProPresenter version do the pilot churches use?
- Which MIDI devices or lighting consoles must work first?
- Should cues also be read from Planning Center item notes?
