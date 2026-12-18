/** Real local HTTP/browser evidence with unchanged production budgets. No production data. */
import { writeFileSync } from "node:fs";
import { cpus, totalmem, platform, arch, release } from "node:os";
import { mongo } from "mongoose";
import { chromium, devices } from "@playwright/test";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  blobHash,
  createDocStore,
  encodeSamples,
  inspectDocumentState,
  mulberry32,
  newId,
} from "@drawtogether/engine";
import { brushP, newStore, strokeOp } from "../../../packages/engine/test/fixtures/doc";
import { packState, unpackState } from "@/lib/sync/codec";
import { ROOM_HISTORY_BUDGET, ROOM_REWRITE_CEILING } from "@/lib/sync/canvas-store";
import {
  BotCanvas,
  call,
  makeBots,
  openStream,
  penPath,
  sampler,
  setupRoom,
  startEnv,
} from "./harness";
import { pngPatch } from "./capacity-fixtures";

vi.mock("server-only", () => ({}));

async function fixture(kind: string, target: number, author: string) {
  const store = newStore(),
    layer = store.layerIds()[0],
    brush = await brushP();
  const rows = [],
    initial = store.encodeDiff();
  rows.push({ raw: initial, ...(await packState(initial)) });
  let size = rows[0].bytes.byteLength;
  try {
    for (let i = 0; i < 9998; i++) {
      const before = store.encodeStateVector();
      if (kind === "image") {
        const bytes = new Uint8Array(pngPatch(i + 1)),
          hash = await blobHash(bytes);
        store.transact("local", (tx) => {
          tx.putBlobRef(hash, {
            mime: "image/png",
            w: 48,
            h: 48,
            bytes: bytes.byteLength,
            kind: "patch",
            inline: bytes,
          });
          tx.addOp(layer, {
            v: 1,
            id: newId(),
            by: author,
            t: i,
            bbox: [0, 0, 48, 48],
            k: "raster",
            place: { patch: hash, at: [i % 1800, i % 1200] },
          });
        });
      } else {
        const random = mulberry32(i + 1);
        let x = 64 + ((i * 37) % 1800),
          y = 64 + ((i * 53) % 1200);
        const points = Array.from({ length: 512 }, (_, j) => {
          x += (random() - 0.5) * 1.5;
          y += (random() - 0.5) * 1.5;
          return { x, y, pressure: random(), t: j * 11 };
        });
        const left = Math.floor(Math.min(...points.map((p) => p.x)) - 12),
          top = Math.floor(Math.min(...points.map((p) => p.y)) - 12);
        const bbox: [number, number, number, number] = [
          left,
          top,
          Math.ceil(Math.max(...points.map((p) => p.x)) + 12) - left,
          Math.ceil(Math.max(...points.map((p) => p.y)) + 12) - top,
        ];
        const samples = encodeSamples(points, { pressure: true, time: true });
        store.transact("local", (tx) =>
          tx.addOp(layer, strokeOp(brush, { by: author, samples, bbox }, i), { brush }),
        );
      }
      const raw = store.encodeDiff(before),
        packed = await packState(raw);
      if (size + packed.bytes.byteLength > target) break;
      rows.push({ raw, ...packed });
      size += packed.bytes.byteLength;
    }
    expect(size).toBeGreaterThan(target * 0.98);
    const mergeStart = performance.now();
    const decoded = [];
    // Bounded sequential worker measurement; the real app has its own codec scheduling.
    for (const row of rows) decoded.push(await unpackState(row.codec, row.bytes));
    const unpackEnd = performance.now(),
      merged = Y.mergeUpdates(decoded),
      mergeEnd = performance.now();
    const inspection = inspectDocumentState(merged),
      inspectEnd = performance.now();
    expect(inspection.status).toBe("valid");
    return {
      rows,
      size,
      merged,
      worker: {
        unpackMs: unpackEnd - mergeStart,
        mergeMs: mergeEnd - unpackEnd,
        inspectMs: inspectEnd - mergeEnd,
        memory: process.memoryUsage(),
      },
    };
  } finally {
    store.destroy();
    store.doc.destroy();
  }
}

function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: sorted[Math.floor(sorted.length * 0.5)] ?? null,
    p95: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? null,
    max: sorted.at(-1) ?? null,
  };
}

