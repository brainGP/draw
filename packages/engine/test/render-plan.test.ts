import { describe, expect, it } from "vitest";
import { generateDoc, referenceSceneFor } from "../src/dev/generate";
import { newId } from "../src/core/id";
import { prepareBrush } from "../src/doc/store";
import { diffFrames, referenceFrame, checkerCell, CHECKER } from "../src/render/reference";
import { planLayer } from "../src/render/sources";
import { GLState } from "../src/render/state";
import { newStore, strokeOp, TEST_BRUSH, USER } from "./fixtures/doc";

const HASH = "a".repeat(64);

describe("render plan (what the renderer can draw)", () => {
  it("draws fills, round-tip strokes and erasers; texture tips, shapes and clips are pending; unknown/invalid skipped", async () => {
    const brush = await prepareBrush(TEST_BRUSH);
    const textured = await prepareBrush({
      ...TEST_BRUSH,
      tip: { shape: "texture", textureId: "chalk", roundness: 1, angle: 0 },
    });
    const base = {
      v: 1 as const,
      by: USER,
      t: 1,
      bbox: [0, 0, 10, 10] as [number, number, number, number],
    };
    const fill = {
      ...base,
      id: newId(),
      k: "fill" as const,
      patch: HASH,
      at: [5, -3] as [number, number],
      params: { tolerance: 0, contiguous: true, sampleAll: false, gap: 0, aa: false, color: 0 },
    };
    const s1 = strokeOp(brush, { bbox: [10, 20, 30, 40] });
    const s2 = strokeOp(brush, { cont: s1.id, bbox: [35, 5, 10, 10] }); // continuation
    const plan = planLayer(
      [
        s1,
        s2,
        strokeOp(textured),
        strokeOp({ hash: "x".repeat(22), params: TEST_BRUSH }), // brush not in the document
        fill,
        { ...fill, id: newId(), clip: HASH },
        { ...fill, id: newId(), patch: "b".repeat(64) }, // no BlobRef
        { id: newId(), k: "sparkle", v: 1 }, // unknown kind from a newer client
        { id: newId(), k: "fill", v: 9 }, // newer version
        { id: newId(), k: "fill", v: 1 }, // invalid
      ],
      (h) =>
        h === HASH ? { mime: "image/png", w: 30, h: 20, bytes: 100, kind: "patch" } : undefined,
      (h) => (h === brush.hash ? brush.params : h === textured.hash ? textured.params : undefined),
    );
    expect(plan.sources).toEqual([
      {
        kind: "stroke",
        opId: s1.id,
        opIds: [s1.id, s2.id],
        samples: [s1.samples, s2.samples],
        brush: brush.params,
        brushHash: brush.hash,
        color: s1.color,
        seed: s1.seed,
        x: 10,
        y: 5,
        w: 35,
        h: 55,
      },
      { kind: "patch", opId: fill.id, hash: HASH, x: 5, y: -3, w: 30, h: 20 },
    ]);
    expect(plan.opIds).toHaveLength(10);
    expect(plan.pending).toEqual({ "texture tips (later)": 1, clip: 1 });
    expect(plan.missingRef).toBe(2);
    expect(plan.unknown).toBe(2);
    expect(plan.invalid).toBe(1);
  });

  it("planning never modifies the stored records", async () => {
    const s = newStore();
    const brush = await prepareBrush(TEST_BRUSH);
    s.transact("local", (tx) => tx.addOp("L1", strokeOp(brush), { brush }));
    const before = JSON.stringify(s.ops("L1").map((o) => ({ ...o, samples: undefined })));
    planLayer(s.ops("L1"), (h) => s.blobRef(h));
    expect(JSON.stringify(s.ops("L1").map((o) => ({ ...o, samples: undefined })))).toBe(before);
  });
});

describe("generated documents", () => {
  it("are deterministic for a seed and use content-addressed patches", async () => {
    const opts = {
      width: 600,
      height: 400,
      layers: 3,
      coverage: 0.5,
      seed: 11,
      patchSize: 128,
      distinctPatches: 3,
    };
    const a = await generateDoc(opts);
    const b = await generateDoc(opts);
    expect(a.opCount).toBe(b.opCount);
    expect(a.opCount).toBeGreaterThan(5);
    for (const id of a.layerIds) {
      expect(a.store.ops(id)).toEqual(b.store.ops(id));
    }
    expect(a.patches.size).toBe(3);
    expect(a.store.audit()).toMatchObject({ unknown: 0, invalid: [] });
    expect(a.store.canUndo()).toBe(false); // generated as a migration, not a user action
    for (const h of a.patches.keys()) expect(await a.blobs.has(h)).toBe(true);
  });
});

