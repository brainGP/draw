"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { RoomConnection } from "@/lib/rooms/connection";
import type { RoomDTO } from "@/lib/rooms/schemas";
import { useRoom } from "./room-view";

/**
 * A room canvas opened from the canvases page after its room has ended (or expired): it keeps
 * syncing through the server; while the room still exists, live updates continue too.
 */
export function RoomCanvasPage({
  project,
  userId,
  room,
}: {
  project: ProjectDTO;
  userId: string;
  room: RoomDTO | null;
}) {
  if (!room) {
    return (
      <WorkspaceShell
        project={project}
        userId={userId}
        room={{ roomId: project.roomId!, connection: null, person: noPerson, lock: null }}
      />
    );
  }
  return <WithConnection project={project} userId={userId} room={room} />;
}

const noPerson = () => null;

function WithConnection({
  project,
  userId,
  room,
}: {
  project: ProjectDTO;
  userId: string;
  room: RoomDTO;
}) {
  const [conn] = useState(() => new RoomConnection(room));
  useEffect(() => {
    conn.open();
    return () => conn.close();
  }, [conn]);
  const snap = useRoom(conn);
  const people = useRef(new Map<string, { name: string; color: string }>());
  useEffect(() => {
    people.current = new Map(snap.room.participants.map((p) => [p.userId, p]));
  }, [snap.room.participants]);
  const person = useCallback((id: string) => people.current.get(id) ?? null, []);
  return (
    <WorkspaceShell
      project={project}
      userId={userId}
      room={{ roomId: room.id, connection: conn, person, lock: null }}
    />
  );
}
