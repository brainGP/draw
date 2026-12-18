# Tool, selection and reference-image audit

## Behavior

- A selection click picks the topmost painted object, not every intersecting object on
  every layer. A marquee deliberately selects multiple objects. Continued strokes count
  once. An imported image's many raster pieces count as one image. Invisible,
  zero-opacity and locked layers are excluded from picking.
- An owned pointer gesture continues after unexpected capture loss. Window pointer-up
  finishes it; pointer cancellation cancels it. Window blur finishes the last visible
  stroke/shape. Listener disposal prevents later completions from drawing.
- Image layers remain visible outside the artboard after Done. Select an image and choose
  **Place image beside canvas** to move it right of the artboard and fit both in view.
  Layer opacity supports tracing; draw on a separate paint layer. Fit includes visible
  reference images. Exports, thumbnails and bucket input still contain only the artboard.
- Bucket fill rejects any connected region reaching the artboard edge. It also rejects
  uniform backgrounds before gap-distance processing. No patch encoding or document
  transaction follows rejection. A notice asks the user to close the outline; small gaps
  can still be closed by the existing Close gaps option. This intentionally disallows
  fills touching the artboard boundary. Use the canvas background setting separately.

## Loss and resource boundaries

Image import already resizes and encodes WebP within its existing limits (PNG fallback
where necessary). The original full-resolution file is not retained in the document.
This is intentionally lossy import, not a promise of lossless originals. Moving, rotating
or scaling an imported image reuses its encoded blob references without re-encoding.

Exterior rendering allocates one optional viewport-sized RGBA8 cache when visible image
layers extend outside the artboard: 4 × device width × device height bytes, plus existing
resources. It uses the existing decoded patch cache and 256-pixel staging texture, culls
off-screen pieces, and resumes within the renderer's raster deadline. No world-sized
exterior tile grid is allocated. Selection previews retain the existing pixel-area limit.
Resize/disposal releases the active-layer and reference framebuffer/texture pairs.

This is resource accounting, not a measured production capacity budget. Many images or
large histories may still be expensive. The pre-existing allocation profiler gate and
physical Wacom behavior remain separate, unresolved validation items.

## Reproducible validation

- Engine: `env -u REALTIME_TICKET_SECRET npm run test -w @drawtogether/engine -- test/fill.test.ts test/transform.test.ts test/router.test.ts test/tiles.test.ts`
- Client suites use the programmatic Vitest runner with configuration discovery disabled,
  empty setup lists and explicit service-free tests. Standard web setup starts databases
  and must not be confused with these isolated runs.
- Browser tools: `env -u REALTIME_TICKET_SECRET node apps/web/scripts/shape-browser-check.mjs`
- Browser images: `env -u REALTIME_TICKET_SECRET node apps/web/scripts/image-reference-browser-check.mjs`

The image audit uses real Studio, CanvasSync, WebGL and browser IndexedDB in Chromium,
Firefox and WebKit, with two independent contexts and intercepted in-memory HTTP/room
events. It covers 195-piece image selection, exterior display, synced opacity, unchanged
blob references, export exclusion, concurrent shapes, duplicate updates, failed persistence
followed by reload/reconnect, invalid imports, and GPU allocation cleanup on resize/disposal.
It does not validate MongoDB transactions, Redis fan-out, Fly sockets, authorization or
production room latency. Those require separately authorized integration infrastructure.

### Local results for this change

- Engine suite: 36 files, 395 tests passed. This includes one passing run of the sampled
  allocation assertions; previously observed allocation variability remains unresolved.
- Service-free client suite: 7 files, 104 tests passed (Studio shapes, lifecycle, touch,
  clipboard, CanvasSync, selection and clipboard assets).
- Both browser scripts passed in Chromium 160, Firefox 162 and WebKit 27.2. Pen-input
  browser checks also passed with synthetic input in all three browsers.
- An earlier tools run timed out starting WebKit with a WebGL context-lost console error
  while another browser audit ran concurrently. The subsequent standalone run passed.
- The image audit's initial runs exposed test-harness errors (a nonexistent coordinate
  helper, sampling outside the artboard with the intentionally artboard-only eyedropper,
  and an export taken while selection hid its source). These were corrected in the test
  harness; the final run sampled the displayed framebuffer directly and passed.
- Reference resize retained 8 textures / 7 framebuffers in the test scene; disposal left
  zero tracked textures and framebuffers in each browser. These are scene-specific counts.
- Engine/web TypeScript, root ESLint, root formatting and diff whitespace checks passed.
- Standard web database tests and a production build were not run for this change.
