import { withRoute } from "@/lib/api/route";
import { roomStreamLimiter } from "@/lib/api/rate-limit";
import { canSeeCanvas } from "@/lib/games/game";
import { gameCtxOf, gameStateOf } from "@/lib/games/stored";
import { getRoomForParticipant, toRoomDTO, type LeanRoom } from "@/lib/rooms/service";
import { roomBus, type BusEvent } from "@/lib/realtime/bus";
import {
  joinPresence,
  onlineKeys,
  PRESENCE_BEAT_MS,
  type PresenceHandle,
} from "@/lib/realtime/presence";
import { roomHub, type HubEvent } from "@/lib/sync/hub";

type Params = { id: string };

/** Vercel ends a function at maxDuration; the stream ends itself a little before that. */
export const maxDuration = 300;
const STREAM_MS = 270_000;
const HEARTBEAT_MS = 15_000;

/**
 * Canvas changes and live strokes look the same to everyone who may see them: each is turned
 * into its SSE frame once, not once per listener (a 16-person room has 15 listeners for every
 * slice of every stroke).
 */
type Shared = Extract<HubEvent, { type: "update" }> | Extract<BusEvent, { type: "live" }>;
const frames = new WeakMap<Shared, Uint8Array>();
const encoder = new TextEncoder();
function sharedFrame(e: Shared): Uint8Array {
  let f = frames.get(e);
  if (f === undefined) {
    const data =
      e.type === "update"
        ? { projectId: e.projectId, by: e.by, data: e.data }
        : {
            projectId: e.projectId,
            userId: e.userId,
            strokeId: e.strokeId,
            seq: e.seq,
            pts: e.pts,
            style: e.style,
            done: e.done,
            ...(e.cancel ? { cancel: true } : {}),
          };
    f = encoder.encode(`event: ${e.type}\ndata: ${JSON.stringify(data)}\n\n`);
    frames.set(e, f);
  }
  return f;
}

/**
 * The room's live events as Server-Sent Events:
 *   hello    { room, online, live }   first, after the subscription is open
 *   room     RoomDTO                  settings, people, round clock
 *   update   { projectId, by, data }  a canvas change (base64 Yjs update)
 *   live     { projectId, userId, strokeId, seq, pts, style, done }  a stroke being drawn
 *   presence { userId, key, online }
 *   realtime { ok }                   live strokes and presence paused (Redis away) or back
 *   resync   {}                       events may have been missed: fetch the canvases again
 * Durable changes (room, update) come from MongoDB's change stream; ephemeral ones (live,
 * presence) from Redis Pub/Sub. hello says whether each is working (`live`, `realtime`).
 * The browser's EventSource reconnects after the stream ends (every ~4.5 minutes) or drops;
 * each connection starts with a fresh hello, and clients re-sync their canvases on it.
 */
export const GET = withRoute<Params>({}, async ({ req, params, user }) => {
  roomStreamLimiter.check(user!.id);
  const room = await getRoomForParticipant(user!.id, params.id);
  const roomId = room._id.toString();
  const me = user!.id;
  const enc = new TextEncoder();

  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const write = (chunk: string | Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(typeof chunk === "string" ? enc.encode(chunk) : chunk);
        } catch {
          stop();
        }
      };
      const send = (event: string, data: unknown) =>
        write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

      // Party games hide some canvases from some people (battle drawings until the vote,
      // telephone drawings from all but the next player): their changes aren't sent to them.
      let latest: LeanRoom = room;
      const hidden = (projectId: string) => {
        const ctx = gameCtxOf(latest);
        const state = ctx ? gameStateOf(latest) : null;
        return !!ctx && !!state && !canSeeCanvas(state, ctx, me, projectId);
      };
      const onEvent = (e: HubEvent | BusEvent) => {
        switch (e.type) {
          case "room":
            // A room you were removed from stops streaming.
            if (!e.room.participants?.some((p) => String(p.userId) === me)) {
              send("removed", {});
              stop();
              return;
            }
            latest = e.room;
            send("room", toRoomDTO(e.room, undefined, me));
            return;
          case "update":
            if (hidden(e.projectId)) return;
            // Legacy clients must never apply a new CRDT identity through their old listener.
            if (e.epoch > 0) {
              send("epoch-update", e);
              return;
            }
            write(sharedFrame(e));
            return;
          case "canvas-epoch":
            if (!hidden(e.projectId))
              send("canvas-epoch", { projectId: e.projectId, epoch: e.epoch });
            return;
          case "live": {
            if (e.userId === me) return; // you see your own stroke already
            if (hidden(e.projectId)) return;
            if ((e.epoch ?? 0) > 0) {
              send("epoch-live", e);
              return;
            }
            write(sharedFrame(e));
            return;
          }
          case "presence":
            send("presence", { userId: e.userId, key: e.key, online: e.online });
            return;
          case "realtime":
            send("realtime", { ok: e.ok });
            if (e.ok && presence === null) void join();
            return;
          case "resync":
            send("resync", {});
            return;
        }
      };

      const bus = roomBus();
      const sub = roomHub.subscribe(roomId, onEvent);
      const busSub = bus.subscribe(roomId, onEvent);
      let presence: PresenceHandle | null = null;
      let joining = false;
      /** Announces this connection (again, after Redis comes back). */
      const join = async () => {
        if (joining || closed) return;
        joining = true;
        try {
          const p = await joinPresence(roomId, me, bus);
          if (closed) void p.leave().catch(() => {});
          else presence = p;
        } catch {
          /* Redis away: the room shows this connection once it's back */
        } finally {
          joining = false;
        }
      };
      const timers: ReturnType<typeof setInterval | typeof setTimeout>[] = [];
      const stop = () => {
        if (closed) return;
        closed = true;
        sub.close();
        busSub.close();
        for (const t of timers) clearInterval(t);
        req.signal.removeEventListener("abort", stop);
        void presence?.leave().catch(() => {});
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      cleanup = stop;
      req.signal.addEventListener("abort", stop);
      if (req.signal.aborted) {
        stop();
        return;
      }

      // Reconnect after 1.5–3 s: spread out, so a restart isn't met by everyone at once.
      write(`retry: ${1500 + Math.floor(Math.random() * 1500)}\n\n`);
      const [live, realtime] = await Promise.all([sub.ready, busSub.ready]);
      if (closed) return;
      if (realtime) await join();
      const online = realtime ? await onlineKeys(roomId, bus).catch(() => [] as string[]) : [];
      // Read after subscribing: anything that changes from here on arrives as an event.
      const fresh = await getRoomForParticipant(me, roomId).catch(() => null);
      if (closed) return;
      if (!fresh) {
        send("removed", {});
        stop();
        return;
      }
      latest = fresh;
      send("hello", {
        room: toRoomDTO(fresh, undefined, me),
        online,
        live: live && roomHub.available,
        realtime: realtime && bus.healthy,
      });

      timers.push(setInterval(() => write(`: ping\n\n`), HEARTBEAT_MS));
      // Renew presence (Redis, not MongoDB); a beat also clears connections of dead instances.
      timers.push(
        setInterval(() => {
          if (presence) void presence.beat().catch(() => {});
          else if (bus.healthy) void join();
        }, PRESENCE_BEAT_MS),
      );
      timers.push(setTimeout(stop, STREAM_MS));
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
});
