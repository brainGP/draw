"use client";

import * as Y from "yjs";
import { createInspectionDoc, inspectDocument, mergeDocumentUpdates } from "@drawtogether/engine";
import type * as Engine from "@drawtogether/engine";
import type { RoomConnection } from "@/lib/rooms/connection";

export type SyncProblem =
  /** The server refused a change (not your turn, view only…): it stays on this device only. */
  | { kind: "rejected"; message: string }
  /** Latched until a fresh controller is opened after separately approved recovery. */
  | { kind: "recovery"; message: string; code: string }
  /** Changes are waiting for the connection to come back. */
  | { kind: "pending" }
  /**
   * Room canvases: the canvas's history is at its size budget (CANVAS_HISTORY_TOO_LARGE), so no
   * change can be stored. Latched: nothing more is sent, and remote changes still arrive.
   */
  | { kind: "full"; message: string };

/** Rooms: others see your strokes within ~120 ms. */
const ROOM_FLUSH_MS = 120;
/** Solo canvases: a save 2 s after you pause, at least every 10 s while you keep drawing. */
const SOLO_FLUSH_MS = 2_000;
const SOLO_MAX_WAIT_MS = 10_000;
/** Bodies above this are gzipped before sending (when the browser can). */
const GZIP_OVER = 8 * 1024;
const UNSENT_KEY = (id: string, epoch = 0) => `dt-unsent:${id}${epoch ? `:epoch:${epoch}` : ""}`;

/** The server's answer when a room canvas's history is at its budget (lib/sync/canvas-store). */
export const CANVAS_FULL_CODE = "CANVAS_HISTORY_TOO_LARGE";

/**
 * Room canvases: from this share of the history budget (the server's `historyUsed`), people
 * are told the canvas is nearly full, before it stops taking changes at 1.
 */
export const NEAR_FULL_AT = 0.8;

/** The calm heads-up for a room canvas at `used` of its history budget, or null below it. */
export function nearFullNotice(used: number | null): string | null {
  if (used === null || used < NEAR_FULL_AT) return null;
  // Past 1 the next change is refused and the "full" notice takes over; never say 100% here.
  const percent = Math.min(99, Math.floor(used * 100));
  return (
    `This canvas is ${percent}% full. Images and fills take the most room, and erasing ` +
    "doesn't give any back. Once it's full, nothing more can be added, but everything on it stays."
  );
}

