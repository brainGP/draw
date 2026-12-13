"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { RoomConnection } from "@/lib/rooms/connection";
import type { RoomDTO } from "@/lib/rooms/schemas";
import type { Studio } from "@/lib/drawing/studio";
import { SurfaceCanvases, useRoom } from "./room-view";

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
    const person = groupPerson(project);
    return (
      <WorkspaceShell
        project={project}
        userId={userId}
        room={{
          roomId: project.roomId!,
          connection: null,
          person,
          lock: null,
          children: groupSurface(project, userId, null, person),
        }}
      />
    );
  }
  return <WithConnection project={project} userId={userId} room={room} />;
}

/** Names and colours of a side-by-side group (for live-stroke tags). */
function groupPerson(project: ProjectDTO) {
  const by = new Map((project.group ?? []).map((m) => [m.userId, m]));
  return (id: string) => by.get(id) ?? null;
}

/**
 * Your canvas from a side-by-side room: everyone else's drawing from it laid out beside
 * yours, as you drew them together. Theirs are only to look at (the server lets each
 * person change only their own); they update live while the room is still around.
 */
function groupSurface(
  project: ProjectDTO,
  userId: string,
  conn: RoomConnection | null,
  person: (id: string) => { name: string; color: string } | null,
) {
  const group = project.group;
  if (!group || group.length < 2) return undefined;
  const people = group.map((m) => ({
    userId: m.userId,
    name: m.name,
    image: m.image,
    color: m.color,
    canvasId: m.id,
  }));
  const mine = group.find((m) => m.mine);
  const me = { id: userId, name: mine?.name ?? "You", image: mine?.image ?? null };
  return function GroupSurface(studio: Studio) {
    return (
      <SurfaceCanvases
        studio={studio}
        conn={conn}
        roomId={project.roomId!}
        me={me}
        person={person}
        people={people}
        width={project.canvasWidth}
        height={project.canvasHeight}
        pins={[]}
        fitAll
      />
    );
  };
}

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
      room={{
        roomId: room.id,
        connection: conn,
        person,
        lock: null,
        children: groupSurface(project, userId, conn, groupPerson(project)),
      }}
    />
  );
}
