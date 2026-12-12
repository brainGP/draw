import "server-only";
import type { mongo } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import type { LeanRoom } from "@/lib/rooms/service";

/**
 * Live room events for this server instance.
 *
 * One MongoDB change stream (on this app's database only) is shared by every open room
 * connection on the instance and fanned out by room id, so a hundred open rooms use one
 * cursor, not a hundred. Writes from any instance reach every instance through MongoDB.
 */
export type HubEvent =
  | { type: "update"; roomId: string; projectId: string; by: string | null; data: string }
  | {
      type: "live";
      roomId: string;
      projectId: string;
      userId: string;
      strokeId: string;
      seq: number;
      pts: number[];
      style: { color: number; size: number; opacity: number; erase: boolean };
      done: boolean;
    }
  | { type: "room"; roomId: string; room: LeanRoom }
  | { type: "presence"; roomId: string; userId: string; key: string; online: boolean }
  /** The change stream restarted: events may have been missed; clients re-sync. */
  | { type: "resync"; roomId: string };

type Listener = (e: HubEvent) => void;
type ChangeStream = mongo.ChangeStream;

const PIPELINE = [
  {
    $match: {
      $or: [
        {
          "ns.coll": "canvasupdates",
          operationType: "insert",
          // Compacted rows repeat what everyone has: never broadcast.
          "fullDocument.compacted": { $ne: true },
        },
        { "ns.coll": "roomlive", operationType: "insert" },
        { "ns.coll": "rooms", operationType: { $in: ["insert", "update", "replace"] } },
        { "ns.coll": "roompresence", operationType: { $in: ["insert", "delete"] } },
      ],
    },
  },
];

const IDLE_CLOSE_MS = 30_000;

class RoomHub {
  private readonly listeners = new Map<string, Set<Listener>>();
  private stream: ChangeStream | null = null;
  private opening: Promise<boolean> | null = null;
  private resumeToken: unknown = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  /** False when change streams are unavailable (a standalone MongoDB); clients then poll. */
  available = true;

  /**
   * Listens to one room. `ready` resolves once the change stream is open (true) or known to
   * be unavailable (false), so a caller that reads state afterwards can't miss an event
   * that happened in between.
   */
  subscribe(roomId: string, listener: Listener): { ready: Promise<boolean>; close: () => void } {
    let set = this.listeners.get(roomId);
    if (!set) this.listeners.set(roomId, (set = new Set()));
    set.add(listener);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const ready = this.ensure();
    return {
      ready,
      close: () => {
        set.delete(listener);
        if (set.size === 0) this.listeners.delete(roomId);
        if (this.listeners.size === 0 && !this.idleTimer) {
          this.idleTimer = setTimeout(() => this.shutdown(), IDLE_CLOSE_MS);
        }
      },
    };
  }

