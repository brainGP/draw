# Plan allowances and export features

Approved product changes, December 18, 2026. Prices and the 30-day refund policy are unchanged.

| Allowance | Free | Pro |
| --- | ---: | ---: |
| Owned active canvases | 20 | 300 |
| Open hosted rooms | 2 | 15 |
| Collaborators per canvas, excluding its owner | 10 | 50 |
| Live layers per canvas | 32 | 64 |

The shared catalog is `apps/web/lib/billing/plan-limits.mjs`. Canvas reservations and room hosting retain their existing transaction protection. Sharing additions now take the canvas owner's entitlement gate inside a MongoDB transaction. Room admission, sharing grants and the associated room transition commit together; a sharing rejection rolls back admission and its request changes. Game starts check the sharing needed by the later reveal. The room participant ceiling remains 16, subject to each canvas owner's sharing allowance. A Free shared canvas therefore fits its owner plus ten other people.

Existing artwork, canvases and sharing are preserved on downgrade. Existing sharing grants are idempotent; adding another person above the owner's current allowance is refused. Exact layer validation and grandfathering remain in the canvas store: valid documents above the owner's layer allowance accept non-increasing changes. Malformed/unsupported documents retain their existing recovery behavior. A game owner downgrading before a reveal may need to restore Pro to grant new access; no existing access is removed automatically.

## Existing capabilities

- Free raster downloads: PNG/JPEG/WebP, up to 2048 pixels on the longest side, opaque output.
- Pro raster downloads: up to 4096 pixels on the longest side; transparent PNG/WebP when the artwork has transparency. JPEG remains opaque. Output never upscales the native artwork.
- Timelapse playback stays available on Free. Pro enables video download and file sharing, and the vertical 9:16 shape for them. A video made by more than one person shows a name tag at each pen on every plan. Existing WebCodecs MP4 export is used, with the existing MediaRecorder MP4/WebM fallback according to browser support.
- GIF, SVG/PDF and larger room history capacity are explicitly coming soon. No new exporter or public capacity increase is included. An 8 MB / 16 MB merged Pro candidate exists behind the default-off `CANVAS_PRO_CAPACITY_ENABLED` experiment; the production default/Free budget stays 2 MB / 3 MB / 10,000 rows, and the rewrite ceiling is unchanged. Local candidate latency currently fails acceptance, so do not enable it.

`GET /api/billing/features` requires authentication and sends `private, no-store`. With `projectId`, it checks canvas access and returns the owner's layer allowance separately from the viewer's own Pro export status. The workspace refreshes its layer UI from this response; server persistence always makes its own entitlement decision. Export actions recheck the viewer's plan before download/share. These browser-side export affordances are not DRM: the client already has the artwork and playback bytes, and a modified browser can save/re-render them. The persistence quotas remain server enforced.

## Initial capacity measurement

Reproduce from the repository root:

```sh
env -u REALTIME_TICKET_SECRET LOAD_OUT=/tmp/canvastogether-capacity.json npm run test:load -w web -- load/canvas-capacity.load.ts
```

Local Node 26.13.1, macOS arm64. One sequential process; synthetic valid 48×48 high-entropy PNG patches registered as raster image or fill operations. Round-trip bytes and integrated structural validity are asserted. No services or database are used by this benchmark.

| Content | Patches | Raw bytes | Packed bytes | Encode / pack / unpack / inspect (ms) | Test-process RSS (MiB) |
| --- | ---: | ---: | ---: | --- | ---: |
| Image | 100 | 964,968 | 939,268 | 1.95 / 5.30 / 1.08 / 3.76 | 101.79 |
| Image | 220 | 2,122,839 | 2,065,814 | 2.06 / 4.76 / 1.95 / 3.87 | 154.39 |
| Image | 440 | 4,245,399 | 4,131,297 | 3.04 / 10.13 / 8.91 / 9.26 | 216.59 |
| Fill | 100 | 970,279 | 939,247 | 1.87 / 1.99 / 0.98 / 1.44 | 219.05 |
| Fill | 220 | 2,134,279 | 2,065,928 | 2.44 / 4.32 / 1.47 / 2.15 | 221.28 |
| Fill | 440 | 4,268,279 | 4,131,489 | 3.33 / 12.96 / 3.26 / 5.79 | 246.75 |

The 220-patch cases exceed the current 2,000,000 stored-byte room budget; the 440-patch cases also exceed its 3,000,000 merged-byte budget. These are full snapshots, not a prediction of row-by-row compression or when a real user's canvas fills. Synthetic high-entropy patches deliberately compress poorly. RSS includes Vitest, fixtures, prior scenarios and native allocator retention; it is not per-canvas memory or a demonstrated leak.

No production budget was selected or changed. The “2 MB” safeguard concerns room history, not a universal canvas/file-size allowance. Solo wire/raw saves and image imports retain their separate existing limits. Before choosing a larger Pro capacity, measure real multi-row persistence and simultaneous exact-validation transactions, low-memory/mobile browsers decoding/rendering representative photos and fills, reload/IndexedDB durability, multiple repetitions and production-equivalent process limits. This local sample is insufficient to approve a new cap or claim production capacity.
