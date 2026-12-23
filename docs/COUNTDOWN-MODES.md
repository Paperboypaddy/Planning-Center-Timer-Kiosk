# Countdown modes

The server supports two manual countdown modes and keeps the existing automatic scheduled playback option.

- Full item length: each item's countdown starts at its actual transition with the full planned length. Pausing freezes the countdown. Explicit adjustments and custom durations are available.
- End item on time: select a published Planning Center service time. The current item's deadline is the selected service start plus the cumulative planned lengths through that item, with pre-service time subtracted and excluded items skipped. Starting early gives more time; starting late gives less. A missed deadline becomes overtime and does not auto-advance the operator's selected item. Pausing freezes the display; resuming recomputes against the same absolute deadline. Manual navigation uses the destination's planned deadline. Duration overrides require explicitly switching to full item length.
- Automatic scheduled playback remains a separate action that follows the absolute clock and advances timed items.

This behavior follows Planning Center Services LIVE's Full Item Length and End Item on Time settings. Planning Center also offers an End Service on Time display that counts to the overall service end; the kiosk's schedule-aligned item countdown preserves the planned item deadlines without changing automatically in manual operation.

References: https://help.planningcenter.com/en/139479-what-is-services-live-.html and https://www.planningcenter.com/blog/live-3

## Remote protocol

GET /api/timer reports capabilities.timingModes=1, timingMode=duration or schedule, planTimeId, revision, index, now, deadline and remaining. The existing schedule field indicates active automatic playback, not the manually advancing schedule-aligned mode. A client should continue displaying the server-provided deadline (or frozen remaining) and must not implement an independent clock schedule.

POST /api/timer with action=timingMode, mode=duration or schedule, optional timeId (required if there is no selected service time for schedule mode), current revision and indexAtClick changes the shared mode. The revision is updated and persisted. Switching to schedule reanchors the active item. Switching back to duration subtracts actual running time already spent on the active item. The backend rejects explicit duration overrides while schedule-aligned.

Existing kiosk TV page and Flutter remote render the selected mode. Companion payloads include the mode label. Any future standalone TV endpoint should consume the same server snapshot and authoritative deadline.

## Verification

Synthetic backend tests include early, on-time and late starts, missed deadlines, deliberate backward/forward navigation, pauses/resumes, exclusion and pre-service mapping, mode switching, hold/release, server restart, service replacement and preservation of automatic follow. Actual local TV browser rendered the scheduled mode label and the anchored countdown. Current branch tests preserve the earlier suite results.
