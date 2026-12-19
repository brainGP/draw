"use client";

import Link from "@/components/i18n/link";
import {
  Copy,
  ExternalLink,
  Eye,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
  Users,
} from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { UserAvatar } from "@/components/ui/avatar";
import { formatDate, formatDimensions, timeAgo } from "@/lib/format";
import type { ProjectDTO } from "@/lib/projects/schemas";
import type { RoomMode } from "@/lib/rooms/constants";
import { useCopy, type Copy as I18nCopy } from "@/lib/i18n/client";
import { format, plural } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { menuClasses } from "@/components/ui/menu";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";

export type ProjectAction = "rename" | "duplicate" | "delete" | "restore" | "purge";

/* ------------------------------------------------------------------ preview */

/** Soft brand tints for the pasteboard behind a canvas preview, picked stably per project. */
const PASTEBOARDS = [
  "bg-sky/35",
  "bg-grass/35",
  "bg-bubblegum/35",
  "bg-sunshine/45",
  "bg-tangerine/30",
];
/**
 * The same tints as solid borders (list rows: mixed with white, so a drawing under the
 * border doesn't show through), so a canvas keeps its colour in both views.
 */
const PASTEBOARD_BORDERS = [
  "after:border-[color-mix(in_srgb,var(--color-sky)_35%,white)]",
  "after:border-[color-mix(in_srgb,var(--color-grass)_35%,white)]",
  "after:border-[color-mix(in_srgb,var(--color-bubblegum)_35%,white)]",
  "after:border-[color-mix(in_srgb,var(--color-sunshine)_45%,white)]",
  "after:border-[color-mix(in_srgb,var(--color-tangerine)_30%,white)]",
];
function tintIndex(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h) % PASTEBOARDS.length;
}
const pasteboard = (id: string) => PASTEBOARDS[tintIndex(id)];

/**
 * The canvas at its true aspect ratio, centered on a playful tinted "pasteboard". `bare`
 * (list rows) drops the pasteboard: just the canvas, as large as fits in the 4:3 box, with
 * a border in the pasteboard's colour.
 */
