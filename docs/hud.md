# The HUD overlay page

[`/hud`](https://demo.kzcomp.com/hud) draws a run's timer, splits, speed and keys on
their own layer, for creators who render gameplay without the in-game HUD and add
their own in the editor. It replaces typing split times into a split tool by hand:
every value comes from the replay.

```
/hud?id=<record id>&vs=<record id>
```

`id` is the run, `vs` an optional run to compare against (the WR, a PB). Both can
also be opened as local `.replay` files.

## What comes from the replay

| On screen     | Source                                                                     |
| ------------- | -------------------------------------------------------------------------- |
| Timer         | Timer start and end events; paused stretches hold the clock still          |
| Splits        | `split`, `cpz` (checkpoint zone) and `stage` timer events, plus the finish |
| Split deltas  | The same splits in the comparison run, matched by zone, then by order      |
| Speed         | Horizontal velocity, every tick, interpolated between ticks                |
| Takeoff speed | Horizontal speed on the tick the upward jump impulse appears               |
| W A S D       | The move axes (held above 0.25, as on the watch page)                      |
| Jump, crouch  | `IN_JUMP` / jump impulse, `IN_DUCK` / duck amount                          |

Maps without split, checkpoint or stage zones have only the finish to split on.
Splits can be added and edited by hand, and with no replay loaded the page works
as a plain split timer.

The clock is stretched onto the time the game reported, so the overlay ends on
exactly the leaderboard time. `src/hudTimeline.js` does all of this and is
covered by `src/hudTimeline.test.js`.

## Exports

All exports render frame by frame at the chosen rate (30 to 240 fps) and
resolution (1080p, 1440p, 4K), so they are never choppy, only slower to make.

- **Keyed MP4**: H.264 on blue or green (VP9 WebM if the browser has no H.264
  encoder).
- **WebM with alpha**: VP9 with an alpha channel. Resolve, OBS, Kdenlive.
- **PNG sequence**: transparent PNGs, written straight into a folder in Chrome
  and Edge, or a zip elsewhere. Imports anywhere, Premiere and After Effects
  included.

The export starts a set time before the timer (the page says which frame), so
lining up that frame with the timer start in the gameplay syncs the two.

"Record view" shows the frame alone in full screen for real-time capture.
