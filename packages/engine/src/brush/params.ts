import { canonicalJSON } from "../core/canonical";
import { shortHash } from "../core/hash";
import {
  bool,
  literal,
  num,
  object,
  oneOf,
  optional,
  run,
  str,
  tuple,
  type Result,
} from "../doc/validate";

/**
 * Brush configuration, schema version 1 (docs/DRAWING_ENGINE_DESIGN.md §4.4).
 * Configs are interned in the document by hash (R2-4): a stroke stores only `brush: BrushHash`.
 * Color is not part of the brush (it lives on the op), so one config serves every color.
 */
export type BrushParams = {
  v: 1;
  tip: { shape: "round" | "texture"; textureId?: string; roundness: number; angle: number };
  size: number;
  minSize: number;
  hardness: number;
  opacity: number;
  flow: number;
  spacing: number;
  accumulate: "over" | "max";
  dynamics: {
    pressure: {
      size: boolean;
      opacity: boolean;
      flow: boolean;
      curve: [number, number, number, number];
    };
    tilt: { size: number; angle: boolean };
    rotation: "fixed" | "direction" | "tilt" | "twist";
    jitter: { size: number; angle: number; scatter: number; opacity: number };
    velocity?: { size: number };
    /**
     * Colour blend: along the stroke the colour glides from the stroke's colour to its
     * second colour and back, once every `length` canvas px (a smooth two-colour pen).
     */
    blend?: { length: number };
  };
  grain?: { textureId: string; scale: number; depth: number };
  airbrush?: { rate: number };
  smoothing: number;
  stabilization: number;
  stabilizerMode: "lazy" | "window";
  eraser: boolean;
};

const unit = num(0, 1);
const assetId = str(1, 64, /^[a-z0-9-]+$/);

export const brushParamsCheck = object({
  v: literal(1),
  tip: object({
    shape: oneOf("round", "texture"),
    textureId: optional(assetId),
    roundness: num(0.05, 1),
    angle: num(-360, 360),
  }),
  size: num(0.5, 1000),
  minSize: unit,
  hardness: unit,
  opacity: unit,
  flow: unit,
  spacing: num(0.01, 2),
  accumulate: oneOf("over", "max"),
  dynamics: object({
    pressure: object({
      size: bool,
      opacity: bool,
      flow: bool,
      curve: tuple(unit, unit, unit, unit),
    }),
    tilt: object({ size: unit, angle: bool }),
    rotation: oneOf("fixed", "direction", "tilt", "twist"),
    jitter: object({ size: unit, angle: unit, scatter: num(0, 10), opacity: unit }),
    velocity: optional(object({ size: unit })),
    blend: optional(object({ length: num(4, 20000) })),
  }),
  grain: optional(object({ textureId: assetId, scale: num(0.05, 20), depth: unit })),
  airbrush: optional(object({ rate: num(1, 240) })),
  smoothing: unit,
  stabilization: unit,
  stabilizerMode: oneOf("lazy", "window"),
  eraser: bool,
});

export function validateBrushParams(v: unknown): Result<BrushParams> {
  return run<BrushParams>(brushParamsCheck, v);
}

/**
 * Canonical form used for hashing and storage: floats rounded to 4 decimals, keys sorted.
 * Storing the canonical form (not the caller's object) means the stored config is exactly
 * what the hash describes.
 */
export function canonicalBrush(params: BrushParams): BrushParams {
  return JSON.parse(canonicalJSON(params)) as BrushParams;
}

/** Brush hash (doc §3): base64url of the first 16 bytes of sha-256(canonicalJSON). */
export async function hashBrush(params: BrushParams): Promise<string> {
  const check = validateBrushParams(params);
  if (!check.ok) throw new TypeError(`invalid brush params: ${check.errors.join("; ")}`);
  return shortHash(canonicalJSON(params));
}
