import { Types } from "mongoose";
import { withRoute } from "@/lib/api/route";
import { canSeeCanvas } from "@/lib/games/game";
import { gameCtxOf, gameStateOf } from "@/lib/games/stored";
import { getRoomForParticipant, toRoomDTO, type LeanRoom } from "@/lib/rooms/service";
import { roomHub, type HubEvent } from "@/lib/sync/hub";
import { RoomPresence } from "@/models/RoomPresence";

type Params = { id: string };

/** Vercel ends a function at maxDuration; the stream ends itself a little before that. */
export const maxDuration = 300;
const STREAM_MS = 270_000;
const HEARTBEAT_MS = 15_000;
const PRESENCE_MS = 30_000;

/**
 * The room's live events as Server-Sent Events:
 *   hello    { room, online, live }   first, after the subscription is open
 *   room     RoomDTO                  settings, people, round clock
 *   update   { projectId, by, data }  a canvas change (base64 Yjs update)
 *   live     { projectId, userId, strokeId, seq, pts, style, done }  a stroke being drawn
 *   presence { userId, key, online }
 *   resync   {}                       events may have been missed: fetch the canvases again
 * The browser's EventSource reconnects after the stream ends (every ~4.5 minutes) or drops;
 * each connection starts with a fresh hello, and clients re-sync their canvases on it.
 */
export const GET = withRoute<Params>({}, async ({ req, params, user }) => {
  const room = await getRoomForParticipant(user!.id, params.id);
  const roomId = room._id.toString();
  const me = user!.id;
  const presenceId = `${roomId}:${me}:${crypto.randomUUID()}`;
  const enc = new TextEncoder();

  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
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
      const onEvent = (e: HubEvent) => {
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
            send("update", { projectId: e.projectId, by: e.by, data: e.data });
            return;
          case "live": {
            if (e.userId === me) return; // you see your own stroke already
            if (hidden(e.projectId)) return;
            send("live", {
              projectId: e.projectId,
              userId: e.userId,
              strokeId: e.strokeId,
              seq: e.seq,
              pts: e.pts,
              style: e.style,
              done: e.done,
            });
            return;
          }
          case "presence":
            send("presence", { userId: e.userId, key: e.key, online: e.online });
            return;
          case "resync":
            send("resync", {});
            return;
        }
      };

      const sub = roomHub.subscribe(roomId, onEvent);
      const timers: ReturnType<typeof setInterval | typeof setTimeout>[] = [];
      const stop = () => {
        if (closed) return;
        closed = true;
        sub.close();
        for (const t of timers) clearInterval(t);
        req.signal.removeEventListener("abort", stop);
        RoomPresence.deleteOne({ _id: presenceId }).catch(() => {});
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      cleanup = stop;
      req.signal.addEventListener("abort", stop);

      write(`retry: 1500\n\n`);
      const live = await sub.ready;
      if (closed) return;
      await RoomPresence.create({
        _id: presenceId,
        roomId: room._id,
        userId: new Types.ObjectId(me),
      }).catch(() => {});
      const online = await RoomPresence.find({ roomId: room._id })
        .select({ _id: 1 })
        .lean<{ _id: string }[]>()
        .catch(() => [] as { _id: string }[]);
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
        online: online.map((o) => o._id),
        live: live && roomHub.available,
      });

      timers.push(setInterval(() => write(`: ping\n\n`), HEARTBEAT_MS));
      timers.push(
        setInterval(() => {
          RoomPresence.updateOne({ _id: presenceId }, { $set: { seenAt: new Date() } }).catch(
            () => {},
          );
        }, PRESENCE_MS),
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
