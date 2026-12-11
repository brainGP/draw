import { describe, expect, it } from "vitest";
import { canonicalBrush, hashBrush, validateBrushParams } from "../src/brush/params";
import { TEST_BRUSH } from "./fixtures/doc";

describe("brush params and hashing (doc §3)", () => {
  it("accepts a valid config and reports precise errors otherwise", () => {
    expect(validateBrushParams(TEST_BRUSH).ok).toBe(true);
    const bad = validateBrushParams({
      ...TEST_BRUSH,
      size: 0,
      extra: 1,
      dynamics: { ...TEST_BRUSH.dynamics, rotation: "spin" },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.join("\n")).toMatch(/size: out of range/);
      expect(bad.errors.join("\n")).toMatch(/extra: unknown key/);
      expect(bad.errors.join("\n")).toMatch(/dynamics.rotation/);
    }
  });

  it("hash is 22 base64url chars and stable across key order and float noise", async () => {
    const h = await hashBrush(TEST_BRUSH);
    expect(h).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const reordered = JSON.parse(JSON.stringify(TEST_BRUSH, Object.keys(TEST_BRUSH).reverse()));
    Object.assign(reordered, { ...TEST_BRUSH, hardness: 0.8 + 1e-7 });
    expect(await hashBrush(reordered)).toBe(h);
  });

  it("any meaningful change changes the hash; color is not part of a brush", async () => {
    const h = await hashBrush(TEST_BRUSH);
    expect(await hashBrush({ ...TEST_BRUSH, size: 13 })).not.toBe(h);
    expect(await hashBrush({ ...TEST_BRUSH, eraser: true })).not.toBe(h);
    expect("color" in TEST_BRUSH).toBe(false);
  });

  it("canonical form is what gets hashed and stored", async () => {
    const c = canonicalBrush({ ...TEST_BRUSH, hardness: 0.123456789 });
    expect(c.hardness).toBe(0.1235);
    expect(await hashBrush(c)).toBe(await hashBrush({ ...TEST_BRUSH, hardness: 0.1235 }));
  });

  it("refuses to hash an invalid config", async () => {
    await expect(hashBrush({ ...TEST_BRUSH, flow: 2 })).rejects.toThrow(/invalid brush/);
  });
});
