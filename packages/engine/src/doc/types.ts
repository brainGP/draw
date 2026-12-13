/** Document record types (docs/DRAWING_DOCUMENT_FORMAT.md §2–§5). Schema version 1. */

export const SCHEMA_VERSION = 1;

export type BlendMode = "normal" | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "add";
export const BLEND_MODES: readonly BlendMode[] = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "add",
];

export type DocMeta = {
  schemaVersion: number;
  width: number;
  height: number;
  background: { color: number; transparent: boolean };
  createdAt: number;
};

export type LayerProps = {
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  locked: boolean;
  alphaLocked: boolean;
  deleted: boolean;
  createdBy: string;
  createdAt: number;
  /** "image": an imported picture. Its ops are placed patches; it isn't drawn on. */
  kind?: "image";
};

export type LayerView = LayerProps & { id: string; opCount: number };

export type BBox = [x: number, y: number, w: number, h: number];
export type Affine = [a: number, b: number, c: number, d: number, e: number, f: number];

export type OpBase = {
  v: 1;
  id: string;
  by: string;
  t: number;
  bbox: BBox;
  clip?: string;
};

export type StrokeOp = OpBase & {
  k: "stroke";
  brush: string;
  color: number;
  /** Blend brushes: the colour the stroke blends towards (see BrushParams.dynamics.blend). */
  color2?: number;
  seed: number;
  samples: Uint8Array;
  cont?: string;
};

export type ShapeOp = OpBase & {
  k: "shape";
  shape: "rect" | "ellipse" | "line" | "polygon" | "polyline";
  pts: number[];
  m: Affine;
  stroke?: {
    width: number;
    color: number;
    join: "miter" | "round" | "bevel";
    cap: "butt" | "round" | "square";
  };
  fill?: { color: number };
  opacity: number;
  aa: boolean;
};

export type TextOp = OpBase & {
  k: "text";
  text: string;
  font: { family: string; weight: number; italic: boolean; size: number };
  color: number;
  align: "left" | "center" | "right";
  lineHeight: number;
  width?: number;
  m: Affine;
  raster: string;
};

export type FillOp = OpBase & {
  k: "fill";
  patch: string;
  at: [number, number];
  params: {
    tolerance: number;
    contiguous: boolean;
    sampleAll: boolean;
    gap: number;
    aa: boolean;
    color: number;
  };
};

export type RasterOp = OpBase & {
  k: "raster";
  erase?: { mask: string; at: [number, number] } | { rect: [number, number, number, number] };
  place?: { patch: string; at: [number, number]; m?: Affine };
};

export type KnownOp = StrokeOp | ShapeOp | TextOp | FillOp | RasterOp;
export type OpKind = KnownOp["k"];
export const OP_KINDS: readonly OpKind[] = ["stroke", "shape", "text", "fill", "raster"];

/**
 * What the store holds. Records written by a newer client (unknown `k` or a higher `v`) are
 * preserved untouched (§7), so the stored type is deliberately open.
 */
export type OpRecord =
  KnownOp | (Record<string, unknown> & { id?: unknown; k?: unknown; v?: unknown });

export type BlobKind = "patch" | "mask" | "text" | "tile";
export type BlobMime = "image/png" | "image/webp";
export type BlobRef = {
  mime: BlobMime;
  w: number;
  h: number;
  bytes: number;
  kind: BlobKind;
  inline?: Uint8Array;
};
