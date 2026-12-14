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
  | "pencil"
  | "pencil-hard"
  | "pencil-soft"
  | "mechanical"
  | "colored-pencil"
  | "charcoal"
  | "ink"
  | "fineliner"
  | "technical"
  | "brush-pen"
  | "calligraphy"
  | "marker"
  | "felt-tip"
  | "highlighter"
  | "blend"
  | "round-brush"
  | "flat-brush"
  | "gouache"
  | "watercolor"
  | "crayon"
  | "airbrush"
  | "hard-airbrush"
  | "soft-eraser"
  | "eraser";

/**
 * How the brush menu groups them: the families drawing apps (Procreate, Clip Studio, Krita,
 * Fresco) open with, in the order artists reach for them (sketch → ink → colour → shade).
 */
export const BRUSH_FAMILIES = [
  { id: "pencils", name: "Pencils", hint: "Sketching and shading" },
  { id: "pens", name: "Pens & ink", hint: "Clean lines and lettering" },
  { id: "markers", name: "Markers", hint: "Flat colour and highlights" },
  { id: "paint", name: "Paint", hint: "Brushes, washes and blends" },
  { id: "airbrush", name: "Airbrush", hint: "Soft shading and glow" },
  { id: "erasers", name: "Erasers", hint: "Clean or soft removal" },
] as const;
export type BrushFamilyId = (typeof BRUSH_FAMILIES)[number]["id"];

