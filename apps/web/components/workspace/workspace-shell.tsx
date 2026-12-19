"use client";

import Link from "@/components/i18n/link";
import Image from "next/image";
import { usePlanFeatures } from "@/lib/billing/use-features";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type * as Engine from "@drawtogether/engine";
import { lockPageGestures } from "@/lib/drawing/browser-quirks";
import {
  applyUiVisibility,
  tabTogglesUi,
  UI_VISIBILITY_KEY,
  UI_VISIBILITY_VALUES,
  type UiVisibility,
} from "@/lib/drawing/ui-visibility";
import { usePref } from "@/lib/use-pref";
import { DropdownMenu, Popover } from "radix-ui";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpDown,
  Brush,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Ellipsis,
  Copy,
  CopyPlus,
  Scissors,
  ImagePlus,
  RotateCcw,
  RotateCw,
  SquareDashedMousePointer,
  Spline,
  Trash,
  Eraser,
  Hand,
  Keyboard,
  Lasso,
  PaintBucket,
  PanelLeft,
  Layers,
  Square,
  Slash,
  Triangle,
  Pentagon,
  Download,
  Eye,
  EyeOff,
  Maximize,
  Navigation2,
  Pipette,
  Redo2,
  SlidersHorizontal,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { createDrawingStartedNotifier, syncDrawingStarted } from "@/lib/drawing/drawing-started";
import {
  IMAGE_LAYER_BLOCK,
  Studio,
  type FillSettings,
  type StudioState,
  type ToolId,
} from "@/lib/drawing/studio";
import { hex } from "@/lib/drawing/color";
import { nearFullNotice } from "@/lib/drawing/canvas-sync";
import { CanvasHome } from "./canvas-home";
import { PaintCover } from "./paint-cover";
import { CheckpointDialog } from "./checkpoint-dialog";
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
import {
  FILL_STYLES,
  FillOptionsBar,
  FillSettingsFields,
  FillStylePicker,
  StyleSwatch,
} from "./fill-options";
import { BrushCursor } from "./brush-cursor";
import {
  BrushFamilyItems,
  BrushMenu,
  BrushPresetItems,
  ColorPair,
  ColorPanel,
  LayersPanel,
  OpacitySlider,
  PenFeelControl,
  PanelSlab,
  SizeSlider,
  SmoothingSlider,
} from "./panels";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { BottomSheet } from "@/components/ui/bottom-sheet";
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
  { id: "select", label: "Select", icon: SquareDashedMousePointer },
  { id: "brush", label: "Brush", icon: Brush },
  { id: "eraser", label: "Eraser", icon: Eraser },
  { id: "shape", label: "Shapes", icon: Slash },
  { id: "lasso", label: "Lasso fill", icon: Lasso },
  { id: "fill", label: "Paint bucket", icon: PaintBucket },
  { id: "eyedropper", label: "Eyedropper", icon: Pipette },
  { id: "hand", label: "Move view", icon: Hand },
];

