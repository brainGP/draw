"use client";

import { apiFetch } from "@/lib/api/api-fetch";
import { RoomDTO, RoomResponse } from "./schemas";

export type LiveSlice = {
  projectId: string;
  epoch?: number;
  userId: string;
  strokeId: string;
  seq: number;
  pts: number[];
  style: { color: number; size: number; opacity: number; erase: boolean };
  done: boolean;
  /** The stroke was discarded: drop its preview (it will never be saved). */
  cancel?: true;
};

/** How many slice keys are remembered to drop the second copy (about 3 minutes of drawing). */
const SEEN_LIVE_MAX = 2_000;

export type ConnectionStatus =
  "idle" | "connecting" | "open" | "reconnecting" | "polling" | "closed" | "removed";

/** What React renders from (useSyncExternalStore): replaced, never mutated. */
export type RoomSnapshot = {
  room: RoomDTO;
  status: ConnectionStatus;
  online: ReadonlySet<string>;
};

type Fn<T> = (v: T) => void;

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * One live connection to a room (Server-Sent Events), shared by everything on the page that
 * belongs to the room: the room bar, and one CanvasSync per open canvas.
 *
 * - Room state: the latest RoomDTO (by `rev`, never going back), with the server clock offset.
 * - Canvas updates and live strokes, routed by canvas id.
 * - Presence: who has the room open.
 * - `onSynced` fires after every (re)connect: listeners fetch what they might have missed.
 * When the server has no change streams (`live: false`) or the stream keeps failing, it
 * falls back to polling (canvases every 3 s, the room every 5 s) and says so in `status`.
 */
export class RoomConnection {
  room: RoomDTO;
  status: ConnectionStatus = "idle";
  /** serverNow − Date.now(), so countdowns use the server's clock. */
  clockOffset = 0;
  readonly online = new Map<string, string>(); // presence key → userId
  private es: EventSource | null = null;
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private roomPollTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  /** Live strokes and presence are being delivered (the server's Redis is up). */
  private realtime = true;
  private readonly roomL = new Set<Fn<RoomDTO>>();
  private readonly statusL = new Set<Fn<ConnectionStatus>>();
  private readonly presenceL = new Set<Fn<Set<string>>>();
  private readonly syncedL = new Set<() => void>();
  private readonly removedL = new Set<() => void>();
  private readonly updateL = new Map<
    string,
    Set<(u: Uint8Array, by: string | null, epoch?: number) => void>
  >();
  private readonly epochL = new Map<string, Set<Fn<number>>>();
  private readonly liveL = new Map<string, Set<Fn<LiveSlice>>>();
  /** Slices already handed on (they may come over the socket and the stream both). */
  private readonly seenLive = new Set<string>();

  private snap: RoomSnapshot;
  private readonly snapL = new Set<() => void>();

  /** Doesn't connect until open() (safe to create during a server render). */
  constructor(initial: RoomDTO) {
    this.room = initial;
    this.clockOffset = Date.parse(initial.serverNow) - Date.now();
    this.snap = { room: initial, status: this.status, online: new Set() };
  }

  /** Connects (again after close(): React may mount, unmount and mount again). */
  open() {
    if (this.status === "removed") return;
    this.closed = false;
    if (this.es || this.retryTimer) return;
    this.setStatus("connecting");
    this.connect();
  }

  subscribe = (cb: () => void) => {
    this.snapL.add(cb);
    return () => void this.snapL.delete(cb);
  };
  getSnapshot = () => this.snap;
  private publish() {
    this.snap = { room: this.room, status: this.status, online: this.onlineUsers() };
    for (const cb of [...this.snapL]) cb();
  }

  get id() {
    return this.room.id;
  }

  /** Server time now (ms). */
  now() {
    return Date.now() + this.clockOffset;
  }

  onlineUsers(): Set<string> {
    return new Set(this.online.values());
  }

  /* -------------------------------------------------------------- listeners */

  onRoom(cb: Fn<RoomDTO>) {
    this.roomL.add(cb);
    return () => void this.roomL.delete(cb);
  }
  onStatus(cb: Fn<ConnectionStatus>) {
    this.statusL.add(cb);
    return () => void this.statusL.delete(cb);
  }
  onPresence(cb: Fn<Set<string>>) {
    this.presenceL.add(cb);
    return () => void this.presenceL.delete(cb);
  }
  /** After each (re)connect, and on every poll when polling. */
  onSynced(cb: () => void) {
    this.syncedL.add(cb);
    return () => void this.syncedL.delete(cb);
  }
  onRemoved(cb: () => void) {
    this.removedL.add(cb);
    return () => void this.removedL.delete(cb);
  }
  /** A change to this canvas from the room; `by` is who made it (null if unknown). */
  onUpdate(projectId: string, cb: (u: Uint8Array, by: string | null, epoch?: number) => void) {
    let s = this.updateL.get(projectId);
    if (!s) this.updateL.set(projectId, (s = new Set()));
    s.add(cb);
    return () => {
      s.delete(cb);
      if (s.size === 0 && this.updateL.get(projectId) === s) this.updateL.delete(projectId);
    };
  }
  onLive(projectId: string, cb: Fn<LiveSlice>, epoch = 0) {
    return this.addTo(this.liveL, projectId, (slice) => {
      if ((slice.epoch ?? 0) === epoch) cb(slice);
    });
  }
  onEpoch(projectId: string, cb: Fn<number>) {
    return this.addTo(this.epochL, projectId, cb);
  }
  private addTo<T>(map: Map<string, Set<Fn<T>>>, key: string, cb: Fn<T>) {
    let s = map.get(key);
    if (!s) map.set(key, (s = new Set()));
    s.add(cb);
    return () => {
      s.delete(cb);
      if (s.size === 0) map.delete(key);
    };
  }

