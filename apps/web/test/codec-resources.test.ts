import { AsyncLocalStorage } from "node:async_hooks";
import { describe, expect, it, vi } from "vitest";
import { storedCodecWork } from "@/lib/sync/codec-work";
import { packState, unpackState } from "@/lib/sync/codec";

describe("stored codec resource scheduling", () => {
  it("bounds native work across separately imported modules and preserves async context/FIFO", async () => {
    vi.resetModules();
    const copy = await import("@/lib/sync/codec-work");
    const context = new AsyncLocalStorage<number>();
    const started: number[] = [];
    const releases: (() => void)[] = [];
    let active = 0,
      peak = 0;
    const jobs = Array.from({ length: 12 }, (_, i) =>
      context.run(i, () =>
        (i % 2 ? copy.storedCodecWork : storedCodecWork)(async () => {
          expect(context.getStore()).toBe(i);
          started.push(i);
          peak = Math.max(peak, ++active);
          await new Promise<void>((r) => releases.push(r));
          expect(context.getStore()).toBe(i);
          active--;
          return i;
        }),
      ),
    );
    await vi.waitFor(() => expect(started).toHaveLength(4));
    expect(peak).toBe(4);
    for (let i = 0; i < 12; i++) {
      await vi.waitFor(() => expect(releases.length).toBeGreaterThan(i));
      releases[i]();
    }
    expect(await Promise.all(jobs)).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(started).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(peak).toBe(4);
  });

  it("releases permits after errors and preserves errors and later round trips", async () => {
    const failures = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        storedCodecWork(async () => {
          throw new Error("codec failed");
        }),
      ),
    );
    expect(failures.every((r) => r.status === "rejected")).toBe(true);
    await expect(unpackState("zstd", new Uint8Array([255]))).rejects.toThrow();
    const raw = new Uint8Array([0, 1, 2, 3, 255]);
    const p = await packState(raw);
    expect(await unpackState(p.codec, p.bytes)).toEqual(raw);
  });

  it("does not pin a native output chunk for each small compressed row", async () => {
    const raw = new TextEncoder().encode("synthetic canvas bytes ".repeat(20));
    const packed = await Promise.all(Array.from({ length: 200 }, () => packState(raw)));
    for (const p of packed) expect(await unpackState(p.codec, p.bytes)).toEqual(raw);
    const retained = [...new Set(packed.map((p) => p.bytes.buffer))].reduce(
      (n, b) => n + b.byteLength,
      0,
    );
    // Exact storage stays bounded even when intervening native allocations rotate pools.
    expect(retained).toBe(packed.reduce((n, p) => n + p.bytes.byteLength, 0));
  });
});
