import type { Metadata } from "next";
import { Suspense } from "react";
import { RoomNotFound, RoomView } from "@/components/rooms/room-view";
import { InviteSignIn } from "@/components/rooms/invite-sign-in";
import { JoinRoomScreen } from "@/components/rooms/join-screen";
import { getCurrentUser } from "@/lib/auth/session";
import { findRoomByCode } from "@/lib/rooms/service";
import { PageTransition } from "@/components/page-transition";
import { RoomSkeleton } from "@/components/rooms/room-skeleton";

const INVITE_TITLE = "You're invited to draw together";
const INVITE_TEXT =
  "Open the link, sign in with Google, and draw with friends on CanvasTogether, live.";

/** The same title and preview image for every room: link previews show no room data. */
export const metadata: Metadata = {
  title: INVITE_TITLE,
  description: INVITE_TEXT,
  openGraph: {
    title: INVITE_TITLE,
    description: INVITE_TEXT,
    images: [
      { url: "/og/invite", width: 1200, height: 630, alt: "CanvasTogether: draw online, together" },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: INVITE_TITLE,
    description: INVITE_TEXT,
    images: ["/og/invite"],
  },
};

/** A draw-together room: join screen, waiting room, live drawing, then the gallery. */
export default function RoomPage({ params }: PageProps<"/room/[code]">) {
  return (
    <PageTransition>
      <Suspense fallback={<RoomSkeleton />}>
        <Room params={params} />
      </Suspense>
    </PageTransition>
  );
}

async function Room({ params }: Pick<PageProps<"/room/[code]">, "params">) {
  const { code } = await params;
  // Signed out (a friend with the link, or a link preview bot): an invite card that
  // reveals nothing about the room. The room is looked up only for signed-in people.
  const user = await getCurrentUser();
  if (!user) return <InviteSignIn code={code.slice(0, 64)} />;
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
