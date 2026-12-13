# M7 results: engine thumbnails, local data, guards, perf HUD

Date: 2026-12-12. Same machine and browsers as [M4_RESULTS.md](M4_RESULTS.md).

## Thumbnails from the engine (F10 closed)

- The workspace renders the composited artwork with `Renderer.snapshot(512)` (the view is restored afterwards) and uploads WebP (PNG when WebP encoding isn't available) through the existing `PUT /api/projects/[id]/thumbnail` (256 KB cap; 30 uploads a minute per user, per server instance).
- When: 4 s after a confirmed local save that changed artwork, once on leaving the canvas if something changed, and on the first open of a canvas that has no thumbnail. Viewers never upload.
- Verified by `e2e/canvases.spec.ts` (was `lobby.spec.ts`) (a new canvas's card shows a decodable image) and `e2e/engine-m4.spec.ts` (snapshot size and view restore).

## Local data on this device (F9 closed for this browser)

- "Delete forever" deletes `dt-doc:<id>` in the browser that did it. Moving a canvas to Recently deleted keeps it, because it can be restored.
- Sign-out (account menu and settings) opens a dialog: "Sign out and keep drawings here" or "Sign out and remove drawings from this device". It names how many drawings this browser holds and says they aren't synced or backed up. Without JavaScript the settings form still signs out and keeps the drawings.
- Browsers that can't list IndexedDB databases only clear the shared blob store; the dialog then doesn't show a count.
- Verified by `e2e/workspace.spec.ts` ("local data (M7)").
- Not covered: copies in other browsers or devices stay until those sign out. A server-side cascade is Phase 6 work.

## F8 guard

- The workspace calls `syncDrawingStarted` when it opens a document, so the first confirmed local save of artwork locks size and background (`PATCH` 409 `CANVAS_LOCKED`).

## Large-canvas notice

- Canvases above 4096 × 4096 (16.8 MP) show a dismissible notice that zooming out and undoing can be slower on phones and older computers. The limit is from the M4 numbers (fit-zoom on 4096², 20 layers settles in about 2–3 s on this laptop), not from tests on phones.

## `?perf=1` HUD

- Appending `?perf=1` to a canvas URL shows frames drawn per second, last-frame CPU time, resident tiles against the budget, evictions, cache rebuilds, stroke-buffer format, idle state and the GPU name. Updates are throttled to 4 a second. Without the flag the renderer doesn't collect anything for it.
- Tile budget in the workspace: tier T2 on devices without touch, T3 on touch devices.

## T1/T2 device report

**Not done.** No T1 or T2 reference device was available. Desktop numbers are in [M2_RESULTS.md](M2_RESULTS.md) (zoom/pan p50 about 17 ms frame interval in all three browsers) and [M4_RESULTS.md](M4_RESULTS.md). Use the HUD on the reference devices to fill this in.
