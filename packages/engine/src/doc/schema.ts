import { BLOB_HASH_RE, BRUSH_HASH_RE } from "../core/hash";
import { ID_RE } from "../core/id";
import { MAX_SAMPLES_PER_OP, peekSamplesHeader, SampleCodecError } from "../stroke/smp1";
import {
  BLEND_MODES,
  OP_KINDS,
  type BlobRef,
  type DocMeta,
  type KnownOp,
  type LayerProps,
} from "./types";
import {
  anyOf,
  arrayOf,
  bool,
  bytes,
  type Check,
  int,
  isObj,
  literal,
  num,
  object,
  oneOf,
  optional,
  run,
  str,
  tuple,
  type Result,
} from "./validate";

/**
 * Validation for every document record (doc §9). Applied on local commit (always: cheap
 * structural checks), and on load, where invalid records are quarantined (kept, skipped in
 * rendering and reported). Remote updates (Phase 7) will use the same functions.
 */

export const LIMITS = {
  canvasMin: 16,
  canvasMax: 8192,
  canvasMaxPixels: 50_000_000,
  layers: 64,
  textChars: 5000,
  shapePoints: 10_000,
  blobBytes: 8 * 1024 * 1024,
  inlineBlobBytes: 16 * 1024,
  brushes: 1000,
} as const;

const I32 = 2 ** 31 - 1;
const color = int(0, 0xffffff);
const unit = num(0, 1);
const blobHash = str(64, 64, BLOB_HASH_RE);
const opId = str(16, 16, ID_RE);
const affine = tuple(
  num(-1e6, 1e6),
  num(-1e6, 1e6),
  num(-1e6, 1e6),
  num(-1e6, 1e6),
  num(-1e7, 1e7),
  num(-1e7, 1e7),
);
const point = tuple(int(-I32, I32), int(-I32, I32));
export const layerIdCheck = str(1, 32, /^[A-Za-z0-9_-]+$/);

const base = {
  v: literal(1),
  id: opId,
  by: str(1, 64),
  t: int(0, Number.MAX_SAFE_INTEGER),
  bbox: tuple(int(-I32, I32), int(-I32, I32), int(0, I32), int(0, I32)),
  clip: optional(blobHash),
};

/** SMP1 bytes: header must parse and declare a sane sample count. Full decode happens at render. */
const smp1: Check = (v, p, e) => {
  bytes(3, 2 * 1024 * 1024)(v, p, e);
  if (!(v instanceof Uint8Array)) return;
  try {
    const { n } = peekSamplesHeader(v);
    if (n < 1 || n > MAX_SAMPLES_PER_OP) e.push(`${p}: bad sample count`);
  } catch (err) {
    e.push(`${p}: ${err instanceof SampleCodecError ? err.message : "invalid samples"}`);
  }
};

const OP_CHECKS: Record<KnownOp["k"], Check> = {
  stroke: object({
    ...base,
    k: literal("stroke"),
    brush: str(22, 22, BRUSH_HASH_RE),
    color,
    color2: optional(color),
    seed: int(0, 0xffffffff),
    samples: smp1,
    cont: optional(opId),
  }),
  shape: object({
    ...base,
    k: literal("shape"),
    shape: oneOf("rect", "ellipse", "line", "polygon", "polyline"),
    pts: arrayOf(int(-I32, I32), 2, LIMITS.shapePoints * 2),
    m: affine,
    stroke: optional(
      object({
        width: num(0, 10_000),
        color,
        join: oneOf("miter", "round", "bevel"),
        cap: oneOf("butt", "round", "square"),
      }),
    ),
    fill: optional(object({ color })),
    opacity: unit,
    aa: bool,
  }),
  text: object({
    ...base,
    k: literal("text"),
    text: str(1, LIMITS.textChars),
    font: object({
      family: str(1, 64, /^[a-z0-9-]+$/),
      weight: int(100, 900),
      italic: bool,
      size: num(1, 4096),
    }),
    color,
    align: oneOf("left", "center", "right"),
    lineHeight: num(0.5, 5),
    width: optional(num(1, 1e6)),
    m: affine,
    raster: blobHash,
  }),
  fill: object({
    ...base,
    k: literal("fill"),
    patch: blobHash,
    at: point,
    params: object({
      tolerance: num(0, 255),
      contiguous: bool,
      sampleAll: bool,
      gap: int(0, 64),
      aa: bool,
      color,
    }),
  }),
  raster: (v, p, e) => {
    object({
      ...base,
      k: literal("raster"),
      erase: optional(
        anyOf(
          object({ mask: blobHash, at: point }),
          object({ rect: tuple(int(-I32, I32), int(-I32, I32), int(0, I32), int(0, I32)) }),
        ),
      ),
      place: optional(object({ patch: blobHash, at: point, m: optional(affine) })),
    })(v, p, e);
    if (isObj(v) && v.erase === undefined && v.place === undefined)
      e.push(`${p || "(root)"}: needs erase or place`);
  },
};