/** The server's `historyUsed` (a share of the budget), or null when missing or malformed. */
function readHistoryUsed(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

const RECOVERY_CODES = new Set([
  "CANVAS_EPOCH_CHANGED",
  "CANVAS_RECOVERY_REQUIRED",
  "CANVAS_SCHEMA_UNSUPPORTED",
  "CANVAS_PROCESSING_REQUIRED",
]);

export class CanvasRecoveryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CanvasRecoveryError";
  }
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Gzipped bytes, or null when this browser can't compress streams. */
async function gzipped(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** Gunzipped bytes (the server gzips large replies when asked). */
async function gunzipped(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return readSyncBytes(new Response(stream));
}

/** Existing server raw-size guard mirrored at the client. Large snapshots may take
 * longer than 15 seconds over slow 4G; time out inactivity, not continued progress.
 * This is not an aggregate F6 concurrency/memory budget.
 */
async function readSyncBytes(response: Response, progress?: () => void): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      progress?.();
      size += value.byteLength;
      if (size > 64 * 1024 * 1024)
        throw new Error("Canvas response exceeds the supported raw-size guard");
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Keeps one canvas's local copy (YDocStore, also saved in IndexedDB) in step with the
 * server copy:
 *   pull: POST our state vector → apply what we lack (origin "remote": never in our undo).
 *   push: our own changes, batched → POST /updates (gzipped when large); failed sends are
 *         retried and remembered (localStorage flag) so a reload sends what the server lacks.
 *         Rooms batch every ~120 ms; solo canvases save 2 s after a pause (≤ 10 s apart).
 *   live: rooms: other people's changes arrive on the room connection and are applied at
 *         once. Solo canvases catch up when the tab comes back into view.
 * The first open of a canvas the server doesn't have yet (drawn before server saves) sends
 * the whole local copy, so every canvas ends up saved online.
 */
export class CanvasSync {
  private queue: Uint8Array[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private sending: Promise<void> | null = null;
  private retryMs = 1000;
  /** When the oldest unsent change was queued (solo: caps the debounce). */
  private firstQueuedAt = 0;
  private disposed = false;
  private closing = false;
  private recoveryError: CanvasRecoveryError | null = null;
  /** Set once the server says the canvas is full; nothing more is sent. */
  private fullMessage: string | null = null;
  /** Room canvases: the server's last word on how full the history is (`historyUsed`). */
  private used: number | null = null;
  private readonly offs: (() => void)[] = [];
  private readonly pulls = new Set<AbortController>();

  constructor(
    private readonly opts: {
      store: Engine.YDocStore;
      projectId: string;
      epoch?: number;
      /** The room's live connection; null for solo canvases and rooms that are gone. */
      connection: RoomConnection | null;
      /** "solo": a canvas outside any room (debounced saves). Default "room". */
      mode?: "room" | "solo";
      onProblem?: (p: SyncProblem | null) => void;
      /**
       * Room canvases: how full the history is (1 = at its budget), from the server on every
       * sync and every stored change; called when it changes. Never called for solo canvases.
       */
      onHistoryUsed?: (used: number) => void;
      /** False while this person may not change the canvas (nothing is sent then). */
      canWrite?: () => boolean;
      fetchImpl?: typeof fetch;
    },
  ) {}

  private get fetch() {
    return this.opts.fetchImpl ?? fetch.bind(globalThis);
  }

  private get solo() {
    return this.opts.mode === "solo";
  }

  get recovery(): CanvasRecoveryError | null {
    return this.recoveryError;
  }

  /** The server's message once the canvas is full, else null. */
  get full(): string | null {
    return this.fullMessage;
  }

  /** Room canvases: how full the history is, as the server last said; null until it has. */
  get historyUsed(): number | null {
    return this.used;
  }

  private noteHistoryUsed(value: unknown) {
    if (this.solo || this.disposed) return;
    const used = readHistoryUsed(value);
    if (used === null || used === this.used) return;
    this.used = used;
    this.opts.onHistoryUsed?.(used);
  }

  private recover(code: string, message: string): CanvasRecoveryError {
    if (!this.recoveryError) {
      this.recoveryError = new CanvasRecoveryError(code, message);
      if (this.flushTimer) clearTimeout(this.flushTimer);
      this.flushTimer = null;
      // Keep the queue, unsent marker and IndexedDB. Recovery is never a data-clear action.
      this.opts.onProblem?.({ kind: "recovery", code, message });
    }
    return this.recoveryError;
  }

  private async failure(res: Response): Promise<{ code?: string; message?: string }> {
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      const error = body.error;
      if (error?.code && RECOVERY_CODES.has(error.code)) {
        throw this.recover(
          error.code,
          error.message ?? "This canvas needs recovery and is read-only.",
        );
      }
      return { code: error?.code, message: error?.message };
    } catch (error) {
      if (error instanceof CanvasRecoveryError) throw error;
      return {};
    }
  }

  /** Test the complete candidate before observers, renderer or IndexedDB see remote bytes. */
  private applyRemote(update: Uint8Array) {
    if (this.recoveryError) throw this.recoveryError;
    const doc = createInspectionDoc();
    try {
      Y.applyUpdate(doc, this.opts.store.encodeDiff());
      const allowEmpty = !this.opts.store.initialized;
      let inspected = inspectDocument(doc, { allowEmpty });
      if (inspected.status === "valid") {
        Y.applyUpdate(doc, update);
        inspected = inspectDocument(doc, { allowEmpty });
      }
      if (inspected.status !== "valid") {
        throw this.recover(
          inspected.status === "unsupported"
            ? "CANVAS_SCHEMA_UNSUPPORTED"
            : "CANVAS_RECOVERY_REQUIRED",
          "This canvas is read-only and needs recovery or a supported version. Your local artwork is unchanged.",
        );
      }
    } catch (error) {
      if (error instanceof CanvasRecoveryError) throw error;
      throw this.recover(
        "CANVAS_RECOVERY_REQUIRED",
        "This canvas needs recovery and is read-only. Your local artwork is unchanged.",
      );
    } finally {
      doc.destroy();
    }
    this.opts.store.applyRemoteUpdate(update);
  }

  /** Fetches what the server has and this copy lacks. Returns the server's state vector. */
  async pull(signal?: AbortSignal): Promise<Uint8Array> {
    if (this.recoveryError) throw this.recoveryError;
    const { store, projectId } = this.opts;
    const headers: Record<string, string> = {
      "Content-Type": "application/octet-stream",
      "X-Canvas-Epoch": String(this.opts.epoch ?? 0),
    };
    if (typeof DecompressionStream !== "undefined") headers["X-Accept-Body-Encoding"] = "gzip";
    const controller = new AbortController();
    this.pulls.add(controller);
    let timer: ReturnType<typeof setTimeout>;
    const progress = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 15_000);
    };
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    progress();
    try {
      const res = await this.fetch(`/api/projects/${projectId}/sync`, {
        method: "POST",
        headers,
        body: store.encodeStateVector() as BodyInit,
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (!res.ok) {
        const { message } = await this.failure(res);
        throw new Error(message ?? `sync failed (${res.status})`);
      }
      const responseEpoch = res.headers.get("X-Canvas-Epoch") ?? "0";
      if (responseEpoch !== String(this.opts.epoch ?? 0)) {
        void res.body?.cancel().catch(() => {});
        throw this.recover(
          "CANVAS_EPOCH_CHANGED",
          "This canvas has a different generation. Your local artwork is unchanged; reload to open the current generation.",
        );
      }
      const sent = await readSyncBytes(res, progress);
      const update = res.headers.get("X-Body-Encoding") === "gzip" ? await gunzipped(sent) : sent;
      if (controller.signal.aborted) throw new DOMException("Canvas sync aborted", "AbortError");
      if (this.disposed) return new Uint8Array();
      if (update.byteLength > 0) this.applyRemote(update);
      this.noteHistoryUsed(res.headers.get("X-History-Used"));
      const sv = res.headers.get("X-State-Vector");
      return sv ? b64ToBytes(sv) : new Uint8Array();
    } finally {
      clearTimeout(timer!);
      signal?.removeEventListener("abort", abort);
      this.pulls.delete(controller);
    }
  }

  /** Starts sending local changes and applying the room's. Call after the first pull. */
  start(serverSV: Uint8Array) {
    if (this.recoveryError || this.disposed) return;
    const { store, projectId, connection } = this.opts;
    this.offs.push(
      store.onUpdate((u, remote) => {
        if (remote || this.disposed) return;
        if (this.queue.length === 0) this.firstQueuedAt = Date.now();
        this.queue.push(u);
        this.markUnsent(true);
        if (this.recoveryError) return;
        if (!this.solo) return this.schedule(ROOM_FLUSH_MS);
        // Debounced: each change pushes the save back, but never past the max wait.
        const waited = Date.now() - this.firstQueuedAt;
        this.reschedule(Math.max(0, Math.min(SOLO_FLUSH_MS, SOLO_MAX_WAIT_MS - waited)));
      }),
    );
    if (this.solo && typeof window !== "undefined") {
      // Leaving or hiding the tab saves now; coming back fetches changes from other devices.
      const onHide = () => {
        if (document.visibilityState === "hidden") void this.flush({ keepalive: true });
        else void this.catchUp();
      };
      const onPageHide = () => void this.flush({ keepalive: true });
      document.addEventListener("visibilitychange", onHide);
      window.addEventListener("pagehide", onPageHide);
      this.offs.push(() => {
        document.removeEventListener("visibilitychange", onHide);
        window.removeEventListener("pagehide", onPageHide);
      });
    }
    if (connection) {
      this.offs.push(
        connection.onUpdate(projectId, (u, _by, epoch = 0) => {
          if (this.disposed || this.recoveryError) return;
          if (epoch < (this.opts.epoch ?? 0)) return; // delayed event from a retained old generation
          if (epoch !== (this.opts.epoch ?? 0)) {
            this.recover(
              "CANVAS_EPOCH_CHANGED",
              "The owner started a new generation. Your local artwork and queued changes are preserved. Reload to continue; recover the previous generation separately.",
            );
            return;
          }
          try {
            this.applyRemote(u);
          } catch {
            // applyRemote latched recovery without changing the live document.
          }
        }),
        connection.onSynced(() => void this.catchUp()),
      );
      if (connection.onEpoch)
        this.offs.push(
          connection.onEpoch(projectId, (epoch) => {
            if (epoch < (this.opts.epoch ?? 0)) return;
            if (epoch !== (this.opts.epoch ?? 0))
              this.recover(
                "CANVAS_EPOCH_CHANGED",
                "The owner started a new generation. Your local artwork and queued changes are preserved. Reload to continue.",
              );
          }),
        );
    }
    // Changes made here earlier that never reached the server (closed while offline). With
    // no state vector yet (opened from this device's copy, or the first sync timed out),
    // pull first: that also brings in what other devices saved.
    const canWrite = () => this.opts.canWrite?.() !== false;
    if (serverSV.byteLength > 0) {
      if (canWrite()) this.sendMissing(serverSV);
    } else {
      void this.pull().then(
        (sv) => canWrite() && this.sendMissing(sv),
        () => {},
      );
    }
  }

  /** Queues what this copy has and the server (state vector `sv`) lacks. */
  private sendMissing(sv: Uint8Array) {
    if (this.disposed || this.closing || this.recoveryError || sv.byteLength === 0) return;
    const missing = this.opts.store.encodeDiff(sv);
    if (this.hasUnsent() || Y.decodeUpdate(missing).structs.length > 0) {
      this.queue.push(missing);
      this.schedule(0);
    }
  }

  /** After a reconnect: fetch what we missed, then resend anything still waiting. */
  private async catchUp() {
    if (this.recoveryError) return;
    try {
      await this.pull();
      if (this.queue.length) this.schedule(0);
    } catch {
      /* the next reconnect or poll tries again */
    }
  }

  /** Like schedule, but moves a pending save to `ms` from now. */
  private reschedule(ms: number) {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.schedule(ms);
  }

  private schedule(ms: number) {
    if (this.flushTimer || this.disposed || this.closing || this.recoveryError || this.fullMessage)
      return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, ms);
  }

  /** Sends everything queued as one update. Resolves when sent, refused or deferred. */
  async flush(opts: { keepalive?: boolean } = {}): Promise<void> {
    // A different waiter can start the next batch while this waiter resumes.
    // Recheck the lock instead of allowing two flushes to replace `sending`.
    while (this.sending) await this.sending;
    if (this.recoveryError || this.fullMessage) return;
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0);
    const update = mergeDocumentUpdates(batch);
    this.sending = (async () => {
      let res: Response | null = null;
      try {
        // Compress large saves; a page that's closing can't wait for that, so small ones go
        // as they are (keepalive bodies are capped at 64 KB anyway).
        const packed =
          update.byteLength > GZIP_OVER && !(opts.keepalive && update.byteLength < 60_000)
            ? await gzipped(update)
            : null;
        const body = packed ?? update;
        if (this.recoveryError) {
          this.queue.unshift(update);
          return;
        }
        const headers: Record<string, string> = {
          "Content-Type": "application/octet-stream",
          "X-Canvas-Epoch": String(this.opts.epoch ?? 0),
        };
        if (packed) headers["X-Body-Encoding"] = "gzip";
        res = await this.fetch(`/api/projects/${this.opts.projectId}/updates`, {
          method: "POST",
          headers,
          body: body as BodyInit,
          credentials: "same-origin",
          keepalive: opts.keepalive && body.byteLength < 60_000,
        });
      } catch {
        res = null;
      }
      if (res && res.ok) {
        if (this.recoveryError) {
          this.queue.unshift(update);
          this.markUnsent(true);
          return;
        }
        this.retryMs = 1000;
        if (this.queue.length === 0) this.markUnsent(false);
        this.opts.onProblem?.(null);
        if (!this.solo) {
          const body = (await res.json().catch(() => null)) as { historyUsed?: unknown } | null;
          this.noteHistoryUsed(body?.historyUsed);
        }
        return;
      }
      let refusal: { code?: string; message?: string } = {};
      if (res && !res.ok) {
        try {
          refusal = await this.failure(res);
        } catch {
          this.queue.unshift(update);
          this.markUnsent(true);
          return;
        }
      }
      if (this.recoveryError || !res || res.status === 429 || res.status >= 500) {
        // Offline or busy: keep it (in order) and try again later.
        this.queue.unshift(update);
        if (this.recoveryError) return;
        this.opts.onProblem?.({ kind: "pending" });
        if (!this.disposed && !this.closing) {
          const wait = this.retryMs;
          this.retryMs = Math.min(30_000, this.retryMs * 2);
          this.schedule(wait);
        }
        return;
      }
      if (!this.solo && refusal.code === CANVAS_FULL_CODE) {
        // Latch the full state, but preserve unacknowledged work for explicit recovery.
        // A checkpoint starts a different epoch; these updates must never be relabelled
        // and automatically replayed there. Keeping them does not schedule more sends.
        this.fullMessage =
          refusal.message ?? "This canvas has too much history to take more changes.";
        this.queue.unshift(update);
        if (this.flushTimer) clearTimeout(this.flushTimer);
        this.flushTimer = null;
        this.markUnsent(true);
        this.opts.onProblem?.({ kind: "full", message: this.fullMessage });
        return;
      }
      // Refused (403 not your turn / view only, 400, 409, 413): it can't be sent.
      let message = this.solo
        ? "Some changes couldn't be saved online"
        : "Some changes couldn't be shared";
      if (refusal.message) message = refusal.message;
      if (this.queue.length === 0) this.markUnsent(false);
      this.opts.onProblem?.({ kind: "rejected", message });
    })().finally(() => {
      this.sending = null;
    });
    await this.sending;
  }

  get pending(): boolean {
    return this.queue.length > 0 || this.sending !== null;
  }

  private hasUnsent() {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem(UNSENT_KEY(this.opts.projectId, this.opts.epoch)) === "1";
    } catch {
      return false;
    }
  }

  private markUnsent(on: boolean) {
    if (typeof window === "undefined") return;
    try {
      if (on) localStorage.setItem(UNSENT_KEY(this.opts.projectId, this.opts.epoch), "1");
      else localStorage.removeItem(UNSENT_KEY(this.opts.projectId, this.opts.epoch));
    } catch {
      /* private mode: the queue still works while the page is open */
    }
  }

  /** Stops listening; sends what's left (keepalive, so it survives a page close). */
  async dispose(): Promise<void> {
    this.closing = true;
    for (const pull of this.pulls) pull.abort();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    for (const off of this.offs.splice(0)) off();
    await this.flush({ keepalive: true }).catch(() => {});
    this.disposed = true;
  }
}
