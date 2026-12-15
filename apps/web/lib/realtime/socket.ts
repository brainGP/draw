"use client";

/**
 * The browser's socket to the realtime service (apps/realtime on Fly.io), one per room, for
 * sending strokes in progress. Everything else (and receiving strokes) stays on the room
 * stream. When the service is off, unreachable or refuses, `trySend` says no and the sender
 * uses POST /live, so drawing never depends on it.
 *
 * - Ticket: POST /api/rooms/:id/realtime (404: the service is off; don't ask again).
 * - Draw grants: POST /api/rooms/:id/live-grant per canvas, renewed before they expire;
 *   the service accepts slices only for a canvas with a valid grant.
 * - Cost: the service's machines stop when no socket is open (apps/realtime IDLE_STOP_MS),
 *   so an idle page lets go: no drawing for IDLE_CLOSE_MS closes the socket and stops
 *   retries; the next stroke or `warm` opens it again (its first slices go by POST /live
 *   meanwhile, so nobody misses them).
 * - After a pause the grant has run out while the socket is fine: the next slices wait for
 *   the new one (at most HOLD_MS, HOLD_MAX slices, per canvas, in order) instead of going
 *   by POST /live, then go over the socket right after it. Refused, too slow, or the socket
 *   closes: they go by POST /live after all (the sender's `fallback`). Only closing the tab
 *   in that moment loses them (previews; the finished stroke is saved through the canvas).
 */

const PROTOCOL = "dt.v1";
/** "I take strokes in progress over this socket": the service sends others' to it. */
const RECEIVE_PROTOCOL = "rx.1";
/** A grant counts as expired this long before its end (clock skew, the trip there). */
const GRANT_MARGIN_MS = 500;
/** Ask for the next grant when the current one has less than this left. */
const GRANT_RENEW_MS = 1_000;
/** After a refused grant (not your turn, not your canvas), wait before asking again. */
const REFUSED_WAIT_MS = 2_000;
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** No stroke and no `warm` for this long: close the socket and stop retrying. */
export const IDLE_CLOSE_MS = 5 * 60_000;
/** Slices held for a grant on its way: this long at most, then POST /live. */
export const HOLD_MS = 1_000;
/** ...and at most this many per canvas (about a second of drawing at one per 90 ms). */
export const HOLD_MAX = 16;

export type RealtimeSender = {
  /**
   * Sends the slice over the socket if it can (open, valid grant); false: send it yourself.
   * With `fallback`, a slice may also be held for a grant on its way (true): if the socket
   * can't take it after all, `fallback` is called (once, in the order the slices came).
   */
  trySend(projectId: string, slice: object, fallback?: () => void): boolean;
};

type Held = {
  items: { slice: object; fallback: () => void }[];
  timer: ReturnType<typeof setTimeout>;
};

type Grant = { g: string; until: number };

/** A stroke in progress from someone else, as the service sends it (the room stream's shape). */
export type SocketLiveSlice = {
  projectId: string;
  userId: string;
  strokeId: string;
  seq: number;
  pts: number[];
  style: { color: number; size: number; opacity: number; erase: boolean };
  done: boolean;
  cancel?: true;
};

const isLiveSlice = (d: unknown): d is SocketLiveSlice => {
  const x = d as Partial<SocketLiveSlice> | null;
  return (
    !!x &&
    typeof x.projectId === "string" &&
    typeof x.userId === "string" &&
    typeof x.strokeId === "string" &&
    typeof x.seq === "number" &&
    Array.isArray(x.pts) &&
    !!x.style &&
    typeof x.style.color === "number" &&
    typeof x.done === "boolean"
  );
};

/** The service isn't configured (a 404 for an unknown room is something else). */
async function isOff(res: Response) {
  if (res.status !== 404) return false;
  const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
  return body?.error?.code === "REALTIME_OFF";
}

export class RealtimeSocket implements RealtimeSender {
  private ws: WebSocket | null = null;
  private ready = false;
  private off = false;
  private disposed = false;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastUse = 0;
  private readonly grants = new Map<string, Grant>();
  private readonly asking = new Set<string>();
  private readonly refusedUntil = new Map<string, number>();
  private readonly liveL = new Set<(s: SocketLiveSlice) => void>();
  /** A ticket is being fetched for a new socket. */
  private connecting = false;
  /** Per canvas: slices waiting for a grant on its way. */
  private readonly held = new Map<string, Held>();
  /** For tests and diagnostics. */
  readonly stats = {
    sent: 0,
    fallback: 0,
    refused: 0,
    connects: 0,
    idleCloses: 0,
    received: 0,
    /** Slices held for a grant (each then sent, or posted and counted in `fallback`). */
    held: 0,
  };

