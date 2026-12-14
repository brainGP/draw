import type { BlendMode as DocBlendMode } from "../doc/types";
import { grainDepth, grainFactor } from "../brush/grain";
import { DAB_STRIDE, generateDabs } from "../brush/dabs";
import type { DocMeta } from "../doc/types";
import type { DecodedImage } from "../raster/png";
import { concatSamples } from "../stroke/samples";
import { decodeSamples } from "../stroke/smp1";
import type { RenderSource, StrokeSource } from "./sources";
import { placedPatch } from "./placed";
import { polygonPatch } from "./polygon";

/**
 * Background drawing constants shared by the GPU background shader and the CPU reference.
 * A transparent canvas shows a view-anchored checkerboard (Engine §4.6).
 */
export const CHECKER = { cssPx: 8, light: 0xffffff, dark: 0xd8d8d8 } as const;

/** Checker cell size in device px for a DPR (at least 1). */
export const checkerCell = (dpr: number) => Math.max(1, Math.round(CHECKER.cssPx * dpr));

export type ReferenceLayer = {
  visible: boolean;
  opacity: number;
  /** Layer blend (default "normal"); modes the renderer doesn't implement draw as normal. */
  blend?: DocBlendMode;
  sources: RenderSource[];
};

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
  /** The renderer's stroke buffer (RendererStats.strokeFormat). Default "rgba16f". */
  strokeFormat?: "rgba16f" | "rgba8";
};

const q = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** The dab shader's 4×4 Bayer matrix (dab.frag). */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * Rasterizes a stroke's dabs into a premultiplied buffer covering the window
 * [wx, wx+ww) × [wy, wy+wh) (canvas px), as the dab shader does per fragment.
 *
 * `rgba8` models the RGBA8 stroke buffer (the fallback when half float isn't renderable): the
 * shader dithers each dab's alpha by canvas pixel, and the target stores 8 bits per channel
 * after **every** dab blend, so low-flow strokes accumulate rounding. Without it the buffer is
 * float, standing in for RGBA16F (whose rounding is far below 1/255).
 */
export function referenceStroke(
  src: StrokeSource,
  wx: number,
  wy: number,
  ww: number,
  wh: number,
  rgba8 = false,
) {
  const buf = new Float64Array(ww * wh * 4);
  const dabs = generateDabs(
    src.brush,
    src.seed,
    concatSamples(src.samples.map((b) => decodeSamples(b))),
  );
  const c1 = [(src.color >> 16) & 255, (src.color >> 8) & 255, src.color & 255].map((v) => v / 255);
  const c2v = src.color2 ?? src.color;
  const c2 = [(c2v >> 16) & 255, (c2v >> 8) & 255, c2v & 255].map((v) => v / 255);
  const max = src.brush.accumulate === "max";
  const grain = src.brush.grain && src.brush.grain.depth > 0 ? src.brush.grain : null;
  const d = dabs.data;
  for (let i = 0; i < dabs.n; i++) {
    const o = i * DAB_STRIDE;
    const [cr, cg, cb] = mixColour(c1, c2, d[o + 7]);
    const [x, y, r, round, ang, alpha, hard] = [
      d[o],
      d[o + 1],
      d[o + 2],
      d[o + 3],
      d[o + 4],
      d[o + 5],
      d[o + 6],
    ];
    const ext = r + 1;
    const x0 = Math.max(wx, Math.ceil(x - ext - 0.5));
    const x1 = Math.min(wx + ww - 1, Math.floor(x + ext - 0.5));
    const y0 = Math.max(wy, Math.ceil(y - ext - 0.5));
    const y1 = Math.min(wy + wh - 1, Math.floor(y + ext - 0.5));
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const e0 = Math.min(hard * r, r - 1);
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - x;
        const dy = py + 0.5 - y;
        const lx = cos * dx + sin * dy;
        const ly = (-sin * dx + cos * dy) / round;
        let a = alpha * (1 - smoothstep(e0, r, Math.hypot(lx, ly)));
        if (a <= 0) continue; // the shader discards these fragments
        if (grain) a *= grainFactor(px + 0.5, py + 0.5, grain.scale, grainDepth(grain.depth, r));
        if (rgba8) {
          const b = BAYER[(py & 3) * 4 + (px & 3)];
          a = Math.min(1, Math.max(0, a + (b / 16 - 0.46875) / 255));
        }
        const k = ((py - wy) * ww + (px - wx)) * 4;
        const src4 = [cr * a, cg * a, cb * a, a];
        for (let c = 0; c < 4; c++) {
          const v = max ? Math.max(buf[k + c], src4[c]) : src4[c] + buf[k + c] * (1 - a);
          buf[k + c] = rgba8 ? Math.round(Math.min(1, Math.max(0, v)) * 255) / 255 : v;
        }
      }
    }
  }
  return buf;
}

/** The dab shader's colour blend: mixed in (approximately) linear light. */
export function mixColour(a: number[], b: number[], t: number): [number, number, number] {
  if (t <= 0) return [a[0], a[1], a[2]];
  const m = (x: number, y: number) =>
    Math.pow(Math.pow(x, 2.2) * (1 - t) + Math.pow(y, 2.2) * t, 1 / 2.2);
  return [m(a[0], b[0]), m(a[1], b[1]), m(a[2], b[2])];
}

