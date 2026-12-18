import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bakePressureLut,
  sampleLut,
  brushPreset,
  validateBrushParams,
  prepareBrush,
  BRUSH_PRESETS,
} from "@drawtogether/engine";
import { loadPenFeel, savePenFeel, penBrushParams } from "@/lib/drawing/pen-feel";
import { Studio } from "@/lib/drawing/studio";

afterEach(() => vi.unstubAllGlobals());

describe("pen feel without fabricated input pressure", () => {
  it.each(BRUSH_PRESETS)(
    "keeps $name intact by default and creates bounded, monotonic response curves",
    (preset) => {
      const original = preset.params;
      const before = structuredClone(original);
      expect(penBrushParams(original, "default")).toBe(original);
      const light = penBrushParams(original, "light"),
        firm = penBrushParams(original, "firm");
      const ordinary = bakePressureLut(original.dynamics.pressure.curve);
      for (const [params, direction] of [
        [light, 1],
        [firm, -1],
      ] as const) {
        expect(validateBrushParams(params).ok).toBe(true);
        const lut = bakePressureLut(params.dynamics.pressure.curve);
        expect(lut[0]).toBe(0);
        expect(lut.at(-1)).toBe(1);
        for (let i = 1; i < lut.length; i++) expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]);
        expect((sampleLut(lut, 0.2) - sampleLut(ordinary, 0.2)) * direction).toBeGreaterThan(0);
        expect(params.dynamics.pressure.size).toBe(original.dynamics.pressure.size);
        expect(params.minSize).toBe(original.minSize);
      }
      expect(original).toEqual(before);
    },
  );

  it("remembers valid settings, defaults on invalid/denied storage, and ignores failed writes", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
    });
    expect(loadPenFeel()).toBe("default");
    for (const feel of ["light", "firm", "default"] as const) {
      savePenFeel(feel);
      expect(loadPenFeel()).toBe(feel);
    }
    values.set("dt-pen-feel-v1", "unsupported");
    expect(loadPenFeel()).toBe("default");
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
    });
    expect(loadPenFeel()).toBe("default");
    expect(() => savePenFeel("light")).not.toThrow();
  });

  it("does not assign a pending prepared pen brush to a replacement studio tool", async () => {
    const studio = new Studio({
      project: { role: "owner" } as never,
      userId: "u1",
      serverSave: false,
    });
    const oldTool = { brush: null, penBrush: null },
      nextTool = { brush: null, penBrush: null };
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    Object.assign(studio, {
      tool: oldTool,
      engine: {
        brushPreset,
        prepareBrush: async (params: Parameters<typeof prepareBrush>[0]) => {
          await gate;
          return prepareBrush(params);
        },
      },
    });
    // Capture the actual applyBrush promise without replacing its implementation.
    const apply = vi.spyOn(studio as unknown as { applyBrush(): Promise<void> }, "applyBrush");
    studio.setPenFeel("light");
    const pending = apply.mock.results[0].value;
    Object.assign(studio, { tool: nextTool, gen: 1 });
    release();
    await pending;
    expect(oldTool).toEqual({ brush: null, penBrush: null });
    expect(nextTool).toEqual({ brush: null, penBrush: null });
    expect(studio.getState().penFeel).toBe("light");
    apply.mockRestore();
  });
});
