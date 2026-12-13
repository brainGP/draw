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

export function* eachTile(r: TileRange | null): Generator<[number, number]> {
  if (!r) return;
  for (let ty = r.ty0; ty <= r.ty1; ty++) for (let tx = r.tx0; tx <= r.tx1; tx++) yield [tx, ty];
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
