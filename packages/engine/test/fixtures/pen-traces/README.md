# Recorded pen traces

Real pointer-event recordings used by `test/pressure.test.ts` to check pressure
classification against actual hardware (M3 exit criterion "pressure classification
tests with recorded traces").

**None are recorded yet.** Recording needs a pen tablet or stylus device, which wasn't
available when M3 was built. Until traces exist, that criterion is NOT VERIFIED.

## How to record one

1. Run the web app with dev pages enabled and open `/dev/draw`.
2. Press **Record trace**, draw three or four strokes with the pen (light and firm), then
   press **Stop & download**.
3. Edit the downloaded JSON: fill in `device` (e.g. "Wacom Intuos Pro M") and `browser`, and
   set `expected.pressure` (`"real"` for a pressure-sensitive pen, `"binary"` when the browser
   reports no pressure) and, if known, `expected.tilt`.
4. Save it here as `<device>-<browser>.json` and run `npm test -w @drawtogether/engine`.

Traces contain only pointer coordinates, pressure, tilt, twist, buttons and timestamps.
