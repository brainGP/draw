import type { BrushParams } from "./params";

/**
 * The brush presets the workspace ships (M4). Each is an ordinary BrushParams config: a
 * stroke stores the canonical config by hash, so changing a preset here never changes
 * strokes already drawn (they keep the config they were drawn with).
 *
 * Only features the renderer implements are used: round tips, pressure/tilt/velocity
 * dynamics, jitter, airbrush and eraser. Velocity dynamics only act without real pen
 * pressure (finger, mouse): faster strokes get thinner and lines taper in, like ink. Texture tips and grain are not implemented yet.
 */
export type BrushPresetId =
  "pencil" | "ink" | "marker" | "blend" | "airbrush" | "soft-eraser" | "eraser";

export type BrushPreset = {
  id: BrushPresetId;
  name: string;
  /** Short description for the brush panel. */
  hint: string;
  /** Eraser presets erase; the rest paint with the current color. */
  kind: "paint" | "erase";
  params: BrushParams;
};

const BASE: BrushParams = {
  v: 1,
  tip: { shape: "round", roundness: 1, angle: 0 },
  size: 12,
  minSize: 0.15,
  hardness: 0.8,
  opacity: 1,
  flow: 1,
  spacing: 0.08,
  accumulate: "over",
  dynamics: {
    pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
    tilt: { size: 0, angle: false },
    rotation: "fixed",
    jitter: { size: 0, angle: 0, scatter: 0, opacity: 0 },
  },
  smoothing: 0.35,
  stabilization: 0,
  stabilizerMode: "lazy",
  eraser: false,
};

const dyn = (d: Partial<BrushParams["dynamics"]>): BrushParams["dynamics"] => ({
  ...BASE.dynamics,
  ...d,
});

export const BRUSH_PRESETS: readonly BrushPreset[] = [
  {
    id: "pencil",
    name: "Pencil",
    hint: "Graphite: grainy edges, darker as you press",
    kind: "paint",
    params: {
      ...BASE,
      // A slightly flat, fairly hard graphite tip; strong flow so black reads as graphite,
      // not pale grey; per-dab opacity and scatter jitter give the paper-grain edge.
      tip: { shape: "round", roundness: 0.8, angle: 30 },
      size: 3.5,
      minSize: 0.45,
      hardness: 0.8,
      flow: 0.85,
      spacing: 0.1,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.3, 0.2, 0.7, 0.8] },
        jitter: { size: 0.12, angle: 0, scatter: 0.16, opacity: 0.35 },
        velocity: { size: 0.25 },
      }),
      smoothing: 0.2,
    },
  },
  {
    id: "ink",
    name: "Ink pen",
    hint: "Crisp lines that taper with pressure or speed",
    kind: "paint",
    params: {
      ...BASE,
      size: 8,
      minSize: 0.1,
      hardness: 0.95,
      spacing: 0.05,
      smoothing: 0.5,
      dynamics: dyn({ velocity: { size: 0.7 } }),
    },
  },
  {
    id: "marker",
    name: "Marker",
    hint: "Flat, even colour that doesn't build up",
    kind: "paint",
    params: {
      ...BASE,
      size: 28,
      minSize: 0.8,
      hardness: 0.85,
      opacity: 0.85,
      flow: 1,
      spacing: 0.06,
      accumulate: "max",
      tip: { shape: "round", roundness: 0.55, angle: 35 },
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
        tilt: { size: 0, angle: true },
        rotation: "tilt",
        velocity: { size: 0.3 },
      }),
      smoothing: 0.3,
    },
  },
  {
    id: "blend",
    name: "Blend pen",
    hint: "Soft pen that glides between your two colours",
    kind: "paint",
    params: {
      ...BASE,
      // A soft, low-flow round tip that builds up smoothly ("blurry" edges); along the stroke
      // the colour glides from the colour to the second colour and back (dynamics.blend).
      size: 32,
      minSize: 0.4,
      hardness: 0.1,
      flow: 0.4,
      spacing: 0.05,
      accumulate: "over",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
        blend: { length: 480 },
      }),
      smoothing: 0.45,
    },
  },
  {
    id: "airbrush",
    name: "Soft airbrush",
    hint: "Builds up softly while you hold still",
    kind: "paint",
    params: {
      ...BASE,
      size: 90,
      minSize: 0.5,
      hardness: 0,
      flow: 0.06,
      spacing: 0.15,
      dynamics: dyn({
        pressure: { size: false, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
      }),
      airbrush: { rate: 60 },
      smoothing: 0.2,
    },
  },
  {
    id: "soft-eraser",
    name: "Soft eraser",
    hint: "Fades artwork away gently",
    kind: "erase",
    params: {
      ...BASE,
      size: 60,
      minSize: 0.5,
      hardness: 0.1,
      flow: 0.35,
      spacing: 0.1,
      eraser: true,
      smoothing: 0.2,
    },
  },
  {
    id: "eraser",
    name: "Eraser",
    hint: "Removes artwork cleanly",
    kind: "erase",
    params: { ...BASE, size: 24, minSize: 0.6, hardness: 0.9, eraser: true, smoothing: 0.2 },
  },
];

export function brushPreset(id: BrushPresetId): BrushPreset {
  const p = BRUSH_PRESETS.find((b) => b.id === id);
  if (!p) throw new RangeError(`unknown brush preset ${id}`);
  return p;
}
