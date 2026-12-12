import { sha256 } from "../core/hash";
import { mulberry32 } from "../core/prng";
import { toHex } from "../core/encoding";
import type { BrushParams } from "../brush/params";
import { DAB_STRIDE, generateDabs } from "../brush/dabs";
import { SampleBuffer } from "../stroke/samples";
import { CH_PRESSURE, CH_TILT, CH_TIME } from "../stroke/smp1";

/**
 * Brush configurations for the M3 drawing harness and tests. Test fixtures, not the product
 * presets (those are M4).
 */
const BASE: BrushParams = {
  v: 1,
  tip: { shape: "round", roundness: 1, angle: 0 },
  size: 24,
  minSize: 0.2,
  hardness: 0.7,
  opacity: 1,
  flow: 0.8,
  spacing: 0.1,
  accumulate: "over",
  dynamics: {
    pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
    tilt: { size: 0, angle: false },
    rotation: "fixed",
    jitter: { size: 0, angle: 0, scatter: 0, opacity: 0 },
  },
  smoothing: 0.3,
  stabilization: 0,
  stabilizerMode: "lazy",
  eraser: false,
};
const dyn = (d: Partial<BrushParams["dynamics"]>) => ({ ...BASE.dynamics, ...d });

export const DEV_TEST_BRUSHES: Record<string, BrushParams> = {
  test: BASE,
  soft: { ...BASE, size: 60, hardness: 0.1, flow: 0.3, opacity: 0.8, spacing: 0.08 },
  jitter: {
    ...BASE,
    size: 30,
    spacing: 0.3,
    dynamics: dyn({ jitter: { size: 0.4, angle: 0.5, scatter: 1.2, opacity: 0.4 } }),
  },
  flat: {
    ...BASE,
    size: 40,
    tip: { shape: "round", roundness: 0.25, angle: 30 },
    dynamics: dyn({ rotation: "direction" }),
  },
  max: { ...BASE, size: 50, flow: 0.5, opacity: 0.7, accumulate: "max", hardness: 0.3 },
  airbrush: { ...BASE, size: 80, hardness: 0, flow: 0.08, spacing: 0.2, airbrush: { rate: 60 } },
  big: { ...BASE, size: 200, hardness: 0.6, spacing: 0.05, smoothing: 0.3 },
  stabilized: { ...BASE, stabilization: 0.6 },
};

/**
 * sha256 prefixes of the dab streams for a fixed input and five test brushes. The engine test
 * pins these values under Node and the E2E test checks each browser produces the same ones:
 * dab generation must not depend on the JavaScript engine (doc §1 deterministic replay).
 */
export async function devDabHashes(): Promise<string[]> {
  const out: string[] = [];
  for (const name of ["test", "jitter", "flat", "airbrush", "max"]) {
    // Input built from integer PRNG output and exact arithmetic only (no Math.sin): the
    // fixture itself must be identical in every engine.
    const rnd = mulberry32(7);
    const b = new SampleBuffer(CH_PRESSURE | CH_TILT | CH_TIME);
    let x = 100;
    let y = 200;
    let vy = 0;
    for (let i = 0; i < 300; i++) {
      vy += (rnd() - 0.5) * 1.5 - (y - 200) * 0.01;
      x += 1 + rnd() * 6;
      y += vy;
      b.push(x, y, 0.1 + rnd() * 0.8, (i % 60) - 30, ((i * 7) % 50) - 25, 0, i * 8.25);
    }
    const d = generateDabs(DEV_TEST_BRUSHES[name], 42, b);
    const bytes = new Uint8Array(d.data.buffer, 0, d.n * DAB_STRIDE * 4).slice();
    out.push(toHex(await sha256(bytes)).slice(0, 16));
  }
  return out;
}
