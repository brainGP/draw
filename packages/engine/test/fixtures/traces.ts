import { mulberry32 } from "../../src/core/prng";
import type { StrokeSample } from "../../src/stroke/smp1";

/**
 * Deterministic synthetic input traces shaped like real 120 Hz pointer input: a smooth curved
 * path with 2–10 canvas px between samples, ~8.3 ms apart, pressure varying smoothly with small
 * noise, tilt drifting slowly. Used for codec size measurements (doc §4.2 table).
 */
export function trace(
  n: number,
  { pressure = false, tilt = false, time = false, seed = 7 } = {},
): StrokeSample[] {
  const rnd = mulberry32(seed);
  const out: StrokeSample[] = [];
  let x = 1200 + rnd() * 200;
  let y = 900 + rnd() * 200;
  let heading = rnd() * Math.PI * 2;
  let t = 1000;
  for (let i = 0; i < n; i++) {
    const s: StrokeSample = { x, y };
    if (pressure)
      s.pressure = Math.min(1, Math.max(0, 0.45 + 0.3 * Math.sin(i / 25) + (rnd() - 0.5) * 0.02));
    if (tilt) {
      s.tiltX = Math.round(30 + 8 * Math.sin(i / 40));
      s.tiltY = Math.round(-12 + 5 * Math.cos(i / 35));
    }
    if (time) s.t = t;
    out.push(s);
    const step = 2 + rnd() * 8;
    heading += (rnd() - 0.5) * 0.25;
    x += Math.cos(heading) * step;
    y += Math.sin(heading) * step;
    t += 8 + rnd() * 0.7;
  }
  return out;
}