/**
 * CPU reference for the compositor at a pixel-aligned camera: the expected RGBA8 frame
 * (top-left origin, premultiplied), computed the way the GPU pipeline does it. Each layer is
 * built like its RGBA8 tiles: patches are premultiplied and blended "over"; a stroke's dabs
 * accumulate in a float stroke buffer which is then merged "over" at the brush opacity, with
 * RGBA8 storage after each op. Visible layers are then blended over the background with
 * their opacity. GPU rounding (and the half-float stroke buffer) may differ by ≤ 2/255
 * (Perf §8.6).
 */
export function referenceFrame(s: ReferenceScene): Uint8Array {
  const { w: W, h: H } = s.view;
  const out = new Uint8Array(W * H * 4);
  const pb = s.pasteboard ?? [0, 0, 0, 0];
  const cell = checkerCell(s.dpr);
  const bg = s.meta.background;
  const rgb = (c: number) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  // The visible canvas window.
  const wx = Math.max(0, -s.offset.x);
  const wy = Math.max(0, -s.offset.y);
  const ww = Math.max(0, Math.min(s.meta.width, W - s.offset.x) - wx);
  const wh = Math.max(0, Math.min(s.meta.height, H - s.offset.y) - wy);
  const layers: { img: Uint8Array; opacity: number; blend: DocBlendMode }[] = [];
  const polygonImages = new Map<string, DecodedImage>();
  for (const layer of s.layers) {
    if (!layer.visible || ww === 0 || wh === 0) continue;
    const img = new Uint8Array(ww * wh * 4);
    for (const src0 of layer.sources) {
      let src = src0;
      if (src.kind === "polygon") {
        // Same CPU rasterization the renderer uploads, folded as a patch.
        const x0 = Math.max(wx, src.x);
        const y0 = Math.max(wy, src.y);
        const pimg = polygonPatch(
          src,
          x0,
          y0,
          Math.min(wx + ww, src.x + src.w) - x0,
          Math.min(wy + wh, src.y + src.h) - y0,
        );
        if (!pimg) continue;
        const key = `polygon:${src.opId}`;
        polygonImages.set(key, pimg);
        src = { kind: "patch", opId: src.opId, hash: key, x: x0, y: y0, w: pimg.w, h: pimg.h };
      }
      if (src.kind === "placed") {
        // Resampled on the CPU exactly as the renderer does, then folded as a patch.
        const pic = s.patches.get(src.hash);
        const x0 = Math.max(wx, src.x);
        const y0 = Math.max(wy, src.y);
        const rw = Math.min(wx + ww, src.x + src.w) - x0;
        const rh = Math.min(wy + wh, src.y + src.h) - y0;
        const pimg = pic && rw > 0 && rh > 0 ? placedPatch(src, pic, x0, y0, rw, rh) : null;
        if (!pimg) continue;
        const key = `placed:${src.opId}`;
        polygonImages.set(key, pimg);
        src = { kind: "patch", opId: src.opId, hash: key, x: x0, y: y0, w: pimg.w, h: pimg.h };
      }
      if (src.kind === "patch") {
        const pimg = s.patches.get(src.hash) ?? polygonImages.get(src.hash);
        if (!pimg) continue;
        for (let y = Math.max(wy, src.y); y < Math.min(wy + wh, src.y + src.h); y++) {
          for (let x = Math.max(wx, src.x); x < Math.min(wx + ww, src.x + src.w); x++) {
            const i = ((y - src.y) * pimg.w + (x - src.x)) * 4;
            const a = pimg.rgba[i + 3] / 255;
            const k = ((y - wy) * ww + (x - wx)) * 4;
            for (let c = 0; c < 4; c++) {
              const sv = c === 3 ? a : (pimg.rgba[i + c] / 255) * a;
              img[k + c] = q(sv + (img[k + c] / 255) * (1 - a));
            }
          }
        }
      } else {
        const sb = referenceStroke(src, wx, wy, ww, wh, s.strokeFormat === "rgba8");
        const op = src.brush.opacity;
        const erase = src.brush.eraser;
        for (let k = 0; k < img.length; k += 4) {
          const sa = sb[k + 3] * op;
          if (sa <= 0) continue;
          for (let c = 0; c < 4; c++)
            img[k + c] = erase
              ? q((img[k + c] / 255) * (1 - sa)) // eraser: d·(1−sa)
              : q(sb[k + c] * op + (img[k + c] / 255) * (1 - sa));
        }
      }
    }
    layers.push({ img, opacity: layer.opacity, blend: layer.blend ?? "normal" });
  }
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
      const k = ((cy - wy) * ww + (cx - wx)) * 4;
      for (const l of layers) {
        if (l.img[k + 3] === 0 && l.img[k] === 0 && l.img[k + 1] === 0 && l.img[k + 2] === 0)
          continue;
        const sa = (l.img[k + 3] / 255) * l.opacity;
        for (let c = 0; c < 4; c++) {
          const sv = (l.img[k + c] / 255) * l.opacity; // premultiplied source
          const dv = d[c] / 255; // the destination is opaque here
          d[c] = q(
            l.blend === "multiply"
              ? sv * dv + dv * (1 - sa)
              : l.blend === "screen"
                ? sv + dv - sv * dv
                : l.blend === "add"
                  ? Math.min(1, sv + dv)
                  : sv + dv * (1 - sa),
          );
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
