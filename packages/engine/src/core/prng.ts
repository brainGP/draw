/**
 * Seeded PRNG (Engine §4.3 step 6): `mulberry32`. Brush jitter uses `mulberry32(seed ^ dabIndex)`
 * so replay is a pure function of the op. Integer arithmetic only (Math.imul, >>>), so every
 * JS engine produces bit-identical sequences.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fresh random u32 seed for a new stroke (stored in the op; never re-derived). */
export function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}
