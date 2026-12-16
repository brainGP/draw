import { describe, expect, it } from "vitest";
import { classifyOp, validateBlobRef, validateMeta, validateOp } from "../src/doc/schema";
import type { KnownOp } from "../src/doc/types";
import { encodeSamples } from "../src/stroke/smp1";

const H = "a".repeat(64);
const base = {
  v: 1 as const,
  id: "AAAAAAAAAAAAAAAA",
  by: "u1",
  t: 1,
  bbox: [0, 0, 10, 10] as [number, number, number, number],
};
const samples = encodeSamples([{ x: 1, y: 2 }]);

const valid: KnownOp[] = [
  { ...base, k: "stroke", brush: "B".repeat(22), color: 0xff0000, seed: 0xffffffff, samples },
  {
    ...base,
    k: "shape",
    shape: "rect",
    pts: [0, 0, 80, 80],
    m: [1, 0, 0, 1, 0, 0],
    opacity: 1,
    aa: true,
    fill: { color: 0 },
  },
  {
    ...base,
    k: "text",
    text: "hi",
    font: { family: "inter", weight: 400, italic: false, size: 24 },
    color: 0,
    align: "left",
    lineHeight: 1.2,
    m: [1, 0, 0, 1, 0, 0],
    raster: H,
  },
  {
    ...base,
    k: "fill",
    patch: H,
    at: [3, 4],
    params: { tolerance: 32, contiguous: true, sampleAll: false, gap: 0, aa: true, color: 0 },
  },
  { ...base, k: "raster", erase: { rect: [0, 0, 5, 5] } },
  { ...base, k: "raster", place: { patch: H, at: [0, 0] }, clip: H },
];

describe("op validation (doc §4, §9)", () => {
  it("accepts a valid record of every kind (the format is complete from day one)", () => {
    for (const op of valid) {
      const r = validateOp(op);
      expect(r.ok, `${op.k}: ${!r.ok && r.errors}`).toBe(true);
      expect(classifyOp(op).cls).toBe("known");
    }
  });

  it("rejects bad fields with paths, and unknown keys", () => {
    const r = validateOp({
      ...valid[0],
      color: 0x1000000,
      seed: -1,
      bbox: [0, 0, -1, 0],
      extra: true,
    });
    expect(r.ok).toBe(false);
    const msg = !r.ok ? r.errors.join("\n") : "";
    expect(msg).toMatch(/color/);
    expect(msg).toMatch(/seed/);
    expect(msg).toMatch(/bbox\[2\]/);
    expect(msg).toMatch(/extra: unknown key/);
  });

  it.each(["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"])(
    "rejects undeclared prototype-name property %s",
    (key) => {
      const result = validateOp({ ...valid[0], [key]: "not a schema field" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors).toContain(`${key}: unknown key`);
      expect(validateOp({ ...valid[0] }).ok).toBe(true);
    },
  );

  it("checks stroke samples are SMP1", () => {
    expect(validateOp({ ...valid[0], samples: new Uint8Array([9, 0, 1]) }).ok).toBe(false);
    expect(validateOp({ ...valid[0], samples: [1, 0, 1] }).ok).toBe(false);
  });

  it("enforces the format limits", () => {
    expect(validateOp({ ...valid[2], text: "x".repeat(5001) }).ok).toBe(false);
    expect(validateOp({ ...valid[1], pts: new Array(20_002).fill(0) }).ok).toBe(false);
    expect(validateOp({ ...valid[4], erase: undefined }).ok).toBe(false); // raster needs erase or place
  });

  it("classifies newer and foreign records as unknown (preserved), broken known ones as invalid", () => {
    expect(classifyOp({ ...valid[0], v: 2, newField: 1 }).cls).toBe("unknown");
    expect(classifyOp({ v: 1, id: "x", k: "sticker", anything: [1, 2] }).cls).toBe("unknown");
    expect(classifyOp({ ...valid[0], color: "red" }).cls).toBe("invalid");
    expect(classifyOp(null).cls).toBe("invalid");
    expect(classifyOp({ k: "stroke" }).cls).toBe("invalid");
    expect(validateOp({ ...valid[0], k: "sticker" }).ok).toBe(false); // can't be written locally
  });
});

describe("meta and blob refs", () => {
  const meta = {
    schemaVersion: 1,
    width: 2048,
    height: 2048,
    background: { color: 0xffffff, transparent: false },
    createdAt: 1,
  };
  it("meta: dimensions and the 50 MP cap", () => {
    expect(validateMeta(meta).ok).toBe(true);
    expect(validateMeta({ ...meta, width: 15 }).ok).toBe(false);
    expect(validateMeta({ ...meta, width: 8192, height: 8192 }).ok).toBe(false);
  });

  it("blob refs: inline only up to 16 KiB and must match bytes", () => {
    const ref = {
      mime: "image/png",
      w: 4,
      h: 4,
      bytes: 3,
      kind: "patch",
      inline: new Uint8Array(3),
    };
    expect(validateBlobRef(ref).ok).toBe(true);
    expect(validateBlobRef({ ...ref, bytes: 4 }).ok).toBe(false);
    expect(validateBlobRef({ ...ref, mime: "image/jpeg" }).ok).toBe(false);
    expect(
      validateBlobRef({ ...ref, inline: new Uint8Array(16 * 1024 + 1), bytes: 16 * 1024 + 1 }).ok,
    ).toBe(false);
  });
});
