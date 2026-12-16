import { describe, expect, it, vi } from "vitest";
import { Renderer } from "../src/render/renderer";
import { TileResidency, type Slot, type TileRange } from "../src/render/tiles";

/** Exercise real batch/swap ordering with GL presentation replaced by slot observation.
 * Pixel equivalence is also checked by the real-browser M4 suite.
 */
function fixture() {
  const residency = new TileResidency(8);
  const stale = new Set(["L|0:0", "L|1:0"]);
  const fresh = new Set<string>();
  const ready = new Set<string>();
  const old = ["L|0:0", "L|1:0"].map((key) => residency.allocate(key, 0, new Set())!.slot);
  const replacements: Slot[] = [];
  const shown: Slot[] = [];
  const rasterize = vi.fn((key: string) => {
    replacements.push(residency.allocate(key, 1, new Set(stale))!.slot);
    return "ok";
  });
  const drawTiles = vi.fn((_layer: unknown, batch: { key: string }[]) => {
    shown.push(...batch.map(({ key }) => residency.get(key)!));
  });
  // Avoid constructing a GPU context; only rasterization/presentation are substituted.
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    cam: { scale: 1 },
    size: { dpr: 1 },
    meta: { width: 512, height: 256 },
    frameNo: 1,
    residency,
    stale,
    fresh,
    ready,
    mipsReady: new Set(),
    stats_: { holes: 0 },
    rasterize,
    drawTiles,
  }) as {
    drawLayer(
      layer: unknown,
      range: TileRange,
      deadline: number,
      target: null,
    ): {
      complete: boolean;
      retry: boolean;
    };
  };
  const run = () =>
    renderer.drawLayer(
      {
        id: "L",
        tileSources: new Map([
          ["0:0", [{}]],
          ["1:0", [{}]],
        ]),
      },
      { tx0: 0, ty0: 0, tx1: 1, ty1: 0 },
      Number.MAX_VALUE,
      null,
    );
  return { run, old, shown, replacements, rasterize, stale, fresh, ready, residency };
}

describe("rebuilt tile presentation", () => {
  it("presents completed replacements in this frame instead of drawing old pixels first", () => {
    const f = fixture();
    expect(f.run()).toEqual({ complete: true, retry: false });
    expect(f.shown).toEqual(f.replacements);
    expect(f.shown).not.toEqual(f.old);
    expect(f.stale.size).toBe(0);
  });

  it("keeps every old tile when only part of the replacement is ready", () => {
    const f = fixture();
    f.rasterize.mockImplementationOnce(() => "waiting");
    expect(f.run()).toEqual({ complete: false, retry: true });
    expect(f.shown).toEqual(f.old);
    expect(f.stale.size).toBe(2);
    expect(f.fresh.size).toBe(1);
  });

  it("defers presentation after an earlier batch was drawn, avoiding alpha overdraw", () => {
    const f = fixture();
    f.stale.delete("L|0:0");
    f.ready.add("L|0:0");
    // Allocation pressure flushes the first (already-current) tile before rebuilding.
    f.rasterize.mockImplementationOnce(() => "nospace");
    expect(f.run()).toEqual({ complete: false, retry: true });
    expect(f.shown).toEqual(f.old);
    expect(f.residency.get("L|1:0")).toEqual(f.replacements[0]);
    expect(f.stale.size).toBe(0);
  });
});
