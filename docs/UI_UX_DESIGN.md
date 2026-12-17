# 6. UI / UX Design

Related: [Architecture §2.6](SYSTEM_ARCHITECTURE.md#26-component-structure-web) · [Engine](DRAWING_ENGINE_DESIGN.md)

> **Redesign, 2026-12-12 (implemented): this note supersedes the dark tokens in §6.1–6.2.** The visual identity now follows the repository's [DESIGN.md](../DESIGN.md) reference: a light palette (Paper `#fff`, Daylight `#f2f2ff`, Midnight `#101014`, with Sky, Grass, Bubblegum, Tangerine and Sunshine as colour blocks), pill controls (9999 px), 24–32 px slabs, hierarchy from colour blocks rather than borders or shadows, and Midnight focus rings. It is split in two moods:
>
> - **Playful pages:** landing, sign-in, lobby, settings, error pages. Full-bleed colour blocks, large display type, an original brush-stroke motif (`components/stroke-motif.tsx`), hover lifts with transforms only.
> - **Calm studio:** the drawing workspace. Neutral Daylight/Paper chrome on a grey pasteboard (`#e9e9f1`); colour appears only on active states (Midnight tool with a Sunshine icon, Sky selected layer, Grass "Add layer"). The canvas stays the most saturated thing on screen, which was the intent of the old dark chrome.
>
> **Display font: Outfit (Google Fonts, via `next/font/google`) substitutes for Wallop.** DESIGN.md names Wallop, which is a commercial font that is not available to this project. Outfit is a documented stand-in, not Wallop; swap `--font-display` in `app/globals.css` and `app/layout.tsx` if a Wallop licence is obtained. Body text stays Inter.
>
> Contrast: text on Sky, Grass, Bubblegum and Sunshine is always Midnight; white text appears only on Midnight. Semantic tokens: accent `#1d64c4`, danger `#c8321b`, success `#1c7f3c`, dim text `#56566b` (all ≥ 4.5:1 on Paper and Daylight). High-contrast and reduced-motion overrides are kept.

## 6.1 Design language

- **Original "studio" identity.** The canvas is the brightest thing on screen; the chrome recedes. The UI is inspired by the conventions of professional painting tools (docked panels, contextual options bar), but the visual language is our own: no copied icons, layouts or naming.
- **Dark, neutral and low-saturation chrome**, so it doesn't bias color perception. It uses one accent color, for the active tool, focus and selection.
- Small, dense controls on desktop and large touch targets (≥ 44 px) on touch devices.
- Motion: 120–180 ms ease-out for panel and sheet transitions. No motion on the canvas itself. `prefers-reduced-motion` turns transitions into fades.

## 6.2 Design tokens (Tailwind theme + CSS variables)

| Token        | Value                                                                                              | Use                                   |
| ------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `--bg-app`   | `#16171a`                                                                                          | Pasteboard                            |
| `--bg-panel` | `#1e1f23`                                                                                          | Panels, toolbars                      |
| `--bg-elev`  | `#26282d`                                                                                          | Popovers, menus                       |
| `--border`   | `#2f3237`                                                                                          | Dividers                              |
| `--text`     | `#e7e8ea`                                                                                          | Primary text (contrast 13:1 on panel) |
| `--text-dim` | `#9a9ea6`                                                                                          | Secondary text (≥ 4.6:1)              |
| `--accent`   | `#5b8cff`                                                                                          | Active tool, focus ring, selection    |
| `--danger`   | `#ff5c5c`                                                                                          | Delete                                |
| `--success`  | `#3ccf91`                                                                                          | Saved                                 |
| Radius       | 6 px (controls), 10 px (panels/cards)                                                              |                                       |
| Font         | Inter Variable (UI); bundled webfonts for the text tool: Inter, Noto Serif, JetBrains Mono, Caveat |                                       |
| Type scale   | 11 / 12 / 13 / 15 / 18 / 24                                                                        | Desktop panels use 12–13              |

Icons: Lucide, plus a few custom SVG tool glyphs (airbrush, watercolor), drawn in the same 1.5 px stroke style.

### Shared components (as built, 2026-12-13)

Every page uses the same building blocks from `apps/web/components/ui/` instead of its own class strings, so sizes and styles match everywhere:

| Component                                                    | Use                                                                                                                         |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `Button` / `buttonClasses`                                   | Pills: sm 36 · md 44 · lg 56 px                                                                                             |
| `IconButton` / `iconButtonClasses`                           | Every icon-only button, 44 × 44 px                                                                                          |
| `Card` / `cardClasses`                                       | Colour blocks: tone paper · daylight · midnight; radius `slab` 32 · `card` 28 · `panel` 24 px (theme tokens); padding none · sm · md · lg |
| `Heading` / `headingClasses`                                 | By role: display (banners) · page · title (cards, dialogs) · section                                                        |
| `Text` / `textClasses`, `Eyebrow`                            | Body text 16 / 15 / 13 / 12 px, fg or dim; small all-caps labels                                                            |
| `menuClasses`                                                | Every dark menu, right-click menu and select: 44 px items, one danger colour that reads on Midnight                         |
| `MessageCard` / `MessageScreen`                              | Not found, no access, errors: art, title, sentence, actions                                                                 |
| `Skeleton` / `SkeletonText`                                  | Loading placeholders with a soft sweep (still under reduced motion)                                                         |
| `Spinner`                                                    | The one loading spinner                                                                                                     |
| `Input`, `Label`, `FieldError`, `Dialog`, `Avatar`, `Hint`, `Toast` | Forms, dialogs (title and 44 px close button from the components above), avatars, tooltips, toasts                  |

**Skeletons** have the real page's shape and position, so nothing jumps when content arrives: the canvases page (banner, Draw together, toolbar, cards), the card grid and list, the profile card, a room, and the drawing workspace (bars, rail, panels and the artboard at the canvas's proportions; the bars stay usable while the drawing loads).

