import type { BrushParams } from "../../src/brush/params";
import { referenceStroke } from "../../src/render/reference";
import type { StrokeSource } from "../../src/render/sources";
import { encodeSamples, type StrokeSample } from "../../src/stroke/smp1";

/**
 * Draws one straight stroke (left → right) with `brush` at `size` through the CPU reference
 * renderer and measures how even it looks:
 * - `ink`: variation of the ink along the middle of the stroke (coefficient of variation,
 *   averaged over a quarter of the brush): brush-sized blotches raise it, pixel grain doesn't.
 * - `edge`: the same for the stroke's width: round bumps along the edges ("a row of
 *   circles") raise it.
 * - `gap`: the emptiest column's ink relative to the average (1 = even, 0 = a hole).
 * Pen strokes carry pressure 0.7 and tilt; mouse strokes only time (velocity dynamics).
 */
export function strokeQuality(
  brush: BrushParams,
  size: number,
  input: "pen" | "mouse" = "pen",
): { ink: number; edge: number; gap: number } {
  const b: BrushParams = { ...brush, size };
  const length = Math.max(360, size * 10);
  const margin = Math.ceil(size * 1.6) + 8;
  const y = margin;
  const pts: StrokeSample[] = [];
  const step = Math.max(1, size / 8);
  for (let x = 0, t = 0; x <= length; x += step, t += step / 0.6) {
    pts.push(
      input === "pen"
        ? { x: margin + x, y, pressure: 0.7, tiltX: 20, tiltY: 10, t }
        : { x: margin + x, y, t },
    );
  }
  const channels = input === "pen" ? { pressure: true, tilt: true, time: true } : { time: true };
  const src: StrokeSource = {
    kind: "stroke",
    opId: "q",
    opIds: ["q"],
    samples: [encodeSamples(pts, channels)],
    brush: b,
    brushHash: "q",
    color: 0x101014,
    seed: 1234,
    x: 0,
    y: 0,
    w: length + margin * 2,
    h: margin * 2,
  };
  const ww = length + margin * 2;
  const wh = margin * 2;
  const buf = referenceStroke(src, 0, 0, ww, wh);
  // The middle of the stroke: clear of the start and end tapers.
  const from = margin + Math.round(length * 0.25);
  const to = margin + Math.round(length * 0.75);
  const inks: number[] = [];
  const widths: number[] = [];
  for (let x = from; x < to; x++) {
    let ink = 0;
    let wide = 0;
    for (let yy = 0; yy < wh; yy++) {
      const a = buf[(yy * ww + x) * 4 + 3];
      ink += a;
      if (a > 0.04) wide++;
    }
    inks.push(ink);
    widths.push(wide);
  }
  const cv = (v: number[]) => {
    const m = v.reduce((s, x) => s + x, 0) / v.length;
    if (m === 0) return Infinity;
    const sd = Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
    return sd / m;
  };
  // Paper grain is pixel-sized texture, meant to be there; blotches and bumps the size of
  // the brush aren't. Averaging over a quarter of the brush keeps only the latter.
  const win = Math.max(3, Math.round(size / 4));
  const smooth = (v: number[]) =>
    v.map((_, i) => {
      const a = Math.max(0, i - (win >> 1));
      const z = Math.min(v.length, a + win);
      let t = 0;
      for (let k = a; k < z; k++) t += v[k];
      return t / (z - a);
    });
  const mean = inks.reduce((s, x) => s + x, 0) / inks.length;
  return {
    ink: cv(smooth(inks)),
    edge: cv(smooth(widths)),
    gap: mean > 0 ? Math.min(...inks) / mean : 0,
  };
}