export function ProjectPreview({
  project,
  className,
  bare = false,
}: {
  project: ProjectDTO;
  className?: string;
  bare?: boolean;
}) {
  if (project.group && project.group.length > 1)
    return <GroupPreview project={project} className={className} bare={bare} />;
  const ratio = project.canvasWidth / project.canvasHeight;
  // Fit inside a 4:3 frame (with padding unless bare), preserving the canvas aspect ratio.
  const frame = 4 / 3;
  const fill = bare ? 100 : 84;
  const width = ratio >= frame ? fill : (fill * ratio) / frame;
  const height = ratio >= frame ? (fill / ratio) * frame : fill;
  return (
    <div
      className={cn(
        "relative flex aspect-[4/3] items-center justify-center overflow-hidden",
        bare ? "rounded-none" : ["rounded-panel", pasteboard(project.id)],
        className,
      )}
    >
      <div
        className={cn(
          "relative overflow-hidden",
          bare
            ? [
                // Drawn on a layer above the thumbnail image (an outline would sit under it).
                "rounded-[10px] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border-4",
                PASTEBOARD_BORDERS[tintIndex(project.id)],
              ]
            : "rounded-[6px] ring-2 ring-midnight/10",
          project.backgroundTransparent && "checkerboard",
        )}
        style={{
          width: `${width}%`,
          height: `${height}%`,
          backgroundColor: project.backgroundTransparent ? undefined : project.backgroundColor,
        }}
      >
        {project.thumbnailUrl ? (
          // Authenticated, private, immutable image served by our API (not optimizable by next/image).
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={project.thumbnailUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          // Someone else's canvas: its picture comes from its owner's device, maybe not yet.
          project.role !== "owner" &&
          !bare && (
            <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-[12px] font-semibold text-midnight/40">
              No preview yet
            </span>
          )
        )}
      </div>
    </div>
  );
}

/**
 * A side-by-side room's drawings, all of them, in one 4:3 frame: laid out in the rows and
 * columns that show each one biggest, yours first, each with its artist's colour. A chip
 * says how many drew.
 */
function GroupPreview({
  project,
  className,
  bare,
}: {
  project: ProjectDTO;
  className?: string;
  bare: boolean;
}) {
  const copy = useCopy();
  const members = project.group!;
  const shown = members.slice(0, 9);
  const ratio = project.canvasWidth / project.canvasHeight;
  // Pick the grid where each drawing is largest inside the frame (4 × 3 units, minus gaps).
  const frameW = 4;
  const frameH = 3;
  const gap = 0.12;
  let best = { cols: 1, rows: shown.length, w: 0, h: 0 };
  for (let cols = 1; cols <= shown.length; cols++) {
    const rows = Math.ceil(shown.length / cols);
    const cellW = (frameW * (bare ? 1 : 0.88) - gap * (cols - 1)) / cols;
    const cellH = (frameH * (bare ? 1 : 0.84) - gap * (rows - 1)) / rows;
    const w = Math.min(cellW, cellH * ratio);
    if (w > best.w) best = { cols, rows, w, h: w / ratio };
  }
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    <div
      className={cn(
        "relative flex aspect-[4/3] items-center justify-center overflow-hidden",
        bare ? "rounded-none" : ["rounded-panel", pasteboard(project.id)],
        className,
      )}
      data-testid="group-preview"
    >
      <div
        className="grid justify-center"
        style={{
          gridTemplateColumns: `repeat(${best.cols}, ${pct(best.w, frameW)})`,
          gap: `${pct(gap, frameH)} ${pct(gap, frameW)}`,
          width: "100%",
          alignContent: "center",
          height: "100%",
          gridAutoRows: pct(best.h, frameH),
        }}
      >
        {shown.map((m) => (
          <div
            key={m.id}
            className={cn(
              "relative overflow-hidden rounded-[6px]",
              m.mine ? "ring-[3px] ring-midnight" : "ring-2 ring-midnight/10",
              project.backgroundTransparent && "checkerboard",
            )}
            style={{
              backgroundColor: project.backgroundTransparent ? undefined : project.backgroundColor,
            }}
            title={m.mine ? format(copy.t.projects.youSuffix, { name: m.name }) : m.name}
          >
            {m.thumbnailUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- private API image
              <img
                src={m.thumbnailUrl}
                alt=""
                loading="lazy"
                decoding="async"
                className="absolute inset-0 h-full w-full object-cover"
              />
            )}
            <span
              aria-hidden
              className="absolute right-1 bottom-1 size-2.5 rounded-full ring-2 ring-paper"
              style={{ background: m.color }}
            />
          </div>
        ))}
      </div>
      <span className="absolute top-2 left-2 rounded-full bg-paper px-2 py-0.5 text-[11px] font-bold">
        {roomLabel(project, copy) ?? copy.t.modes["side-by-side"].title} · {members.length}
      </span>
    </div>
  );
}

/* --------------------------------------------------------------------- menu */

export type MenuEntry =
  | {
      key: string;
      label: string;
      icon: typeof Pencil;
      href?: string;
      danger?: boolean;
      onSelect?: () => void;
    }
  | { key: string; separator: true };

/** The actions for a canvas, shared by its ⋯ menu and its right-click menu. */
function menuEntries(
  project: ProjectDTO,
  onAction: (a: ProjectAction, p: ProjectDTO) => void,
  { t }: I18nCopy,
): MenuEntry[] {
  if (project.deletedAt)
    return [
      {
        key: "restore",
        label: t.projects.restore,
        icon: RotateCcw,
        onSelect: () => onAction("restore", project),
      },
      {
        key: "purge",
        label: t.canvases.purge,
        icon: Trash2,
        danger: true,
        onSelect: () => onAction("purge", project),
      },
    ];
  const out: MenuEntry[] = [
    { key: "open", label: t.canvases.open, icon: ExternalLink, href: `/canvas/${project.id}` },
  ];
  if (project.role !== "viewer")
    out.push({
      key: "rename",
      label: t.common.rename,
      icon: Pencil,
      onSelect: () => onAction("rename", project),
    });
  out.push({
    key: "duplicate",
    label: t.projects.duplicate,
    icon: Copy,
    onSelect: () => onAction("duplicate", project),
  });
  if (project.role === "owner")
    out.push(
      { key: "sep", separator: true },
      {
        key: "delete",
        label: t.common.delete,
        icon: Trash2,
        danger: true,
        onSelect: () => onAction("delete", project),
      },
    );
  return out;
}