**Motion:** lists pop in one after another (`.pop-in`), loaded content settles in (`.settle-in`), new layer rows and workspace notices animate in, message cards pop in, and pop-ups grow from where they open (`.dt-float`). Everything respects reduced motion.

## 6.3 Layouts by device

### Desktop (≥ 1200 px)

```
┌───────────────────────────────────────────────────────────────────────────┐
│ ◧ CanvasTogether  │ Project name ▾ │ ● Saved │      (A)(B)(C) +2 │Share│Export│ ↶ ↷ │  TopBar 44px
├──┬────────────────────────────────────────────────────────────┬───────────┤
│B │ Tool options: [Ink pen ▾] Size ━━●━ 12  Opacity ━━━●  Flow ━●  Smooth ●│  Options 36px
│E ├────────────────────────────────────────────────────────────┤ COLOR     │
│I │                                                            │ ◐ wheel   │
│F │                                                            │ HEX RGB HSL│
│S │                     C A N V A S                            │ recent ▪▪▪ │
│M │                (pasteboard around artboard)                ├───────────┤
│T │                                                            │ BRUSH     │
│□ │                                                            │ presets   │
│○ │                                                            │ curve ╱   │
│/ │                                                            ├───────────┤
│⬠ │                                                            │ LAYERS    │
│T │                                                            │ ▣ Ink  👁🔒│
│✋│                                                            │ ▣ Color   │
│  │                                                       100% │ + ⧉ ⤓ 🗑   │
└──┴────────────────────────────────────────────────────────────┴───────────┘
 48px tool rail                                                    280px dock
```

- The dock panels are collapsible, reorderable and resizable, and can move to the left side (left-handed mode). The layout persists per user.
- Tab toggles all UI for a clean canvas view.

### Tablet (768–1199 px, touch/stylus)

- A floating, compact tool rail on the left (draggable to either side).
- The options bar collapses to the active tool's three key sliders (size, opacity, flow) plus a "more" popover.
- Color, brush and layers open as **floating popover panels** anchored to top-bar buttons, instead of a permanent dock. One panel can be pinned.
- A **side quick-slider** for size and opacity sits on the edge near the non-dominant hand.
- Palm rejection is on automatically once a stylus is detected. Finger gestures: pinch zoom, two-finger pan/rotate, two-finger tap undo, three-finger tap redo, long-press for the eyedropper.

### Mobile (< 768 px)

```
┌──────────────────────────┐
│ ←  Name  ● Saved  (A)(B) ⋯│  48px
│                          │
│                          │
│        CANVAS            │
│     (full bleed)         │
│                          │
│ ┃size                    │  vertical size/opacity sliders on edge
│ ┃opac                    │
├──────────────────────────┤
│ 🖌  ⌫  ◉color  ▤layers  ⋯ │  bottom dock 56px + safe-area
└──────────────────────────┘
```

