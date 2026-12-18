# Drawing Workspace UX

Related: [UI/UX design](UI_UX_DESIGN.md) · [Engine](DRAWING_ENGINE_DESIGN.md) · [Phase 3 plan](PHASE_3_IMPLEMENTATION_PLAN.md)

> **Status: design (Phase 3 preparation).** It extends [UI/UX §6.3–6.6](UI_UX_DESIGN.md#63-layouts-by-device) and replaces the placeholder workspace shipped in Phase 2 (`components/workspace/workspace-shell.tsx`). It uses the Phase 2 design tokens: `bg-app`, `bg-panel`, `bg-elev`, `border-line`, `text-fg`, `text-dim`, `accent`, `danger`, `rounded-control` and `rounded-panel`.

## 1. Principles

1. **The canvas is the product.** Chrome is quiet (dark neutral panels, at most one accent color), collapsible, and hidden with one key (`Tab`).
2. **Three layouts, not one shrunk layout.** Desktop, tablet and phone each have a layout designed for their input and reach.
3. **Never block drawing.** Panels never cover the pointer's current stroke. Saving, syncing and loading are visible but non-modal.
4. **Honest states.** The save status, offline state, missing pen pressure and the reserved collaboration areas are always truthful. Nothing implies cloud saving or other people before those features exist.
5. **Muscle memory.** Shortcuts follow common painting-app conventions where they don't conflict (§8).

## 2. Layout selection

| Layout      | Selected when                                                                             | Primary input                    |
| ----------- | ----------------------------------------------------------------------------------------- | -------------------------------- |
| **Phone**   | width < 768 px                                                                            | Touch (and stylus where present) |
| **Tablet**  | 768–1199 px; **or** 1200–1399 px when the primary pointer is coarse (`(pointer: coarse)`) | Stylus + touch                   |
| **Desktop** | every other width ≥ 1200 px                                                               | Mouse or pen tablet + keyboard   |

An iPad Pro in landscape (1366 px, coarse pointer) gets the **tablet** layout. A 1280-px laptop gets **desktop**. The user can override the choice in View → Layout.

## 3. Desktop layout

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ← │ Moonlit harbor ▾ │ ↶ ↷ │        (A) │ − 100% + ⤢ │ [Share] [Export] │ 48px TOP BAR
├────┬───────────────────────────────────────────────────────────────────┬─────────────┤
│ 🖌 │ Pen ▾ │ Size ━━━●━━ 12 px │ Opacity ━━━━● 100% │ Flow ━●━ 40% │ ⚙ │ COLOR      ▾│ 40px OPTIONS
│ ✏ ├───────────────────────────────────────────────────────────────────┤  ◐ wheel    │
│ ▮ │                                                                   │  ▢ SV square│
│ 💨│                                                                   │  #1f6feb    │
│ ⌫ │                                                                   │  ■■■■■ recent│
│ ─ │                                                                   ├─────────────┤
│ ▭ │                      pasteboard                                   │ BRUSH      ▾│
│ ◯ │              ┌──────────────────────────┐                         │ presets grid│
│ ╱ │              │                          │                         │ size/hard.. │
│ T │              │        ARTBOARD          │                         │ pressure ╱  │
│ ⬚ │              │                          │                         ├─────────────┤
│ ⤧ │              └──────────────────────────┘                         │ LAYERS     ▾│
│ 🪣│                                                                   │ ▣ Ink   👁 🔒│
│ 💧│                                                                   │ ▣ Color 👁   │
│ ✋│                                                     1920×1080 · 0°│ ▣ Sketch    │
│ ■□│                                                                   │ + ⧉ ⤓ 🗑 ⋯  │
└────┴───────────────────────────────────────────────────────────────────┴─────────────┘
 52px tool rail                                                             288px dock
```

### 3.1 Top bar (48 px)

| Element                    | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ← Back                     | Goes to the lobby. The current stroke commits first; local save completes in the background.                                                                                                                                                                                                                                                                                                                               |
| Project name ▾             | Click to rename inline (owner/editor). The menu has Rename, Duplicate and Delete (owner). Canvas size… and Background… arrive in Phase 6, when they become document operations; until then the API refuses them once a canvas has drawing data.                                                                                                                                                                            |
| **Save status**            | **Removed (2026-12-12, the user's decision: "unnecessary").** The top bar no longer shows "Saved on this device". Saving still happens as you draw; only problems are shown, as notices above the dock: the browser can't store drawings (memory only), saving failed, a room canvas is reconnecting with changes waiting, or the server refused a change. A hidden `data-testid="save-status"` keeps the state for tests. |
| Undo / Redo                | Disabled when empty. The tooltip shows the action name ("Undo Pen stroke").                                                                                                                                                                                                                                                                                                                                                |
| **Presence** (placeholder) | Phase 3 shows only _your_ avatar, with no invite prompt and no fake collaborators. Layout space for up to 5 avatars + "+N" is reserved, so the bar doesn't reflow in Phase 7.                                                                                                                                                                                                                                              |
| Zoom                       | `−`, a percentage button (click → menu: Fit, Fill, 50/100/200%, Actual pixels), `+`, and ⤢ Fit                                                                                                                                                                                                                                                                                                                             |
| Share `[Phase 7]`          | **Not shown** until sharing works, matching the rule for unavailable tools (§3.2)                                                                                                                                                                                                                                                                                                                                          |
| Export `[Phase 6]`         | **Not shown** until export works                                                                                                                                                                                                                                                                                                                                                                                           |

### 3.2 Left tool rail (52 px)

**Shapes (current implementation):** `U` selects Shapes: Line, Rectangle, Triangle and
Pentagon. Line is the default, and the rail icon follows the current shape. Like other typed
tools, the first click selects Shapes; clicking the active button opens the shared variants
menu (also available with the keyboard). Holding any typed tool for 450 ms selects it and
opens its options. Moving away, cancelling or unmounting clears the hold timer. On phones,
Shapes is under More. The options strip chooses the shape, front
colour, outline/filled mode and outline width (0.25–100 canvas px). Lines always use their
width, with round caps. Drag to preview; release commits one undo step and keeps Shapes
active for consecutive drawing. Press V or click Select to select the latest completed shape
with move, corner/edge resize and rotation handles. Shift constrains closed shapes to a
square drawing box, or lines to 45° increments. Unexpected capture loss keeps the owned
gesture alive: window pointer move/up finishes it even outside the canvas. Window blur
commits the last visible shape or brush stroke once. Escape, pointer cancellation,
two-finger navigation, switching tools/layers, recovery and disposal cancel unfinished shapes.
Existing selection shortcuts and Enter to apply a transform continue to work.
Selection preview handoff leaves the source visible until its nonempty replacement has
actually been drawn on the overlay. Missing, transparent or failed previews leave source
artwork visible; an older selection frame never clears an active shape preview.

These tools store schema-v1 filled polygon geometry, including opposite-winding holes for
outlines, rather than the still-pending generic shape-stroke renderer. They use the same
anti-aliased polygon rendering and affine transform paths as lasso fills. This needs no new
document schema, blobs or migration; older polygon-capable clients can replay the records.
Very acute outline corners use a bounded miter; outlines thicker than the shape's interior
remain solid rather than producing an inverted hole. The implementation does not claim
editable vertex/path nodes, ellipse tools or a new general vector editor.

Short drags have no duration or 0.5-canvas-pixel cutoff: the release alone can commit a line,
even before a move event or animation frame. A true click is still a no-op. Coordinates use
the existing 1/8-pixel document precision; filled geometry that collapses at that precision
is skipped rather than storing an invisible record. Tiny convex primitives in a 2×2-pixel
box use exact pixel-area coverage (with bounded shape-tool vertex counts), preventing small
filled shapes from disappearing between the ordinary 4×4 anti-aliasing samples. Larger,
holed or self-intersecting paths retain the existing nonzero-winding rasterizer.

- Order: Brush tools (Pencil, Pen, Marker, Airbrush), Eraser, | Shapes (Line, Rectangle, Ellipse, Polygon), Text, | Selection (Rect, Ellipse, Lasso, Wand), Move/Transform, | Fill, Eyedropper, | Hand, | **FG/BG color chips** (click → color panel; `X` swaps).
- A tool with variants shows a corner triangle: long-press or right-click opens a flyout.
- Active tool: `bg-elev` plus an accent left bar, with `aria-pressed="true"`.
- Phase 3 ships only the tools in its scope ([plan §3](PHASE_3_IMPLEMENTATION_PLAN.md#3-scope)). Later tools are **not shown** rather than shown disabled, to keep the rail honest.
- **As built (Phase 3 review, 2026-12-12):**
  - **Rail:** Brush, Eraser, **Lasso fill** (`L`), Eyedropper, Hand, then the colour pair.
  - **Lasso fill:** draw around an area; on release it fills with the front colour as one undoable step. A dashed outline and a translucent preview follow the pointer. Escape cancels; switching tools fills what was traced.
  - **Colour pair:** the front disc opens the colour picker (saturation/value square, hue, hex, swatches, recent). The back disc swaps the colours, as does `X`. Alt-click with the eyedropper picks the back colour.
  - **Brush cursor:** a ring the size of the brush at the current zoom, dashed for the eraser and a crosshair under 4 px. It shows the new size at the canvas centre briefly when the size changes.
  - **Mid-stroke:** switching tools keeps the stroke drawn so far; only Escape, undo and a two-finger pinch discard it.

### 3.3 Tool options bar (40 px)

This bar is contextual to the active tool. For brushes it shows the preset picker, size, opacity and flow (plus hardness when there's room), and ⚙ (opens the Brush panel). The shape tools show stroke width, fill on/off and corner radius. Fill shows tolerance, contiguous, sample all and gap closing. Sliders accept scrubbing, typing and arrow keys (Shift = ×10).

### 3.4 Canvas area

- A neutral pasteboard (`bg-app`) with the artboard centered and a drop shadow, as in Phase 2. The background is a color or a checkerboard.
- **Cursor:**
  - the brush outline at its true size, plus a crosshair when it's smaller than 4 px;
  - the tool cursor for the others;
  - the eyedropper loupe;
  - with a hovering pen, the outline previews at the hover position.
- **Status corner (bottom-right):** canvas size, rotation (shown only when not 0°; click to reset) and a pressure indicator when a pen is active (a bar showing live pressure; turns amber with "No pressure" when it's classified as binary).
- **Rulers and grid** are toggleable from View, off by default.

### 3.5 Right dock (288 px, resizable 240–400 px)

The panels are **Color**, **Brush**, **Layers** and **Properties** (selection/shape/text properties appear only when relevant). Each panel can:

- collapse (header click) or fully hide (View menu);
- be reordered by dragging its header;
- move to the **left side** (left-handed mode) or float (desktop only, snapped to edges).

**Color panel:**

- An HSV wheel with an SV square (default), or HSL sliders, RGB sliders, or a hex field.
- FG/BG swatches and the last 16 colors. The project palette and the HSL/RGB fields come in Phase 5.
- The eyedropper button and **contrast-aware** hex text.

**Brush panel:**

- A preset grid with live stroke previews (rendered by the engine into small canvases, lazily).
- Settings groups: Tip (size, hardness, roundness, angle), Opacity & flow, Spacing, **Pressure** (size/opacity/flow toggles plus a curve editor with a live pressure dot), Tilt, Jitter and Smoothing & stabilizer.
- Actions: Reset, and Save as preset (Phase 4).

**Layers panel:**

- Rows show a thumbnail, name (double-click to rename), visibility 👁, lock 🔒, alpha lock, and opacity with blend in a row submenu.
- Drag to reorder (also keyboard: Alt+↑/↓).
- Footer: Add and Delete (Phase 3); Duplicate, Merge down, alpha lock, blend modes and ⋯ (Clear, Flip, Properties) come in Phase 5.
- The active layer has an accent border. A soft-deleted layer is restored with "Undo delete layer" (toast).

### 3.6 Customization (persisted)

| Setting                                                     | Scope                | Storage                                                    |
| ----------------------------------------------------------- | -------------------- | ---------------------------------------------------------- |
| Dock side, panel order, collapsed/hidden panels, dock width | Per user, per layout | `localStorage` (Phase 3); server-synced user prefs (later) |
| Left-handed mode (mirrors rail and dock)                    | Per user             | Same                                                       |
| UI hidden (`Tab`)                                           | Session              | Memory                                                     |
| Brush settings per tool, recent colors                      | Per user             | `localStorage`                                             |
| Pressure calibration curve                                  | Per user + device    | `localStorage` (Phase 4 settings screen)                   |
| Performance tier override                                   | Per device           | `localStorage`                                             |

"Reset workspace" restores the defaults.

## 4. Tablet layout (stylus-first)

```
┌──────────────────────────────────────────────────────────┐
│ ←  Moonlit harbor ▾  ● Saved     ↶ ↷   (A)  100% ▾  ⋯     │ 52px
├──────────────────────────────────────────────────────────┤
│ ┌──┐                                              ┌────┐ │
│ │🖌│                                              │ ◐  │ │  floating buttons open
│ │⌫ │                                              │ 🖌 │ │  popover panels
│ │▭ │             ARTBOARD                         │ ▤  │ │
│ │⬚ │                                              └────┘ │
│ │🪣│                                                     │
│ │✋│                                                     │
│ │■ │   ┃ size                                            │  edge quick-sliders
│ └──┘   ┃ opacity                                         │  (non-dominant side)
└──────────────────────────────────────────────────────────┘
```

- **Floating compact tool rail** (draggable to either edge, 56-px targets). The options bar is replaced by **edge quick-sliders** for size and opacity, placed on the non-dominant-hand side (configurable).
- **Color, Brush and Layers open as popovers** anchored to their buttons. One popover can be **pinned** as a side panel when the screen is wide enough (≥ 1100 px).
- **Pen and finger roles:**
  - the **pen draws**;
  - **fingers navigate**: pinch zoom, two-finger pan and rotate (rotation toggleable);
  - two-finger tap undoes, three-finger tap redoes;
  - long-press with a finger opens the eyedropper.

  Palm rejection turns on automatically after the first pen event. "Draw with finger" is an explicit toggle in ⋯.

- Apple Pencil hover (where reported) shows the brush outline before contact.
- Safe areas are respected, and controls never sit under the home indicator.

## 5. Phone layout (touch-first)

```
┌────────────────────────────┐
│ ←  Moonlit…  ● Saved   ↶ ↷ │ 48px + safe area
│                            │
│                            │
│         ARTBOARD           │
│        (full bleed)        │
│ ┃                          │ edge sliders: size / opacity
│ ┃                          │
├────────────────────────────┤
│  🖌    ⌫    ◉    ▤    ⋯     │ 60px bottom dock + safe area
└────────────────────────────┘
```

- **Bottom dock:** Brush (tap → brush sheet), Eraser, Color (the current color; tap → color sheet), Layers (sheet) and ⋯ (a tools grid: shapes, text, selection, fill, eyedropper, transform, plus view and settings).
- **Bottom sheets** have half and full snap points, swipe to dismiss and a drag handle. The canvas stays interactive above a half sheet.
- Gestures as on tablet. **Finger drawing is on by default**, because no pen is assumed; once a pen is detected, the user is asked whether fingers should only navigate.
- Every target is ≥ 44 px, and there's no hover-only UI. `touch-action: none` applies only on the canvas, so browser zoom still works elsewhere.
- **Large canvas notice** for 8192² on phones ([Perf §8.4](RENDERING_PERFORMANCE.md#84-memory-model-and-budgets)).

## 6. States and feedback

| State                             | Presentation                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Loading the document              | Artboard skeleton at the right aspect ratio with a progress ring; the viewport fills in progressively (chunked replay) |
| Unsupported (no WebGL2)           | Full-page message, "Your browser can't run the CanvasTogether canvas", with supported browsers and a back-to-lobby link  |
| Restoring after context loss      | Non-modal overlay "Restoring canvas…"; input paused                                                                    |
| Viewer role                       | Tools hidden. The top bar shows a "View only" badge, plus "Duplicate to edit" if allowed. Zoom and pan work.           |
| Pen pressure unavailable          | A one-time toast with a "Why?" link; the status corner indicator turns amber                                           |
| Local storage unavailable or full | A persistent warning banner (Perf §8.9)                                                                                |
| Offline (Phase 6+)                | The save status shows offline with the pending count; drawing continues                                                |

## 7. Presence placeholders (Phase 3 → Phase 7)

The UI reserves, but doesn't fake, these areas:

- **Top-bar avatar stack:** shows only you in Phase 3.
- **Canvas cursor layer:** a DOM overlay element exists (empty) for remote cursors and names.
- **Layers panel:** reserves a 16-px slot per row for "someone is drawing here" dots.
- **Share button:** not rendered until Phase 7.

Nothing implies that other people are present until Phase 7 ships.

## 8. Keyboard shortcuts (desktop; also with tablet keyboards)

| Action                                                                                      | Keys                                                                         |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Brush / Eraser / Eyedropper / Fill / Text / Shapes / Move / Selection / Lasso / Hand / Zoom | `B` / `E` / `I` / `G` / `T` / `U` / `V` / `M` / `L` / `H` (Space hold) / `Z` |
| Brush size − / +                                                                            | `[` / `]` (Shift = ×5)                                                       |
| Opacity 10%…100%                                                                            | `1` … `0`                                                                    |
| Undo / Redo                                                                                 | `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z`, `Ctrl+Y`                                  |
| Zoom in / out / fit / 100%                                                                  | `Ctrl/Cmd+=` / `Ctrl/Cmd+−` / `Ctrl/Cmd+0` / `Ctrl/Cmd+1`                    |
| Rotate view / reset                                                                         | `R`+drag / `Shift+R`                                                         |
| Swap FG/BG, default colors                                                                  | `X`, `D`                                                                     |
| New layer / duplicate / merge down                                                          | `Ctrl/Cmd+Shift+N` / `Ctrl/Cmd+J` / `Ctrl/Cmd+E`                             |
| Hide UI                                                                                     | `Tab`                                                                        |
| Transform / deselect / select all                                                           | `Ctrl/Cmd+T` / `Ctrl/Cmd+D` / `Ctrl/Cmd+A`                                   |
| Shortcut sheet                                                                              | `?`                                                                          |

Shortcuts for tools that aren't shipped yet are inactive and don't appear on the `?` sheet. Single-letter shortcuts are ignored while a text input has focus. The browser's own `Ctrl/Cmd+−/=` page zoom is overridden **only** while the canvas has focus.

## 9. Accessibility

- Every control is a real button, slider or menu (Radix primitives), with labels, `aria-pressed` on tools and `aria-valuetext` on sliders ("Size 12 pixels").
- Panels are landmarks (`<aside aria-label="Layers">`). `F6` cycles focus regions (top bar → tool rail → canvas → dock).
- The canvas element has `role="img"` with a live description (size, layer count). Drawing itself is inherently visual; keyboard users can still manage layers, colors, zoom and export.
- Contrast is ≥ 4.5:1 for text and ≥ 3:1 for icons and control borders. Focus rings are always visible.
- `prefers-reduced-motion` disables panel animations and the marching-ants animation (static dashes instead).

## 10. Component structure (React, `apps/web/components/workspace/`)

```
<WorkspacePage>                   server: requireUser + getProject (exists since Phase 2)
 └─ <WorkspaceClient project role>   dynamic import, ssr:false; creates Engine; error boundary
     ├─ <WorkspaceLayout layout=desktop|tablet|phone>
     │   ├─ <TopBar>  BackButton · ProjectTitle · SaveStatus · UndoRedo · PresenceStack · ZoomControls · Share · Export
     │   ├─ <ToolRail>            (desktop) / <FloatingToolRail> (tablet) / <BottomDock> (phone)
     │   ├─ <ToolOptionsBar>      (desktop) / <EdgeSliders> (tablet, phone)
     │   ├─ <CanvasHost>          <canvas> owned by the engine · <CursorOverlay> · <PresenceOverlay/> (empty)
     │   └─ <Dock> | <Popover> | <Sheet>  → <ColorPanel> <BrushPanel> <LayersPanel> <PropertiesPanel>
     ├─ <ShortcutLayer>
     └─ <Toasts>                  (existing ToastProvider)
```

State: the engine owns its document and tool state and exposes `subscribe/getSnapshot` (read with `useSyncExternalStore`). The workspace layout preferences live in a small module store backed by `localStorage`. **No new state library** is added. TanStack Query (already present) handles server data such as project metadata.

## 11. UX testing

- **Playwright:** layout selection at 375, 820, 1024 (coarse), 1280 and 1440. Tool switching, panel collapse and reorder persistence, keyboard shortcuts, viewer read-only state, and the unsupported-WebGL message (simulated).
- **Visual snapshots** per layout. Screenshots are written outside git, as in Phase 2.
- **axe accessibility scans** on the workspace chrome.
- **Manual sessions on real devices** ([Phase 3 plan §6](PHASE_3_IMPLEMENTATION_PLAN.md#6-testing-strategy)): a 10-minute drawing task per device, recording palm-rejection mistakes, missed strokes and gesture conflicts.

## Draw together (rooms), as built 2026-12-12

- **Lobby → "Draw together"**: three mode cards (Together, Side by side, Relay game) open "Start a room" (mode, name, canvas size, background; relay: minutes per turn 1–15, rounds "Everyone" or 1–12). "Have a code?" joins with a code typed loosely (`k7mq-2xdp`, spaces, a pasted link). "Your rooms" lists rooms you're in that haven't ended.
- **`/room/CODE`**: someone with the link who isn't in the room sees a join card (host, mode, people). After joining, the **waiting room** shows the big code (copy link, copy code, share sheet on phones), who's here with online dots, and the mode and settings, which only the host can change. The host presses **Start drawing**.
- **Room bar** (under the top bar): mode, code (copies the invite link), relay clock ("4:59 · 1/2 · on your canvas"; it turns orange in the last 30 s), avatars (faded when away), a reconnecting indicator, and the host menu (Pause/Resume, Next round now / Finish the last round, End for everyone).
- **Together**: one canvas. Other people's strokes appear while they draw, as a round line in their colour with their name at the tip; the exact brush replaces it on release. Undo only undoes your own changes.
- **Side by side**: your canvas fills the workspace; another person's canvas is shown live in a floating viewer (chips pick whose; pan and pinch inside; a button makes it bigger). On tablets and desktops, "fit" leaves room for the viewer.
- **Relay game**: everyone starts on their own canvas. When the timer ends, your stroke in progress is finished and sent, "Time's up! Next: Bo's canvas" counts down 3-2-1, and the next canvas opens. While paused, drawing stops. At the end, a gallery shows every canvas live ("Keep drawing" on yours, "View" on the others).

## Export, brand and 404 (as built 2026-12-12)
- **Export** (download icon, top bar right). The dialog shows a preview and offers:
  - **Format:** PNG (lossless, default), JPEG (quality 0.95; white behind transparent backgrounds) or WebP (lossless).
  - **Size:** Full (one image pixel per canvas pixel) or Half.
  - The engine renders the artwork in pieces the size of the screen's drawing buffer and stitches them. It is not a screenshot, so a 4096² canvas exports at 4096². Images bigger than the browser can hold (16.7 MP) are shrunk, with a note.
  - The file is named after the canvas. Viewers can export too.
- **Brand:** the mark is a paintbrush on a black tile painting a yellow and a pink stroke (`components/brand-mark.tsx`). The same drawing is the tab icon (`app/icon.svg`), the home-screen icon (`app/apple-icon.tsx`) and part of the share images.
- **404:** `app/not-found.tsx` (a crumpled sheet sticker, "This page wandered off", links to Your canvases and Home). Canvas and room "not found" screens use the same sticker.
- **Rooms:**
  - Each mode suggests a canvas size, marked "Best": Together → Landscape 1920×1080; Side by side → Square 1600×1600; Relay → Quick sketch 1200×1200. A size you pick yourself stays.
  - The host can still change the size in the waiting room.
  - The lobby's "Your rooms" are cards: mode sticker, status (waiting / live / round), host, code, avatars, copy invite, Open/Rejoin.

## Motion and phone inputs (2026-12-12)
- **Page changes:** the old page fades out (110 ms) and the new one rises in (200 ms) using React `<ViewTransition>` (`components/page-transition.tsx`).
  - Only navigation animates; typing in the lobby search doesn't.
  - Clicks pass through during the animation.
  - Reduced motion turns it off.
- **Pop-ups:** they open and close with one consistent motion (all in `app/globals.css`):
  - Menus pop from their button (150 ms in, 90 ms out).
  - Dialogs scale in on desktop and slide up as a sheet on phones.
  - The navigation drawer slides from the left.
- **Lobby sort:** "Sort by" is an app-style menu (dark menu with a check mark), not the browser's native select.
- **Phones:** text fields are 16 px on touch screens, so iOS no longer zooms in when one is focused and stays zoomed. Pinch-zoom still works.

## Phones, Instagram and stroke feel (2026-12-13)
- **In-app browsers:** Instagram, Facebook, TikTok, Snapchat and similar apps open links in their own browser.
  - There, a bottom sheet says "Open in Safari to draw" ("Chrome" on Android). Google refuses sign-in inside those browsers, and drawing is limited.
  - The button uses `x-safari-https://` on iOS 17+ and an `intent://` link on Android.
  - "Copy link" and a "tap •••" hint are fallbacks.
  - "Not now" hides the sheet for the visit.
  - Detection: `lib/site/in-app-browser.ts`.
- **Room bar on phones:** it sits 10 px below the top bar (it used to touch it). The side-by-side friend panel moved down to match.
- **Stroke feel without a stylus:** Pencil, Ink pen and Marker taper in at the start and thin out with speed (velocity dynamics; see DRAWING_ENGINE_DESIGN §4.2). A stylus with real pressure works as before.

## Profile, sidebar, code box and motion (2026-12-13)
- **Profile:** a single card with the avatar, name, email, "Signed in with" and "Member since", plus **Sign out**. The active-session count, the Google-name note and "Sign out everywhere" were removed at the product owner's request.
- **Sidebar:** the whole profile block at the bottom left (avatar, name, email) opens the account menu upward: Lobby, Profile & settings, Sign out.
- **"Have a code?" box:**
  - It keeps at most 8 letters and digits, upper-cases them, and adds the dash after the 4th ("K7MQ-2X").
  - A pasted invite link becomes its code.
  - **Join** turns on only at 8 characters (`formatCodeInput` and `codeInputComplete` in `lib/rooms/codes.ts`).
- **Motion** (all off under reduced motion):
  - **Landing:** the hero strokes paint themselves while a paintbrush rides along the yellow one (SVG `animateMotion`). The hero text rises in line by line, and the feature cards and the "Draw together" section rise in as they scroll into view (scroll-driven, where supported).
  - **Lobby:** canvas cards and rows pop in one after another.

## /canvas replaces /lobby (2026-12-13)
- **New address:** the canvases home (formerly "the lobby") is at **`/canvas`**; a canvas stays at `/canvas/[id]`.
  - `next.config.ts` permanently redirects `/lobby` (with its query) to `/canvas`, so old links and bookmarks work.
  - The default sign-in return address, the app manifest's `start_url` and the robots rules use `/canvas`.
  - The user menu says "Your canvases", and the workspace back arrow is "Back to your canvases".
- **Feels live:**
  - The welcome banner's strokes paint themselves with the riding paintbrush, then float gently.
  - Shiny four-point stars twinkle across the banner and the "Draw together" section (`components/sparkles.tsx`).
  - A small pulsing dot sits on "Your studio", and the text rises in.
  - Reduced motion: every animation runs once, instantly, with no loops.

## Banners on every page and the new room card (2026-12-13)
- **`components/page-banner.tsx`:** one animated banner for Canvases (green, "Ready, set, draw!"), Shared with me (sky, "Made with friends"), Recently deleted (bubblegum, "Second chances") and Profile (tangerine, "That's you!").
  - It has the self-painting strokes with the riding brush, gentle float, twinkling stars and rising text.
  - Profile moved from sunshine to tangerine so the yellow stroke and stars stay visible.
  - The motif sits so the yellow stroke's round end is inside the banner's rounded corner; it used to be clipped into a ragged edge.
- **Room card ("Your rooms"):**
  - A tinted stage with the mode sticker, a status chip (pulsing when live) and a dashed ticket-style code chip that copies the invite link.
  - Below: the full room name, mode and host, the people's avatars with an "N artists" count, and a big **Open** (sunshine) or **Rejoin** (midnight, when live) button.
  - The cards lift on hover and pop in one after another.

## Per-page brush art and room copy (2026-12-13)
- **`StrokeMotif` variants:** each page has its own design, coloured against its background.

  | Variant | Page | Design |
  |---|---|---|
  | `classic` | Landing | The original sweep |
  | `ribbon` | Canvases | A long ribbon with a small wave |
  | `loop` | Shared with me | A loop-de-loop |
  | `zigzag` | Recently deleted | A bouncy zigzag |
  | `swirl` | Profile | A signature swirl |

  - The paintbrush rides each design's main stroke, with bristles in that stroke's colour.
  - Every stroke either ends well inside the art (its round cap shows) or runs off a straight edge, never through a rounded corner.
  - The dash pattern is `1 2`, so no stray dash can show before the stroke draws in.
- **Rooms:**
  - The top-left card shows only the name and size; the role is hidden, since everyone there draws.
  - The code chip in the room bar and the code ticket on "Your rooms" cards copy only the code ("K7MQ-2XDP").
  - The waiting room keeps its separate "Copy invite link" and "Copy code" buttons.

## Right-click menus, hints and custom shortcuts (2026-12-13)
- **Canvas cards and rows:** right-click (or long-press on touch) opens the same actions as the ⋯ button, where the pointer is: Open, Rename, Duplicate, Delete, or Restore and Delete forever in the trash. `menuEntries` in `project-items.tsx` feeds both menus.
- **Hints:** tool, undo/redo, fit, export and shortcut buttons show a quick dark hint on hover or keyboard focus, with the label and the current keys (⌘/⇧ on Apple devices, Ctrl/Shift elsewhere). Accessible names include the keys, e.g. "Brush (B)".
- **Shortcuts** (`lib/drawing/shortcuts.ts`):
  - Every action has default keys. New ones: **N** new layer, **⌘⇧E** export, **?** shortcut list.
  - The keyboard button in the top bar, or **?**, opens the editor: click a key, press the new combo; Esc cancels, Backspace clears.
  - Taking a key from another action moves it, with a note saying so.
  - Changes are saved on the device (`localStorage` "dt-shortcuts-v1"), and there's per-row reset plus "Reset all".
  - Space (hold to pan) and Escape are fixed.
  - Drawing shortcuts don't fire while a dialog has focus.

## Paint bucket, pencil, room menus and the first undo (2026-12-13)
- **Paint bucket** (G, `lib/drawing/studio.ts` → `bucketFill`; pixels in `packages/engine/src/raster/fill.ts`):
  - **What it fills:** a tap floods the area under the point. The area is judged on everything visible (all layers), so line art on one layer can be filled on another. The fill lands on the selected layer as one undo step.
  - **Background protection:** if the connected region reaches any canvas edge, the bucket refuses the fill with a notice before encoding patches or changing the document. Uniform backgrounds are rejected before gap-distance processing. Small gaps can still close with Close gaps; larger openings are rejected. This intentionally also rejects an enclosed region that touches the artboard edge. Change the canvas background separately.
  - **Styles:**
    - **Solid** uses the current colour.
    - **Gradient** blends the colour into the second colour. It runs top to bottom, or along a drag.
    - **Radial** blends from the tap point outward, or out to where the drag ends.
    - Blending is done in linear light, so the middle of a blend isn't muddy.
  - **Options:** under the sliders button, saved on the device (`dt-fill-v1`):
    - Tolerance, default 16%.
    - Grow under lines, default 1 px.
    - Soft edge (feather), off by default.
  - **How it's stored:**
    - Fills are `fill` ops with lossless PNG patches, kept inline in the document (≤ 16 KiB each, split into pieces when bigger), so collaborators and the server get them with the CRDT.
    - A full 1920×1080 gradient is about 260 KB.
    - At most 256 pieces per fill; beyond that a notice asks for a solid fill or a smaller area.
- **Pencil** now reads as graphite instead of a pale grey line: slightly flat, harder tip, stronger flow, more grain (scatter and opacity jitter).
- **Undo after the first stroke:**
  - **Cause:** Yjs runs change observers before the UndoManager records the step, so the Undo button stayed disabled after a first stroke.
  - **Fix:** the store now emits `historyChanged` when the undo stack changes, and the studio refreshes on it.
- **Your rooms:** right-click (long-press on touch) or the ⋯ button gives these actions:
  - Open or Rejoin, Copy code.
  - The host: Rename (before the start) and Close room.
  - Guests: Leave room (before the start).


## Side by side, join requests, blend pen, gap closing and brand files (2026-12-13)

- **Shortcuts button:** now bottom-left in the workspace (desktop), out of the top bar.
- **Side by side:** everyone's canvas is laid out on your drawing surface: yours first, then the others next to it, at most 4 to a row with a gap of 12% of the canvas width. They pan and zoom with your view (pan or pinch to look around), and your pen only draws on yours. Each one has a name chip with one control, the eye: watching shows them big at the side and follows their pen (pressing it again stops); chips never get wider than their canvas and shrink to a colour dot when zoomed far out. Only pinned canvases (up to 2) show big in the side panel, which appears with the first pin; "Watching live" there follows that person's pen (the view glides to where they draw; tap again or drag to stop). It follows strokes, not an idle cursor (no hover is broadcast). Neighbours on the surface are live previews rendered at 720 px and scaled, so they soften when you zoom far in. Live canvases mount only while on screen, because browsers keep about 16 WebGL contexts per page.
- **Rooms hold 16 people** (was 8), with 16 participant colours.
- **Join requests:** after the start, late joiners in Together and Side by side rooms see "Ask to join", then "Waiting for {host}…", and go straight in when admitted. The host gets a card for each request with Decline and Admit. A declined person can ask again.
- **Paint bucket, Close gaps:** the bucket fills inside a shape whose outline has a small gap (default 32 px at 100% zoom, 0 = off). It works out where the gap closes, fills the inside, then grows the fill back up to the line. Tapping in a pocket narrower than the gap falls back to a plain fill.
- **Blend pen:** a soft brush that glides back and forth between your primary and secondary colours along the stroke (every 480 canvas px), mixed in linear light so the middle doesn't go muddy.
- **Brand files:** `apps/web/public/brand/` holds the mark and the wordmark as SVG (text outlined, so no font is needed) and PNG (512/1024 px mark, 1276×256 CanvasTogether wordmark, dark and white). Outlined from Outfit ExtraBold (SIL Open Font License, which permits this). The mark (2026-12-13, redrawn): a blue-handled paintbrush (highlight, metal ferrule with crimps, cream bristles dipped in yellow) on the black tile, painting a yellow and a pink brush stroke (two people drawing together) with darker bristle streaks, a soft highlight and dry-brush ends that split into tapering gaps between the bristles (no loose spikes), plus paint drops and a sparkle. The same drawing is in `components/brand-mark.tsx` (header, iOS icon), `app/icon.svg` (tab icon) and the brand files; the PNGs are rendered from the SVGs at the sizes above, on a transparent background.
- **Hydration fix:** the quota text on `/canvas` (sidebar meter and banner subtitle) waits for hydration (`useHydrated`) before showing numbers, so it can no longer differ from the server HTML when the quota query finishes before that part hydrates (React error #418 in the console).
- **Back to your canvas:** in any workspace, once your canvas is (nearly) out of sight after panning or zooming, a dark pill sits on the edge of the view toward it, with an arrow pointing at it; tapping it fits the canvas again (`Studio.homeGuide`).
- **Relay swap:** when a round ends, a 3.2 s overlay plays: "Time's up! Pens down." with your canvas, then it slides away as the next person's canvas swings in ("Swapping canvases…"), settles ("Your turn!"), and zooms toward you as the real canvas eases in. Both cards are live. Reduced motion turns the movement off.
- **Relay and side-by-side results:** a carousel shows one canvas big at a time: arrows, dots, a "2 / 4" counter, swipe or the arrow keys, with who drew it in turn order ("Ada → Bo"). Only the slide on show and its neighbours hold a live canvas. Every canvas is also a card below; a card's expand button shows it in the carousel.

## Watching, turn seconds, results playback (2026-12-13)

- **One control to watch:** on the surface, a person's chip only has the eye ("Watch Ada live" / "Stop watching Ada"); pin and observe were the same thing. The side panel still has Unpin and the "Watching live" toggle.
- **Keyboard shortcuts button:** same padding (`p-1.5`) and button size (`size-11`, 20 px icon) as the tool rail above it.
- **Landing badge:** "Grab a pen, call your friends!" with a sparkle, in the same style as the "Ready, set, draw!" banner badge.
- **Relay turns in seconds:** "Time per turn" steps through 30 s, 45 s, 1 min, 1 min 30 s, 2, 3, 4, 5, 7, 10 and 15 min (default 5 min, at least 30 s). Rooms store `settings.roundSeconds`; rooms made before keep `roundMinutes` and still work (`roundSecondsOf`). The API still accepts `roundMinutes`.
- **Relay clock:** just the countdown and the round ("2:41 · 1/2"); whose canvas it is shows in the title. It turns orange for the last 30 s, or the last quarter of a short turn.
- **How it was made:** on the results carousel, a relay canvas lists its artists in turn ("1 You started it › 2 Bo added"). Tapping a step shows the canvas with only those people's strokes; "Play it back" steps through them. The renderer draws a subset of ops by author (`Renderer.setAuthorFilter`, `Studio.setAuthors`). Someone who drew on the same canvas twice (more rounds than people) shows all their strokes at their first step.
- **Watch windows (2026-12-13):** pressing a person's eye opens their canvas as a floating window: a live dot, their name and an X to close; no pin icon or status words. It follows their pen by itself; dragging inside the canvas to look around pauses that for 4 s. Drag a window by its header to move it anywhere (it keeps its header on screen, moves on `transform` in animation frames, and lifts with a bigger shadow while held); the one you touch last is on top. A second window opens a little lower and to the left of the first.
- **Canvas cards:** sharing shows as icons, not words: on a canvas shared with you, the owner's picture with a small pencil (can edit) or eye (view only) badge; on yours, a people icon with the count. The words stay in the tooltip and the accessible name ("View only · shared by Bob Ross").
- **One icon-button size (2026-12-13):** every icon-only button is 44 × 44 px (`size-11`), from one component, `components/ui/icon-button.tsx` (`IconButton`, or `iconButtonClasses()` for Links and Radix triggers; variants ghost, soft, paper, muted, dark). This covers the workspace top bar, back link, tool rails (phone and desktop; only screens under 360 px wide drop to 36 px), panel and layer-row buttons, sheet close, fill options, notices, the canvases page (card ⋯ menu, grid/list toggle), room bar, room cards, steppers, the watch windows, surface chips (now 44 px tall) and the results carousel. In rooms the code button, relay clock, Admit/Decline and the results steps are 44 px tall to match. Colour swatches and avatars are not buttons in this sense and keep their sizes. `e2e/icon-buttons.spec.ts` measures them.

## Select tool, pictures and the canvas menu (2026-12-13)

- **Select (V):** the first tool in the rail and the phone dock.
  - **Picking things up:**
    - Drag a box on the canvas: painted content on visible, unlocked layers that the box touches is picked up (a stroke's path counts with its brush width; a fill counts only where it is painted).
    - A click picks only the topmost painted object under the pointer. Zero-opacity layers are not pickable. A continued stroke counts as one object; all patches in an imported image count as one image, rather than hundreds of pieces.
    - Shift-drag adds to the selection; Alt-drag takes away from it.
    - A long stroke stored as several ops is always picked up whole.
  - **The frame:** a dashed frame with 8 square handles and a blue rotate handle above the top edge. Edge handles hide when the frame is small on screen.
  - **Changing the selection:**
    - Dragging inside it moves it.
    - A corner scales from the opposite corner and keeps the proportions; Shift scales freely.
    - An edge scales one way.
    - The rotate handle turns it about its centre; Shift turns in 15° steps.
    - Arrow keys nudge 1 px (Shift: 10 px).
    - The cursor shows what a press will do.
  - **Options pill** (phones: a strip above the dock):
    - with a selection: "N selected" (or "Image"), Flip horizontally, Flip vertically, Rotate 90°, Duplicate (⌘D, copies a little down and right and selects the copy), Delete (Delete/Backspace), Cancel, Done;
    - with nothing selected: how to select, Select all (⌘A) and Add an image.
  - **Putting it down:**
    - Done, Enter, a click outside the frame, or another tool puts it down as **one undo step**.
    - Escape (or Cancel) drops it unchanged.
    - Undo while it's still selected steps back through its moves first.
  - **While moving:** the selected things are drawn on the overlay (rendered once by `Renderer.renderOps`, left out of their layer with `Renderer.setHiddenOps`), so moving stays smooth however much is selected. Others in a room see the change when it's put down.
  - **Sharp at any size:** strokes stay sharp: they are redrawn from their samples, with the brush scaled. Fills and pictures reuse their pixels, so moving things many times never blurs them (see the document format §4.3).
  - **Eraser strokes** that touch the box move along with what they erased, so erased parts stay erased. Known limit: such an eraser can also erase other things on the same layer where it lands.
- **Pictures:**
  - **Adding one:**
    - "Add an image" in the Layers panel, the canvas menu, the select tool's pill, or ⇧I;
    - or drop an image file on the canvas (a dashed "Drop to add the image as a new layer" target shows while dragging);
    - or paste an image (⌘V).
    - PNG, JPEG, WebP and GIF (first frame), up to 20 MB.
  - **Where it goes:**
    - The picture becomes a new **image layer** above the current one, named after the file, with an image icon in the layer list.
    - It's centred at its own size, or at most 80% of the canvas, and picked up at once so it can be placed and then put down with Done.
    - "Adding image…" shows while it's prepared.
    - Big pictures are shrunk to fit what one change may carry (about 800 kB of WebP pieces, long side at most 2048 px; see the document format §5).
  - **Using it:** image layers can't be drawn on. With a drawing tool on one, the notice says so and offers **Draw on a new layer**, which adds a layer above it. Clicking or dragging on the picture with the select tool picks up the whole picture.
- **Canvas menu:** right-click on the canvas (mouse only; a long press on touch keeps drawing) opens a menu at the pointer.
  - With a selection: Done, Cancel, Flip horizontally/vertically, Rotate 90° right/left, Duplicate, Delete.
  - Otherwise: Undo, Redo, Select, Select all on this layer, Brush, Eraser, Pick colour here, Add an image…, Fit to screen.
  - Each item shows its keys. The right button never draws.
- **Phone dock:** see "Bigger, calmer phone dock" below (it used to squeeze all 7 tools into 40 px buttons).

## First paint of a busy canvas (2026-12-13)

- **The problem:** a canvas with a lot on it (a room where many people drew) is built tile by tile (256 px squares, 6 ms of work per frame), so after the loading skeleton the drawing used to appear in patches.
- **Now:**
  - Once the canvas opens, if anything in view still has to be drawn, the page covers the canvas area (`components/workspace/paint-cover.tsx`). The artboard shows the canvas's last thumbnail, blurred, with the skeleton's band of light sweeping across it (a plain sheet when there's no thumbnail), exactly where the drawing will be.
  - A dark pill under it says "Painting the drawing… 64%", with a yellow progress bar. The progress is real: tiles drawn of the tiles in view (`Renderer.paintProgress`).
  - Meanwhile the renderer gets 28 ms per frame instead of 6 (`Renderer.setRasterBudget`), so it finishes several times sooner.
  - When everything in view is drawn (`whenIdle`, at most 12 s) the cover fades out over 0.3 s, and the sharp drawing is simply there.
  - A blank or light canvas never shows the cover.
  - The top bar, tools and panels stay usable. Pressing the canvas (to draw or move around) ends the cover at once and puts the budget back.

## Smoothing, select scope, layer order and deleting layers (2026-12-14)

- **Line smoothing:**
  - Set in the top bar ("Line smoothing", Off/Light/Strong and a slider; also in the phone sheet). Stored per browser (`dt-smoothing-v1`, default 40%).
  - While drawing, the line trails the pen a little (a stronger one-euro filter and stabilizer).
  - When the pen lifts, the stroke is cleaned: points that add nothing are dropped (Ramer–Douglas–Peucker on position and pressure), then the curve is redrawn through the rest (centripetal Catmull–Rom). Corners sharper than 80° stay sharp. The tolerance is in screen pixels, so it works the same at any zoom.
  - The cleaned stroke replaces the live one before it's saved, so everyone (and every replay) sees the same line (`packages/engine/src/stroke/cleanup.ts`).
- **Select from all layers or this layer:**
  - A switch beside the select tool ("All layers" by default, "This layer"), remembered per browser.
  - With All, a marquee picks from every visible, unlocked layer, and one move, rotate or scale changes them all in one undo step.
  - Changing the current layer keeps an all-layer selection.
- **Layer order:** drag a layer by its grip (or focus the grip and press ↑/↓). The rows slide out of the way as you drag and glide into their new places.
- **Deleting a layer:**
  - Click a layer's name (it gets a ring), then press Delete or Backspace.
  - ⌘/Ctrl+Delete deletes the current layer at any time. So do the layer's ⋯ menu and the canvas right-click menu ("Delete layer").
  - A note says "Deleted “Layer 2”." with Undo, for 6 s.
  - Pressing the canvas, changing tool or starting a selection clears the ring, so Delete goes back to deleting a selection.
  - The last layer can't be deleted.

## Party games: turns, words, rating together, podium, play again (2026-12-14)

- **Impostor:**
  - Each person has one turn, of several strokes ("Strokes per turn", 2 by default). The turn passes only after the last stroke.
  - The strip says "Your turn: 2 strokes!", then "1 more stroke!".
- **Words:**
  - About 600 words in 12 categories, plus 70 battle themes and 30 telephone ideas.
  - Prompts are sometimes short sentences built from a word ("a dragon reading a book", "a cat on the moon").
  - In the waiting room the host picks categories ("Everything" or any mix). This applies to all three games and to the telephone idea button.
- **Draw Battle rating:**
  - The drawings come up one at a time, the same one for everyone at once ("Drawing 2 of 4"), 20 s each.
  - Everyone except its artist rates it. It moves on as soon as all of them have.
  - The artist sees "This one's yours!" and no stars. The server only takes ratings for the drawing on screen.
  - Faces under the drawing show who has rated it, but not how.
- **Results podium:**
  - Third rises from below first, then second, then the winner, who gives a little bounce.
  - Then fireworks burst over the card (a canvas that stops by itself after a few seconds).
  - Reduced motion shows the podium at once, with no fireworks.
- **Play again:**
  - When any game (or a relay) is over, the host has "Play again". Everyone goes back to the same room's waiting room, with the same code and people, to pick a game and start again.
  - The finished drawings stay with their owners. Others see "Ada can start another game here."

## Phone sheets (2026-12-14)

- "New canvas" opens at once: the `?new=1` in the address is set in the browser's history, with no trip to the server.
- Every bottom sheet has a grab bar. Dragging it, or the sheet's heading, down moves the sheet with the finger. Let go past 30% of its height (or flick) and it closes; otherwise it springs back.

## Bigger, calmer phone dock (2026-12-14)

- **Phone dock:**
  - Holds the four tools used all the time (Brush, Eraser, Paint bucket, Select), a More button, the colours and Layers. Every button is a full 44 px (40 px under 360 px wide).
  - More opens a row above with Lasso fill, Eyedropper and Move view, each named. Picking one closes the row.
  - While one of those is the tool in use, More shows its icon, highlighted.
- **Tablet rail:** on touch screens at least 700 px tall, the tool buttons are 48 px and their icons a little larger.

## Only your canvases, still results, seamless undo, draggable sheets (2026-12-14)

- **All canvases** (and Recent) shows canvases you own, plus ones shared with you to draw on. Room canvases you could only watch don't appear there: a friend's battle, side-by-side or telephone drawing, or a relay canvas that went back to its starter. They're still under "Shared with me" and in the room.
- **Game results:** the podium, telephone chains and the impostor's drawing are still pictures, like canvas cards. They can't be panned or zoomed, and swipes and the wheel scroll the page.
- **Undo, redo and any edit to a canvas already on screen:**
  - The tiles it changes keep showing their old pixels while the new ones are drawn in spare slots.
  - When every changed tile in view is ready, they swap in one frame (`Renderer` `stale`/`fresh`). So there are no holes and no patchwork while a big fill is undone.
  - While that's going on the renderer takes 12 ms a frame instead of 6.
  - `stats().holes` counts tiles a frame couldn't draw; an e2e test checks that undoing and redoing a fill on a 4096² canvas adds none.
- **Phone sheets** (Brush, Colour, Layers in the workspace) use the shared `components/ui/bottom-sheet.tsx`.
  - They slide up and slide away.
  - They close with ×, a tap outside, Escape, or a drag down from the grab bar or top row, like the dialogs on the canvases page (the same `sheetDrag`).

## Side-by-side drawings stay together (2026-12-14)

- **On the canvases page** your canvas from a side-by-side room is one card showing everyone's drawing from that room. They're laid out in whichever rows and columns show each one biggest, yours first (outlined), each with its artist's colour, with a "Side by side · 3" chip. The others' canvases don't get cards of their own (see "Only your canvases" above).
- **Opening it** shows your canvas with everyone else's beside it, as they were laid out while drawing together. The view first fits all of them (and so does Fit to screen).
  - You can only draw on yours; theirs are to look at. Each friend sees the same group from their own card and can only change their own.
  - While the room still exists the others update live; after it expires they show as last saved.
- **How:**
  - Room canvases now keep their room's mode (`Project.roomMode`, no index). Canvases made before this take it from the room while the room still exists.
  - The group is found through the canvases shared with you (the existing collaborator index) and sent as `ProjectDTO.group`.
  - The canvas page lays it out with the room's `SurfaceCanvases`, which now also works without a live room connection.

## Brush families, paper grain, a bar that always fits, eraser reach (2026-12-14)

**Brushes by family.** Artists' apps (Procreate, Clip Studio, Krita, Fresco) group brushes the same way: sketching pencils, inking pens, markers, paint, airbrush, erasers. The brush menu now lists those six families; pointing at (or tapping) a family opens its brushes beside it, each with a one-line hint. 24 presets in all:

| Family | Brushes |
| --- | --- |
| Pencils | Pencil, Hard pencil (2H), Soft pencil (6B), Mechanical pencil, Coloured pencil, Charcoal |
| Pens & ink | Ink pen, Fineliner, Technical pen, Brush pen, Calligraphy |
| Markers | Marker, Felt-tip, Highlighter |
| Paint | Blend pen, Round brush, Flat brush, Gouache, Watercolour wash, Crayon |
| Airbrush | Airbrush, Hard airbrush |
| Erasers | Eraser, Soft eraser |

Tips are round (an ellipse with roundness and rotation); texture tips are still to come.

**Paper grain instead of per-dab jitter.** Big pencils used to show as a row of round blotches: each dab had random size, opacity and scatter, so at 100+ px every dab read as its own circle. Pencils, charcoal and crayon now take their texture from a procedural paper grain fixed on the canvas (`brush/grain.ts`, mirrored in `dab.frag`), the way real graphite catches the paper's tooth. The grain is the same under every dab, so it doesn't change with brush size, and thin dabs (≤ 4 px) get less of it, so fine lines stay unbroken. Old strokes keep the parameters they were drawn with. Checks:
- `brush-quality.test.ts` draws every brush at 3, 12, 48 and 160 px, with a pen and with a mouse. It requires no brush-sized blotches, no bumpy edges and no holes.
- `engine-draw.spec.ts` checks that the GPU grain matches the CPU reference, with 0 bad pixels in Chromium, Firefox and WebKit, in both half-float and RGBA8 stroke buffers.

**The brush bar always fits.** The bar sizes itself by its own width (`@container/bar`). When it's short of room:
- the Size and Opacity names go to screen readers only;
- the brush name shortens (with an ellipsis);
- the eraser's switch shrinks to icons.

Sliders never get narrower than 64 px. Sizes from 10 px up show whole pixels ("101 px", not "100.5 px"), so values are one line. `brushes.spec.ts` checks this at 1280, 1024, 820, 390 and 360 px with the longest names and widest values: nothing overlaps, spills, wraps or squeezes.

**Eraser: This layer / All layers.** The eraser bar (and the phone's brush sheet) has the same switch as the select tool.
- *This layer* (the default) erases the selected layer.
- *All layers* erases every visible, unlocked layer with one stroke. Image layers are left alone.

The stroke is copied to each layer as its own ops in the same transaction, so one undo restores everything and collaborators see the same result. While dragging, the cut shows on the selected layer; the other layers update when you lift. The choice is kept in this browser.

**Rotating banner badge.** The small badge over each dashboard banner cycles through short phrases (`lib/site/badges.ts`):
- the outgoing phrase lifts away and the next springs in, the sparkle twirls, and the pill eases to the new width;
- it pauses in background tabs and stays still with reduced motion;
- screen readers get the first phrase only.

## Tool types from the rail (2026-12-14)

Tools that come in types (Brush, Eraser, Select, Paint bucket) carry a small corner mark in the tool rail and the phone dock.
- **First click:** picks the tool and opens nothing, so switching tools stays one quick click.
- **Click on the tool in use** (or Enter on it): opens its types beside it. The rail's menu opens to the right; the phone dock's opens above.
  - **Brush:** the brush families, each opening its brushes beside it (on hover, tap or →). This is the same menu as the brush bar's.
  - **Eraser:** the erasers, plus "Erases: This layer / All layers".
  - **Select:** "Select from: This layer / All layers".
  - **Paint bucket:** Solid / Gradient / Radial.

Click-to-open rather than hover, because hover flyouts on a rail close when the pointer cuts the corner and don't exist on touch. The tooltip still shows on hover, and says "click for types" on the tool in use. Tools without types (lasso, eyedropper, move view) never open a menu. `brushes.spec.ts` covers this at desktop and phone sizes.

## Room passcode (2026-12-14)

The host can lock a room with a 4-digit passcode.
- **Where:** the Passcode switch in the waiting room's invite card, or the lock in the room bar once drawing has started. The lock shows the digits and a count of people asking.
- **Turning it on:** happens at once (the save follows behind) and starts at `0000`, selected so the host can type their own straight over it. **New code** swaps in four random digits. A failed save puts back what the room has.

With the passcode **on**:
- A friend with the code sees "Enter the room's passcode". Four digits join at once (no button needed), in the waiting room or straight onto the canvas after the start.
- A wrong passcode says how many tries are left (5 in all). After that, the friend can only ask the host.
- "No passcode? Ask <host> to let you in" sends a request. The host sees it in "Asking to join" (the waiting room's people card, or the lock's popover) and can Admit or Decline. There is **no pop-up**, so a locked room stays calm while you draw.

With the passcode **off**, rooms work as before: the code opens the waiting room, and after the start people ask and the host gets the pop-up.

Party games and relays still can't take anyone new once started, passcode or not.

## Timelapse videos (2026-12-14)

When a room or game ends, each finished drawing gets a **Timelapse** button:
- in the results carousel of relay, Together and Side-by-side rooms;
- on the Draw Battle podium;
- on the Impostor drawing;
- on each drawing in a Telephone chain.

The button opens a dialog. It makes the video (with a progress bar), plays it on a loop, and offers **Save video** (and **Share** where the device can share files).

**How it's made:**
- The canvas is drawn again in this browser from its own ops, in the order they were made (engine `planTimelapse` / `TimelapseDoc`). **Every stroke grows along its path at the pace it was drawn.** Strokes keep the time between their samples, so the replay feeds them through the renderer's live-stroke path, the same one used while drawing. When a stroke ends, its real ops are committed, so the last frame is the canvas exactly.
- Fills, pictures and shapes appear at the moment they were made. An eraser set to "All layers" is drawn once and lands on every layer.
- Every frame is the real renderer's output at video size: full HD in the canvas's shape (1920×1080, 1080×1080 or 1080×1920), 30 fps. It's never a screen recording.
- **Length:**
  - Pen-down time is kept. Pauses between strokes count at most 1.5 s, whether they lasted seconds, a relay's swap, or days before someone carried on. A pause inside a stroke (the pen held still on the screen) counts at most 0.5 s.
  - The drawing part lasts `4 + 8·√minutes` seconds, kept between 2 and 30 s, and is never slower than real time. So a few seconds of scribbles play at their own speed, a 1-minute sketch takes about 12 s, a 3-minute relay about 18 s, and 10 minutes or more takes 30 s.
  - Half a second of blank paper comes first, then 2.5 s on the finished picture.
- **Caption:** who is drawing, with their colour; a relay adds "Turn 2 of 3". A progress line sits under the canvas, and the end card says "Drawn by ada and bo".
- **Name tags:** when more than one person drew the canvas, a pill with the artist's name in their colour follows each pen as the stroke grows (it stays a moment after the pen lifts, then goes). It shows who drew what, which a solo drawing app can't.
- **Shape (Pro):** "Like the canvas" (above) or "Vertical 9:16" (1080×1920) for Reels, TikTok and Shorts. The vertical video keeps the canvas and caption out of the top eighth and the bottom sixth, where those apps put their own buttons and text. The choice is for saving and sharing, so it shows only with Pro (see `docs/PLAN_FEATURES.md`), and only when the canvas isn't tall already. The file is named `…-timelapse-vertical.mp4`.
- **App name:** "CanvasTogether" sits on the right of the caption while it draws, and the end card shows canvastogether.com, so a shared video says where it was made. It's the same on every plan: Free only watches in the app, and saving is Pro's.
- **No day markers:** a break of minutes or days plays as the same short pause, and nothing marks it. Most room drawings are made in one sitting, and a "Day 2" card would interrupt the drawing for the few that aren't.
- **Play it back:** in a relay's results, this plays the same video over the picture. A video is made once per page and shared with the Timelapse dialog.
- **Encoding:** H.264 via WebCodecs, packed by our own MP4 writer (`lib/video/mp4.ts`, index first so phones and galleries open it at once). Making a video takes seconds. Browsers without a usable H.264 encoder record the same frames with MediaRecorder instead: WebM or MP4, made in real time.
- What's on the canvas at the end is what's replayed: strokes that were undone or deleted aren't in the video.

## Relay rounds are laps (2026-12-14)

In a relay, **one round is a full lap**: you start on your own canvas, then it passes to each friend in turn, so every canvas goes round everyone once.
- With 2 players and 1 round, that's 2 turns: your own canvas, then your friend's.
- The setting goes from 1 to 5 rounds (default 1); turns = rounds × players.
- In the room, the clock says "Turn 1/2", or "Round 1/2 · Turn 2/3" when there's more than one round. The host's menu says "Next turn now" and "Finish the last turn".
- Internally the room's `round`/`totalRounds` still count turns, so the schedule (`canvasIndexFor`) is unchanged.
- Rooms already started keep the turns they started with. A waiting room's older setting is read as rounds: 0 means 1, and anything above 5 becomes 5.
