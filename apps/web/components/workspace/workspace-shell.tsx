"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Brush,
  Circle,
  Eraser,
  Hand,
  PaintBucket,
  Pipette,
  Square,
  Type,
} from "lucide-react";
import { formatDimensions } from "@/lib/format";
import { projectKeys, projectsApi } from "@/lib/projects/client";
import { ProjectResponse, type ProjectDTO } from "@/lib/projects/schemas";
import { cn } from "@/lib/utils";

const TOOLS = [Brush, Eraser, Pipette, PaintBucket, Square, Circle, Type, Hand];
const ROLE_LABEL = { owner: "Owner", editor: "Can edit", viewer: "View only" } as const;

/**
 * Renders a 512px thumbnail of the canvas as it currently looks (background only until the
 * drawing engine exists) and uploads it through the thumbnail API → GridFS.
 */
async function uploadThumbnail(project: ProjectDTO) {
  const max = 512;
  const scale = Math.min(1, max / Math.max(project.canvasWidth, project.canvasHeight));
  const w = Math.max(1, Math.round(project.canvasWidth * scale));
  const h = Math.max(1, Math.round(project.canvasHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!project.backgroundTransparent) {
    ctx.fillStyle = project.backgroundColor;
    ctx.fillRect(0, 0, w, h);
  }
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.85));
  // Browsers without WebP encoding fall back to PNG; the server accepts both.
  const body =
    blob?.type === "image/webp"
      ? blob
      : await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!body) return;
  const res = await fetch(`/api/projects/${project.id}/thumbnail`, {
    method: "PUT",
    headers: { "content-type": body.type },
    body,
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`thumbnail upload failed (${res.status})`);
  ProjectResponse.parse(await res.json());
}

export function WorkspaceShell({ project }: { project: ProjectDTO }) {
  const qc = useQueryClient();
  const did = useRef(false);

  useEffect(() => {
    if (did.current) return; // StrictMode double-invoke guard
    did.current = true;
    const tasks: Promise<unknown>[] = [projectsApi.markOpened(project.id)];
    if (!project.thumbnailUrl && project.role !== "viewer") tasks.push(uploadThumbnail(project));
    Promise.allSettled(tasks).then(() => qc.invalidateQueries({ queryKey: projectKeys.all }));
  }, [project, qc]);

  const ratio = project.canvasWidth / project.canvasHeight;

  return (
    <div className="flex h-dvh flex-col bg-app">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-2 sm:px-3">
        <Link
          href="/lobby"
          aria-label="Back to lobby"
          className="flex size-9 items-center justify-center rounded-control text-dim hover:bg-elev hover:text-fg"
        >
          <ArrowLeft size={18} />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-medium" data-testid="workspace-title">
            {project.name}
          </h1>
        </div>
        <span className="hidden rounded-full bg-elev px-2.5 py-1 text-[12px] text-dim tabular-nums sm:inline">
          {formatDimensions(project.canvasWidth, project.canvasHeight)} px
        </span>
        <span className="rounded-full bg-accent/15 px-2.5 py-1 text-[12px] font-medium text-accent">
          {ROLE_LABEL[project.role]}
        </span>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Tools (coming soon)"
          className="hidden w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-panel py-2 md:flex"
        >
          {TOOLS.map((Icon, i) => (
            <span
              key={i}
              aria-hidden
              className="flex size-9 items-center justify-center rounded-control text-dim/40"
            >
              <Icon size={18} />
            </span>
          ))}
        </nav>

        <main className="relative flex min-w-0 flex-1 items-center justify-center overflow-hidden p-6 sm:p-10">
          <div
            data-testid="artboard"
            role="img"
            aria-label={`${project.name}, ${project.canvasWidth} by ${project.canvasHeight} pixels, ${
              project.backgroundTransparent ? "transparent" : project.backgroundColor
            } background`}
            className={cn(
              "max-h-full max-w-full shadow-[0_20px_60px_rgba(0,0,0,.55)] ring-1 ring-white/5",
              project.backgroundTransparent && "checkerboard",
            )}
            style={{
              aspectRatio: `${project.canvasWidth} / ${project.canvasHeight}`,
              width: ratio >= 1 ? "min(100%, calc((100dvh - 10rem) * " + ratio + "))" : "auto",
              height: ratio < 1 ? "min(100%, calc(100dvh - 10rem))" : "auto",
              backgroundColor: project.backgroundTransparent ? undefined : project.backgroundColor,
            }}
          />
          <p
            role="status"
            className="absolute bottom-4 left-1/2 w-[min(92%,28rem)] -translate-x-1/2 rounded-panel border border-line bg-panel/95 px-4 py-2.5 text-center text-[13px] text-dim shadow-xl backdrop-blur"
          >
            Your canvas is ready. Brushes and drawing tools arrive in the next update.
          </p>
        </main>
      </div>
    </div>
  );
}