describe("CPU reference compositor", () => {
  it("composites background, patches (premultiplied, over) and layer opacity", async () => {
    const g = await generateDoc({
      width: 64,
      height: 48,
      layers: 2,
      coverage: 1.5,
      seed: 3,
      patchSize: 32,
      distinctPatches: 2,
    });
    const scene = referenceSceneFor(g.store, g.patches, { w: 80, h: 60 }, { x: 8, y: 6 }, 1);
    const f = referenceFrame(scene);
    // Pasteboard outside the artboard is transparent; inside, the white background is opaque.
    expect(Array.from(f.subarray(0, 4))).toEqual([0, 0, 0, 0]);
    for (let y = 6; y < 54; y++)
      for (let x = 8; x < 72; x++) expect(f[(y * 80 + x) * 4 + 3]).toBe(255);
    // Removing a layer changes the frame; comparing with itself is exact.
    expect(diffFrames(f, f)).toMatchObject({ bad: 0, maxDelta: 0 });
    const hidden = referenceFrame({
      ...scene,
      layers: scene.layers.map((l) => ({ ...l, visible: false })),
    });
    expect(diffFrames(f, hidden).bad).toBeGreaterThan(0);
    // With everything hidden, the artboard is exactly the background color.
    expect(Array.from(hidden.subarray((10 * 80 + 10) * 4, (10 * 80 + 10) * 4 + 4))).toEqual([
      255, 255, 255, 255,
    ]);
  });

  it("draws a view-anchored checkerboard for transparent canvases, scaled by DPR", () => {
    const meta = { width: 64, height: 64, background: { color: 0, transparent: true } };
    const f = referenceFrame({
      meta,
      layers: [],
      patches: new Map(),
      view: { w: 64, h: 64 },
      offset: { x: 0, y: 0 },
      dpr: 2,
    });
    const px = (x: number, y: number) => f[(y * 64 + x) * 4];
    expect(checkerCell(2)).toBe(16);
    expect(px(0, 0)).toBe((CHECKER.light >> 16) & 255);
    expect(px(16, 0)).toBe((CHECKER.dark >> 16) & 255);
    expect(px(16, 16)).toBe((CHECKER.light >> 16) & 255);
  });
});

describe("GL state cache", () => {
  it("skips redundant state calls and re-issues everything after reset (context restore)", () => {
    const log: string[] = [];
    const gl = new Proxy(
      {
        FRAMEBUFFER: 1,
        BLEND: 2,
        ONE: 3,
        ONE_MINUS_SRC_ALPHA: 4,
        ZERO: 5,
        FUNC_ADD: 6,
        TEXTURE0: 100,
      },
      {
        get: (t, k: string) =>
          k in t
            ? (t as Record<string, number>)[k]
            : (...a: unknown[]) => log.push(`${k}(${a.join(",")})`),
      },
    ) as unknown as WebGL2RenderingContext;
    const s = new GLState(gl);
    const prog = {} as WebGLProgram;
    s.useProgram(prog);
    s.useProgram(prog);
    s.viewport(0, 0, 10, 10);
    s.viewport(0, 0, 10, 10);
    s.setBlend("over");
    s.setBlend("over");
    s.setBlend("off");
    s.bindTexture(0, 7, {} as WebGLTexture);
    s.bindTexture(1, 7, null);
    s.bindTexture(1, 7, null);
    expect(log).toEqual([
      "useProgram([object Object])",
      "viewport(0,0,10,10)",
      "enable(2)",
      "blendEquation(6)",
      "blendFunc(3,4)",
      "disable(2)",
      "activeTexture(100)",
      "bindTexture(7,[object Object])",
      "activeTexture(101)",
      "bindTexture(7,)",
    ]);
    expect(s.skipped).toBe(4);
    s.reset();
    s.useProgram(prog);
    expect(log.at(-1)).toBe("useProgram([object Object])");
  });
});
