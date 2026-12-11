import { describe, expect, it } from "vitest";
import { canonicalJSON } from "../src/core/canonical";
import { toBase64Url, toHex } from "../src/core/encoding";
import { blobHash, sha256, shortHash } from "../src/core/hash";
import { ID_RE, newId } from "../src/core/id";
import { bakePressureLut, LINEAR_CURVE, LUT_SIZE, sampleLut } from "../src/core/lut";
import { mulberry32 } from "../src/core/prng";

describe("mulberry32", () => {
  it("is deterministic and pinned (a change here would alter every stored stroke's replay)", () => {
    const r = mulberry32(42);
    const seq = Array.from({ length: 4 }, () => r());
    expect(seq).toEqual(Array.from({ length: 4 }, mulberry32(42)));
    expect(seq.map((v) => Math.round(v * 1e9))).toMatchInlineSnapshot(`
      [
        601103752,
        448290559,
        852465793,
        669734041,
      ]
    `);
  });

  it("stays in [0, 1) and differs by seed", () => {
    const r = mulberry32(0xdeadbeef);
    for (let i = 0; i < 10_000; i++) {
      const v = r();
      expect(v >= 0 && v < 1).toBe(true);
    }
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
    expect(mulberry32(2 ** 32 + 5)()).toBe(mulberry32(5)()); // seeds are u32
  });
});

describe("pressure LUT", () => {
  it("has 256 entries, fixed endpoints, and is ~identity for the linear curve", () => {
    const lut = bakePressureLut(LINEAR_CURVE);
    expect(lut).toHaveLength(LUT_SIZE);
    expect(lut[0]).toBe(0);
    expect(lut[255]).toBe(1);
    for (let i = 0; i <= 10; i++) expect(sampleLut(lut, i / 10)).toBeCloseTo(i / 10, 4);
  });

  it("is monotonic for a monotonic curve and bends the right way", () => {
    const soft = bakePressureLut([0.1, 0.6, 0.4, 1]); // light touch → more output
    for (let i = 1; i < soft.length; i++) expect(soft[i]).toBeGreaterThanOrEqual(soft[i - 1]);
    expect(sampleLut(soft, 0.25)).toBeGreaterThan(0.25);
    const firm = bakePressureLut([0.6, 0.1, 1, 0.4]);
    expect(sampleLut(firm, 0.5)).toBeLessThan(0.5);
  });

  it("interpolates and clamps lookups", () => {
    const lut = bakePressureLut(LINEAR_CURVE);
    expect(sampleLut(lut, -1)).toBe(0);
    expect(sampleLut(lut, 2)).toBe(1);
    expect(sampleLut(lut, 0.5 / 255)).toBeCloseTo(0.5 / 255, 4);
  });
});

describe("ids and hashing", () => {
  it("ids are 96-bit base64url (16 chars) and unique", () => {
    const ids = new Set(Array.from({ length: 2000 }, newId));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(id).toMatch(ID_RE);
  });

  it("encodes base64url and hex like the standard", () => {
    const b = new Uint8Array([0xfb, 0xff, 0xbf, 0x01]);
    expect(toBase64Url(b)).toBe(Buffer.from(b).toString("base64url"));
    expect(toBase64Url(b.subarray(0, 2))).toBe(Buffer.from(b.subarray(0, 2)).toString("base64url"));
    expect(toHex(b)).toBe("fbffbf01");
  });

  it("sha-256 matches the published test vector", async () => {
    expect(toHex(await sha256(new TextEncoder().encode("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(await blobHash(new Uint8Array([1, 2, 3]))).toMatch(/^[0-9a-f]{64}$/);
    expect(await shortHash("x")).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe("canonical JSON", () => {
  it("sorts keys at every level, rounds to 4 decimals, drops undefined, normalizes -0", () => {
    expect(canonicalJSON({ b: 1, a: { d: [1, { z: 0.123456, y: -0 }], c: undefined } })).toBe(
      '{"a":{"d":[1,{"y":0,"z":0.1235}]},"b":1}',
    );
    expect(canonicalJSON({ x: 0.30000000000000004 })).toBe(canonicalJSON({ x: 0.3 }));
  });

  it("rejects values that have no canonical form", () => {
    expect(() => canonicalJSON({ x: NaN })).toThrow();
    expect(() => canonicalJSON({ x: () => 1 })).toThrow();
  });
});