  /**
   * A stroke in progress from someone else, from the room stream or the realtime socket:
   * handed to the canvas's listeners once, whichever path brings it first.
   */
  receiveLive(s: LiveSlice) {
    const key = `${s.projectId}|${s.epoch ?? 0}|${s.userId}|${s.strokeId}|${s.seq}`;
    if (this.seenLive.has(key)) return;
    this.seenLive.add(key);
    if (this.seenLive.size > SEEN_LIVE_MAX)
      this.seenLive.delete(this.seenLive.values().next().value!);
    const set = this.liveL.get(s.projectId);
    if (set) for (const cb of [...set]) cb(s);
  }

  /* ------------------------------------------------------------------ state */

  /** Applies a room from the stream or an API reply (older revisions are ignored). */
  setRoom(room: RoomDTO) {
    this.clockOffset = Date.parse(room.serverNow) - Date.now();
    if (room.rev < this.room.rev && room.id === this.room.id) return;
    this.room = room;
    for (const cb of [...this.roomL]) cb(room);
    this.publish();
  }

  private setStatus(s: ConnectionStatus) {
    if (this.status === s) return;
    this.status = s;
    for (const cb of [...this.statusL]) cb(s);
    this.publish();
  }

  private presenceChanged() {
    const users = this.onlineUsers();
    for (const cb of [...this.presenceL]) cb(users);
    this.publish();
  }

  private synced() {
    for (const cb of [...this.syncedL]) cb();
  }

  /* ------------------------------------------------------------- transport */

  private connect() {
    if (this.closed) return;
    const es = new EventSource(`/api/rooms/${this.room.id}/stream`);
    this.es = es;
    const on = (type: string, fn: (data: unknown) => void) =>
      es.addEventListener(type, (e) => {
        if (this.closed || this.es !== es) return; // a queued event from an older connection
        try {
          fn(JSON.parse((e as MessageEvent<string>).data));
        } catch (err) {
          console.error("room event", type, err);
        }
      });

    on("hello", (d) => {
      const hello = d as { room: unknown; online: string[]; live: boolean; realtime?: boolean };
      this.failures = 0;
      this.setRoom(RoomDTO.parse(hello.room));
      this.online.clear();
      for (const key of hello.online) this.online.set(key, key.split(":")[1] ?? "");
      this.presenceChanged();
      this.realtime = hello.realtime !== false;
      if (hello.live) {
        this.stopPolling();
        // Live strokes and presence paused (the server's Redis is away): say so.
        this.setStatus(this.realtime ? "open" : "reconnecting");
      } else {
        this.startPolling();
      }
      this.synced();
    });
    on("room", (d) => this.setRoom(RoomDTO.parse(d)));
    const receiveUpdate = (d: unknown) => {
      const u = d as { projectId: string; by?: string | null; data: string; epoch?: number };
      const set = this.updateL.get(u.projectId);
      if (!set) return;
      const bytes = b64ToBytes(u.data);
      for (const cb of [...set]) cb(bytes, u.by ?? null, u.epoch ?? 0);
    };
    on("update", receiveUpdate);
    on("epoch-update", receiveUpdate);
    on("canvas-epoch", (d) => {
      const e = d as { projectId: string; epoch: number };
      for (const cb of this.epochL.get(e.projectId) ?? []) cb(e.epoch);
    });
    on("live", (d) => this.receiveLive(d as LiveSlice));
    on("epoch-live", (d) => this.receiveLive(d as LiveSlice));
    on("presence", (d) => {
      const p = d as { userId: string; key: string; online: boolean };
      if (p.online) this.online.set(p.key, p.userId);
      else this.online.delete(p.key);
      this.presenceChanged();
    });
    on("resync", () => this.synced());
    on("realtime", (d) => {
      this.realtime = (d as { ok: boolean }).ok;
      if (this.status === "open" || this.status === "reconnecting")
        this.setStatus(this.realtime ? "open" : "reconnecting");
    });
    on("removed", () => {
      this.close();
      this.setStatus("removed");
      for (const cb of [...this.removedL]) cb();
    });

    es.onerror = () => {
      if (this.closed || this.es !== es) return;
      // EventSource retries by itself while the connection is merely dropped (CONNECTING);
      // an HTTP error closes it for good and we decide.
      if (es.readyState === EventSource.CLOSED) {
        this.es = null;
        this.failures++;
        this.setStatus("reconnecting");
        if (this.failures >= 3) this.startPolling();
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.failures, 5));
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.connect();
        }, delay);
      } else if (this.status === "open") {
        this.setStatus("reconnecting");
      }
    };
  }

  private startPolling() {
    this.setStatus("polling");
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => this.synced(), 3_000);
    this.roomPollTimer = setInterval(() => void this.refresh().catch(() => {}), 5_000);
  }

  private stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.roomPollTimer) clearInterval(this.roomPollTimer);
    this.pollTimer = null;
    this.roomPollTimer = null;
  }

  /** Fetches the room (also brings the relay clock up to date on the server). */
  async refresh() {
    const { room } = await apiFetch(`/api/rooms/${this.room.id}`, { schema: RoomResponse });
    this.setRoom(room);
    return room;
  }

  /** A host control or leave; the reply is applied at once (the stream echoes it too). */
  async act(body: { action: string; [k: string]: unknown }) {
    const { room } = await apiFetch(`/api/rooms/${this.room.id}`, {
      method: "PATCH",
      body,
      schema: RoomResponse,
    });
    this.setRoom(room);
    return room;
  }

  close() {
    this.closed = true;
    this.es?.close();
    this.es = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.stopPolling();
    if (this.status !== "removed") this.setStatus("closed");
  }
}
