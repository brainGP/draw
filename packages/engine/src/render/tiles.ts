/**
 * Tile grid math and GPU tile residency bookkeeping (Engine §4.6, Perf §8.4). GL-free, so it is
 * unit-tested in Node; the renderer owns the textures.
 */

export const TILE_SIZE = 256;
/** Tiles per atlas page (`TEXTURE_2D_ARRAY` slices). */
export const TILES_PER_PAGE = 64;
/** Mip levels of an atlas page: 256 → 1. */
export const ATLAS_LEVELS = 9;
/** GPU bytes per resident tile, including its mip chain (≈ 4/3 of 256 KiB). */
export const TILE_GPU_BYTES = Math.ceil((TILE_SIZE * TILE_SIZE * 4 * 4) / 3);

export type TileRange = { tx0: number; ty0: number; tx1: number; ty1: number }; // inclusive

export const tileKey = (tx: number, ty: number) => `${tx}:${ty}`;

export function tileGrid(canvasW: number, canvasH: number) {
  return { cols: Math.ceil(canvasW / TILE_SIZE), rows: Math.ceil(canvasH / TILE_SIZE) };
}

/** Tiles of a canvas that intersect a canvas-space rectangle (half-open), or null when none. */
export function tilesInRect(
  r: { x: number; y: number; w: number; h: number },
  canvasW: number,
  canvasH: number,
): TileRange | null {
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(canvasW, r.x + r.w);
  const y1 = Math.min(canvasH, r.y + r.h);
  if (!(x1 > x0 && y1 > y0)) return null;
  return {
    tx0: Math.floor(x0 / TILE_SIZE),
    ty0: Math.floor(y0 / TILE_SIZE),
    tx1: Math.ceil(x1 / TILE_SIZE) - 1,
    ty1: Math.ceil(y1 / TILE_SIZE) - 1,
  };
}

/**
 * The pixel area a selection preview covers: the union of `rects`, rounded out to whole
 * pixels and kept within the pasteboard around the canvas (one canvas size on every side), or
 * null when nothing is left. Unlike the canvas's own tiles this runs past the canvas edges, so
 * something moved off the artboard can still be shown (and brought back) while it's selected.
 */
export function previewArea(
  rects: Iterable<{ x: number; y: number; w: number; h: number }>,
  canvasW: number,
  canvasH: number,
  limitToPasteboard = true,
): { x: number; y: number; w: number; h: number } | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    if (!(r.w > 0 && r.h > 0)) continue;
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  x0 = limitToPasteboard ? Math.max(-canvasW, Math.floor(x0)) : Math.floor(x0);
  y0 = limitToPasteboard ? Math.max(-canvasH, Math.floor(y0)) : Math.floor(y0);
  x1 = limitToPasteboard ? Math.min(2 * canvasW, Math.ceil(x1)) : Math.ceil(x1);
  y1 = limitToPasteboard ? Math.min(2 * canvasH, Math.ceil(y1)) : Math.ceil(y1);
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Tiles (any, also outside the canvas) that intersect a rectangle, or null when it's empty. */
export function tilesCovering(r: { x: number; y: number; w: number; h: number }): TileRange | null {
  if (!(r.w > 0 && r.h > 0)) return null;
  return {
    tx0: Math.floor(r.x / TILE_SIZE),
    ty0: Math.floor(r.y / TILE_SIZE),
    tx1: Math.ceil((r.x + r.w) / TILE_SIZE) - 1,
    ty1: Math.ceil((r.y + r.h) / TILE_SIZE) - 1,
  };
}

export function* eachTile(r: TileRange | null): Generator<[number, number]> {
  if (!r) return;
  for (let ty = r.ty0; ty <= r.ty1; ty++) for (let tx = r.tx0; tx <= r.tx1; tx++) yield [tx, ty];
}

/** The overlap of two rectangles (w or h ≤ 0 when they don't meet). */
export function intersectRect(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
}

export const rectsIntersect = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** GPU tile budgets per device tier (Perf §8.2), as tile counts including mips. */
export const TIER_GPU_BUDGET_MIB = { T1: 768, T2: 512, T3: 256, T4: 160 } as const;
export type Tier = keyof typeof TIER_GPU_BUDGET_MIB;
export const tierTileBudget = (tier: Tier) =>
  Math.floor((TIER_GPU_BUDGET_MIB[tier] * 1024 * 1024) / TILE_GPU_BYTES);

export type Slot = { page: number; index: number };

type Entry = { slot: Slot; lastUsed: number };

/**
 * Which tiles hold an atlas slot. Slots are handed out up to `budget`; past it the least
 * recently used tile that isn't pinned for the current pass is evicted (dropped: it is rebuilt
 * from the document when needed again, see docs/perf/M2_RESULTS.md for why CPU-side eviction
 * storage is deferred).
 */
export class TileResidency {
  private readonly entries = new Map<string, Entry>();
  private readonly free: Slot[] = [];
  private nextSlot = 0;
  evictions = 0;

  constructor(readonly budget: number) {
    if (!(budget >= 1)) throw new Error("tile budget must be at least 1");
  }

  get size() {
    return this.entries.size;
  }

  get pagesNeeded() {
    return Math.ceil(Math.min(this.nextSlot, this.budget) / TILES_PER_PAGE);
  }

  get(key: string): Slot | null {
    return this.entries.get(key)?.slot ?? null;
  }

  touch(key: string, frame: number) {
    const e = this.entries.get(key);
    if (e) e.lastUsed = frame;
  }

  /**
   * Gives `key` a slot (reusing its own if resident). Returns the slot and the key that was
   * evicted for it, or null when every resident tile is pinned.
   */
  allocate(
    key: string,
    frame: number,
    pinned: ReadonlySet<string>,
  ): { slot: Slot; evicted: string | null } | null {
    const own = this.entries.get(key);
    if (own) {
      own.lastUsed = frame;
      return { slot: own.slot, evicted: null };
    }
    let slot = this.free.pop() ?? null;
    let evicted: string | null = null;
    if (!slot && this.nextSlot < this.budget) {
      const n = this.nextSlot++;
      slot = { page: Math.floor(n / TILES_PER_PAGE), index: n % TILES_PER_PAGE };
    }
    if (!slot) {
      let oldest: [string, Entry] | null = null;
      for (const kv of this.entries) {
        if (pinned.has(kv[0])) continue;
        if (!oldest || kv[1].lastUsed < oldest[1].lastUsed) oldest = kv;
      }
      if (!oldest) return null;
      this.entries.delete(oldest[0]);
      slot = oldest[1].slot;
      evicted = oldest[0];
      this.evictions++;
    }
    this.entries.set(key, { slot, lastUsed: frame });
    return { slot, evicted };
  }

  release(key: string) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.free.push(e.slot);
  }

  /** Moves `from`'s slot to `to` (which must not be resident): a rebuilt tile takes its place. */
  rename(from: string, to: string) {
    const e = this.entries.get(from);
    if (!e || this.entries.has(to)) return false;
    this.entries.delete(from);
    this.entries.set(to, e);
    return true;
  }

  keys() {
    return this.entries.keys();
  }

  /** Forget everything (context loss: the textures are gone). */
  clear() {
    this.entries.clear();
    this.free.length = 0;
    this.nextSlot = 0;
  }
}
