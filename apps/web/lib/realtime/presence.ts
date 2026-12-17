import "server-only";
import { randomUUID } from "node:crypto";
import { roomBus, type RoomBus } from "./bus";

/**
 * Who has a room open, in Redis instead of MongoDB.
 *
 * One sorted set per room, `<prefix>room:<roomId>:presence`. A member is one open
 * connection, "<roomId>:<userId>:<connId>" (the key the clients already use), scored with
 * the time it expires. Connections renew every PRESENCE_BEAT_MS. A connection whose
 * instance died stops renewing; the next renewal in that room from any instance removes it
 * (atomically, so only one instance announces it) and tells the room it went offline.
 */
export const PRESENCE_TTL_MS = 90_000;
export const PRESENCE_BEAT_MS = 30_000;

function presenceKey(bus: RoomBus, roomId: string) {
  bus.channel(roomId); // validates the room id
  return `${bus.prefix}room:${roomId}:presence`;
}

export type PresenceHandle = {
  key: string;
  /** Renews this connection and sweeps the room's expired ones. */
  beat(): Promise<void>;
  /** Gone: removes it and tells the room (once). */
  leave(): Promise<void>;
};

export async function joinPresence(
  roomId: string,
  userId: string,
  bus: RoomBus = roomBus(),
): Promise<PresenceHandle> {
  const key = `${roomId}:${userId}:${randomUUID()}`;
  const set = presenceKey(bus, roomId);
  const t = bus.transport;
  const touch = async (onlyIfThere: boolean) => {
    const args = [
      "ZADD",
      set,
      ...(onlyIfThere ? ["XX"] : []),
      String(Date.now() + PRESENCE_TTL_MS),
      key,
    ];
    await t.command(args);
    await t.command(["PEXPIRE", set, String(PRESENCE_TTL_MS * 2)]);
  };
  await touch(false);
  await bus.publish({ type: "presence", roomId, userId, key, online: true });
  let left = false;
  let closing = false;
  let leaving: Promise<void> | null = null;
  let removed = false;
  return {
    key,
    async beat() {
      if (closing) return;
      await touch(true);
      await sweepPresence(roomId, bus);
    },
    async leave() {
      if (left) return;
      closing = true;
      if (leaving) return leaving;
      leaving = (async () => {
        removed = Number(await t.command(["ZREM", set, key])) === 1 || removed;
        if (removed) await bus.publish({ type: "presence", roomId, userId, key, online: false });
        left = true;
      })().finally(() => {
        leaving = null;
      });
      return leaving;
    },
  };
}

/** Removes connections that stopped renewing and tells the room they went offline. */
export async function sweepPresence(roomId: string, bus: RoomBus = roomBus()) {
  const gone = await bus.transport.takeExpired(presenceKey(bus, roomId), Date.now());
  for (const key of gone) {
    const userId = key.split(":")[1];
    if (userId) await bus.publish({ type: "presence", roomId, userId, key, online: false });
  }
}

/** The room's open connections (keys), freshest state. */
export async function onlineKeys(roomId: string, bus: RoomBus = roomBus()): Promise<string[]> {
  const keys = await bus.transport.command([
    "ZRANGEBYSCORE",
    presenceKey(bus, roomId),
    String(Date.now()),
    "+inf",
  ]);
  return (keys as string[]) ?? [];
}