/** A ⋯ button that opens a list of actions (canvases, rooms). */
export function ActionsDropdown({
  label,
  entries,
  triggerClassName,
}: {
  label: string;
  entries: MenuEntry[];
  triggerClassName?: string;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={label}
        className={iconButtonClasses({
          variant: "muted",
          className: cn(
            "data-[state=open]:bg-midnight data-[state=open]:text-paper",
            triggerClassName,
          ),
        })}
      >
        <MoreHorizontal size={18} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className={cn(
            menuClasses.content,
            "origin-(--radix-dropdown-menu-content-transform-origin)",
          )}
        >
          {entries.map((e) =>
            "separator" in e ? (
              <DropdownMenu.Separator key={e.key} className={menuClasses.separator} />
            ) : e.href ? (
              <DropdownMenu.Item key={e.key} asChild className={menuClasses.item}>
                <Link href={e.href}>
                  <e.icon size={15} aria-hidden /> {e.label}
                </Link>
              </DropdownMenu.Item>
            ) : (
              <DropdownMenu.Item
                key={e.key}
                className={cn(menuClasses.item, e.danger && menuClasses.danger)}
                onSelect={e.onSelect}
              >
                <e.icon size={15} aria-hidden /> {e.label}
              </DropdownMenu.Item>
            ),
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Right-click (or long-press on touch) anywhere on `children` for a list of actions, opened
 * where the pointer is, under a small title.
 */
export function ActionsContextMenu({
  label,
  title,
  entries,
  children,
}: {
  label: string;
  title: string;
  entries: MenuEntry[];
  children: React.ReactNode;
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label={label}
          className={cn(
            menuClasses.content,
            "origin-(--radix-context-menu-content-transform-origin)",
          )}
        >
          <div className="truncate px-4 pt-1.5 pb-1 text-[12px] font-semibold text-paper/60">
            {title}
          </div>
          {entries.map((e) =>
            "separator" in e ? (
              <ContextMenu.Separator key={e.key} className={menuClasses.separator} />
            ) : e.href ? (
              <ContextMenu.Item key={e.key} asChild className={menuClasses.item}>
                <Link href={e.href}>
                  <e.icon size={15} aria-hidden /> {e.label}
                </Link>
              </ContextMenu.Item>
            ) : (
              <ContextMenu.Item
                key={e.key}
                className={cn(menuClasses.item, e.danger && menuClasses.danger)}
                onSelect={e.onSelect}
              >
                <e.icon size={15} aria-hidden /> {e.label}
              </ContextMenu.Item>
            ),
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

export function ProjectMenu({
  project,
  onAction,
  triggerClassName,
}: {
  project: ProjectDTO;
  onAction: (a: ProjectAction, p: ProjectDTO) => void;
  triggerClassName?: string;
}) {
  const copy = useCopy();
  return (
    <ActionsDropdown
      label={format(copy.t.projects.actionsFor, { name: project.name })}
      entries={menuEntries(project, onAction, copy)}
      triggerClassName={triggerClassName}
    />
  );
}

/** Right-click on a canvas card or row: the same actions as its ⋯ menu. */
export function ProjectContextMenu({
  project,
  onAction,
  children,
}: {
  project: ProjectDTO;
  onAction: (a: ProjectAction, p: ProjectDTO) => void;
  children: React.ReactNode;
}) {
  const copy = useCopy();
  return (
    <ActionsContextMenu
      label={format(copy.t.projects.actionsFor, { name: project.name })}
      title={project.name}
      entries={menuEntries(project, onAction, copy)}
    >
      {children}
    </ActionsContextMenu>
  );
}

/* --------------------------------------------------------------- meta lines */

/** How friends know someone: their username (as in rooms), else their account name. */
/** Who shared it: by their room name for a room canvas, by their account name otherwise. */
function ownerLabel(p: ProjectDTO, c: I18nCopy) {
  return p.roomId ? personName(p.owner, c) : (p.owner.name ?? c.t.projects.someone);
}

function personName(p: { username?: string | null; name: string | null } | null, c?: I18nCopy) {
  return p?.username ?? p?.name ?? c?.t.projects.someone ?? "someone";
}

/** "Side by side", "Draw Battle"…: the kind of room a canvas came from, if any. */
function roomLabel(p: ProjectDTO, { t }: I18nCopy): string | null {
  const mode = p.roomMode ? t.modes[p.roomMode as RoomMode] : undefined;
  return p.roomMode ? (mode?.title ?? t.projects.room) : p.roomId ? t.projects.room : null;
}

/**
 * A friend's drawing from a room, under "Shared with me": the room's name. Room canvases are
 * named "<room> · <artist>", and the line below already says who drew it (or, for a room's
 * drawings shown as one card, everyone who did).
 */
function cardTitle(p: ProjectDTO) {
  if (p.role === "owner" || !p.roomId) return p.name;
  const cut = p.name.lastIndexOf(" · ");
  const artist = cut > 0 ? p.name.slice(cut + 3) : null;
  const grouped = !!p.group && p.group.length > 1;
  return artist && (grouped || artist === personName(p.owner)) ? p.name.slice(0, cut) : p.name;
}

/** "Edited 5 minutes ago by Ada"; `bare` (the list's "Last modified" column) drops "Edited". */
function editedLine(p: ProjectDTO, c: I18nCopy, bare = false) {
  const { t, locale } = c;
  const ago = (iso: string) => timeAgo(iso, Date.now(), locale, t.projects.justNow);
  if (p.deletedAt) return format(t.projects.deleted, { when: ago(p.deletedAt) });
  if (p.role !== "owner") {
    // Shared with you: whose it is comes first (a room: everyone in it).
    const names =
      p.group && p.group.length > 1 ? p.group.map((m) => m.name).join(", ") : ownerLabel(p, c);
    return format(t.projects.by, { names, when: ago(p.updatedAt) });
  }
  const when = ago(p.updatedAt);
  if (p.lastEditedBy && p.lastEditedBy.id !== p.owner.id) {
    const name = p.lastEditedBy.name ?? t.projects.someone;
    return format(bare ? t.projects.whenBy : t.projects.editedBy, { when, name });
  }
  return bare ? when : format(t.projects.edited, { when });
}

/**
 * Sharing at a glance, icons only: on canvases shared with you, the owner's picture with a
 * small pencil (you can edit) or eye (view only); on yours, a people icon and how many.
 * The words are in the tooltip and for screen readers.
 */
function SharedBadge({ project }: { project: ProjectDTO }) {
  const { t, locale } = useCopy();
  if (project.role === "owner") {
    if (project.collaboratorCount === 0) return null;
    const n = project.collaboratorCount;
    const label = plural(locale, t.projects.sharedWith, n);
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-sky px-2 text-[12px] font-bold text-midnight tabular-nums"
      >
        <Users size={13} aria-hidden />
        {n}
      </span>
    );
  }
  const owner = project.owner.name ?? t.projects.someone;
  const edit = project.role === "editor";
  const label = format(edit ? t.projects.canEdit : t.projects.viewOnly, { name: owner });
  return (
    <span role="img" aria-label={label} title={label} className="relative ml-auto shrink-0">
      <UserAvatar
        name={project.owner.name}
        email={project.owner.name ?? "?"}
        image={project.owner.image}
        size={24}
      />
      <span
        aria-hidden
        className={cn(
          "absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full ring-2 ring-paper",
          edit ? "bg-grass text-midnight" : "bg-midnight text-paper",
        )}
      >
        {edit ? <Pencil size={9} strokeWidth={2.5} /> : <Eye size={9} strokeWidth={2.5} />}
      </span>
    </span>
  );
}

/* --------------------------------------------------------------------- card */

export function ProjectCard({
  project,
  onAction,
  index = 0,
}: {
  project: ProjectDTO;
  onAction: (a: ProjectAction, p: ProjectDTO) => void;
  /** Position in the list: cards pop in one after another. */
  index?: number;
}) {
  const copy = useCopy();
  const trashed = Boolean(project.deletedAt);
  const order = { "--i": index } as React.CSSProperties;
  const preview = (
    <ProjectPreview
      project={project}
      className="transition-transform duration-300 group-hover:scale-[1.015]"
    />
  );
  return (
    <ProjectContextMenu project={project} onAction={onAction}>
      <article
        data-testid="project-card"
        aria-label={project.name}
        className={cardClasses({
          padding: "sm",
          className:
            "pop-in lift group relative overflow-hidden focus-within:ring-[3px] focus-within:ring-midnight",
        })}
        style={order}
      >
        {trashed ? (
          <div className="opacity-60 grayscale-[40%]">{preview}</div>
        ) : (
          <Link
            href={`/canvas/${project.id}`}
            className="block outline-none"
            aria-label={format(copy.t.projects.openName, { name: project.name })}
          >
            {preview}
          </Link>
        )}
        {/* Actions float over the preview: always visible on touch, on hover/focus with a mouse. */}
        <div className="absolute top-4 right-4 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:has-[[data-state=open]]:opacity-100">
          <ProjectMenu
            project={project}
            onAction={onAction}
            triggerClassName="bg-paper text-midnight hover:bg-paper hover:text-midnight"
          />
        </div>
        <div className="px-3 pt-3 pb-2">
          <h3 className={headingClasses("section", "truncate")} title={project.name}>
            {cardTitle(project)}
          </h3>
          <p className="mt-0.5 truncate text-[13px] text-dim">{editedLine(project, copy)}</p>
          <div className="mt-3 flex items-center gap-1.5">
            <span className="truncate rounded-full bg-daylight px-2.5 py-0.5 text-[12px] font-semibold tabular-nums">
              {/* Shared with you from a room: where it came from says more than its size. */}
              {project.role !== "owner" && roomLabel(project, copy)
                ? format(copy.t.projects.roomKind, { mode: roomLabel(project, copy) ?? "" })
                : formatDimensions(project.canvasWidth, project.canvasHeight)}
            </span>
            <SharedBadge project={project} />
          </div>
        </div>
      </article>
    </ProjectContextMenu>
  );
}

/* ---------------------------------------------------------------------- row */

export function ProjectRow({
  project,
  onAction,
  index = 0,
}: {
  project: ProjectDTO;
  onAction: (a: ProjectAction, p: ProjectDTO) => void;
  /** Position in the list: cards pop in one after another. */
  index?: number;
}) {
  const copy = useCopy();
  const trashed = Boolean(project.deletedAt);
  const order = { "--i": index } as React.CSSProperties;
  return (
    <ProjectContextMenu project={project} onAction={onAction}>
      <li
        data-testid="project-row"
        aria-label={project.name}
        className="pop-in group flex items-center gap-3 rounded-panel px-2 py-2 hover:bg-daylight sm:gap-4 sm:px-3"
        style={order}
      >
        <div className="w-16 shrink-0 sm:w-20">
          <ProjectPreview project={project} bare />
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
          <p className="truncate text-[12px] text-dim sm:hidden">{editedLine(project, copy)}</p>
        </div>
        <span className="hidden w-36 truncate text-[13px] text-dim md:block">
          {project.role === "owner"
            ? copy.t.projects.you
            : (project.owner.name ?? copy.t.projects.someoneCap)}
        </span>
        <span
          className="hidden w-40 truncate text-[13px] text-dim sm:block"
          title={project.updatedAt}
        >
          {editedLine(project, copy, true)}
        </span>
        <span className="hidden w-28 text-[13px] text-dim lg:block">
          {formatDate(project.createdAt, copy.locale)}
        </span>
        <span className="hidden w-24 text-[13px] text-dim tabular-nums xl:block">
          {formatDimensions(project.canvasWidth, project.canvasHeight)}
        </span>
        <ProjectMenu project={project} onAction={onAction} />
      </li>
    </ProjectContextMenu>
  );
}
