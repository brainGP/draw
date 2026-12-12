import * as Y from "yjs";
import { toBase64Url } from "../core/encoding";
import { mulberry32 } from "../core/prng";
import { MemoryBlobStore } from "../doc/blobs";
import { YDocStore } from "../doc/store";
import type { DocMeta, FillOp } from "../doc/types";
import { encodePng, type DecodedImage } from "../raster/png";
import type { ReferenceScene } from "../render/reference";
import { planLayer } from "../render/sources";

/**
 * Generated documents for renderer tests and the M2 zoom/pan measurement (Phase 3 plan M2:
 * "static generated doc renders"). Content is `fill` ops placing PNG patches, the only op kind
 * that renders before the dab shader (M3). Deterministic for a seed: same ops, same pixels.
 * Developer/test use only; nothing in the app imports this.
 */
export type GenerateOptions = {
  width: number;
  height: number;
  layers: number;
  /** Fraction of the canvas area covered by patches per layer (overlaps count twice). */
  coverage: number;
  seed: number;
  patchSize?: number;
  /** Distinct patch images (patches are content-addressed, so repeats are stored once). */
  distinctPatches?: number;
  background?: DocMeta["background"];
  /** Per-layer opacity and visibility (defaults: mixed opacities, all visible). */
  layerProps?: (i: number) => { opacity?: number; visible?: boolean };
};

export type GeneratedDoc = {
  store: YDocStore;
  blobs: MemoryBlobStore;
  patches: Map<string, DecodedImage>;
  layerIds: string[];
  opCount: number;
};

const GEN_USER = "generator";
const GEN_TIME = 1_797_000_000_000;

/** Straight-alpha RGBA test pattern: soft disc + stripes, with transparent and partial pixels. */
export function patternImage(w: number, h: number, seed: number): DecodedImage {
  const rnd = mulberry32(seed);
  const base = [rnd() * 255, rnd() * 255, rnd() * 255];
  const alt = [rnd() * 255, rnd() * 255, rnd() * 255];
  const stripe = 6 + Math.floor(rnd() * 20);
  const rgba = new Uint8Array(w * h * 4);
  const cx = w / 2;
  const cy = h / 2;
  const rad = Math.min(w, h) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / rad;
      const s = Math.floor((x + y) / stripe) % 2 === 0;
      const c = s ? base : alt;
      rgba[i] = Math.round(c[0]);
      rgba[i + 1] = Math.round(c[1] * (0.6 + 0.4 * (y / h)));
      rgba[i + 2] = Math.round(c[2]);
      // Opaque core, soft edge, fully transparent corners.
      rgba[i + 3] = d < 0.6 ? 255 : d < 1 ? Math.round(255 * (1 - (d - 0.6) / 0.4)) : 0;
    }
  }
  return { w, h, rgba };
}

export async function generateDoc(o: GenerateOptions): Promise<GeneratedDoc> {
  const rnd = mulberry32(o.seed);
  const idOf = () => {
    const b = new Uint8Array(12);
    for (let i = 0; i < 12; i++) b[i] = Math.floor(rnd() * 256);
    return toBase64Url(b);
  };
  const store = new YDocStore(new Y.Doc({ gc: true }));
  store.initialize(
    {
      width: o.width,
      height: o.height,
      background: o.background ?? { color: 0xffffff, transparent: false },
      createdAt: GEN_TIME,
    },
    { name: "Layer 1", createdBy: GEN_USER },
  );
  const blobs = new MemoryBlobStore();
  const patches = new Map<string, DecodedImage>();
  const size = o.patchSize ?? 256;
  const distinct = Math.max(1, o.distinctPatches ?? 6);
  const kinds: {
    hash: string;
    img: DecodedImage;
    ref: Awaited<ReturnType<MemoryBlobStore["put"]>>["ref"];
  }[] = [];
  for (let k = 0; k < distinct; k++) {
    const img = patternImage(size, size, o.seed * 1000 + k);
    const { hash, ref } = await blobs.put(await encodePng(img.rgba, img.w, img.h), "patch");
    patches.set(hash, img);
    kinds.push({ hash, img, ref });
  }

  const layerIds: string[] = [];
  let opCount = 0;
  store.transact("migration", (tx) => {
    for (const kd of kinds) tx.putBlobRef(kd.hash, kd.ref);
    for (let i = 0; i < o.layers; i++) {
      const id =
        i === 0
          ? store.layerIds()[0]
          : tx.addLayer({
              id: `G${i}`,
              name: `Layer ${i + 1}`,
              createdBy: GEN_USER,
              createdAt: GEN_TIME,
            });
      layerIds.push(id);
      const p = o.layerProps?.(i) ?? {};
      tx.updateLayer(id, {
        opacity: p.opacity ?? (i % 3 === 2 ? 0.6 : 1),
        visible: p.visible ?? true,
      });
      const target = o.coverage * o.width * o.height;
      let area = 0;
      while (area < target) {
        const kd = kinds[Math.floor(rnd() * kinds.length)];
        // Positions are deliberately not tile-aligned, and may hang over the canvas edge.
        const x = Math.floor(rnd() * (o.width + size)) - Math.floor(size / 2);
        const y = Math.floor(rnd() * (o.height + size)) - Math.floor(size / 2);
        const op: FillOp = {
          v: 1,
          id: idOf(),
          k: "fill",
          by: GEN_USER,
          t: GEN_TIME,
          bbox: [x, y, kd.img.w, kd.img.h],
          patch: kd.hash,
          at: [x, y],
          params: { tolerance: 0, contiguous: true, sampleAll: false, gap: 0, aa: false, color: 0 },
        };
        tx.addOp(id, op);
        opCount++;
        area += kd.img.w * kd.img.h;
      }
    }
  });
  return { store, blobs, patches, layerIds, opCount };
}

/** CPU reference scene for a store at a pixel-aligned camera (see render/reference.ts). */
export function referenceSceneFor(
  store: YDocStore,
  patches: ReadonlyMap<string, DecodedImage>,
  view: { w: number; h: number },
  offset: { x: number; y: number },
  dpr: number,
): ReferenceScene {
  const meta = store.meta!;
  return {
    meta,
    patches,
    view,
    offset,
    dpr,
    layers: store.layers().map((l) => ({
      visible: l.visible,
      opacity: l.opacity,
      blend: l.blend,
      sources: planLayer(
        store.ops(l.id),
        (h) => store.blobRef(h),
        (h) => store.brush(h),
      ).sources,
    })),
  };
}