  private ensure(): Promise<boolean> {
    if (this.stream) return Promise.resolve(true);
    if (this.opening) return this.opening;
    this.opening = this.open().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private async open(): Promise<boolean> {
    const m = await connectDB();
    const db = m.connection.db;
    if (!db) return false;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const settle = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      let cs: ChangeStream;
      try {
        cs = db.watch(PIPELINE, {
          fullDocument: "updateLookup",
          ...(this.resumeToken ? { resumeAfter: this.resumeToken } : {}),
        });
      } catch (err) {
        this.fail(err);
        settle(false);
        return;
      }
      // The driver opens the cursor on the first listener; "init" follows the first reply.
      const timer = setTimeout(() => settle(true), 5_000);
      cs.once("init", () => {
        this.failures = 0;
        this.available = true;
        settle(true);
      });
      cs.on("change", (c) => {
        this.resumeToken = (c as { _id: unknown })._id;
        this.failures = 0;
        this.route(c as unknown as Change);
      });
      cs.on("error", (err) => {
        if (this.stream === cs) this.stream = null;
        cs.close().catch(() => {});
        this.fail(err);
        settle(false);
      });
      cs.on("close", () => {
        if (this.stream === cs) this.stream = null;
      });
      this.stream = cs;
    });
  }

  private fail(err: unknown) {
    this.failures++;
    const code = (err as { code?: number }).code;
    // 40573: change streams need a replica set. 260 / 286: the resume point is gone.
    if (code === 40573 || (err as Error)?.message?.includes("replica set")) {
      this.available = false;
    }
    if (code === 260 || code === 286 || this.failures > 2) this.resumeToken = null;
    console.error("[hub] change stream stopped", (err as Error)?.name ?? err, code ?? "");
    for (const roomId of this.listeners.keys()) this.emit(roomId, { type: "resync", roomId });
    if (this.listeners.size > 0 && this.available) {
      const delay = Math.min(30_000, 500 * 2 ** Math.min(this.failures, 6));
      setTimeout(() => {
        if (this.listeners.size > 0) void this.ensure();
      }, delay);
    }
  }

  private shutdown() {
    this.idleTimer = null;
    if (this.listeners.size > 0) return;
    const cs = this.stream;
    this.stream = null;
    this.resumeToken = null;
    cs?.close().catch(() => {});
  }

  private emit(roomId: string, e: HubEvent) {
    const set = this.listeners.get(roomId);
    if (!set) return;
    for (const l of [...set]) {
      try {
        l(e);
      } catch {
        /* one bad connection must not stop the others */
      }
    }
  }

  private route(c: Change) {
    const coll = c.ns?.coll;
    const doc = c.fullDocument as Record<string, unknown> | null | undefined;
    if (coll === "canvasupdates" && doc) {
      const roomId = String(doc.roomId);
      if (!this.listeners.has(roomId)) return;
      const bin = doc.update as { buffer: Uint8Array; position?: number } | Uint8Array;
      const bytes =
        bin instanceof Uint8Array
          ? bin
          : bin.buffer.subarray(0, typeof bin.position === "number" ? bin.position : undefined);
      this.emit(roomId, {
        type: "update",
        roomId,
        projectId: String(doc.projectId),
        by: doc.by ? String(doc.by) : null,
        data: Buffer.from(bytes).toString("base64"),
      });
    } else if (coll === "roomlive" && doc) {
      const roomId = String(doc.roomId);
      if (!this.listeners.has(roomId)) return;
      const style = doc.style as { color: number; size: number; opacity: number; erase?: boolean };
      this.emit(roomId, {
        type: "live",
        roomId,
        projectId: String(doc.projectId),
        userId: String(doc.userId),
        strokeId: String(doc.strokeId),
        seq: Number(doc.seq),
        pts: (doc.pts as number[]) ?? [],
        style: {
          color: style.color,
          size: style.size,
          opacity: style.opacity,
          erase: !!style.erase,
        },
        done: !!doc.done,
      });
    } else if (coll === "rooms" && doc) {
      const roomId = String(doc._id);
      if (this.listeners.has(roomId))
        this.emit(roomId, { type: "room", roomId, room: doc as unknown as LeanRoom });
    } else if (coll === "roompresence") {
      const key = String((c.documentKey as { _id?: unknown } | undefined)?._id ?? "");
      const [roomId, userId] = key.split(":");
      if (!roomId || !userId || !this.listeners.has(roomId)) return;
      this.emit(roomId, {
        type: "presence",
        roomId,
        userId,
        key,
        online: c.operationType === "insert",
      });
    }
  }
}

type Change = {
  operationType: string;
  ns?: { coll?: string };
  fullDocument?: unknown;
  documentKey?: unknown;
};

const g = globalThis as typeof globalThis & { __dtRoomHub?: RoomHub };
/** The instance's hub (kept across hot reloads in development). */
export const roomHub: RoomHub = (g.__dtRoomHub ??= new RoomHub());
