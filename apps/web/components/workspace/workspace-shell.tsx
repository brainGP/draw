"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type * as Engine from "@drawtogether/engine";
import { DropdownMenu, Popover } from "radix-ui";
import {
  AlertTriangle,
  ArrowLeft,
  Brush,
  Eraser,
  Hand,
  Keyboard,
  Lasso,
  PaintBucket,
  Layers,
  Download,
  Maximize,
  Pipette,
  Redo2,
  SlidersHorizontal,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { createDrawingStartedNotifier, syncDrawingStarted } from "@/lib/drawing/drawing-started";
import { Studio, type StudioState, type ToolId } from "@/lib/drawing/studio";
import { CanvasHome } from "./canvas-home";
import {
  comboFromEvent,
  comboText,
  matchShortcut,
  shortcutStore,
  type ShortcutId,
} from "@/lib/drawing/shortcuts";
import { Hint, HintProvider, useShortcut } from "@/components/ui/hint";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { formatDimensions } from "@/lib/format";
import { projectKeys, projectsApi } from "@/lib/projects/client";
import { ProjectResponse, type ProjectDTO } from "@/lib/projects/schemas";
import type { RoomConnection } from "@/lib/rooms/connection";
import { cn } from "@/lib/utils";
import { ExportDialog } from "./export-dialog";
import { FillOptionsBar, FillSettingsFields, FillStylePicker } from "./fill-options";
import { BrushCursor } from "./brush-cursor";
import {
  BrushMenu,
  ColorPair,
  ColorPanel,
  LayersPanel,
  OpacitySlider,
  PanelSlab,
  SizeSlider,
} from "./panels";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { buttonClasses } from "@/components/ui/button";
import { menuClasses } from "@/components/ui/menu";
import { MessageCard } from "@/components/ui/message-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

const ROLE_LABEL = { owner: "Owner", editor: "Can edit", viewer: "View only" } as const;

async function uploadThumbnail(projectId: string, body: Blob) {
  const res = await fetch(`/api/projects/${projectId}/thumbnail`, {
    method: "PUT",
    headers: { "content-type": body.type },
    body,
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`thumbnail upload failed (${res.status})`);
  ProjectResponse.parse(await res.json());
}

const TOOLS: { id: ToolId & ShortcutId; label: string; icon: typeof Brush }[] = [
  { id: "brush", label: "Brush", icon: Brush },
  { id: "eraser", label: "Eraser", icon: Eraser },
  { id: "lasso", label: "Lasso fill", icon: Lasso },
  { id: "fill", label: "Paint bucket", icon: PaintBucket },
  { id: "eyedropper", label: "Eyedropper", icon: Pipette },
  { id: "hand", label: "Move view", icon: Hand },
];

type Sheet = "brush" | "color" | "layers" | null;

/** A canvas opened inside a draw-together room. */
export type WorkspaceRoom = {
  roomId: string;
  connection: RoomConnection | null;
  /** Name and colour of a participant. Must be stable: the studio keeps the first one. */
  person: (userId: string) => { name: string; color: string } | null;
  /** Why drawing is paused here right now (not your turn, game paused…), or null. */
  lock: string | null;
  /** The room bar, shown under the top bar. */
  bar?: ReactNode;
  /** Anything floating above the canvas (the side-by-side viewer); a function gets the studio. */
  children?: ReactNode | ((studio: Studio) => ReactNode);
  /** Width (px) kept free on the right on tablets and desktops, e.g. for the viewer. */
  reserveRight?: number;
  /** Where the back arrow goes (default: your canvases). */
  backHref?: string;
};

/**
 * The drawing workspace: a calm studio around the WebGL canvas.
 * - Phones (< 768 px): top bar, a brush strip and a bottom dock; colour, layers and brush
 *   settings open as sheets.
 * - Tablets (768–1023 px): left tool rail, floating options pill, panels on demand.
 * - Desktops (≥ 1024 px): the same, with the Colour and Layers column always shown.
 */
export function WorkspaceShell({
  project,
  userId,
  room,
}: {
  project: ProjectDTO;
  userId: string;
  room?: WorkspaceRoom;
}) {
  const qc = useQueryClient();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const [studio] = useState(
    () =>
      new Studio({
        project,
        userId,
        onThumbnail: async (blob) => {
          await uploadThumbnail(project.id, blob);
          await qc.invalidateQueries({ queryKey: projectKeys.all });
        },
        room: room
          ? {
              roomId: room.roomId,
              connection: room.connection,
              person: room.person,
            }
          : undefined,
      }),
  );
  const lock = room?.lock ?? null;
  useEffect(() => {
    studio.setLock(lock);
  }, [studio, lock]);
  const hasBar = Boolean(room?.bar);
  const reserveRight = room?.reserveRight ?? 0;
  const state = useSyncExternalStore(studio.subscribe, studio.getState, studio.getState);
  const [presets, setPresets] = useState<readonly Engine.BrushPreset[]>([]);
  const [sheet, setSheet] = useState<Sheet>(null);
  // Tablets (768–1023 px) start with panels tucked away; ≥ 1024 px always shows them.
  const [panelsOpen, setPanelsOpen] = useState(false);
  const brushy = state.tool === "brush" || state.tool === "eraser";

  // Tell "fit" which screen areas the floating UI covers.
  useEffect(() => {
    const update = () => {
      const w = window.innerWidth;
      // The room bar sits under the top bar.
      const top = hasBar ? 130 : 68;
      if (w < 768) studio.setInsets({ top, right: 8, bottom: 124, left: 8 });
      else
        studio.setInsets({
          top,
          right: (w >= 1024 || panelsOpen ? (w >= 1600 ? 360 : 320) : 12) + reserveRight,
          bottom: 72,
          left: 72,
        });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [studio, panelsOpen, hasBar, reserveRight]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    let notifierCleanup: (() => void) | null = null;
    const notifier = createDrawingStartedNotifier({
      alreadyStarted: project.drawingStartedAt !== null,
      send: () => projectsApi.markDrawingStarted(project.id),
    });
    const params = new URLSearchParams(window.location.search);
    if (params.get("perf") === "1") studio.enablePerf();
    if (params.get("e2e") === "1") {
      const budget = Number(params.get("budget"));
      studio.enableTestHandle(budget > 0 ? budget : undefined);
    }
    let cancelled = false;
    studio.setOverlay(overlayRef.current);
    studio.setLiveOverlay(liveRef.current);
    void studio.start(canvas).then(async () => {
      // A newer mount (React Strict Mode remounts in development) owns the studio now.
      if (cancelled) return;
      const { engine, store, persistence } = studio.internals;
      if (engine) setPresets(engine.BRUSH_PRESETS);
      if (store && persistence) {
        notifierCleanup = syncDrawingStarted(persistence, store, notifier, {
          canEdit: project.role !== "viewer",
        });
      }
    });
    void projectsApi
      .markOpened(project.id)
      .catch(() => {})
      .then(() => qc.invalidateQueries({ queryKey: projectKeys.all }));
    // Leaving the page: flush the local save first (the browser may still cut it short).
    const flush = () => void studio.internals.persistence?.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", flush);
      notifierCleanup?.();
      notifier.dispose();
      void studio.dispose();
    };
    // One studio per page; it restarts cleanly if React remounts this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toolLabel = useMemo(() => TOOLS.find((t) => t.id === state.tool)?.label, [state.tool]);

  return (
    <HintProvider>
      <div
        className="fixed inset-0 overflow-hidden bg-[#e9e9f1] text-fg select-none"
        data-testid="workspace"
        data-status={state.status}
        data-tool={state.tool}
      >
        <canvas
          ref={canvasRef}
          data-testid="artboard"
          aria-label={`${project.name}: drawing canvas, ${project.canvasWidth} by ${project.canvasHeight} pixels. Current tool: ${toolLabel}.`}
          role="img"
          className={cn(
            "absolute inset-0 h-full w-full touch-none",
            state.tool === "hand" || state.spacePan
              ? "cursor-grab active:cursor-grabbing"
              : state.blocked && brushy
                ? "cursor-not-allowed"
                : "cursor-crosshair",
          )}
        />
        {/* Other people's strokes in progress (rooms); never receives input. */}
        <canvas
          ref={liveRef}
          aria-hidden
          data-testid="live-overlay"
          className="pointer-events-none absolute inset-0 z-[3] h-full w-full"
        />
        {/* Tool previews (lasso outline) drawn above the artwork; never receives input. */}
        <canvas
          ref={overlayRef}
          aria-hidden
          className="pointer-events-none absolute inset-0 z-[4] h-full w-full"
        />
        <BrushCursor studio={studio} canvasRef={canvasRef} />
        <CanvasHome studio={studio} />

        {/* Save state for tests and tooling only; problems are shown by the notices. */}
        <span hidden data-testid="save-status" data-state={state.save} />
        <TopBar
          studio={studio}
          state={state}
          project={project}
          backHref={room?.backHref}
          showRole={!room}
        />
        {room?.bar && (
          <div className="pointer-events-none absolute inset-x-3 top-[74px] z-20 flex justify-center">
            {room.bar}
          </div>
        )}
        {typeof room?.children === "function" ? room.children(studio) : room?.children}

        {/* Tool rail: tablet and desktop */}
        <nav
          aria-label="Tools"
          className="absolute top-1/2 left-3 z-10 hidden -translate-y-1/2 flex-col items-center gap-1 rounded-full bg-paper p-1.5 md:flex [@media(max-height:560px)]:top-[76px] [@media(max-height:560px)]:translate-y-0 [@media(max-height:560px)]:gap-0"
        >
          {TOOLS.map((t) => (
            <ToolButton key={t.id} studio={studio} state={state} tool={t} />
          ))}
          <div className="my-1 h-px w-6 bg-midnight/10" aria-hidden />
          <Popover.Root>
            <Popover.Anchor asChild>
              <div className="p-0.5">
                <ColorPair
                  state={state}
                  studio={studio}
                  onOpen={() => document.getElementById("color-popover-trigger")?.click()}
                />
              </div>
            </Popover.Anchor>
            <Popover.Trigger id="color-popover-trigger" className="sr-only" tabIndex={-1}>
              Pick a colour
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="right"
                align="center"
                sideOffset={12}
                collisionPadding={12}
                aria-label="Colour picker"
                className="z-40 w-[288px] origin-(--radix-popover-content-transform-origin) rounded-card bg-paper p-4 outline-none data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]"
              >
                <ColorPanel studio={studio} state={state} bare />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </nav>

        {/* Options for the current tool: tablet and desktop */}
        <div className="pointer-events-none absolute inset-x-[84px] bottom-3 z-10 hidden justify-center min-[1600px]:right-[372px] md:flex lg:right-[332px]">
          <ToolOptions studio={studio} state={state} presets={presets} />
        </div>

        {/* Panels: right column on large screens (collapsible on tablets) */}
        <aside
          aria-label="Panels"
          className={cn(
            "absolute top-20 right-3 bottom-3 z-10 hidden w-[300px] flex-col gap-3 overflow-y-auto overscroll-contain pb-1 min-[1600px]:w-[340px] lg:flex",
            panelsOpen && "md:flex",
          )}
        >
          <ColorPanel studio={studio} state={state} />
          <LayersPanel studio={studio} state={state} />
        </aside>
        <button
          type="button"
          onClick={() => setPanelsOpen((v) => !v)}
          aria-expanded={panelsOpen}
          aria-label={panelsOpen ? "Hide panels" : "Show panels"}
          className={iconButtonClasses({
            className:
              "absolute right-3 bottom-3 z-20 hidden bg-midnight text-paper hover:bg-midnight md:flex lg:hidden",
          })}
        >
          {panelsOpen ? <X size={20} /> : <SlidersHorizontal size={20} />}
        </button>

        <Notices studio={studio} state={state} project={project} />
        <PerfHud studio={studio} />

        {/* Phone: brush strip + bottom dock + sheets */}
        <div className="absolute inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-20 flex flex-col gap-2 md:hidden">
          {brushy && !state.readOnly && (
            <div
              data-testid="brush-strip"
              className="flex items-center gap-2 rounded-full bg-paper p-1.5 pr-2"
            >
              <BrushMenu studio={studio} state={state} presets={presets} />
              <SizeSlider studio={studio} state={state} compact />
              <button
                type="button"
                aria-label="Brush settings"
                onClick={() => setSheet("brush")}
                className={iconButtonClasses({ className: "max-[359px]:size-9" })}
              >
                <SlidersHorizontal size={16} />
              </button>
            </div>
          )}
          {state.tool === "fill" && !state.readOnly && (
            <div
              data-testid="fill-strip"
              className="flex items-center gap-2 rounded-full bg-paper p-1.5 pr-2"
            >
              <FillStylePicker studio={studio} state={state} compact />
              <span className="flex-1" />
              {state.filling && <Spinner size={16} className="text-dim" />}
              <button
                type="button"
                aria-label="Fill settings"
                onClick={() => setSheet("brush")}
                className={iconButtonClasses({ className: "max-[359px]:size-9" })}
              >
                <SlidersHorizontal size={16} />
              </button>
            </div>
          )}
          <nav
            aria-label="Tools"
            className="flex items-center justify-between gap-0.5 rounded-full bg-paper p-1.5"
          >
            {TOOLS.map((t) => (
              <ToolButton key={t.id} studio={studio} state={state} tool={t} compact />
            ))}
            <div className="h-6 w-px shrink-0 bg-midnight/10" aria-hidden />
            <ColorPair state={state} studio={studio} size="sm" onOpen={() => setSheet("color")} />
            <DockButton
              label="Layers"
              onClick={() => setSheet("layers")}
              icon={<Layers size={18} />}
            />
          </nav>
        </div>
        {sheet && (
          <div
            className="absolute inset-0 z-30 md:hidden"
            role="dialog"
            aria-modal="true"
            aria-label={sheetTitle(sheet)}
          >
            <button
              type="button"
              aria-label="Close"
              className="absolute inset-0 bg-midnight/30"
              onClick={() => setSheet(null)}
            />
            <div className="absolute inset-x-0 bottom-0 max-h-[80dvh] overflow-y-auto rounded-t-slab bg-daylight p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
              <div className="flex justify-end p-1">
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setSheet(null)}
                  className={iconButtonClasses({ variant: "paper" })}
                >
                  <X size={18} />
                </button>
              </div>
              {sheet === "brush" && state.tool === "fill" && (
                <PanelSlab title="Paint bucket">
                  <div className="space-y-4">
                    <FillStylePicker studio={studio} state={state} />
                    <FillSettingsFields studio={studio} state={state} />
                  </div>
                </PanelSlab>
              )}
              {sheet === "brush" && state.tool !== "fill" && (
                <PanelSlab title="Brush">
                  <div className="space-y-4">
                    <BrushMenu studio={studio} state={state} presets={presets} />
                    <SizeSlider studio={studio} state={state} />
                    <OpacitySlider studio={studio} state={state} />
                  </div>
                </PanelSlab>
              )}
              {sheet === "color" && <ColorPanel studio={studio} state={state} />}
              {sheet === "layers" && <LayersPanel studio={studio} state={state} />}
            </div>
          </div>
        )}

        {state.status === "loading" && (
          // Under the bars and panels (they're usable at once): the artboard's shape at its
          // real proportions while the drawing loads, then the canvas takes its place.
          <div
            aria-busy="true"
            className="absolute inset-0 z-[5] flex flex-col items-center justify-center gap-5 bg-[#e9e9f1] p-24 max-md:px-6 max-md:pb-44 lg:pr-[340px]"
          >
            <Skeleton
              tone="paper"
              className="max-h-[70%] w-full max-w-3xl rounded-none"
              style={{ aspectRatio: `${project.canvasWidth} / ${project.canvasHeight}` }}
            />
            <p
              role="status"
              className="flex items-center gap-3 rounded-full bg-paper px-5 py-3 text-sm font-semibold"
            >
              <Spinner size={18} /> Opening your canvas…
            </p>
          </div>
        )}
        {(state.status === "unsupported" || state.status === "error") && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-[#e9e9f1] p-4">
            <MessageCard
              as="h2"
              role="alert"
              art={<AlertTriangle size={28} className="text-tangerine" aria-hidden />}
              title={
                state.status === "unsupported"
                  ? "This browser can't draw here"
                  : "Something went wrong opening this canvas"
              }
              actions={
                <>
                  {state.status === "error" && (
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className={buttonClasses({ variant: "secondary" })}
                    >
                      Reload
                    </button>
                  )}
                  <Link href="/canvas" className={buttonClasses()}>
                    Back to your canvases
                  </Link>
                </>
              }
            >
              {state.status === "unsupported"
                ? "DrawTogether needs WebGL 2. Try an up-to-date Chrome, Edge, Firefox or Safari, or turn on hardware acceleration."
                : // The studio's own explanations start with "Couldn't"; anything else is a
                  // technical message, so a plain sentence instead.
                  state.error?.startsWith("Couldn't")
                  ? state.error
                  : "Your artwork hasn't been changed. Reload the page to try again."}
            </MessageCard>
          </div>
        )}
      </div>
    </HintProvider>
  );
}

const sheetTitle = (s: NonNullable<Sheet>) =>
  s === "brush" ? "Tool settings" : s === "color" ? "Colour" : "Layers";

/* --------------------------------------------------------------- tool options */

function ToolOptions({
  studio,
  state,
  presets,
}: {
  studio: Studio;
  state: StudioState;
  presets: readonly Engine.BrushPreset[];
}) {
  const brushy = state.tool === "brush" || state.tool === "eraser";
  const hint =
    state.tool === "lasso"
      ? "Draw around an area to fill it with the current colour"
      : state.tool === "eyedropper"
        ? "Click to pick a colour · Alt+click for the second colour"
        : state.tool === "hand"
          ? "Drag to move the view · pinch or ⌘+scroll to zoom"
          : null;
  if (state.readOnly) return null;
  return (
    <div
      data-testid="tool-options"
      className="pointer-events-auto flex h-14 w-full max-w-[560px] min-w-0 items-center gap-3 rounded-full bg-paper p-2 pr-4"
    >
      {(state.tool === "lasso" || state.tool === "fill") && (
        <ColorPair state={state} studio={studio} size="sm" />
      )}
      {state.tool === "fill" ? (
        <FillOptionsBar studio={studio} state={state} />
      ) : brushy ? (
        <>
          <BrushMenu studio={studio} state={state} presets={presets} />
          <SizeSlider studio={studio} state={state} compact />
          <OpacitySlider studio={studio} state={state} compact />
        </>
      ) : (
        <p className="truncate px-3 text-[13px] font-semibold text-dim">{hint}</p>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- top bar */

function TopBar({
  studio,
  state,
  project,
  backHref = "/canvas",
  showRole = true,
}: {
  studio: Studio;
  state: StudioState;
  project: ProjectDTO;
  backHref?: string;
  /** Rooms show just the name and size (everyone there draws). */
  showRole?: boolean;
}) {
  const [exportOpen, setExportOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const ready = state.status === "ready";
  // Page-level shortcuts (the studio handles the drawing ones).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) ||
          t.closest('[role="dialog"]'))
      )
        return;
      const id = matchShortcut(comboFromEvent(e), shortcutStore.get());
      if (id === "export" && ready) {
        e.preventDefault();
        setExportOpen(true);
      } else if (id === "shortcuts") {
        e.preventDefault();
        setKeysOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready]);
  return (
    <header className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="pointer-events-auto flex max-w-full min-w-0 items-center gap-1 rounded-full bg-paper p-1.5 pr-4">
          <Link
            href={backHref}
            aria-label="Back to your canvases"
            className={iconButtonClasses({ variant: "soft" })}
          >
            <ArrowLeft size={18} />
          </Link>
          <div className="ml-1 min-w-0">
            <h1
              className="truncate text-[15px] leading-tight font-bold"
              data-testid="workspace-title"
            >
              {project.name}
            </h1>
            <p className="truncate text-[12px] text-dim tabular-nums max-sm:hidden">
              {formatDimensions(project.canvasWidth, project.canvasHeight)} px
              {showRole && (
                <>
                  {" · "}
                  <span>{ROLE_LABEL[project.role]}</span>
                </>
              )}
            </p>
          </div>
        </div>
      </div>

      <div className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-full bg-paper p-1.5">
        <BarButton
          label="Undo"
          shortcut="undo"
          onClick={() => studio.undo()}
          disabled={!state.canUndo}
          icon={<Undo2 size={18} />}
        />
        <BarButton
          label="Redo"
          shortcut="redo"
          onClick={() => studio.redo()}
          disabled={!state.canRedo}
          icon={<Redo2 size={18} />}
        />
        <div className="mx-0.5 h-6 w-px bg-midnight/10" aria-hidden />
        <ZoomMenu studio={studio} state={state} />
        <BarButton
          label="Fit to screen"
          shortcut="fit"
          onClick={() => studio.fit()}
          icon={<Maximize size={18} />}
          className="max-[400px]:hidden"
        />
        <div className="mx-0.5 h-6 w-px bg-midnight/10" aria-hidden />
        <BarButton
          label="Export image"
          shortcut="export"
          onClick={() => setExportOpen(true)}
          disabled={state.status !== "ready"}
          icon={<Download size={18} />}
        />
      </div>
      {/* Bottom-left corner, out of the way of drawing (keyboards only: hidden on phones). */}
      {/* Same padding and button size as the tool rail above it. */}
      <div className="pointer-events-auto fixed bottom-3 left-3 z-20 rounded-full bg-paper p-1.5 max-md:hidden">
        <BarButton
          label="Keyboard shortcuts"
          shortcut="shortcuts"
          testId="shortcuts-button"
          side="right"
          onClick={() => setKeysOpen(true)}
          icon={<Keyboard size={20} />}
        />
      </div>
      {keysOpen && <ShortcutsDialog open={keysOpen} onOpenChange={setKeysOpen} />}
      {exportOpen && (
        <ExportDialog
          open={exportOpen}
          onOpenChange={setExportOpen}
          studio={studio}
          name={project.name}
          width={project.canvasWidth}
          height={project.canvasHeight}
        />
      )}
    </header>
  );
}

function ZoomMenu({ studio, state }: { studio: Studio; state: StudioState }) {
  const presets = [0.25, 0.5, 1, 2, 4];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label="Zoom"
        data-testid="zoom-level"
        className="h-10 min-w-14 rounded-full px-2.5 text-[13px] font-semibold tabular-nums hover:bg-daylight"
      >
        {Math.round(state.zoom * 100)}%
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} className={menuClasses.content}>
          <DropdownMenu.Item
            className={menuClasses.item}
            onSelect={(e) => {
              e.preventDefault();
              studio.zoomBy(1);
            }}
          >
            <ZoomIn size={15} aria-hidden /> <span className="flex-1">Zoom in</span>
            <kbd className="text-paper/60">⌘+</kbd>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menuClasses.item}
            onSelect={(e) => {
              e.preventDefault();
              studio.zoomBy(-1);
            }}
          >
            <ZoomOut size={15} aria-hidden /> <span className="flex-1">Zoom out</span>
            <kbd className="text-paper/60">⌘−</kbd>
          </DropdownMenu.Item>
          <DropdownMenu.Separator className={menuClasses.separator} />
          <DropdownMenu.Item className={menuClasses.item} onSelect={() => studio.fit()}>
            <span className="flex-1">Fit to screen</span>
            <kbd className="text-paper/60">⌘0</kbd>
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuClasses.item} onSelect={() => studio.actualSize()}>
            <span className="flex-1">Actual pixels</span>
            <kbd className="text-paper/60">⌘1</kbd>
          </DropdownMenu.Item>
          <DropdownMenu.Separator className={menuClasses.separator} />
          {presets.map((z) => (
            <DropdownMenu.Item
              key={z}
              className={menuClasses.item}
              onSelect={() => studio.zoomTo(z)}
            >
              {z * 100}%
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function BarButton({
  label,
  onClick,
  icon,
  disabled,
  className,
  shortcut,
  testId,
  side,
}: {
  label: string;
  onClick: () => void;
  icon: React.ReactNode;
  disabled?: boolean;
  className?: string;
  /** Shows the action's keys in the hint and the accessible name. */
  shortcut?: ShortcutId;
  testId?: string;
  side?: "top" | "right" | "bottom" | "left";
}) {
  const combo = useShortcut(shortcut);
  return (
    <Hint label={label} shortcut={shortcut} side={side}>
      <button
        type="button"
        aria-label={combo ? `${label} (${comboText(combo)})` : label}
        onClick={onClick}
        disabled={disabled}
        data-testid={testId}
        className={cn(iconButtonClasses(), className)}
      >
        {icon}
      </button>
    </Hint>
  );
}

/* ------------------------------------------------------------------ tools */

function ToolButton({
  studio,
  state,
  tool,
  compact,
}: {
  studio: Studio;
  state: StudioState;
  tool: (typeof TOOLS)[number];
  compact?: boolean;
}) {
  const active = state.tool === tool.id;
  const Icon = tool.icon;
  const disabled = state.readOnly && tool.id !== "hand";
  const combo = useShortcut(tool.id);
  return (
    <Hint label={tool.label} shortcut={tool.id} side={compact ? "top" : "right"}>
      <button
        type="button"
        aria-label={combo ? `${tool.label} (${comboText(combo)})` : tool.label}
        aria-pressed={active}
        disabled={disabled}
        onClick={() => studio.setTool(tool.id)}
        className={cn(
          "flex shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-30",
          compact ? "size-11 max-[359px]:size-9" : "size-11 [@media(max-height:560px)]:size-9",
          active ? "bg-midnight text-sunshine" : "hover:bg-daylight",
        )}
      >
        <Icon size={20} />
      </button>
    </Hint>
  );
}

function DockButton({
  label,
  onClick,
  icon,
}: {
  label: string;
  onClick: () => void;
  icon: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={iconButtonClasses({ className: "max-[359px]:size-9" })}
    >
      {icon}
    </button>
  );
}

/* ---------------------------------------------------------------- notices */

/** Above this, drawing and opening get noticeably slower on phones and older laptops. */
const LARGE_CANVAS_PIXELS = 16_777_216; // 4096 × 4096

function Notices({
  studio,
  state,
  project,
}: {
  studio: Studio;
  state: StudioState;
  project: ProjectDTO;
}) {
  const [penDismissed, setPenDismissed] = useState(false);
  const [largeDismissed, setLargeDismissed] = useState(false);
  const [problemDismissed, setProblemDismissed] = useState<string | null>(null);
  const items: { key: string; text: string; tone: "info" | "warn"; dismiss?: () => void }[] = [];
  if (state.status === "ready" && state.save === "memory-only")
    items.push({
      key: "mem",
      tone: "warn",
      text: "This browser can't store drawings, so nothing you draw here is saved. Use a regular (non-private) window.",
    });
  if (state.status === "ready" && state.save === "error")
    items.push({
      key: "err",
      tone: "warn",
      text: "Couldn't save on this device. Free some storage space; your drawing stays open while you do.",
    });
  if (
    state.status === "ready" &&
    !largeDismissed &&
    project.canvasWidth * project.canvasHeight > LARGE_CANVAS_PIXELS
  )
    items.push({
      key: "large",
      tone: "info",
      text: "Large canvas: zooming out and undoing can be slower on phones and older computers.",
      dismiss: () => setLargeDismissed(true),
    });
  if (state.penNotice && !penDismissed)
    items.push({
      key: "pen",
      tone: "info",
      text: "Pen pressure unavailable: this pen or browser doesn't report pressure, so lines keep an even width.",
      dismiss: () => setPenDismissed(true),
    });
  if (state.status === "ready" && state.sync === "pending")
    items.push({
      key: "sync",
      tone: "info",
      text: project.roomId
        ? "Reconnecting… what you draw is kept here and shared when you're back online."
        : "Offline: your drawing is saved on this device and goes online when you're back.",
    });
  if (state.toolNotice)
    items.push({
      key: "tool",
      tone: "warn",
      text: state.toolNotice,
      dismiss: () => studio.dismissToolNotice(),
    });
  if (state.syncProblem && problemDismissed !== state.syncProblem)
    items.push({
      key: "sync-problem",
      tone: "warn",
      text: `${state.syncProblem}. That change stays on this device only.`,
      dismiss: () => setProblemDismissed(state.syncProblem),
    });
  if (
    state.status === "ready" &&
    state.blocked &&
    state.tool !== "hand" &&
    state.tool !== "eyedropper"
  )
    items.push({ key: "blocked", tone: "info", text: blockedText(state.blocked) });
  if (!items.length) return null;
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-[132px] z-20 flex flex-col items-center gap-2 md:bottom-20">
      {items.map((n) => (
        <p
          key={n.key}
          role={n.tone === "warn" ? "alert" : "status"}
          className={cn(
            "pop-in pointer-events-auto flex max-w-lg items-center gap-3 rounded-full py-2.5 pr-2.5 pl-5 text-[13px] font-semibold",
            n.tone === "warn" ? "bg-tangerine text-midnight" : "bg-midnight text-paper",
          )}
        >
          <span className="py-0.5">{n.text}</span>
          {n.dismiss && (
            <button
              type="button"
              aria-label="Dismiss"
              onClick={n.dismiss}
              className={iconButtonClasses({ variant: "dark" })}
            >
              <X size={14} />
            </button>
          )}
        </p>
      ))}
    </div>
  );
}

const blockedText = (reason: string) =>
  reason === "View only"
    ? "View only: you can look around, but not draw on this canvas."
    : `${reason}. Pick another layer or change it in the Layers panel.`;

/* --------------------------------------------------------------- perf HUD */

/** `?perf=1`: live renderer numbers for testing on real devices. Read-only, no controls. */
function PerfHud({ studio }: { studio: Studio }) {
  const sample = useSyncExternalStore(studio.subscribePerf, studio.getPerf, studio.getPerf);
  if (!sample) return null;
  const s = sample.stats;
  const rows: [string, string][] = [
    ["frames drawn/s", sample.fps.toFixed(0)],
    ["last frame CPU", `${s.lastFrameMs.toFixed(1)} ms`],
    ["tiles", `${s.tilesResident} / ${s.tileBudget}`],
    ["evictions", String(s.evictions)],
    ["cache rebuilds", String(s.cacheRebuilds)],
    ["stroke buffer", s.strokeFormat ?? "none"],
    ["idle", s.idle ? "yes" : "no"],
    ["status", s.status],
  ];
  return (
    <div
      data-testid="perf-hud"
      aria-label="Performance numbers"
      className="pointer-events-none absolute top-20 left-3 z-30 rounded-2xl bg-midnight/85 px-3 py-2 font-mono text-[11px] leading-5 text-paper md:left-20"
    >
      <p className="max-w-56 truncate text-paper/70">{sample.gpu}</p>
      {rows.map(([k, v]) => (
        <p key={k} className="flex justify-between gap-4">
          <span className="text-paper/70">{k}</span>
          <span>{v}</span>
        </p>
      ))}
    </div>
  );
}
