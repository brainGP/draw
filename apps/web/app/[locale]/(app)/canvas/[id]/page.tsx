import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { RoomCanvasPage } from "@/components/rooms/room-canvas-page";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { ApiError } from "@/lib/api/errors";
import { requireUser } from "@/lib/auth/session";
import { getProject } from "@/lib/projects/service";
import { getRoom } from "@/lib/rooms/service";
import { PageTransition } from "@/components/page-transition";
import { WorkspaceSkeleton } from "@/components/workspace/workspace-skeleton";
import { localizePath } from "@/lib/i18n/paths";
import { getLocale, getMessages } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getMessages()).workspace.pageTitle };
}

/**
 * The drawing workspace. Every canvas is saved on this device and online (lossless, see
 * lib/sync/codec.ts); canvases made by a draw-together room sync live (and open inside their
 * room while it's running).
 */
export default function CanvasPage({ params }: PageProps<"/[locale]/canvas/[id]">) {
  return (
    <PageTransition>
      <Suspense fallback={<WorkspaceSkeleton />}>
        <Workspace params={params} />
      </Suspense>
    </PageTransition>
  );
}

async function Workspace({ params }: Pick<PageProps<"/[locale]/canvas/[id]">, "params">) {
  const { id } = await params;
  const user = await requireUser(`/canvas/${id}`);
  let project;
  try {
    project = await getProject(user.id, id);
  } catch (err) {
    // Missing, deleted, or not shared with this user: all look the same (no existence leak).
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  if (project.roomId) {
    const room = await getRoom(user.id, project.roomId).catch(() => null);
    // A running room: its page shows the right canvas, the timer and the others.
    if (room && room.status !== "ended") {
      redirect(localizePath(`/room/${room.code}`, await getLocale()));
    }
    return <RoomCanvasPage project={project} userId={user.id} room={room} />;
  }
  return <WorkspaceShell project={project} userId={user.id} />;
}
