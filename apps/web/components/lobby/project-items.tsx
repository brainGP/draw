"use client";

import Link from "next/link";
import { Copy, ExternalLink, MoreHorizontal, Pencil, RotateCcw, Trash2, Users } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { UserAvatar } from "@/components/ui/avatar";
import { formatDate, formatDimensions, timeAgo } from "@/lib/format";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { cn } from "@/lib/utils";

export type ProjectAction = "rename" | "duplicate" | "delete" | "restore" | "purge";

/* ------------------------------------------------------------------ preview */

/** The canvas at its true aspect ratio, centered on a neutral "pasteboard". */
export function ProjectPreview({
  project,
  className,
}: {
  project: ProjectDTO;
  className?: string;
}) {
  const ratio = project.canvasWidth / project.canvasHeight;
  // Fit inside a 4:3 frame with padding, preserving the canvas aspect ratio.
  const frame = 4 / 3;
  const width = ratio >= frame ? 84 : (84 * ratio) / frame;
  const height = ratio >= frame ? (84 / ratio) * frame : 84;
  return (
    <div
      className={cn(
        "relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_40%,#24262b,#17181b)]",
        className,
      )}
    >
      <div
        className={cn(
          "relative overflow-hidden rounded-[3px] shadow-[0_6px_24px_rgba(0,0,0,.45)] ring-1 ring-white/5",
          project.backgroundTransparent && "checkerboard",
        )}
        style={{
          width: `${width}%`,
          height: `${height}%`,
          backgroundColor: project.backgroundTransparent ? undefined : project.backgroundColor,
        }}
      >
        {project.thumbnailUrl && (
          // Authenticated, private, immutable image served by our API (not optimizable by next/image).
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={project.thumbnailUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------- menu */

export function ProjectMenu({
  project,
  onAction,
  triggerClassName,
}: {
  project: ProjectDTO;
  onAction: (a: ProjectAction, p: ProjectDTO) => void;
  triggerClassName?: string;
}) {
  const item =
    "flex h-9 cursor-default items-center gap-2.5 rounded-control px-2.5 text-[13px] outline-none data-highlighted:bg-elev";
  const trashed = Boolean(project.deletedAt);
  const isOwner = project.role === "owner";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={`Actions for ${project.name}`}
        className={cn(
          "flex size-8 items-center justify-center rounded-control text-dim hover:bg-elev hover:text-fg data-[state=open]:bg-elev data-[state=open]:text-fg",
          triggerClassName,
        )}
      >
        <MoreHorizontal size={18} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-50 min-w-48 rounded-panel border border-line bg-panel p-1 shadow-2xl data-[state=open]:animate-[fade-in_120ms_ease-out]"
        >
          {trashed ? (
            <>
              <DropdownMenu.Item className={item} onSelect={() => onAction("restore", project)}>
                <RotateCcw size={15} aria-hidden /> Restore
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={cn(item, "text-danger")}
                onSelect={() => onAction("purge", project)}
              >
                <Trash2 size={15} aria-hidden /> Delete forever
              </DropdownMenu.Item>
            </>
          ) : (
            <>
              <DropdownMenu.Item asChild className={item}>
                <Link href={`/canvas/${project.id}`}>
                  <ExternalLink size={15} aria-hidden /> Open
                </Link>
              </DropdownMenu.Item>
              {project.role !== "viewer" && (
                <DropdownMenu.Item className={item} onSelect={() => onAction("rename", project)}>
                  <Pencil size={15} aria-hidden /> Rename
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item className={item} onSelect={() => onAction("duplicate", project)}>
                <Copy size={15} aria-hidden /> Duplicate
              </DropdownMenu.Item>
              {isOwner && (
                <>
                  <DropdownMenu.Separator className="my-1 h-px bg-line" />
                  <DropdownMenu.Item
                    className={cn(item, "text-danger")}
                    onSelect={() => onAction("delete", project)}
                  >
                    <Trash2 size={15} aria-hidden /> Delete
                  </DropdownMenu.Item>
                </>
              )}
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/* --------------------------------------------------------------- meta lines */

function editedLine(p: ProjectDTO) {
  if (p.deletedAt) return `Deleted ${timeAgo(p.deletedAt)}`;
  const who =
    p.lastEditedBy && p.lastEditedBy.id !== p.owner.id
      ? ` by ${p.lastEditedBy.name ?? "someone"}`
      : "";
  return `Edited ${timeAgo(p.updatedAt)}${who}`;
}

function SharedBadge({ project }: { project: ProjectDTO }) {
  if (project.role === "owner" && project.collaboratorCount === 0) return null;
  const label =
    project.role === "owner"
      ? `Shared · ${project.collaboratorCount}`
      : project.role === "editor"
        ? "Can edit"
        : "View only";
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
      <Users size={11} aria-hidden /> {label}
    </span>
  );
}

/* --------------------------------------------------------------------- card */

export function ProjectCard({
  project,
  onAction,
}: {
  project: ProjectDTO;
  onAction: (a: ProjectAction, p: ProjectDTO) => void;
}) {
  const trashed = Boolean(project.deletedAt);
  const preview = (
    <ProjectPreview
      project={project}
      className="transition-transform duration-300 group-hover:scale-[1.02]"
    />
  );
  return (
    <article
      data-testid="project-card"
      aria-label={project.name}
      className="group relative overflow-hidden rounded-panel border border-line bg-panel transition-colors focus-within:border-accent/60 hover:border-dim/60"
    >
      {trashed ? (
        <div className="opacity-60 grayscale-[40%]">{preview}</div>
      ) : (
        <Link
          href={`/canvas/${project.id}`}
          className="block outline-none"
          aria-label={`Open ${project.name}`}
        >
          {preview}
        </Link>
      )}
      {/* Actions float over the preview: always visible on touch, on hover/focus with a mouse. */}
      <div className="absolute top-2 right-2 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:has-[[data-state=open]]:opacity-100">
        <ProjectMenu
          project={project}
          onAction={onAction}
          triggerClassName="bg-black/55 text-white backdrop-blur hover:bg-black/70 hover:text-white data-[state=open]:bg-black/70 data-[state=open]:text-white"
        />
      </div>
      <div className="p-3">
        <h3 className="truncate text-sm font-medium" title={project.name}>
          {project.name}
        </h3>
        <p className="mt-0.5 truncate text-[12px] text-dim">{editedLine(project)}</p>
        <div className="mt-2 flex items-center gap-1.5">
          <span className="truncate rounded-full bg-elev px-2 py-0.5 text-[11px] text-dim tabular-nums">
            {formatDimensions(project.canvasWidth, project.canvasHeight)}
          </span>
          <SharedBadge project={project} />
          {project.role !== "owner" && (
            <span className="ml-auto shrink-0" title={`Owner: ${project.owner.name ?? "unknown"}`}>
              <UserAvatar
                name={project.owner.name}
                email={project.owner.name ?? "?"}
                image={project.owner.image}
                size={20}
              />
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

/* ---------------------------------------------------------------------- row */

export function ProjectRow({
  project,
  onAction,
}: {
  project: ProjectDTO;
  onAction: (a: ProjectAction, p: ProjectDTO) => void;
}) {
  const trashed = Boolean(project.deletedAt);
  return (
    <li
      data-testid="project-row"
      aria-label={project.name}
      className="group flex items-center gap-3 border-b border-line px-2 py-2 last:border-b-0 hover:bg-elev/40 sm:gap-4 sm:px-3"
    >
      <div className="w-16 shrink-0 overflow-hidden rounded-control sm:w-20">
        <ProjectPreview project={project} />
      </div>
      <div className="min-w-0 flex-1">
        {trashed ? (
          <span className="block truncate text-sm font-medium">{project.name}</span>
        ) : (
          <Link
            href={`/canvas/${project.id}`}
            className="block truncate text-sm font-medium hover:text-accent-strong"
          >
            {project.name}
          </Link>
        )}
        <p className="truncate text-[12px] text-dim sm:hidden">{editedLine(project)}</p>
      </div>
      <span className="hidden w-36 truncate text-[13px] text-dim md:block">
        {project.role === "owner" ? "You" : (project.owner.name ?? "Someone")}
      </span>
      <span
        className="hidden w-40 truncate text-[13px] text-dim sm:block"
        title={project.updatedAt}
      >
        {editedLine(project).replace(/^Edited /, "")}
      </span>
      <span className="hidden w-28 text-[13px] text-dim lg:block">
        {formatDate(project.createdAt)}
      </span>
      <span className="hidden w-24 text-[13px] text-dim tabular-nums xl:block">
        {formatDimensions(project.canvasWidth, project.canvasHeight)}
      </span>
      <ProjectMenu project={project} onAction={onAction} />
    </li>
  );
}
