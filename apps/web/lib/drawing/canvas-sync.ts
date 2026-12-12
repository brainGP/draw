"use client";

import * as Y from "yjs";
import type * as Engine from "@drawtogether/engine";
import type { RoomConnection } from "@/lib/rooms/connection";

export type SyncProblem =
  /** The server refused a change (not your turn, view only…): it stays on this device only. */
  | { kind: "rejected"; message: string }
  /** Changes are waiting for the connection to come back. */
  | { kind: "pending" };

const FLUSH_MS = 120;
const UNSENT_KEY = (id: string) => `dt-unsent:${id}`;

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Keeps one room canvas's local copy (YDocStore, also saved in IndexedDB) in step with the
 * server copy:
 *   pull: POST our state vector → apply what we lack (origin "remote": never in our undo).
 *   push: our own changes, batched every ~120 ms → POST /updates; failed sends are retried
 *         and remembered (localStorage flag) so a reload sends what the server lacks.
 *   live: other people's changes arrive on the room connection and are applied at once.
 */
export class CanvasSync {
  private queue: Uint8Array[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private sending: Promise<void> | null = null;
  private retryMs = 1000;
  private disposed = false;
  private closing = false;
  private readonly offs: (() => void)[] = [];

  constructor(
    private readonly opts: {
      store: Engine.YDocStore;
      projectId: string;
      /** The room's live connection; null when the room is gone (sync on open/close only). */
      connection: RoomConnection | null;
      onProblem?: (p: SyncProblem | null) => void;
      /** False while this person may not change the canvas (nothing is sent then). */
      canWrite?: () => boolean;
      fetchImpl?: typeof fetch;
    },
  ) {}

  private get fetch() {
    return this.opts.fetchImpl ?? fetch.bind(globalThis);
  }

  /** Fetches what the server has and this copy lacks. Returns the server's state vector. */
  async pull(signal?: AbortSignal): Promise<Uint8Array> {
    const { store, projectId } = this.opts;
    const res = await this.fetch(`/api/projects/${projectId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: store.encodeStateVector() as BodyInit,
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) throw new Error(`sync failed (${res.status})`);
    const update = new Uint8Array(await res.arrayBuffer());
    if (this.disposed) return new Uint8Array();
    if (update.byteLength > 0) store.applyRemoteUpdate(update);
    const sv = res.headers.get("X-State-Vector");
    return sv ? b64ToBytes(sv) : new Uint8Array();
  }

  /** Starts sending local changes and applying the room's. Call after the first pull. */
  start(serverSV: Uint8Array) {
    const { store, projectId, connection } = this.opts;
    this.offs.push(
      store.onUpdate((u, remote) => {
        if (remote || this.disposed) return;
        this.queue.push(u);
        this.markUnsent(true);
        this.schedule(FLUSH_MS);
      }),
    );
    if (connection) {
      this.offs.push(
        connection.onUpdate(projectId, (u) => {
          if (!this.disposed) store.applyRemoteUpdate(u);
        }),
        connection.onSynced(() => void this.catchUp()),
      );
    }
    // Changes made here earlier that never reached the server (closed while offline).
    if (this.opts.canWrite?.() !== false) {
      if (serverSV.byteLength > 0) this.sendMissing(serverSV);
      else
        void this.pull().then(
          (sv) => this.sendMissing(sv),
          () => {},
        );
    }
  }

  /** Queues what this copy has and the server (state vector `sv`) lacks. */
  private sendMissing(sv: Uint8Array) {
    if (this.disposed || this.closing || sv.byteLength === 0) return;
    const missing = this.opts.store.encodeDiff(sv);
    if (this.hasUnsent() || Y.decodeUpdate(missing).structs.length > 0) {
      this.queue.push(missing);
      this.schedule(0);
    }
  }

  /** After a reconnect: fetch what we missed, then resend anything still waiting. */
  private async catchUp() {
    try {
      await this.pull();
      if (this.queue.length) this.schedule(0);
    } catch {
      /* the next reconnect or poll tries again */
    }
  }

  private schedule(ms: number) {
    if (this.flushTimer || this.disposed || this.closing) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, ms);
  }

  /** Sends everything queued as one update. Resolves when sent, refused or deferred. */
  async flush(opts: { keepalive?: boolean } = {}): Promise<void> {
    if (this.sending) await this.sending;
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0);
    const update = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch);
    this.sending = (async () => {
      let res: Response | null = null;
      try {
        res = await this.fetch(`/api/projects/${this.opts.projectId}/updates`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: update as BodyInit,
          credentials: "same-origin",
          keepalive: opts.keepalive && update.byteLength < 60_000,
        });
      } catch {
        res = null;
      }
      if (res && res.ok) {
        this.retryMs = 1000;
        if (this.queue.length === 0) this.markUnsent(false);
        this.opts.onProblem?.(null);
        return;
      }
      if (!res || res.status === 429 || res.status >= 500) {
        // Offline or busy: keep it (in order) and try again later.
        this.queue.unshift(update);
        this.opts.onProblem?.({ kind: "pending" });
        if (!this.disposed && !this.closing) {
          const wait = this.retryMs;
          this.retryMs = Math.min(30_000, this.retryMs * 2);
          this.schedule(wait);
        }
        return;
      }
      // Refused (403 not your turn / view only, 400, 409, 413): it can't be shared.
      let message = "Some changes couldn't be shared";
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        if (body.error?.message) message = body.error.message;
      } catch {
        /* keep the generic message */
      }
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
      return localStorage.getItem(UNSENT_KEY(this.opts.projectId)) === "1";
    } catch {
      return false;
    }
  }

  private markUnsent(on: boolean) {
    if (typeof window === "undefined") return;
    try {
      if (on) localStorage.setItem(UNSENT_KEY(this.opts.projectId), "1");
      else localStorage.removeItem(UNSENT_KEY(this.opts.projectId));
    } catch {
      /* private mode: the queue still works while the page is open */
    }
  }

  /** Stops listening; sends what's left (keepalive, so it survives a page close). */
  async dispose(): Promise<void> {
    this.closing = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    for (const off of this.offs.splice(0)) off();
    await this.flush({ keepalive: true }).catch(() => {});
    this.disposed = true;
  }
}