  constructor(
    private readonly roomId: string,
    private readonly opts: {
      fetchImpl?: typeof fetch;
      WebSocketImpl?: typeof WebSocket;
      now?: () => number;
    } = {},
  ) {}

  private now() {
    return this.opts.now ? this.opts.now() : Date.now();
  }
  private fetch(path: string, body?: object) {
    const f = this.opts.fetchImpl ?? fetch.bind(globalThis);
    return f(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      credentials: "same-origin",
    });
  }

  get isReady() {
    return this.ready;
  }
  get isOff() {
    return this.off;
  }

  start() {
    if (this.disposed || this.off) return;
    this.lastUse = this.now();
    this.watchIdle();
    if (this.ws || this.timer || this.connecting) return;
    void this.connect();
  }

  private idle() {
    return this.now() - this.lastUse >= IDLE_CLOSE_MS;
  }

  /** Closes the socket once nobody has drawn for IDLE_CLOSE_MS (checked at that pace). */
  private watchIdle() {
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(
      () => {
        this.idleTimer = null;
        if (this.disposed || this.off) return;
        if (!this.idle()) return this.watchIdle();
        this.stats.idleCloses++;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.attempt = 0;
        const ws = this.ws;
        this.ws = null; // its onclose then does nothing: no reconnect
        this.ready = false;
        this.releaseAll();
        ws?.close();
      },
      Math.max(1_000, IDLE_CLOSE_MS - (this.now() - this.lastUse)),
    );
  }

  private async connect() {
    // One at a time: start() is called from several places (the room, each canvas, every
    // stroke), and a second socket would get every slice twice.
    this.connecting = true;
    try {
      await this.open();
    } finally {
      this.connecting = false;
    }
  }

  private async open() {
    let url: string;
    let ticket: string;
    try {
      const res = await this.fetch(`/api/rooms/${this.roomId}/realtime`);
      if (await isOff(res)) {
        this.off = true; // not configured: POST /live from now on
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      ({ url, ticket } = (await res.json()) as { url: string; ticket: string });
    } catch {
      return this.retry();
    }
    if (this.disposed) return;
    let ws: WebSocket;
    try {
      const WS = this.opts.WebSocketImpl ?? WebSocket;
      ws = new WS(url, [PROTOCOL, `t.${ticket}`, RECEIVE_PROTOCOL]);
    } catch {
      return this.retry(); // blocked (CSP) or a bad URL
    }
    this.ws = ws;
    this.stats.connects++;
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.ready = false;
      this.releaseAll();
      this.retry();
    };
    ws.onerror = () => {};
  }

  private retry(inMs?: number) {
    // Idle: don't keep waking the service (and asking for tickets) for nobody.
    if (this.disposed || this.off || this.timer || this.idle()) return;
    const wait = inMs ?? BACKOFF_MS[Math.min(this.attempt++, BACKOFF_MS.length - 1)];
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, wait);
  }

  private onMessage(data: unknown) {
    let m: { t?: string; reason?: string; projectId?: string; inMs?: number; d?: unknown };
    try {
      m = JSON.parse(String(data));
    } catch {
      return;
    }
    if (m.t === "live") {
      if (!isLiveSlice(m.d)) return;
      this.stats.received++;
      for (const cb of [...this.liveL]) cb(m.d);
    } else if (m.t === "hello") {
      this.ready = true;
      this.attempt = 0;
      // A new socket holds no grants yet: send the ones still valid.
      for (const [, g] of this.grants)
        if (g.until > this.now()) this.ws?.send(JSON.stringify({ t: "grant", g: g.g }));
    } else if (m.t === "refused") {
      this.stats.refused++;
      if (m.reason === "grant" && m.projectId) this.grants.delete(m.projectId);
    } else if (m.t === "reconnect") {
      // The service is restarting: go to another instance in a moment.
      const ws = this.ws;
      this.ws = null;
      this.ready = false;
      this.releaseAll();
      ws?.close();
      this.retry(m.inMs ?? 1_000);
    }
  }

  private async askGrant(projectId: string) {
    if (this.off || this.asking.has(projectId)) return;
    if ((this.refusedUntil.get(projectId) ?? 0) > this.now()) return;
    this.asking.add(projectId);
    try {
      const res = await this.fetch(`/api/rooms/${this.roomId}/live-grant`, { projectId });
      if (await isOff(res)) {
        this.off = true;
        return;
      }
      if (!res.ok) {
        this.refusedUntil.set(projectId, this.now() + REFUSED_WAIT_MS);
        return;
      }
      const { grant, ttlMs } = (await res.json()) as { grant: string; ttlMs: number };
      this.grants.set(projectId, { g: grant, until: this.now() + ttlMs - GRANT_MARGIN_MS });
      if (this.ready && this.ws) {
        // The grant first: the service reads the socket in order, so the held slices after
        // it find it in place.
        this.ws.send(JSON.stringify({ t: "grant", g: grant }));
        this.flushHeld(projectId);
      }
    } catch {
      this.refusedUntil.set(projectId, this.now() + REFUSED_WAIT_MS);
    } finally {
      this.asking.delete(projectId);
      // No grant came (refused, failed, off, socket gone): the held slices go by POST.
      this.release(projectId);
    }
  }

  /** Others' strokes in progress that arrive over this socket. */
  onLive(cb: (s: SocketLiveSlice) => void): () => void {
    this.liveL.add(cb);
    return () => this.liveL.delete(cb);
  }

  /** Gets a grant for `projectId` ready before the first stroke (no-op when off). */
  warm(projectId: string) {
    this.start();
    const g = this.grants.get(projectId);
    if (!g || g.until - this.now() < GRANT_RENEW_MS) void this.askGrant(projectId);
  }

  trySend(projectId: string, slice: object, fallback?: () => void): boolean {
    if (this.off || this.disposed) return false;
    this.start();
    const g = this.grants.get(projectId);
    const now = this.now();
    // Renew early, so the next slices find a fresh grant.
    if (!g || g.until - now < GRANT_RENEW_MS) void this.askGrant(projectId);
    const h = this.held.get(projectId);
    // Behind slices already waiting: wait too (order), while there is room.
    if (h) {
      if (h.items.length < HOLD_MAX) return this.hold(h, slice, fallback);
      this.release(projectId);
      this.stats.fallback++;
      return false;
    }
    if (this.ready && this.ws && g && g.until > now) {
      this.ws.send(JSON.stringify({ t: "live", d: slice }));
      this.stats.sent++;
      return true;
    }
    // The socket is fine and a grant is on its way: wait for it rather than POST.
    if (fallback && this.ready && this.ws && this.asking.has(projectId)) {
      const fresh: Held = {
        items: [],
        timer: setTimeout(() => this.release(projectId), HOLD_MS),
      };
      this.held.set(projectId, fresh);
      return this.hold(fresh, slice, fallback);
    }
    this.stats.fallback++;
    return false;
  }

  private hold(h: Held, slice: object, fallback?: () => void) {
    if (!fallback) {
      // Can't be posted later: it may not wait, nor overtake those waiting.
      this.stats.fallback++;
      return false;
    }
    h.items.push({ slice, fallback });
    this.stats.held++;
    return true;
  }

  /** The grant came: the held slices go over the socket, in order. */
  private flushHeld(projectId: string) {
    const h = this.held.get(projectId);
    if (!h) return;
    this.held.delete(projectId);
    clearTimeout(h.timer);
    for (const { slice } of h.items) {
      this.ws!.send(JSON.stringify({ t: "live", d: slice }));
      this.stats.sent++;
    }
  }

  /** The socket can't take the held slices: each goes by its sender's POST, in order. */
  private release(projectId: string) {
    const h = this.held.get(projectId);
    if (!h) return;
    this.held.delete(projectId);
    clearTimeout(h.timer);
    for (const { fallback } of h.items) {
      this.stats.fallback++;
      fallback();
    }
  }

  private releaseAll() {
    for (const projectId of [...this.held.keys()]) this.release(projectId);
  }

  dispose() {
    this.disposed = true;
    this.releaseAll();
    if (this.timer) clearTimeout(this.timer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.timer = null;
    this.idleTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    ws?.close();
  }
}

const shared = new Map<string, { socket: RealtimeSocket; refs: number }>();

/** The room's socket, shared by every canvas on the page; `release` when done with it. */
export function acquireRealtime(roomId: string): { socket: RealtimeSocket; release: () => void } {
  let e = shared.get(roomId);
  if (!e) shared.set(roomId, (e = { socket: new RealtimeSocket(roomId), refs: 0 }));
  e.refs++;
  e.socket.start();
  let released = false;
  return {
    socket: e.socket,
    release: () => {
      if (released) return;
      released = true;
      const cur = shared.get(roomId);
      if (!cur || --cur.refs > 0) return;
      shared.delete(roomId);
      cur.socket.dispose();
    },
  };
}