const SHAPE_CHOICES: { id: Engine.ShapeKind; label: string; icon: typeof Brush }[] = [
  { id: "line", label: "Line", icon: Slash },
  { id: "rectangle", label: "Rectangle", icon: Square },
  { id: "triangle", label: "Triangle", icon: Triangle },
  { id: "pentagon", label: "Pentagon", icon: Pentagon },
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
  const features = usePlanFeatures(project.id);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const inkAheadRef = useRef<HTMLCanvasElement>(null);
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
  // No page zoom (Safari pinch over the toolbars) or pull-to-refresh while drawing.
  useEffect(() => lockPageGestures(), []);
  useEffect(() => {
    if (features.data) studio.setLayerLimit(features.data.layerLimit);
  }, [studio, features.data]);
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
  // "Hide tools" (the top bar's eye button, or Tab): everything marked data-chrome goes.
  const [ui, setUi] = usePref<UiVisibility>(UI_VISIBILITY_KEY, "shown", UI_VISIBILITY_VALUES);
  const uiHidden = ui === "hidden";
  const toggleUi = () => setUi(uiHidden ? "shown" : "hidden");
  // Before paint, so a change (another tab, or opening a canvas from the list) never flashes.
  useLayoutEffect(() => applyUiVisibility(document.documentElement, ui), [ui]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !tabTogglesUi(e, document.body)) return;
      e.preventDefault();
      setUi(uiHidden ? "shown" : "hidden");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [uiHidden, setUi]);

  // Tell "fit" which screen areas the floating UI covers.
  useEffect(() => {
    const update = () => {
      const w = window.innerWidth;
      // The room bar sits under the top bar.
      const top = hasBar ? 130 : 68;
      if (uiHidden) studio.setInsets({ top, right: 12 + reserveRight, bottom: 12, left: 12 });
      else if (w < 768) studio.setInsets({ top, right: 8, bottom: 124, left: 8 });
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
  }, [studio, panelsOpen, hasBar, reserveRight, uiHidden]);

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
    studio.setInkAhead(inkAheadRef.current);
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

  // Adding pictures: the file picker, dropping files on the canvas, pasting an image.
  const fileRef = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    studio.setImagePicker(() => fileRef.current?.click());
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || ["INPUT", "TEXTAREA"].includes(t.tagName))
      )
        return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      // Something copied with the select tool (Ctrl/⌘+C) is pasted as it was drawn.
      if (studio.pasteFromSystem(e.clipboardData?.getData("text/plain") ?? null, !!file)) {
        e.preventDefault();
        return;
      }
      if (!file) return;
      e.preventDefault();
      void studio.importImage(file);
    };
    window.addEventListener("paste", onPaste);
    return () => {
      studio.setImagePicker(null);
      window.removeEventListener("paste", onPaste);
    };
  }, [studio]);
  const canAddImage = state.status === "ready" && !state.readOnly;
  const hasImageFile = (e: React.DragEvent) => [...e.dataTransfer.types].includes("Files");

  // Right-click menu at the pointer (mouse only: a long press on touch is for drawing).
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const lastPointer = useRef<string>("mouse");

  return (
    <HintProvider>
      <div
        className="fixed inset-0 touch-manipulation overflow-hidden bg-[#e9e9f1] text-fg select-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]"
        data-testid="workspace"
        data-status={state.status}
        data-tool={state.tool}
        onDragOver={(e) => {
          if (!canAddImage || !hasImageFile(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!dropping) setDropping(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDropping(false);
        }}
        onDrop={(e) => {
          setDropping(false);
          if (!canAddImage || !hasImageFile(e)) return;
          e.preventDefault();
          const file = [...e.dataTransfer.files].find((f) => f.type.startsWith("image/"));
          if (file) void studio.importImage(file);
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          data-testid="image-file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void studio.importImage(file);
          }}
        />
        <canvas
          ref={canvasRef}
          data-testid="artboard"
          tabIndex={0}
          aria-label={`${project.name}: drawing canvas, ${project.canvasWidth} by ${project.canvasHeight} pixels. Current tool: ${toolLabel}.`}
          role="img"
          onPointerDown={(e) => {
            lastPointer.current = e.pointerType;
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            if (lastPointer.current !== "mouse" || state.status !== "ready") return;
            setMenuAt({ x: e.clientX, y: e.clientY });
          }}
          className={cn(
            "absolute inset-0 h-full w-full touch-none",
            state.tool === "hand" || state.spacePan
              ? "cursor-grab active:cursor-grabbing"
              : state.blocked &&
                  (brushy ||
                    state.tool === "shape" ||
                    state.tool === "lasso" ||
                    state.tool === "fill")
                ? "cursor-not-allowed"
                : state.tool === "select"
                  ? "cursor-default"
                  : "cursor-crosshair",
          )}
        />
        {menuAt && (
          <CanvasMenu studio={studio} state={state} at={menuAt} onClose={() => setMenuAt(null)} />
        )}
        {dropping && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-3 z-[25] flex items-center justify-center rounded-slab border-2 border-dashed border-midnight/40 bg-paper/50"
          >
            <p className="flex items-center gap-2 rounded-full bg-midnight px-5 py-3 text-sm font-semibold text-paper">
              <ImagePlus size={18} aria-hidden /> Drop to add the image as a new layer
            </p>
          </div>
        )}
        {state.importing && (
          <p
            role="status"
            className="pointer-events-none absolute top-[74px] left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-midnight px-4 py-2 text-[13px] font-semibold text-paper"
          >
            <Spinner size={14} /> Adding image…
          </p>
        )}
        {/* Other people's strokes in progress (rooms); never receives input. */}
        <canvas
          ref={liveRef}
          aria-hidden
          data-testid="live-overlay"
          className="pointer-events-none absolute inset-0 z-[3] h-full w-full"
        />
        {/* Predicted ink: a short line ahead of your own stroke, never stored; no input. */}
        <canvas
          ref={inkAheadRef}
          aria-hidden
          data-testid="ink-ahead"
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
          uiHidden={uiHidden}
          onToggleUi={toggleUi}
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
          data-chrome
          className="absolute top-1/2 left-3 z-10 hidden -translate-y-1/2 flex-col items-center gap-1 rounded-full bg-paper p-1.5 md:flex [@media(max-height:560px)]:top-[76px] [@media(max-height:560px)]:translate-y-0 [@media(max-height:560px)]:gap-0"
        >
          {TOOLS.map((t) => (
            <ToolButton key={t.id} studio={studio} state={state} tool={t} presets={presets} />
          ))}
          <div
            className="my-1 h-px w-6 bg-midnight/10 [@media(max-height:440px)]:my-0.5!"
            aria-hidden
          />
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
        <div
          data-chrome
          className="pointer-events-none absolute inset-x-[84px] bottom-3 z-10 hidden justify-center min-[1600px]:right-[372px] md:flex lg:right-[332px]"
        >
          <ToolOptions studio={studio} state={state} presets={presets} />
        </div>

        {/* Panels: right column on large screens (collapsible on tablets) */}
        <aside
          aria-label="Panels"
          data-chrome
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
          data-chrome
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
        {project.roomId && (
          <div data-chrome className="absolute bottom-3 left-3 z-30 max-md:bottom-44">
            <CheckpointDialog project={project} />
          </div>
        )}
        <PerfHud studio={studio} />

        {/* Phone: brush strip + bottom dock + sheets */}
        <div
          data-chrome
          className="absolute inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-20 flex flex-col gap-2 md:hidden"
        >
          {brushy && !state.readOnly && (
            <div
              data-testid="brush-strip"
              className="@container/bar flex items-center gap-2 rounded-full bg-paper p-1.5 pr-2"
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
          {state.tool === "shape" && !state.readOnly && (
            <div className="flex max-w-full items-center gap-2 overflow-x-auto rounded-panel bg-paper p-2">
              <ShapeOptions studio={studio} state={state} />
            </div>
          )}
          {state.tool === "select" && !state.readOnly && (
            <div className="flex justify-center">
              <SelectOptions studio={studio} state={state} compact />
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
          <PhoneDock
            studio={studio}
            state={state}
            presets={presets}
            onColor={() => setSheet("color")}
            onLayers={() => setSheet("layers")}
          />
        </div>
        {sheet && (
          <div className="md:hidden">
            <BottomSheet title={sheetTitle(sheet)} onClose={() => setSheet(null)}>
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
                    {state.tool === "eraser" && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="px-1 text-[12px] font-semibold">Erases</span>
                        <EraseReach studio={studio} state={state} wide />
                      </div>
                    )}
                    <SmoothingSlider studio={studio} state={state} />
                    <PenFeelControl studio={studio} state={state} />
                  </div>
                </PanelSlab>
              )}
              {sheet === "color" && <ColorPanel studio={studio} state={state} />}
              {sheet === "layers" && <LayersPanel studio={studio} state={state} />}
            </BottomSheet>
          </div>
        )}

        <PaintCover
          studio={studio}
          painting={state.painting}
          width={project.canvasWidth}
          height={project.canvasHeight}
          thumbnailUrl={project.thumbnailUrl}
        />
        {state.status === "loading" && (
          // Under the bars and panels (they're usable at once): the artboard's shape at its
          // real proportions while the drawing loads, then the canvas takes its place.
          <div
            aria-busy="true"
            className="absolute inset-0 z-[5] flex flex-col items-center justify-center gap-5 bg-[#e9e9f1] p-24 max-md:px-6 max-md:pb-44 lg:pr-[340px]"
          >
            <div
              data-testid="canvas-preview"
              className="relative max-h-[70%] w-full max-w-3xl"
              style={{ aspectRatio: `${project.canvasWidth} / ${project.canvasHeight}` }}
            >
              {project.thumbnailUrl ? (
                <Image
                  src={project.thumbnailUrl}
                  alt="Last saved canvas preview; full artwork is still loading"
                  fill
                  unoptimized
                  sizes="(max-width: 768px) 90vw, 768px"
                  className="object-contain"
                />
              ) : (
                <Skeleton tone="paper" className="h-full w-full rounded-none" />
              )}
            </div>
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
                ? "CanvasTogether needs WebGL 2. Try an up-to-date Chrome, Edge, Firefox or Safari, or turn on hardware acceleration."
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
          ? "Drag to move · pinch or ⌘+scroll to zoom · twist to turn"
          : null;
  if (state.readOnly) return null;
  return (
    <div
      data-testid="tool-options"
      className="@container/bar pointer-events-auto flex h-14 w-full max-w-[720px] min-w-0 items-center gap-3 rounded-full bg-paper p-2 pr-2 @max-[600px]/bar:gap-2"
    >
      {(state.tool === "lasso" || state.tool === "fill") && (
        <ColorPair state={state} studio={studio} size="sm" />
      )}
      {state.tool === "select" ? (
        <SelectOptions studio={studio} state={state} />
      ) : state.tool === "shape" ? (
        <ShapeOptions studio={studio} state={state} />
      ) : state.tool === "fill" ? (
        <FillOptionsBar studio={studio} state={state} />
      ) : brushy ? (
        <>
          <BrushMenu studio={studio} state={state} presets={presets} />
          <SizeSlider studio={studio} state={state} compact quiet={state.tool === "eraser"} />
          <OpacitySlider studio={studio} state={state} compact quiet={state.tool === "eraser"} />
          {state.tool === "eraser" && <EraseReach studio={studio} state={state} />}
          <SmoothingButton studio={studio} state={state} />
        </>
      ) : (
        <p className="truncate px-3 text-[13px] font-semibold text-dim">{hint}</p>
      )}
    </div>
  );
}

function ShapeOptions({ studio, state }: { studio: Studio; state: StudioState }) {
  const shape = SHAPE_CHOICES.find((s) => s.id === state.shapeKind)!;
  const Icon = shape.icon;
  return (
    <>
      <ColorPair state={state} studio={studio} size="sm" />
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          aria-label={`Shape type: ${shape.label}`}
          title="Drag to draw, then draw again. Shift constrains proportions/angles. V selects the last shape to move, resize or rotate."
          className="flex h-10 shrink-0 items-center gap-2 rounded-full bg-daylight px-3 text-[13px] font-semibold hover:bg-elev"
        >
          <Icon size={18} aria-hidden />
          {shape.label}
          <ChevronDown size={14} aria-hidden />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={8}
            collisionPadding={8}
            className={cn(menuClasses.content, "w-60")}
          >
            <ToolTypes studio={studio} state={state} tool="shape" presets={[]} />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <button
        type="button"
        aria-label="Filled shape"
        aria-pressed={state.shapeFilled}
        disabled={state.shapeKind === "line"}
        onClick={() => studio.setShape({ shapeFilled: !state.shapeFilled })}
        className={cn(
          "h-10 shrink-0 rounded-full px-3 text-sm font-semibold disabled:opacity-40",
          state.shapeFilled ? "bg-midnight text-paper" : "bg-daylight",
        )}
      >
        {state.shapeFilled ? "Filled" : "Outline"}
      </button>
      <label className="flex shrink-0 items-center gap-1 text-xs font-semibold">
        Width
        <input
          aria-label="Shape line width"
          type="number"
          min={0.25}
          max={100}
          step={0.25}
          value={state.shapeWidth}
          onChange={(e) => studio.setShape({ shapeWidth: e.target.valueAsNumber })}
          className="h-10 w-14 rounded-full bg-daylight px-2"
        />
      </label>
    </>
  );
}

/**
 * The eraser's reach: the selected layer only (the default) or every visible, unlocked layer
 * at once (one undo step). The same switch as the select tool's.
 */
export function EraseReach({
  studio,
  state,
  wide,
}: {
  studio: Studio;
  state: StudioState;
  wide?: boolean;
}) {
  return (
    <ReachSwitch
      label="Eraser erases"
      testId="erase-reach"
      value={state.eraseAll ? "all" : "layer"}
      onChange={(v) => studio.setEraseAll(v === "all")}
      tight={!wide}
    />
  );
}

/**
 * Line smoothing in the brush bar: a small button showing how strong it is, opening a slider.
 * Off: the button goes quiet.
 */
function SmoothingButton({ studio, state }: { studio: Studio; state: StudioState }) {
  const on = state.smoothing > 0;
  return (
    <Popover.Root>
      <Hint label="Line smoothing" side="top">
        <Popover.Trigger
          data-testid="smoothing-button"
          aria-label={`Line smoothing: ${on ? `${Math.round(state.smoothing * 100)}%` : "off"}`}
          className={cn(
            "flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold tabular-nums transition-colors",
            on ? "bg-daylight text-midnight hover:bg-elev" : "text-dim hover:bg-daylight",
          )}
        >
          <Spline size={16} aria-hidden />
          {on ? `${Math.round(state.smoothing * 100)}%` : "Off"}
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={12}
          className="dt-float z-40 w-[280px] rounded-card bg-paper p-4 shadow-[0_18px_48px_-18px_rgba(16,16,20,0.45)] outline-none data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]"
        >
          <SmoothingSlider studio={studio} state={state} />
          <div className="mt-4">
            <PenFeelControl studio={studio} state={state} />
          </div>
          <p className="mt-3 text-[12px] leading-snug text-dim">
            Steadies your hand while you draw, then tidies the line when you lift. Off draws exactly
            what you move.
          </p>
          <div className="mt-3 flex gap-1.5">
            {[0, 0.4, 0.8].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => studio.setSmoothing(v)}
                className={cn(
                  "h-8 flex-1 rounded-full text-[12px] font-bold",
                  state.smoothing === v ? "bg-midnight text-sunshine" : "bg-daylight hover:bg-elev",
                )}
              >
                {v === 0 ? "Off" : v === 0.4 ? "Light" : "Strong"}
              </button>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/* ------------------------------------------------------------- selection */

/**
 * The select tool's options: what to do with the selection (flip, turn, copy, delete,
 * Cancel, Done), or, with nothing selected, how to select and shortcuts to select all or add
 * a picture. Desktop: inside the options pill. Phones (`compact`): its own pill.
 */
function SelectOptions({
  studio,
  state,
  compact,
}: {
  studio: Studio;
  state: StudioState;
  compact?: boolean;
}) {
  const sel = state.selection;
  const btn = iconButtonClasses({ className: compact ? "size-10 max-[389px]:size-9" : "" });
  const body = sel ? (
    <>
      {!compact && (
        <span className="shrink-0 pl-2 text-[13px] font-semibold whitespace-nowrap">
          {sel.image
            ? "Image"
            : `${sel.count} selected${sel.layers.length > 1 ? ` · ${sel.layers.length} layers` : ""}`}
        </span>
      )}
      <span className="flex min-w-0 items-center gap-0.5">
        {sel.image && (
          <IconAction
            label="Place image beside canvas"
            onClick={() => void studio.placeReferenceImage()}
            className={btn}
            disabled={sel.busy}
          >
            <PanelLeft size={18} />
          </IconAction>
        )}
        {!compact && (
          <>
            <IconAction
              label="Flip horizontally"
              onClick={() => studio.flipSelection("h")}
              className={btn}
            >
              <ArrowLeftRight size={18} />
            </IconAction>
            <IconAction
              label="Flip vertically"
              onClick={() => studio.flipSelection("v")}
              className={btn}
            >
              <ArrowUpDown size={18} />
            </IconAction>
            <IconAction
              label="Rotate 90°"
              onClick={() => studio.rotateSelection(90)}
              className={btn}
            >
              <RotateCw size={18} />
            </IconAction>
            <IconAction
              label="Duplicate"
              shortcut="duplicate"
              onClick={() => void studio.duplicateSelection()}
              className={btn}
            >
              <CopyPlus size={18} />
            </IconAction>
          </>
        )}
        <IconAction
          label="Copy"
          shortcut="copy"
          onClick={() => void studio.copySelection()}
          className={btn}
        >
          <Copy size={18} />
        </IconAction>
        <IconAction
          label="Cut"
          shortcut="cut"
          onClick={() => void studio.cutSelection()}
          className={btn}
        >
          <Scissors size={18} />
        </IconAction>
        <IconAction
          label="Delete"
          shortcut="deleteSelection"
          onClick={() => studio.deleteSelection()}
          className={btn}
        >
          <Trash size={18} />
        </IconAction>
        {compact && (
          // Phones: the rest behind one button, so Cancel and Done keep their room.
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                aria-label="More for the selection"
                data-testid="selection-more"
                className={btn}
              >
                <Ellipsis size={18} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                side="top"
                align="end"
                sideOffset={6}
                collisionPadding={12}
                className={menuClasses.content}
              >
                <MenuItem
                  label="Flip horizontally"
                  icon={<ArrowLeftRight size={15} />}
                  onSelect={() => studio.flipSelection("h")}
                />
                <MenuItem
                  label="Flip vertically"
                  icon={<ArrowUpDown size={15} />}
                  onSelect={() => studio.flipSelection("v")}
                />
                <MenuItem
                  label="Rotate 90°"
                  icon={<RotateCw size={15} />}
                  onSelect={() => studio.rotateSelection(90)}
                />
                <MenuItem
                  label="Duplicate"
                  icon={<CopyPlus size={15} />}
                  onSelect={() => void studio.duplicateSelection()}
                />
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </span>
      <span className="flex-1" />
      <button
        type="button"
        onClick={() => studio.cancelSelection()}
        data-testid="selection-cancel"
        className="h-10 shrink-0 rounded-full px-3 text-[13px] font-semibold hover:bg-daylight max-[389px]:px-2"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={() => void studio.commitSelection()}
        data-testid="selection-done"
        className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-midnight px-4 text-[13px] font-semibold text-sunshine max-[389px]:px-3"
      >
        <Check size={16} aria-hidden /> Done
      </button>
    </>
  ) : (
    <>
      <p className="min-w-0 flex-1 truncate px-3 text-[13px] font-semibold text-dim max-[429px]:pr-1 max-[429px]:pl-2">
        {compact ? (
          <>
            <span className="max-[429px]:hidden">Drag around what you drew</span>
            <span className="hidden max-[429px]:inline">Drag to select</span>
          </>
        ) : (
          "Drag a box · Shift adds · Alt takes away"
        )}
      </p>
      <ScopeSwitch studio={studio} state={state} />
      {state.canPaste && !state.readOnly && (
        <IconAction
          label="Paste"
          shortcut="paste"
          onClick={() => void studio.pasteClip()}
          className={btn}
        >
          <ClipboardPaste size={18} />
        </IconAction>
      )}
      <button
        type="button"
        onClick={() => studio.selectAll()}
        className="h-10 shrink-0 rounded-full px-3 text-[13px] font-semibold hover:bg-daylight"
      >
        Select all
      </button>
      <IconAction
        label="Add an image"
        shortcut="importImage"
        onClick={() => studio.pickImage()}
        className={btn}
        disabled={state.importing}
      >
        <ImagePlus size={18} />
      </IconAction>
    </>
  );
  if (!compact) return body;
  return (
    <div
      data-testid="select-strip"
      className="flex w-full items-center gap-1 rounded-full bg-paper p-1.5"
    >
      {body}
    </div>
  );
}

/** What the select tool picks from: every layer (the default) or only the current one. */
function ScopeSwitch({ studio, state }: { studio: Studio; state: StudioState }) {
  return (
    <ReachSwitch
      label="Select from"
      testId="select-scope"
      value={state.selectScope}
      onChange={(v) => studio.setSelectScope(v)}
    />
  );
}

/**
 * "All layers | This layer": a two-way switch whose thumb slides between them. Narrow phones
 * get the short words; `tight` (a busy brush bar) shrinks to icons when the bar is short of
 * room (`@container/bar`). The full names stay as the radios' labels.
 */
function ReachSwitch({
  label,
  testId,
  value,
  onChange,
  tight,
}: {
  label: string;
  testId: string;
  value: "all" | "layer";
  onChange: (v: "all" | "layer") => void;
  tight?: boolean;
}) {
  const opts = [
    { id: "all", label: "All layers", short: "All", icon: Layers },
    { id: "layer", label: "This layer", short: "Layer", icon: Square },
  ] as const;
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
      className="relative flex h-9 shrink-0 items-center rounded-full bg-daylight p-0.5"
    >
      {/* The thumb slides between the two. */}
      <span
        aria-hidden
        className="absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-full bg-midnight transition-transform duration-200 ease-[cubic-bezier(.2,.9,.3,1.1)]"
        style={{ transform: value === "layer" ? "translateX(100%)" : "none" }}
      />
      {opts.map((o) => {
        const on = value === o.id;
        const Icon = o.icon;
        return (
          <Hint key={o.id} label={o.label} side="top">
            <button
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={o.label}
              onClick={() => onChange(o.id)}
              className={cn(
                "relative z-[1] flex h-8 items-center justify-center rounded-full text-[12px] font-bold transition-colors",
                tight ? "w-14 @max-[640px]/bar:w-10" : "w-[72px] max-[429px]:w-14",
                on ? "text-sunshine" : "text-midnight/70 hover:text-midnight",
              )}
            >
              {tight ? (
                <>
                  <span className="@max-[640px]/bar:hidden">{o.short}</span>
                  <Icon size={15} aria-hidden className="hidden @max-[640px]/bar:block" />
                </>
              ) : (
                <>
                  <span className="max-[429px]:hidden">{o.label}</span>
                  <span className="hidden max-[429px]:inline">{o.short}</span>
                </>
              )}
            </button>
          </Hint>
        );
      })}
    </div>
  );
}

function IconAction({
  label,
  shortcut,
  onClick,
  className,
  disabled,
  children,
}: {
  label: string;
  shortcut?: ShortcutId;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const combo = useShortcut(shortcut);
  return (
    <Hint label={label} shortcut={shortcut} side="top">
      <button
        type="button"
        aria-label={combo ? `${label} (${comboText(combo)})` : label}
        onClick={onClick}
        disabled={disabled}
        className={cn(className, "disabled:opacity-40")}
      >
        {children}
      </button>
    </Hint>
  );
}

/** Right-click on the canvas: the actions for here and now, at the pointer. */
function CanvasMenu({
  studio,
  state,
  at,
  onClose,
}: {
  studio: Studio;
  state: StudioState;
  at: { x: number; y: number };
  onClose: () => void;
}) {
  const sel = state.selection;
  const ro = state.readOnly;
  return (
    <DropdownMenu.Root open onOpenChange={(o) => !o && onClose()} modal={false}>
      <DropdownMenu.Trigger asChild>
        <span
          aria-hidden
          className="pointer-events-none fixed size-0"
          style={{ left: at.x, top: at.y }}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          side="bottom"
          sideOffset={2}
          collisionPadding={12}
          aria-label="Canvas actions"
          data-testid="canvas-menu"
          // A long menu (a selection's) opened low on a short screen scrolls instead of running
          // off the bottom, where its last items couldn't be reached.
          className={`${menuClasses.content} max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto overscroll-contain`}
        >
          {sel ? (
            <>
              <MenuItem
                label="Done"
                icon={<Check size={15} />}
                onSelect={() => void studio.commitSelection()}
                testId="menu-done"
              />
              <MenuItem
                label="Cancel"
                icon={<X size={15} />}
                onSelect={() => studio.cancelSelection()}
              />
              <DropdownMenu.Separator className={menuClasses.separator} />
              <MenuItem
                label="Flip horizontally"
                icon={<ArrowLeftRight size={15} />}
                onSelect={() => studio.flipSelection("h")}
              />
              <MenuItem
                label="Flip vertically"
                icon={<ArrowUpDown size={15} />}
                onSelect={() => studio.flipSelection("v")}
              />
              <MenuItem
                label="Rotate 90° right"
                icon={<RotateCw size={15} />}
                onSelect={() => studio.rotateSelection(90)}
              />
              <MenuItem
                label="Rotate 90° left"
                icon={<RotateCcw size={15} />}
                onSelect={() => studio.rotateSelection(-90)}
              />
              <DropdownMenu.Separator className={menuClasses.separator} />
              <MenuItem
                label="Copy"
                icon={<Copy size={15} />}
                shortcut="copy"
                onSelect={() => void studio.copySelection()}
                testId="menu-copy"
              />
              <MenuItem
                label="Cut"
                icon={<Scissors size={15} />}
                shortcut="cut"
                onSelect={() => void studio.cutSelection()}
              />
              <MenuItem
                label="Duplicate"
                icon={<CopyPlus size={15} />}
                shortcut="duplicate"
                onSelect={() => void studio.duplicateSelection()}
              />
              <MenuItem
                label="Delete"
                icon={<Trash size={15} />}
                shortcut="deleteSelection"
                danger
                onSelect={() => studio.deleteSelection()}
                testId="menu-delete"
              />
            </>
          ) : (
            <>
              <MenuItem
                label="Undo"
                icon={<Undo2 size={15} />}
                shortcut="undo"
                disabled={!state.canUndo}
                onSelect={() => studio.undo()}
              />
              <MenuItem
                label="Redo"
                icon={<Redo2 size={15} />}
                shortcut="redo"
                disabled={!state.canRedo}
                onSelect={() => studio.redo()}
              />
              <DropdownMenu.Separator className={menuClasses.separator} />
              <MenuItem
                label="Select"
                icon={<SquareDashedMousePointer size={15} />}
                shortcut="select"
                disabled={ro}
                onSelect={() => studio.setTool("select")}
              />
              <MenuItem
                label={state.selectScope === "layer" ? "Select all on this layer" : "Select all"}
                shortcut="selectAll"
                disabled={ro}
                onSelect={() => studio.selectAll()}
                testId="menu-select-all"
              />
              {state.canPaste && (
                <MenuItem
                  label="Paste"
                  icon={<ClipboardPaste size={15} />}
                  shortcut="paste"
                  disabled={ro}
                  onSelect={() => void studio.pasteClip()}
                  testId="menu-paste"
                />
              )}
              <MenuItem
                label="Delete layer"
                icon={<Trash size={15} />}
                shortcut="deleteLayer"
                disabled={ro || state.layers.length <= 1}
                onSelect={() => studio.removeLayer()}
                testId="menu-delete-layer"
              />
              <MenuItem
                label="Brush"
                icon={<Brush size={15} />}
                shortcut="brush"
                disabled={ro}
                onSelect={() => studio.setTool("brush")}
              />
              <MenuItem
                label="Eraser"
                icon={<Eraser size={15} />}
                shortcut="eraser"
                disabled={ro}
                onSelect={() => studio.setTool("eraser")}
              />
              <MenuItem
                label="Pick colour here"
                icon={<Pipette size={15} />}
                disabled={ro}
                onSelect={() => studio.pickColorAt(at.x, at.y)}
              />
              <DropdownMenu.Separator className={menuClasses.separator} />
              <MenuItem
                label="Add an image…"
                icon={<ImagePlus size={15} />}
                shortcut="importImage"
                disabled={ro || state.importing}
                onSelect={() => studio.pickImage()}
              />
              <MenuItem
                label="Fit to screen"
                icon={<Maximize size={15} />}
                shortcut="fit"
                onSelect={() => studio.fit()}
              />
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function MenuItem({
  label,
  icon,
  shortcut,
  onSelect,
  disabled,
  danger,
  testId,
}: {
  label: string;
  icon?: ReactNode;
  shortcut?: ShortcutId;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  testId?: string;
}) {
  return (
    <DropdownMenu.Item
      className={cn(menuClasses.item, danger && menuClasses.danger)}
      disabled={disabled}
      onSelect={onSelect}
      data-testid={testId}
    >
      <span className="flex w-4 justify-center" aria-hidden>
        {icon}
      </span>
      <span className="flex-1">{label}</span>
      {shortcut && <MenuKbd id={shortcut} />}
    </DropdownMenu.Item>
  );
}

function MenuKbd({ id }: { id: ShortcutId }) {
  const combo = useShortcut(id);
  return combo ? <kbd className="text-[12px] text-paper/60">{comboText(combo)}</kbd> : null;
}

/* ---------------------------------------------------------------- top bar */

function TopBar({
  studio,
  state,
  project,
  backHref = "/canvas",
  showRole = true,
  uiHidden,
  onToggleUi,
}: {
  studio: Studio;
  state: StudioState;
  project: ProjectDTO;
  backHref?: string;
  /** Rooms show just the name and size (everyone there draws). */
  showRole?: boolean;
  /** "Hide tools" is on: the rail, options, panels and phone dock are tucked away. */
  uiHidden: boolean;
  onToggleUi: () => void;
}) {
  const [exportOpen, setExportOpen] = useState(false);
  const [exportSession, setExportSession] = useState(0);
  const openExport = () => {
    setExportSession((n) => n + 1);
    setExportOpen(true);
  };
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
        setExportSession((n) => n + 1);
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
        {Math.abs(state.rotation) > 1e-3 && (
          <BarButton
            label={`Straighten view (turned ${Math.round((state.rotation * 180) / Math.PI)}°)`}
            shortcut="resetRotation"
            testId="reset-rotation"
            onClick={() => studio.resetRotation()}
            icon={
              // Points where the top of the canvas is now.
              <Navigation2
                size={18}
                aria-hidden
                style={{ transform: `rotate(${state.rotation}rad)` }}
              />
            }
          />
        )}
        <ZoomMenu studio={studio} state={state} />
        <BarButton
          label="Fit to screen"
          shortcut="fit"
          onClick={() => studio.fit()}
          icon={<Maximize size={18} />}
          className="max-[400px]:hidden"
        />
        <div className="mx-0.5 h-6 w-px bg-midnight/10" aria-hidden />
        <Hint label={uiHidden ? "Show tools" : "Hide tools"} keys="tab">
          <button
            type="button"
            aria-label="Hide tools (Tab)"
            aria-pressed={uiHidden}
            onClick={onToggleUi}
            data-testid="toggle-ui"
            // Its look follows <html data-ui> (CSS), so it's right even before React loads.
            className={iconButtonClasses({
              className: "[html[data-ui=hidden]_&]:bg-midnight [html[data-ui=hidden]_&]:text-paper",
            })}
          >
            <EyeOff size={18} aria-hidden className="[html[data-ui=hidden]_&]:hidden" />
            <Eye size={18} aria-hidden className="[html:not([data-ui=hidden])_&]:hidden" />
          </button>
        </Hint>
        <BarButton
          label="Export image"
          shortcut="export"
          onClick={openExport}
          disabled={state.status !== "ready"}
          icon={<Download size={18} />}
        />
      </div>
      {/* Bottom-left corner, out of the way of drawing (keyboards only: hidden on phones). */}
      {/* Same padding and button size as the tool rail above it. On very short screens the
          rail needs the whole side (the dialog is still on "?"). */}
      <div
        data-chrome
        className="pointer-events-auto fixed bottom-3 left-3 z-20 rounded-full bg-paper p-1.5 max-md:hidden [@media(max-height:440px)]:hidden"
      >
        <BarButton
          label="Keyboard shortcuts"
          shortcut="shortcuts"
          testId="shortcuts-button"
          side="right"
          onClick={() => setKeysOpen(true)}
          icon={<Keyboard size={20} />}
        />
      </div>
      {/* Always mounted, so they animate closed instead of vanishing. Export starts afresh
          (a new preview of the drawing as it is now) each time it opens. */}
      <ShortcutsDialog open={keysOpen} onOpenChange={setKeysOpen} />
      {exportSession > 0 && (
        <ExportDialog
          key={exportSession}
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
  const turned = Math.abs(state.rotation) > 1e-3;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label="Zoom"
        data-testid="zoom-level"
        className={cn(
          "h-10 min-w-14 rounded-full px-2.5 text-[13px] font-semibold tabular-nums hover:bg-daylight",
          // Phones: while the view is turned, the straighten button takes this place.
          turned && "max-[400px]:hidden",
        )}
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
          <DropdownMenu.Item
            className={menuClasses.item}
            onSelect={(e) => {
              e.preventDefault();
              studio.rotateBy(-15);
            }}
          >
            <RotateCcw size={15} aria-hidden /> <span className="flex-1">Turn left 15°</span>
            <kbd className="text-paper/60">4</kbd>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menuClasses.item}
            onSelect={(e) => {
              e.preventDefault();
              studio.rotateBy(15);
            }}
          >
            <RotateCw size={15} aria-hidden /> <span className="flex-1">Turn right 15°</span>
            <kbd className="text-paper/60">6</kbd>
          </DropdownMenu.Item>
          {turned && (
            <DropdownMenu.Item className={menuClasses.item} onSelect={() => studio.resetRotation()}>
              <span className="flex-1">Straighten</span>
              <kbd className="text-paper/60">5</kbd>
            </DropdownMenu.Item>
          )}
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

/** Tools that come in types: tapping the tool in use opens them beside it. */
const TYPED_TOOLS = new Set<ToolId>(["brush", "eraser", "shape", "select", "fill"]);

/**
 * A tool in the rail (or the phone dock). Tools with types (brush, eraser, select, fill)
 * show a small corner mark: the first click picks the tool, a click on the tool in use opens
 * its types beside it, the same menu as the brush bar's (brush families open their brushes on
 * hover, tap or →). Click-to-open, not hover: hover menus on a rail close when the pointer
 * cuts the corner and don't exist on touch.
 */
function ToolButton({
  studio,
  state,
  tool,
  presets,
  compact,
}: {
  studio: Studio;
  state: StudioState;
  tool: (typeof TOOLS)[number];
  presets: readonly Engine.BrushPreset[];
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdPointer = useRef<number | null>(null);
  const heldOpen = useRef(false);
  const active = state.tool === tool.id;
  const shapeChoice = SHAPE_CHOICES.find((s) => s.id === state.shapeKind)!;
  const Icon = tool.id === "shape" ? shapeChoice.icon : tool.icon;
  const disabled = state.readOnly && tool.id !== "hand";
  const combo = useShortcut(tool.id);
  const typed =
    TYPED_TOOLS.has(tool.id) &&
    !state.readOnly &&
    (presets.length > 0 || (tool.id !== "brush" && tool.id !== "eraser"));
  // A menu belongs to the active editable tool; do not reopen it after a lock is lifted.
  if (open && (!typed || disabled || !active)) setOpen(false);
  const cancelHold = () => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    holdPointer.current = null;
  };
  const cancelHoldGesture = () => {
    if (holdPointer.current !== null) heldOpen.current = true;
    cancelHold();
  };
  useEffect(() => {
    return () => {
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
      holdTimer.current = null;
      holdPointer.current = null;
      heldOpen.current = false;
    };
  }, [disabled, typed, tool.id, state.tool]);
  const button = (
    <button
      type="button"
      aria-label={combo ? `${tool.label} (${comboText(combo)})` : tool.label}
      aria-pressed={active}
      disabled={disabled}
      data-tool={tool.id}
      // Typed tools: a press on a tool not in use picks it and keeps the menu shut.
      onPointerDown={(e) => {
        cancelHold();
        heldOpen.current = false;
        if (typed && !active && e.button === 0) e.preventDefault();
        if (!typed || disabled || e.button !== 0 || !e.isPrimary) return;
        holdPointer.current = e.pointerId;
        const pointerId = e.pointerId;
        holdTimer.current = setTimeout(() => {
          holdTimer.current = null;
          if (holdPointer.current !== pointerId || studio.getState().readOnly) return;
          holdPointer.current = null;
          heldOpen.current = true;
          studio.setTool(tool.id);
          setOpen(true);
        }, 450);
      }}
      onPointerUp={(e) => {
        if (holdPointer.current === e.pointerId) cancelHold();
      }}
      onPointerCancel={cancelHoldGesture}
      onPointerLeave={cancelHoldGesture}
      onPointerOut={(e) => {
        const next = e.relatedTarget;
        if (!(next instanceof Node) || !e.currentTarget.contains(next)) cancelHoldGesture();
      }}
      onLostPointerCapture={cancelHoldGesture}
      onContextMenu={(e) => {
        if (typed) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
          cancelHold();
          heldOpen.current = false;
        }
        if (typed && !active && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown")) {
          e.preventDefault();
          studio.setTool(tool.id);
        }
      }}
      onClick={(e) => {
        if (heldOpen.current) {
          heldOpen.current = false;
          e.preventDefault();
          return;
        }
        if (!active || !typed) studio.setTool(tool.id);
      }}
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-30",
        compact
          ? "size-11 max-[359px]:size-10"
          : // Touch screens (tablets) with room for it: 48 px, easy for a finger.
            "size-11 [@media(max-height:440px)]:size-8! [@media(max-height:560px)]:size-9 [@media(pointer:coarse)_and_(min-height:700px)]:size-12",
        active ? "bg-midnight text-sunshine" : "hover:bg-daylight",
        open && "ring-2 ring-sunshine ring-offset-2 ring-offset-paper",
      )}
    >
      <Icon size={20} className="[@media(pointer:coarse)_and_(min-height:700px)]:size-[22px]" />
      {typed && (
        // The corner mark: this tool has types.
        <svg
          aria-hidden
          viewBox="0 0 6 6"
          className={cn(
            "absolute right-[5px] bottom-[5px] size-[5px]",
            active ? "fill-sunshine/80" : "fill-midnight/35",
          )}
        >
          <path d="M6 0 V6 H0 Z" />
        </svg>
      )}
    </button>
  );
  const hint =
    tool.id === "shape"
      ? active
        ? `${shapeChoice.label}: click or hold for shapes`
        : `${shapeChoice.label} (Shapes): hold for options`
      : typed && active
        ? `${tool.label}: click for types`
        : tool.label;
  if (!typed)
    return (
      <Hint label={hint} shortcut={tool.id} side={compact ? "top" : "right"}>
        {button}
      </Hint>
    );
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <Hint label={hint} shortcut={tool.id} side={compact ? "top" : "right"}>
        <DropdownMenu.Trigger asChild>{button}</DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side={compact ? "top" : "right"}
          align={compact ? "center" : "start"}
          sideOffset={compact ? 10 : 14}
          collisionPadding={8}
          data-testid={`tool-types-${tool.id}`}
          className={cn(menuClasses.content, "w-60")}
        >
          <ToolTypes studio={studio} state={state} tool={tool.id} presets={presets} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** What a typed tool's menu offers: the same choices as its bar, as a list. */
function ToolTypes({
  studio,
  state,
  tool,
  presets,
}: {
  studio: Studio;
  state: StudioState;
  tool: ToolId;
  presets: readonly Engine.BrushPreset[];
}) {
  const radio = cn(menuClasses.item, "pr-3");
  const mark = (
    <DropdownMenu.ItemIndicator className="ml-auto">
      <Check size={14} aria-hidden />
    </DropdownMenu.ItemIndicator>
  );
  const reach = (value: "all" | "layer", onChange: (v: "all" | "layer") => void) => (
    <DropdownMenu.RadioGroup value={value} onValueChange={(v) => onChange(v as "all" | "layer")}>
      <DropdownMenu.RadioItem value="layer" className={radio}>
        <Square size={16} aria-hidden />
        This layer
        {mark}
      </DropdownMenu.RadioItem>
      <DropdownMenu.RadioItem value="all" className={radio}>
        <Layers size={16} aria-hidden />
        All layers
        {mark}
      </DropdownMenu.RadioItem>
    </DropdownMenu.RadioGroup>
  );
  if (tool === "shape")
    return (
      <>
        <DropdownMenu.Label className={menuClasses.label}>Shapes</DropdownMenu.Label>
        <DropdownMenu.RadioGroup
          value={state.shapeKind}
          onValueChange={(kind) => {
            studio.setShape({ shapeKind: kind as Engine.ShapeKind });
            studio.setTool("shape");
          }}
        >
          {SHAPE_CHOICES.map(({ id, label, icon: Icon }) => (
            <DropdownMenu.RadioItem key={id} value={id} className={radio}>
              <Icon size={18} aria-hidden />
              {label}
              {mark}
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </>
    );
  if (tool === "brush")
    return (
      <>
        <DropdownMenu.Label className={menuClasses.label}>Brushes</DropdownMenu.Label>
        <BrushFamilyItems
          studio={studio}
          state={state}
          presets={presets}
          only={["pencils", "pens", "markers", "paint", "airbrush"]}
        />
      </>
    );
  if (tool === "eraser")
    return (
      <>
        <DropdownMenu.Label className={menuClasses.label}>Erasers</DropdownMenu.Label>
        <BrushPresetItems
          studio={studio}
          list={presets.filter((p) => p.family === "erasers")}
          current={state.eraserId}
        />
        <DropdownMenu.Separator className={menuClasses.separator} />
        <DropdownMenu.Label className={menuClasses.label}>Erases</DropdownMenu.Label>
        {reach(state.eraseAll ? "all" : "layer", (v) => studio.setEraseAll(v === "all"))}
      </>
    );
  if (tool === "select")
    return (
      <>
        <DropdownMenu.Label className={menuClasses.label}>Select from</DropdownMenu.Label>
        {reach(state.selectScope, (v) => studio.setSelectScope(v))}
      </>
    );
  // Paint bucket
  const a = hex(state.color);
  const b = hex(state.secondaryColor);
  return (
    <>
      <DropdownMenu.Label className={menuClasses.label}>Fill style</DropdownMenu.Label>
      <DropdownMenu.RadioGroup
        value={state.fill.style}
        onValueChange={(v) => studio.setFill({ style: v as FillSettings["style"] })}
      >
        {FILL_STYLES.map((f) => (
          <DropdownMenu.RadioItem key={f.id} value={f.id} className={radio}>
            <StyleSwatch style={f.id} a={a} b={b} />
            {f.label}
            {mark}
          </DropdownMenu.RadioItem>
        ))}
      </DropdownMenu.RadioGroup>
    </>
  );
}

/** Phones: the tools used all the time stay in the dock; the rest wait under More. */
const PHONE_MAIN: ToolId[] = ["brush", "eraser", "fill", "select"];

/**
 * The phone dock: four main tools, More, the colours and Layers, every button a full 44 px
 * touch target. More opens a row above with the other tools, named; while one of those is
 * the tool in use, More shows it (highlighted), so you can see what you're holding.
 */
function PhoneDock({
  studio,
  state,
  presets,
  onColor,
  onLayers,
}: {
  studio: Studio;
  state: StudioState;
  presets: readonly Engine.BrushPreset[];
  onColor: () => void;
  onLayers: () => void;
}) {
  const [more, setMore] = useState(false);
  const main = PHONE_MAIN.map((id) => TOOLS.find((t) => t.id === id)!);
  const extra = TOOLS.filter((t) => !PHONE_MAIN.includes(t.id));
  const held = extra.find((t) => t.id === state.tool);
  const shapeIcon = SHAPE_CHOICES.find((s) => s.id === state.shapeKind)!.icon;
  const HeldIcon = held?.id === "shape" ? shapeIcon : (held?.icon ?? Ellipsis);
  return (
    <div className="flex flex-col gap-2">
      {more && (
        <div
          role="group"
          aria-label="More tools"
          data-testid="more-tools"
          className="settle-in grid grid-cols-2 gap-1 rounded-[26px] bg-paper p-1.5 min-[380px]:grid-cols-4"
        >
          {extra.map((t) => {
            const Icon = t.id === "shape" ? shapeIcon : t.icon;
            const active = state.tool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                disabled={state.readOnly && t.id !== "hand"}
                onClick={() => {
                  studio.setTool(t.id);
                  setMore(false);
                }}
                className={cn(
                  "flex min-h-14 min-w-[76px] flex-1 flex-col items-center justify-center gap-0.5 rounded-[20px] px-2 text-[11px] font-semibold transition-colors active:scale-95 disabled:opacity-30",
                  active ? "bg-midnight text-sunshine" : "hover:bg-daylight",
                )}
              >
                <Icon size={20} aria-hidden />
                {t.label}
              </button>
            );
          })}
        </div>
      )}
      <nav
        aria-label="Tools"
        className="flex items-center justify-between gap-0.5 rounded-full bg-paper p-1.5"
      >
        {main.map((t) => (
          <ToolButton key={t.id} studio={studio} state={state} tool={t} presets={presets} compact />
        ))}
        <button
          type="button"
          aria-label={held ? `More tools (${held.label})` : "More tools"}
          aria-expanded={more}
          data-testid="more-tools-button"
          onClick={() => setMore((m) => !m)}
          className={cn(
            "relative flex size-11 shrink-0 items-center justify-center rounded-full transition-colors max-[359px]:size-10",
            held ? "bg-midnight text-sunshine" : more ? "bg-daylight" : "hover:bg-daylight",
          )}
        >
          <HeldIcon size={20} aria-hidden />
          <ChevronUp
            size={12}
            aria-hidden
            className={cn(
              "absolute top-0.5 transition-transform duration-200",
              more ? "rotate-0" : "rotate-180",
              held ? "text-sunshine/70" : "text-dim",
            )}
          />
        </button>
        <div className="h-6 w-px shrink-0 bg-midnight/10" aria-hidden />
        <ColorPair state={state} studio={studio} onOpen={onColor} />
        <DockButton label="Layers" onClick={onLayers} icon={<Layers size={20} />} />
      </nav>
    </div>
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
      className={iconButtonClasses({ className: "max-[359px]:size-10" })}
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
  const [nearFullDismissed, setNearFullDismissed] = useState(false);
  const items: {
    key: string;
    text: string;
    tone: "info" | "warn";
    dismiss?: () => void;
    action?: { label: string; onClick: () => void };
  }[] = [];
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
  if (state.layerDeleted)
    items.push({
      key: "layer-deleted",
      tone: "info",
      text: `Deleted “${state.layerDeleted}”.`,
      action: { label: "Undo", onClick: () => studio.undo() },
      dismiss: () => studio.dismissLayerDeleted(),
    });
  if (state.toolNotice)
    items.push({
      key: "tool",
      tone: "warn",
      text: state.toolNotice,
      dismiss: () => studio.dismissToolNotice(),
    });
  const nearFull = nearFullNotice(state.historyUsed);
  if (
    nearFull &&
    state.status === "ready" &&
    !state.full &&
    !nearFullDismissed &&
    project.role !== "viewer"
  )
    // A heads-up, not a problem: dismissing it hides it for this visit.
    items.push({
      key: "near-full",
      tone: "info",
      text: nearFull,
      dismiss: () => setNearFullDismissed(true),
    });
  if (state.full)
    // Not dismissable: every change would be refused, so the reason has to stay in view.
    items.push({
      key: "full",
      tone: "warn",
      text: `${sentence(state.full)} Your last change wasn't shared and stays on this device only.`,
    });
  else if (state.syncProblem && problemDismissed !== state.syncProblem)
    items.push({
      key: "sync-problem",
      tone: "warn",
      text: `${sentence(state.syncProblem)} That change stays on this device only.`,
      dismiss: () => setProblemDismissed(state.syncProblem),
    });
  if (
    state.status === "ready" &&
    !state.full &&
    state.blocked &&
    state.tool !== "hand" &&
    state.tool !== "eyedropper"
  )
    items.push(
      state.blocked === IMAGE_LAYER_BLOCK
        ? {
            key: "blocked",
            tone: "info",
            text: "Image layers can't be drawn on.",
            action: { label: "Draw on a new layer", onClick: () => studio.addLayer() },
          }
        : { key: "blocked", tone: "info", text: blockedText(state.blocked) },
    );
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
          {n.action && (
            <button
              type="button"
              onClick={n.action.onClick}
              className="h-8 shrink-0 rounded-full bg-sunshine px-3 text-[13px] font-semibold text-midnight"
            >
              {n.action.label}
            </button>
          )}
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

/** `text` as a sentence: one full stop at the end, whether or not the server added one. */
const sentence = (text: string) => `${text.replace(/[.\s]+$/, "")}.`;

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
