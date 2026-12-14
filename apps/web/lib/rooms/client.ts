"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api/api-fetch";
import { ProjectResponse } from "@/lib/projects/schemas";
import {
  JoinResponse,
  RoomListResponse,
  RoomResponse,
  type CreateRoomInput,
  type RoomActionInput,
} from "./schemas";

export const roomKeys = {
  all: ["rooms"] as const,
  mine: () => [...roomKeys.all, "mine"] as const,
};

export const roomsApi = {
  create: (body: CreateRoomInput) =>
    apiFetch("/api/rooms", { method: "POST", body, schema: RoomResponse }).then((r) => r.room),
  /** In (room), or asked to join a room that has started (pending: wait for the host). */
  join: (code: string, opts: { passcode?: string; ask?: boolean } = {}) =>
    apiFetch("/api/rooms/join", {
      method: "POST",
      body: { code, ...opts },
      schema: JoinResponse,
    }),
  mine: () => apiFetch("/api/rooms", { schema: RoomListResponse }).then((r) => r.rooms),
  /** Host controls and leave (PATCH /api/rooms/:id). */
  act: (id: string, body: RoomActionInput) =>
    apiFetch(`/api/rooms/${id}`, { method: "PATCH", body, schema: RoomResponse }).then(
      (r) => r.room,
    ),
  project: (id: string) =>
    apiFetch(`/api/projects/${id}`, { schema: ProjectResponse }).then((r) => r.project),
};

/** Rooms you're in that haven't ended (canvases page). Refreshed every 20 s while shown. */
export function useMyRooms() {
  const query = useQuery({
    queryKey: roomKeys.mine(),
    queryFn: roomsApi.mine,
    refetchInterval: 20_000,
    staleTime: 5_000,
  });
  // Next keeps the canvases page mounted but hidden while you're in a room (cacheComponents
  // uses <Activity>); effects run again each time it's shown. Fetch then, so a room you just
  // joined appears and one whose game finished goes away, instead of the list from before.
  const { refetch } = query;
  useEffect(() => {
    void refetch();
  }, [refetch]);
  return query;
}
