import { pngPatch } from "./capacity-fixtures";
/** Local binary-heavy fixtures only: no renderer, service, production or budget changes. */
import { writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { blobHash, inspectDocumentState, newId } from "@drawtogether/engine";
import { newStore, USER } from "../../../packages/engine/test/fixtures/doc";
import { packState, unpackState } from "@/lib/sync/codec";
import { ROOM_HISTORY_BUDGET } from "@/lib/sync/canvas-store";

vi.mock("server-only", () => ({}));

it("measures image/fill-heavy snapshots around the current room budget without raising it", async () => {
  const samples = [];
  for (const kind of ["image", "fill"] as const)
    for (const pieces of [100, 220, 440]) {
      const store = newStore();
      const layer = store.layerIds()[0];
      for (let i = 0; i < pieces; i++) {
        const bytes = new Uint8Array(pngPatch(i + 1));
        const hash = await blobHash(bytes);
        store.transact("local", (tx) => {
          tx.putBlobRef(hash, {
            mime: "image/png",
            w: 48,
            h: 48,
            bytes: bytes.byteLength,
            kind: "patch",
            inline: bytes,
          });
          const common = {
            v: 1 as const,
            id: newId(),
            by: USER,
            t: i,
            bbox: [0, 0, 48, 48] as [number, number, number, number],
          };
          tx.addOp(
            layer,
            kind === "image"
              ? { ...common, k: "raster", place: { patch: hash, at: [0, 0] } }
              : {
                  ...common,
                  k: "fill",
                  patch: hash,
                  at: [0, 0],
                  params: {
                    tolerance: 0,
                    contiguous: true,
                    sampleAll: false,
                    gap: 0,
                    aa: false,
                    color: 0,
                  },
                },
          );
        });
      }
      const cpu = process.cpuUsage(),
        start = performance.now();
      const raw = store.encodeDiff(),
        encodedAt = performance.now();
      const packed = await packState(raw),
        packedAt = performance.now();
      const decoded = await unpackState(packed.codec, packed.bytes),
        unpackedAt = performance.now();
      const inspection = inspectDocumentState(decoded),
        inspectedAt = performance.now();
      expect(inspection.status).toBe("valid");
      expect(inspection.knownOperations).toBe(pieces);
      expect(Buffer.from(decoded).equals(Buffer.from(raw))).toBe(true);
      samples.push({
        kind,
        pieces,
        rawBytes: raw.byteLength,
        packedBytes: packed.bytes.byteLength,
        codec: packed.codec,
        exceedsStoredBudget: packed.bytes.byteLength > ROOM_HISTORY_BUDGET.maxStoredBytes,
        exceedsMergedBudget: raw.byteLength > ROOM_HISTORY_BUDGET.maxMergedBytes,
        encodeMs: encodedAt - start,
        packMs: packedAt - encodedAt,
        unpackMs: unpackedAt - packedAt,
        inspectMs: inspectedAt - unpackedAt,
        cpu: process.cpuUsage(cpu),
        memory: process.memoryUsage(),
      });
      store.destroy();
      store.doc.destroy();
    }
  const report = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    budgetsUnchanged: ROOM_HISTORY_BUDGET,
    samples,
    limitations:
      "Single local process, sequential synthetic high-entropy PNG patches. No GPU decoding/rendering, browser/phone, network, Mongo transaction or production-equivalent load. RSS includes Vitest and fixture construction. Not a new capacity approval.",
  };
  console.log(JSON.stringify(report, null, 2));
  if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify(report, null, 2));
});
