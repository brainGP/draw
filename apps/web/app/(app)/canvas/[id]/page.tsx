import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { ApiError } from "@/lib/api/errors";
import { requireUser } from "@/lib/auth/session";
import { getProject } from "@/lib/projects/service";

export const metadata: Metadata = { title: "Canvas" };

/** The drawing workspace. Artwork is drawn and saved on this device (Phase 3). */
export default function CanvasPage({ params }: PageProps<"/canvas/[id]">) {
  return (
    <Suspense fallback={<div className="flex-1 bg-app" aria-busy="true" />}>
      <Workspace params={params} />
    </Suspense>
  );
}

async function Workspace({ params }: Pick<PageProps<"/canvas/[id]">, "params">) {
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
  return <WorkspaceShell project={project} userId={user.id} />;
}
