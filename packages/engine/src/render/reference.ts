import type { DocMeta } from "../doc/types";
import type { DecodedImage } from "../raster/png";
import type { PatchSource } from "./sources";

/**
 * Background drawing constants shared by the GPU background shader and the CPU reference.
 * A transparent canvas shows a view-anchored checkerboard (Engine §4.6).
 */
export const CHECKER = { cssPx: 8, light: 0xffffff, dark: 0xd8d8d8 } as const;

/** Checker cell size in device px for a DPR (at least 1). */
export const checkerCell = (dpr: number) => Math.max(1, Math.round(CHECKER.cssPx * dpr));

export type ReferenceLayer = { visible: boolean; opacity: number; sources: PatchSource[] };

export type ReferenceScene = {
  meta: Pick<DocMeta, "width" | "height" | "background">;
  layers: ReferenceLayer[];
  patches: ReadonlyMap<string, DecodedImage>;
  /** Device px of the output. */
  view: { w: number; h: number };
  /** Device px where canvas (0, 0) lands; integers (pixel-aligned camera at 1 device px/canvas px). */
  offset: { x: number; y: number };
  dpr: number;
  /** Premultiplied RGBA bytes outside the artboard. */
  pasteboard?: [number, number, number, number];
};

const q = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));

/**
 * CPU reference for the compositor at a pixel-aligned camera: the expected RGBA8 frame
 * (top-left origin, premultiplied), computed the way the GPU pipeline does it: patches are
 * premultiplied and blended "over" into a layer tile with RGBA8 storage after each op, then each
 * visible layer is blended over the background with its opacity. Used by the browser tests; GPU
 * rounding may differ by ≤ 2/255 (Perf §8.6).
 */
export function referenceFrame(s: ReferenceScene): Uint8Array {
  const { w: W, h: H } = s.view;
  const out = new Uint8Array(W * H * 4);
  const pb = s.pasteboard ?? [0, 0, 0, 0];
  const cell = checkerCell(s.dpr);
  const bg = s.meta.background;
  const rgb = (c: number) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  const layerPx = new Float64Array(4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const cx = x - s.offset.x;
      const cy = y - s.offset.y;
      if (cx < 0 || cy < 0 || cx >= s.meta.width || cy >= s.meta.height) {
        out.set(pb, o);
        continue;
      }
      let d: number[];
      if (bg.transparent) {
        const dark = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 1;
        d = [...rgb(dark ? CHECKER.dark : CHECKER.light), 255];
      } else d = [...rgb(bg.color), 255];
      for (const layer of s.layers) {
        if (!layer.visible) continue;
        // Fold the layer's ops at this pixel, quantizing like an RGBA8 tile.
        layerPx.fill(0);
        let any = false;
        for (const src of layer.sources) {
          const px = cx - src.x;
          const py = cy - src.y;
          if (px < 0 || py < 0 || px >= src.w || py >= src.h) continue;
          const img = s.patches.get(src.hash);
          if (!img) continue;
          const i = (py * img.w + px) * 4;
          const a = img.rgba[i + 3] / 255;
          for (let k = 0; k < 4; k++) {
            const sv = k === 3 ? a : (img.rgba[i + k] / 255) * a;
            layerPx[k] = q(sv + (layerPx[k] / 255) * (1 - a));
          }
          any = true;
        }
        if (!any) continue;
        const op = layer.opacity;
        const sa = (layerPx[3] / 255) * op;
        for (let k = 0; k < 4; k++) {
          const sv = (layerPx[k] / 255) * op;
          d[k] = q(sv + (d[k] / 255) * (1 - sa));
        }
      }
      out[o] = d[0];
      out[o + 1] = d[1];
      out[o + 2] = d[2];
      out[o + 3] = d[3];
    }
  }
  return out;
}

/** Compares two RGBA8 frames: pixels differing by more than `tol` in any channel. */
export function diffFrames(a: Uint8Array, b: Uint8Array, tol = 2) {
  if (a.length !== b.length) throw new Error("frame sizes differ");
  let bad = 0;
  let maxDelta = 0;
  let first = -1;
  for (let i = 0; i < a.length; i += 4) {
    let m = 0;
    for (let k = 0; k < 4; k++) m = Math.max(m, Math.abs(a[i + k] - b[i + k]));
    maxDelta = Math.max(maxDelta, m);
    if (m > tol) {
      bad++;
      if (first < 0) first = i / 4;
    }
  }
  return { pixels: a.length / 4, bad, maxDelta, firstBad: first };
}