- A **bottom dock** with the five most important actions: brush (tap = brush picker sheet), eraser, color (opens a bottom-sheet color picker), layers (bottom sheet) and more (tools grid: fill, select, shapes, text, eyedropper, transform, plus undo/redo).
- **Bottom sheets** have half and full snap points and swipe to dismiss. The canvas stays visible above a half sheet.
- **Undo and redo** have floating buttons at the top corner, plus gestures.
- **Radial quick menu:** long-press on the canvas with two fingers opens a radial menu of recent brushes and colors.
- No hover-dependent UI. Every control is ≥ 44 px, and nothing is shrunk from desktop.
- Viewport: `100dvh` with safe-area insets. Pinch-zoom on the page itself is disabled only on the canvas element (`touch-action:none`), not via the viewport meta, which preserves accessibility zoom elsewhere.

## 6.4 Canvases page (was "Lobby"; `components/canvases/`)

- **Header:** logo, a search field (debounced 200 ms, `/` to focus), a sort dropdown (Recently modified · Name · Date created), a grid/list toggle, and the avatar menu (Settings, Sign out).
- **Primary action:** "New canvas" opens a dialog with name, presets (Screen 1920×1080, Square 2048², A4 300 dpi 2480×3508, Phone 1170×2532, Custom W×H) and background (white, transparent or a color).
- **Quota:** "37 / 100 canvases". At 100 the New button is disabled with an explanation.
- **Grid view:** each card shows the thumbnail (lazy-loaded, aspect-fit on a checkerboard), name, "edited 3 h ago", an owner avatar if it isn't you, and a "Shared" badge with the member count. Hovering or long-pressing opens a ⋯ menu: Open, Rename (inline), Duplicate, Share (owner), Delete (owner), or Leave (non-owner).
- **List view:** a table with columns name, owner, modified, created and shared.
- **Delete confirmation** is a dialog that names the project, says "Moves to Recently deleted for 30 days", and has a danger button.
- **Filters:** "All · Mine · Shared with me", plus "Recently deleted".
- **Empty state:** an illustration (original) and a "Create your first canvas" button.
- Loading uses skeleton cards. Errors show an inline retry.

### Waiting room settings

- The mode, canvas size, word categories, time and rounds/strokes/steps change on screen the moment the host taps (or presses ↑ / ↓ in a time box); nothing is locked while it saves. Several taps are saved together a moment later, one request at a time, so a slow reply never undoes a later tap. Until the room has them, **Start** shows a spinner and "Saving…" and can't be pressed; if saving fails, a toast says so and the values go back to the saved ones.
- The value is also a box to type in: a time takes minutes ("2", "1.5"), minutes and seconds ("1:30") or a unit ("45s", "3 min"); counts take a number, and an empty box means "Everyone" where that's the default. Typed values are kept within the limits: 30 s to 15 min (2 min a stroke in Impostor), up to 24 rounds or strokes each, and Telephone steps up to the number of players. Tapping the box selects it to type over; Escape cancels.

### Pages kept while you're away

- `cacheComponents` keeps a page you navigate away from mounted but hidden (React `<Activity>`), and shows it with its state when you come back. Things that only make sense once are reset when the page is hidden: the canvases page's "Have a code?" box (it no longer shows the old code still joining) and the "Start a room" dialog. "Your rooms" refetches each time the page is shown, so a room you just joined appears and a finished game goes away.

### Room cards

- A room card sizes its footer by its own width (container query): up to 4 faces then "+N" when there is room, 3 faces then "+N" on a narrow card, and "N artists" only on a wide one. The Open / Rejoin button never shrinks, so it stays inside the card with any number of people.

### Username and sign-in (2026-12-13)

- **Pick your username** opens right after the first sign-in (and once for older accounts), over whatever page they landed on, invite rooms included. It's the shared dialog (bottom sheet on phones) without a close button: the one step that must be finished. The field starts with a free suggestion from their name, checks the rules as they type and "is it free?" after a short pause (spinner, then a green check or the reason in red), and shows the name on a cursor tag the way friends will see it. "Let's draw" saves, then a toast says hi.
- **Profile** shows the username with an Edit button (same dialog, closable, "Save username" / Cancel), the providers the account uses, and "Connect another way to sign in" for configured providers not linked yet. The sidebar account block shows `@username` under the name.
- **Login and invite cards** list one button per configured provider: the first is the Midnight button, the others secondary, each with the provider's mark on a paper circle.