export type BrushPreset = {
  id: BrushPresetId;
  family: BrushFamilyId;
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
    family: "pencils",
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
        jitter: { size: 0.03, angle: 0, scatter: 0.03, opacity: 0 },
        velocity: { size: 0.25 },
      }),
      grain: { textureId: "paper", scale: 1.4, depth: 0.7 },
      smoothing: 0.2,
    },
  },
  {
    id: "ink",
    family: "pens",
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
    family: "markers",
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
    family: "paint",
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
    family: "airbrush",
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
    family: "erasers",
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
    family: "erasers",
    name: "Eraser",
    hint: "Removes artwork cleanly",
    kind: "erase",
    params: { ...BASE, size: 24, minSize: 0.6, hardness: 0.9, eraser: true, smoothing: 0.2 },
  },
  /* Pencils */
  {
    id: "pencil-hard",
    family: "pencils",
    name: "Hard pencil (2H)",
    hint: "Light, thin lines for under-sketches",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.85, angle: 30 },
      size: 2.2,
      minSize: 0.6,
      hardness: 0.85,
      opacity: 0.55,
      flow: 0.7,
      spacing: 0.1,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: false, opacity: false, flow: true, curve: [0.3, 0.2, 0.7, 0.8] },
        jitter: { size: 0.02, angle: 0, scatter: 0.02, opacity: 0 },
      }),
      grain: { textureId: "paper", scale: 1.2, depth: 0.55 },
      smoothing: 0.25,
    },
  },
  {
    id: "pencil-soft",
    family: "pencils",
    name: "Soft pencil (6B)",
    hint: "Dark, broad graphite for shading",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.7, angle: 30 },
      size: 7,
      minSize: 0.35,
      hardness: 0.65,
      flow: 0.9,
      spacing: 0.08,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.2, 0.35, 0.6, 0.9] },
        tilt: { size: 0.6, angle: true },
        rotation: "tilt",
        jitter: { size: 0.03, angle: 0, scatter: 0.03, opacity: 0 },
      }),
      grain: { textureId: "paper", scale: 1.7, depth: 0.75 },
      smoothing: 0.2,
    },
  },
  {
    id: "mechanical",
    family: "pencils",
    name: "Mechanical pencil",
    hint: "One fine, even width: plans and details",
    kind: "paint",
    params: {
      ...BASE,
      size: 1.6,
      minSize: 0.85,
      hardness: 0.9,
      flow: 0.85,
      spacing: 0.1,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
        jitter: { size: 0, angle: 0, scatter: 0, opacity: 0 },
      }),
      grain: { textureId: "paper", scale: 1.2, depth: 0.4 },
      smoothing: 0.3,
    },
  },
  {
    id: "colored-pencil",
    family: "pencils",
    name: "Coloured pencil",
    hint: "Waxy, layerable colour with paper showing",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.8, angle: 20 },
      size: 5,
      minSize: 0.5,
      hardness: 0.7,
      opacity: 0.8,
      flow: 0.75,
      spacing: 0.1,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.3, 0.2, 0.7, 0.8] },
        jitter: { size: 0.02, angle: 0, scatter: 0.03, opacity: 0 },
      }),
      grain: { textureId: "paper", scale: 1.3, depth: 0.6 },
      smoothing: 0.2,
    },
  },
  {
    id: "charcoal",
    family: "pencils",
    name: "Charcoal",
    hint: "Rough, smoky marks that tilt wide",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.45, angle: 60 },
      size: 16,
      minSize: 0.4,
      hardness: 0.55,
      flow: 0.7,
      spacing: 0.07,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.2, 0.3, 0.6, 0.9] },
        tilt: { size: 0.8, angle: true },
        rotation: "tilt",
        jitter: { size: 0.02, angle: 0.02, scatter: 0.03, opacity: 0 },
      }),
      grain: { textureId: "paper", scale: 1.9, depth: 0.85 },
      smoothing: 0.15,
    },
  },
  /* Pens & ink */
  {
    id: "fineliner",
    family: "pens",
    name: "Fineliner",
    hint: "Even-width felt line for clean outlines",
    kind: "paint",
    params: {
      ...BASE,
      size: 3,
      minSize: 1,
      hardness: 0.92,
      spacing: 0.05,
      dynamics: dyn({
        pressure: { size: false, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
      }),
      smoothing: 0.5,
    },
  },
  {
    id: "technical",
    family: "pens",
    name: "Technical pen",
    hint: "Hairline, perfectly steady: diagrams and hatching",
    kind: "paint",
    params: {
      ...BASE,
      size: 1.2,
      minSize: 1,
      hardness: 1,
      spacing: 0.05,
      dynamics: dyn({
        pressure: { size: false, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
      }),
      smoothing: 0.6,
      stabilization: 0.2,
    },
  },
  {
    id: "brush-pen",
    family: "pens",
    name: "Brush pen",
    hint: "Thick-to-thin strokes for comics and lettering",
    kind: "paint",
    params: {
      ...BASE,
      size: 16,
      minSize: 0.04,
      hardness: 0.95,
      spacing: 0.04,
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: false, curve: [0.4, 0.05, 0.8, 0.6] },
        velocity: { size: 0.85 },
      }),
      smoothing: 0.55,
    },
  },
  {
    id: "calligraphy",
    family: "pens",
    name: "Calligraphy",
    hint: "A slanted flat nib: thick down, thin across",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.18, angle: 45 },
      size: 18,
      minSize: 0.5,
      hardness: 0.95,
      spacing: 0.03,
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
      }),
      smoothing: 0.5,
    },
  },
  /* Markers */
  {
    id: "felt-tip",
    family: "markers",
    name: "Felt-tip",
    hint: "Round, bright and even, like a kids' marker",
    kind: "paint",
    params: {
      ...BASE,
      size: 10,
      minSize: 0.85,
      hardness: 0.85,
      opacity: 0.92,
      spacing: 0.06,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
      }),
      smoothing: 0.35,
    },
  },
  {
    id: "highlighter",
    family: "markers",
    name: "Highlighter",
    hint: "See-through, flat chisel that never darkens",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.3, angle: 90 },
      size: 26,
      minSize: 1,
      hardness: 0.9,
      opacity: 0.4,
      spacing: 0.05,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: false, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
      }),
      smoothing: 0.4,
    },
  },
  /* Paint */
  {
    id: "round-brush",
    family: "paint",
    name: "Round brush",
    hint: "Soft-edged paint that thins as you lift",
    kind: "paint",
    params: {
      ...BASE,
      size: 24,
      minSize: 0.2,
      hardness: 0.5,
      flow: 0.7,
      spacing: 0.05,
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
        velocity: { size: 0.4 },
      }),
      smoothing: 0.4,
    },
  },
  {
    id: "flat-brush",
    family: "paint",
    name: "Flat brush",
    hint: "A wide flat that turns with your stroke",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.25, angle: 90 },
      size: 34,
      minSize: 0.5,
      hardness: 0.7,
      flow: 0.85,
      spacing: 0.03,
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
        rotation: "direction",
      }),
      smoothing: 0.4,
    },
  },
  {
    id: "gouache",
    family: "paint",
    name: "Gouache",
    hint: "Opaque, chalky paint that covers what's under it",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.85, angle: 0 },
      size: 28,
      minSize: 0.45,
      hardness: 0.75,
      flow: 0.95,
      spacing: 0.06,
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
        jitter: { size: 0.02, angle: 0, scatter: 0.015, opacity: 0.05 },
      }),
      smoothing: 0.35,
    },
  },
  {
    id: "watercolor",
    family: "paint",
    name: "Watercolour wash",
    hint: "Thin, see-through colour that pools as you layer",
    kind: "paint",
    params: {
      ...BASE,
      size: 46,
      minSize: 0.55,
      hardness: 0.15,
      opacity: 0.7,
      flow: 0.16,
      spacing: 0.05,
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
        jitter: { size: 0.03, angle: 0, scatter: 0.02, opacity: 0.1 },
      }),
      smoothing: 0.4,
    },
  },
  {
    id: "crayon",
    family: "paint",
    name: "Crayon",
    hint: "Waxy and patchy, the paper peeking through",
    kind: "paint",
    params: {
      ...BASE,
      tip: { shape: "round", roundness: 0.65, angle: 25 },
      size: 12,
      minSize: 0.6,
      hardness: 0.75,
      opacity: 0.9,
      flow: 0.8,
      spacing: 0.09,
      accumulate: "max",
      dynamics: dyn({
        pressure: { size: true, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
        jitter: { size: 0.03, angle: 0.02, scatter: 0.03, opacity: 0 },
      }),
      grain: { textureId: "paper", scale: 1.8, depth: 0.8 },
      smoothing: 0.2,
    },
  },
  /* Airbrush */
  {
    id: "hard-airbrush",
    family: "airbrush",
    name: "Hard airbrush",
    hint: "Crisper spray for edges and highlights",
    kind: "paint",
    params: {
      ...BASE,
      size: 40,
      minSize: 0.5,
      hardness: 0.6,
      flow: 0.12,
      spacing: 0.12,
      dynamics: dyn({
        pressure: { size: false, opacity: false, flow: true, curve: [0.25, 0.25, 0.75, 0.75] },
      }),
      airbrush: { rate: 45 },
      smoothing: 0.2,
    },
  },
];

export function brushPreset(id: BrushPresetId): BrushPreset {
  const p = BRUSH_PRESETS.find((b) => b.id === id);
  if (!p) throw new RangeError(`unknown brush preset ${id}`);
  return p;
}