it("profiles 2/4/8 MB image and stroke histories with explicit isolated candidate selection", async () => {
  const env = await startEnv(3223),
    browser = await chromium.launch();
  const results: Record<string, unknown>[] = [];
  const report = {
    mode: process.env.F6_CAPACITY_MODE ?? "all",
    candidate: process.env.F6_CAPACITY_CANDIDATE ?? "default-production-budgets",
    startedAt: new Date().toISOString(),
    machine: {
      cpu: cpus()[0].model,
      cores: cpus().length,
      ramBytes: totalmem(),
      platform: platform(),
      arch: arch(),
      release: release(),
      node: process.version,
    },
    budgets: { append: { ...ROOM_HISTORY_BUDGET }, rewrite: { ...ROOM_REWRITE_CEILING } },
    samples: results,
    notes: [
      "One cold browser context per cell, not a load-time percentile. Chromium software WebGL unless reported otherwise.",
      "Mobile emulation: Pixel 7, CPU 4x, 150 ms network latency, 1.6 Mbps down, 750 kbps up. Not a physical phone.",
      "Twenty clients use two independent document replicas per ten participants; the 16-person room ceiling is unchanged.",
      "Latency is durable HTTP acknowledgement, not Fly preview or peer delivery latency. Rejections are reported separately; fast rejection is not usable capacity.",
      "Merge worker timings and process memory are separate from the Next server. Real /sync includes owner-gated compaction when eligible.",
      "No production services, budgets or rewrite ceilings are changed. F6_CAPACITY_CANDIDATE=8mb enables the default-off Pro experiment only in the isolated harness child server.",
      "Approved acceptance: initial preview/usable UI <3 seconds, full artwork load reported separately. UI readiness requires a real Canvas history click/dialog response (hydration), not merely server HTML. Accepted durable update p95 <200 ms. A skeleton alone is never full-artwork readiness.",
      "Stroke fixtures use continuous subpixel random walks; the initial discontinuous scatter run is retained separately as an interrupted pathological workload. F6_CAPACITY_KINDS selects image/stroke. F6_CAPACITY_MODE=browser skips clients, clients skips browser. F6_CAPACITY_MODE=clients selects an independent client-only pass. Each concurrency cell resets its own synthetic rows before opening replicas.",
    ],
  };
  const save = () => {
    if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify(report, null, 2));
  };
  try {
    const kinds = (process.env.F6_CAPACITY_KINDS ?? "image,stroke").split(",");
    if (kinds.some((k) => !["image", "stroke"].includes(k)))
      throw new Error("Invalid capacity kind");
    for (const kind of kinds)
      for (const target of [2_000_000, 4_000_000, 8_000_000]) {
        const people = await makeBots(env, 10, `${kind}${target}`);
        await env.db.collection("users").updateOne(
          { _id: new mongo.ObjectId(people[0].id) },
          {
            $set: {
              billing: { plan: "pro_monthly", proUntil: new Date(Date.now() + 86_400_000) },
            },
          },
        );
        const room = await setupRoom(env, people, "shared"),
          projectId = room.participants[0].canvasId!;
        const projectOid = new mongo.ObjectId(projectId),
          data = await fixture(kind, target, people[0].id);
        // Only freshly-created fixtures in this harness's throw-away database are replaced.
        const resetFixtureRows = async () => {
          await env.db.collection("canvasupdates").deleteMany({ projectId: projectOid });
          await env.db.collection("canvasupdates").insertMany(
            data.rows.map((r) => ({
              _id: new mongo.ObjectId(),
              projectId: projectOid,
              roomId: new mongo.ObjectId(room.id),
              by: new mongo.ObjectId(people[0].id),
              update: r.bytes,
              codec: r.codec,
              opIds: [],
              compacted: true,
              createdAt: new Date(),
            })),
          );
        };
        await resetFixtureRows();
        await env.db
          .collection("projects")
          .updateOne({ _id: projectOid }, { $set: { canvasWidth: 2048, canvasHeight: 1536 } });
        const sample: Record<string, unknown> = {
          kind,
          targetStoredBytes: target,
          actualStoredBytes: data.size,
          mergedBytes: data.merged.byteLength,
          rows: data.rows.length,
          worker: data.worker,
          browser: [],
          clients: [],
        };
        results.push(sample);
        save();
        for (const mobile of process.env.F6_CAPACITY_MODE === "clients" ? [] : [false, true]) {
          const context = await browser.newContext(
            mobile ? { ...devices["Pixel 7"] } : { viewport: { width: 1440, height: 1000 } },
          );
          await context.route("**/*", (route) => {
            const url = new URL(route.request().url());
            return url.origin === env.base || ["blob:", "data:"].includes(url.protocol)
              ? route.continue()
              : route.abort();
          });
          await context.addCookies([
            {
              name: "authjs.session-token",
              value: people[0].cookie,
              url: env.base,
              httpOnly: true,
              sameSite: "Lax",
            },
          ]);
          const page = await context.newPage(),
            cdp = await context.newCDPSession(page);
          await cdp.send("Performance.enable");
          if (mobile) {
            await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
            await cdp.send("Network.enable");
            await cdp.send("Network.emulateNetworkConditions", {
              offline: false,
              latency: 150,
              downloadThroughput: 1_600_000 / 8,
              uploadThroughput: 750_000 / 8,
              connectionType: "cellular4g",
            });
          }
          const mem = sampler({ next: env.serverPid, mongo: env.mongoPid });
          let peakHeap = 0,
            sampling = true;
          const poll = (async () => {
            while (sampling) {
              try {
                const m = await cdp.send("Performance.getMetrics");
                peakHeap = Math.max(
                  peakHeap,
                  m.metrics.find((x) => x.name === "JSHeapUsedSize")?.value ?? 0,
                );
              } catch {
                /* closed */
              }
              await new Promise((r) => setTimeout(r, 100));
            }
          })();
          const start = performance.now();
          let uiMs: number | null = null,
            previewMs: number | null = null,
            readyMs: number | null = null,
            idleMs: number | null = null,
            error: string | null = null;
          try {
            await page.goto(`${env.base}/room/${room.code}?perf=1`, { timeout: 180_000 });
            await page.getByTestId("workspace").waitFor({ timeout: 180_000 });
            await page.getByRole("button", { name: "Canvas history", exact: true }).click();
            await page.getByRole("dialog", { name: "Canvas generations" }).waitFor();
            uiMs = performance.now() - start;
            await page.keyboard.press("Escape");
            const preview = page.getByTestId("canvas-preview");
            if (await preview.count()) {
              const image = preview.locator("img");
              if (await image.count()) {
                await image.evaluate((img: HTMLImageElement) => img.decode());
                previewMs = performance.now() - start;
              }
            }
            // A real application load error is a failed cell, not another 180 seconds
            // waiting for a ready state that cannot occur. Preserve its failure evidence.
            await page.waitForFunction(
              () =>
                ["ready", "error", "unsupported"].includes(
                  document
                    .querySelector('[data-testid="workspace"]')
                    ?.getAttribute("data-status") ?? "",
                ),
              undefined,
              { timeout: 180_000 },
            );
            const state = await page.getByTestId("workspace").getAttribute("data-status");
            if (state !== "ready")
              throw new Error(
                `Workspace ${state}: ${await page.getByTestId("workspace").innerText()}`,
              );
            readyMs = performance.now() - start;
            await page
              .getByTestId("perf-hud")
              .locator("p")
              .filter({ hasText: /^idle\s*yes$/ })
              .waitFor({ timeout: 60_000 });
            idleMs = performance.now() - start;
          } catch (e) {
            error = e instanceof Error ? e.message.slice(0, 250) : String(e);
          }
          sampling = false;
          const processes = mem.stop();
          // Closing the context rejects an in-flight CDP sampling request even when
          // the renderer is unresponsive; never wait for that request before closing.
          await context.close().catch(() => {});
          await poll;
          (sample.browser as unknown[]).push({
            profile: mobile ? "mobile-4x-slow4g" : "desktop",
            uiMs,
            previewMs,
            readyMs,
            idleMs,
            sampledPeakJsHeapBytes: peakHeap,
            error,
            processes,
            mobileUiTargetMet: mobile && uiMs !== null ? uiMs < 3000 : null,
            fullArtworkLoadMs: idleMs,
          });
          save();
        }
        await resetFixtureRows();
        const syncStart = performance.now();
        const response = await call(env, people[0], `/api/projects/${projectId}/sync`, {
          bytes: new Uint8Array(),
          want: "bytes",
        });
        const [afterSync] = await env.db
          .collection("canvasupdates")
          .aggregate<{ bytes: number; rows: number }>([
            { $match: { projectId: projectOid } },
            {
              $group: { _id: null, bytes: { $sum: { $binarySize: "$update" } }, rows: { $sum: 1 } },
            },
          ])
          .toArray();
        sample.syncHttp = {
          status: response.status,
          ms: performance.now() - syncStart,
          responseBytes: response.bytes?.byteLength,
          rowsAfter: afterSync?.rows ?? 0,
          storedBytesAfter: afterSync?.bytes ?? 0,
        };
        expect(response.status).toBe(200);
        for (const clients of process.env.F6_CAPACITY_MODE === "browser" ? [] : [10, 20]) {
          // No active browser/stream remains here. Restore this throw-away fixture so
          // the 20-client sample does not inherit a full budget from the 10-client run.
          await resetFixtureRows();
          const active = Array.from({ length: clients }, (_, i) => people[i % 10]),
            streams = active.map((person) => openStream(env, person, room.id, () => {}));
          const replicas: BotCanvas[] = [];
          const memory = sampler({ next: env.serverPid, mongo: env.mongoPid });
          const responses = [];
          try {
            await Promise.all(streams.map((s) => s.hello));
            // Fresh independent document stores, including two devices per person at 20 clients.
            for (const person of active)
              replicas.push(await BotCanvas.open(env, person, projectId));
            for (let round = 0; round < 3; round++)
              responses.push(
                ...(await Promise.all(
                  active.map(async (person, i) => {
                    const bytes = replicas[i].stroke(
                      penPath(20, 100 + i * 20, 100, round * 100 + i),
                      0x3366ff,
                    );
                    const opId = (
                      replicas[i].store.ops(replicas[i].store.layerIds()[0]).at(-1) as {
                        id: string;
                      }
                    ).id;
                    return {
                      ...(await call(env, person, `/api/projects/${projectId}/updates`, { bytes })),
                      opId,
                    };
                  }),
                )),
              );
            const accepted = responses.filter((r) => r.status === 201 || r.status === 200),
              rejected = responses.filter((r) => r.status !== 201 && r.status !== 200);
            const persisted = await call(env, people[0], `/api/projects/${projectId}/sync`, {
              bytes: new Uint8Array(),
              want: "bytes",
            });
            expect(persisted.status).toBe(200);
            const final = createDocStore();
            final.applyRemoteUpdate(persisted.bytes!);
            const ids = new Set(
              final
                .layerIds()
                .flatMap((id) => final.ops(id).map((op) => (op as { id: string }).id)),
            );
            const missingAccepted = accepted.filter((r) => !ids.has(r.opId)).length;
            const persistedRejected = rejected.filter((r) => ids.has(r.opId)).length;
            final.destroy();
            final.doc.destroy();
            expect(missingAccepted).toBe(0);
            expect(persistedRejected).toBe(0);
            (sample.clients as unknown[]).push({
              clients,
              participants: 10,
              attempted: responses.length,
              accepted: accepted.length,
              rejected: rejected.length,
              transportFailures: responses.filter((r) => !r.status).length,
              missingAcceptedOperations: missingAccepted,
              rejectedOperationsPersisted: persistedRejected,
              statuses: responses.reduce<Record<string, number>>((m, r) => {
                m[r.status] = (m[r.status] ?? 0) + 1;
                return m;
              }, {}),
              acceptedLatencyMs: distribution(accepted.map((r) => r.ms)),
              allResponseLatencyMs: distribution(responses.map((r) => r.ms)),
              processes: memory.stop(),
              p95TargetMet:
                accepted.length === responses.length &&
                distribution(accepted.map((r) => r.ms)).p95! < 200,
              peerDeliveryDrops: "NOT MEASURED: stream hello only; no preview/peer-delivery timing",
            });
          } finally {
            memory.stop();
            for (const stream of streams) stream.close();
            for (const replica of replicas) {
              replica.store.destroy();
              replica.store.doc.destroy();
            }
          }
          save();
        }
        console.log(
          JSON.stringify({ kind, target, actualStoredBytes: data.size, completed: true }),
        );
      }
  } finally {
    save();
    await browser.close();
    await env.stop();
  }
});