### Party games (2026-12-13; `components/games/`)

- **Where.** The "Draw together" card has a second row, **Party games** (with a "New" pill): Draw Battle, Impostor, Telephone, each with its own sticker. The waiting room groups the modes the same way and shows each game's settings (drawing time, strokes each, steps) and its minimum players.
- **While drawing** (battle, impostor turns, telephone drawing steps) the normal workspace is used. Under the room bar a banner shows what to draw, the clock (sunshine, tangerine and pulsing in the last 10 s) and **I'm done** (becomes "Done · 2/3"). In Impostor a strip of avatars shows the drawing order with the current artist raised, and "Your turn: one stroke!" pops in; after your stroke the canvas locks until the next turn.
- **Between drawing** (theme, secret role, vote, guess, reveal, results) a single card sits under the room bar, and each phase eases in. These cards carry no game-name tag: the heading says what's happening. The theme zooms in; the role card flips (dark for the impostor); stars pop when tapped and the next unrated drawing follows; the podium blocks rise (height by place, so ties stand level) and the drawings zoom in on top; telephone chains appear as chat-like sentence bubbles and drawing cards. Drawing cards are at most about half the screen tall, so the answer box stays in view.
- Phones get the same screens in one column; animations are shortened by reduced motion.
- **Results speak one colour language** (`lib/games/outcome.ts`, `OutcomeBanner`, `ToneChip` in `components/games/game-room.tsx`): **green** = win, **red** = lose, **yellow** = tie. Each results screen opens with your own banner (a solid circle with a trophy, a cross or a handshake, then a line saying why).
  - **Draw Battle:** "You won!" (1st alone), "You tied for 1st!" (sharing 1st) or "You came 9th of 10" with who took 1st. The podium marks shared places with a yellow "Tie" chip and rings your drawing. Below it, **Everyone else** (up to 13 more with 16 players) is a grid of rows (three, two or one to a row by width): the place in a circle (yellow when shared), the drawing as a small budgeted preview, the name, a star bar and the vote count; your row is ringed.
  - **Impostor vote:** everyone is listed like a meeting table; tap a person to vote (your pick shows at once, and can change until time is up). A "Voted" sticker appears next to whoever has voted (never for whom), with "2 of 4 voted". **On a tie everyone picks what's next** ("It's a tie!" with the tied people's pictures, 15 s): **Vote now** (again, between the tied people only: "It's a tie! Vote again", the others greyed out) or **Draw another round** (one more turn each in the same order, "One more round · Turn 4 of 6", then everyone votes). It's a ballot: two cards in their own colours (sky, bubblegum), each with a small picture in the mode stickers' style (`TieArt` in `mode-art.tsx`: a ticked ballot dropping into a ballot box; the drawing so far with a fresh stroke, a cursor and a round "again" arrow), a big vote count, the voters' faces and a **Vote** button (**Change to this** once you've voted); your pick lands as a tilted "✓ Your vote" stamp and the count bumps. Under them a split bar shows how it stands, with "2 of 3 voted · waiting for" and the faces still to vote. Votes show at once and can change; the most picked wins, and an even split or nobody picking means vote now. A tie is settled once: a second tie catches nobody.
  - **Impostor results:** the impostor's picture, big, with "Bo was the impostor" ("You were the impostor" for them), and the word on its own in a yellow pill ("Magic carpet", no label). Then your banner ("You win!" / "You lose this time") with one line saying why. **The votes** lists everyone in join order with the faces of whoever voted for them beside their name, like the end of a meeting; the impostor's row has an "Impostor" chip, and the voted-out row is green (caught the impostor) or red (they knew the word). Who didn't vote is the last row.
  - **Telephone:** each chain ends with a verdict comparing its first sentence with its last guess: **Made it through!** (green: the same, or nearly every word survived), **Close!** (yellow: about a third or more), **Lost on the way** (red), with "Started as / Ended as". The reveal shows it once a chain is fully shown. The final screen sums them up ("3 made it · 1 close · 1 lost on the way"), and the chain picker has arrows, "3 of 16" and one chip per chain with its verdict dot; with 16 chains the chips scroll sideways. "Next: Bo's chain" at the bottom moves on.
- Previews keep 5% of their short side as margin under 240 px (24 px otherwise), so small thumbnails show the drawing, not a frame.
- **Mode stickers** (`components/rooms/mode-art.tsx`) each show what happens, not just a theme: Together, two friends' pencils (A, B) on one canvas; Side by side, a canvas each with an eye between them (watching live); Relay, a canvas each with the timer and arrows passing them on; Draw Battle, the same theme (a cat) drawn two ways with a trophy and stars; Impostor, a house drawn stroke by stroke with one stroke that doesn't belong under a magnifier; Telephone, a sentence, a drawing of it and a guess, linked by arrows.

## 6.5 Editor details

- **Active tool indicator:** the accent background on the rail button, the tool name in the options bar, and a canvas cursor that matches the tool (brush outline at the true size and angle, crosshair under 4 px on screen).
- **Save status:** the states are `● Saved`, `◌ Saving…`, `⚠ Offline – 12 changes pending` and `✕ Error – Retry`. Clicking it shows details, including the last saved time and "Version history…".
- **Share dialog (owner):** member list with role dropdowns, "Create link" (role, expiry 1 h/1 day/7 days/never, max uses), copy and revoke.
- **Version history panel:** a list of snapshots with thumbnails, and "Restore" (owner) or "Duplicate as new project" (anyone).
- **Export dialog:** format, scale (1×/2×/4× with pixel dimensions shown), background on/off, JPG quality, and the SVG vector/raster disclosure.
- **Keyboard shortcuts** (customizable later):

| Key                   | Action                                            |
| --------------------- | ------------------------------------------------- |
| B / E / I / G         | Brush, eraser, eyedropper, fill                   |
| M / V / T             | Selection, move, text                             |
| U                     | Shape (cycles: rectangle, ellipse, line, polygon) |
| H / Space             | Hand                                              |
| Ctrl+T                | Transform                                         |
| [ ] / Shift+[ ]       | Brush size / hardness                             |
| 1–0                   | Opacity 10–100%                                   |
| X                     | Swap foreground/background                        |
| D                     | Reset to black/white                              |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo                                       |
| Ctrl+S                | Save version                                      |
| Ctrl+0 / Ctrl+1       | Fit / 100%                                        |
| R                     | Rotate view                                       |
| Tab                   | Hide UI                                           |
| Ctrl+Shift+N          | New layer                                         |

## 6.6 Color picker

- **Hue ring + SV square** (an original rendering in a small WebGL/Canvas2D component). Optional alternate mode: HSV sliders.
- **Inputs:** HEX (accepts 3, 6 or 8 digits), RGB (0–255), HSL (°/%/%), and alpha. All are synced, and invalid input reverts on blur.
- **Foreground/background swatches** with swap and reset.
- **Recent colors:** the last 16, deduplicated, kept per user locally.
- **Palettes:** create, rename and delete. Add the current color, drag to reorder, and import/export as a `.json` hex list. Palettes sync to the server (`palettes`).
- The **eyedropper** is also a button inside the picker (tool mode), and Alt/long-press works from the brush.
- Color math runs in linear sRGB for wheel rendering. Display is sRGB. Wide-gamut (P3) is noted as a later enhancement.

## 6.7 Accessibility

- All chrome is keyboard reachable with a visible focus ring (`--accent`, 2 px). Tool rail and layers use the roving tabindex pattern.
- Radix primitives provide dialogs, menus, sliders and tooltips with correct ARIA.
- Sliders have `aria-valuetext` (e.g. "Size 12 pixels").
- Color inputs are the accessible alternative to the wheel.
- Contrast is ≥ 4.5:1 for text and ≥ 3:1 for UI icons.
- Screen-reader live region announcements: save status, collaborator joined/left, undo/redo ("Undid stroke").
- `prefers-reduced-motion` and `prefers-contrast: more` are respected (borders get stronger).
- The canvas itself is inherently visual. Its `aria-label` describes the project and its layer count; this is an honest limitation.

## 6.8 UX testing

- Usability checks on each device class against the task list: create, draw, layer, share, export.
- Lighthouse accessibility ≥ 95 on the lobby, and axe-core in Playwright on the lobby and editor chrome.
- Visual regression snapshots of the lobby and editor chrome at 375, 820 and 1440 widths.
