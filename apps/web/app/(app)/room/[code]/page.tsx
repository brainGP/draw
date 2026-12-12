import type { Metadata } from "next";
import { Suspense } from "react";
import { RoomNotFound, RoomView } from "@/components/rooms/room-view";
import { JoinRoomScreen } from "@/components/rooms/join-screen";
import { requireUser } from "@/lib/auth/session";
import { findRoomByCode } from "@/lib/rooms/service";

export const metadata: Metadata = { title: "Draw together" };

/** A draw-together room: join screen, waiting room, live drawing, then the gallery. */
export default function RoomPage({ params }: PageProps<"/room/[code]">) {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-daylight" aria-busy="true" />}>
      <Room params={params} />
    </Suspense>
  );
}

async function Room({ params }: Pick<PageProps<"/room/[code]">, "params">) {
  const { code } = await params;
  const user = await requireUser(`/room/${code}`);
  const found = await findRoomByCode(user.id, code);
  if (!found) return <RoomNotFound />;
  if ("preview" in found) return <JoinRoomScreen preview={found.preview} />;
  return (
    <RoomView
      initial={found.room}
      me={{ id: user.id, name: user.name ?? user.email.split("@")[0], image: user.image }}
    />
  );
}