export type OpClass = "known" | "unknown" | "invalid";

/**
 * Classifies a stored record:
 * - known: a (k, v) this client understands, and valid → rendered;
 * - unknown: written by a newer client (unknown k, or v > 1) → preserved, drawn as nothing;
 * - invalid: claims a known (k, v) but fails validation, or isn't a record → quarantined.
 */
export function classifyOp(rec: unknown): { cls: OpClass; errors: string[] } {
  if (
    !isObj(rec) ||
    typeof rec.id !== "string" ||
    typeof rec.k !== "string" ||
    typeof rec.v !== "number"
  ) {
    return { cls: "invalid", errors: ["not an op record (needs string id, string k, number v)"] };
  }
  const known = (OP_KINDS as readonly string[]).includes(rec.k);
  if (!known || rec.v > 1) return { cls: "unknown", errors: [] };
  const r = run<KnownOp>(OP_CHECKS[rec.k as KnownOp["k"]], rec);
  return r.ok ? { cls: "known", errors: [] } : { cls: "invalid", errors: r.errors };
}

/** Strict validation for ops this client produces (only known kinds may be written locally). */
export function validateOp(rec: unknown): Result<KnownOp> {
  if (!isObj(rec) || !(OP_KINDS as readonly unknown[]).includes(rec.k)) {
    return { ok: false, errors: [`k: expected one of ${OP_KINDS.join(", ")}`] };
  }
  return run<KnownOp>(OP_CHECKS[rec.k as KnownOp["k"]], rec);
}

const metaCheck: Check = (v, p, e) => {
  object({
    schemaVersion: int(1, 1_000_000),
    width: int(LIMITS.canvasMin, LIMITS.canvasMax),
    height: int(LIMITS.canvasMin, LIMITS.canvasMax),
    background: object({ color, transparent: bool }),
    createdAt: int(0, Number.MAX_SAFE_INTEGER),
  })(v, p, e);
  if (
    isObj(v) &&
    typeof v.width === "number" &&
    typeof v.height === "number" &&
    v.width * v.height > LIMITS.canvasMaxPixels
  ) {
    e.push("width×height: canvas is larger than 50 MP");
  }
};
export const validateMeta = (v: unknown) => run<DocMeta>(metaCheck, v);

const layerPropsCheck = object({
  name: str(1, 64),
  visible: bool,
  opacity: unit,
  blend: oneOf(...BLEND_MODES),
  locked: bool,
  alphaLocked: bool,
  deleted: bool,
  createdBy: str(1, 64),
  createdAt: int(0, Number.MAX_SAFE_INTEGER),
  kind: optional(literal("image")),
});
export const validateLayerProps = (v: unknown) => run<LayerProps>(layerPropsCheck, v);

const blobRefCheck: Check = (v, p, e) => {
  object({
    mime: oneOf("image/png", "image/webp"),
    w: int(1, LIMITS.canvasMax),
    h: int(1, LIMITS.canvasMax),
    bytes: int(1, LIMITS.blobBytes),
    kind: oneOf("patch", "mask", "text", "tile"),
    inline: optional(bytes(1, LIMITS.inlineBlobBytes)),
  })(v, p, e);
  if (isObj(v) && v.inline instanceof Uint8Array && v.inline.byteLength !== v.bytes) {
    e.push(`${p || "(root)"}: inline length differs from bytes`);
  }
};
export const validateBlobRef = (v: unknown) => run<BlobRef>(blobRefCheck, v);
