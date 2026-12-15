# 5. Real-Time Collaboration Design

Related: [Engine](DRAWING_ENGINE_DESIGN.md) · [Database](DATABASE_DESIGN.md) · [Security](SECURITY_PLAN.md) · [ADR-003](TECHNICAL_DECISIONS.md#adr-003-realtime-yjs--hocuspocus)

## 5.1 Principles

1. **Sync operations, never images.** Peers exchange small op records (a stroke is about 1 KB) and ephemeral live-stroke samples. Raster data moves only for fill/transform patches, uploaded once over HTTP and referenced by id.
2. **The shared document is a CRDT (Yjs).** Ordering and merging are deterministic on every client without a central lock. The server holds the persisted copy and enforces policy.
3. **Every client is optimistic.** Local strokes appear instantly, and the network catches up.
4. **Undo is per user** and never removes other people's work.

## 5.2 Shared document schema (Yjs)

```
Y.Doc
├─ meta: Y.Map            { width, height, background, schemaVersion }
├─ layerOrder: Y.Array<string>        // layer ids, bottom → top
├─ layers: Y.Map<string, Y.Map>       // layerId → layer
│   └─ layer: Y.Map { name, visible, opacity, locked, blend, deleted: boolean, createdBy,
│                     ops: Y.Array<OpRecord> }
└─ (no selection, camera or tool state, which are local or awareness only)

OpRecord (plain object, immutable once inserted):
{ id: string (nanoid), k: 'stroke'|'shape'|'text'|'fill'|'rasterEdit'|'merge',
  by: userId, t: epochMs, bbox: [x,y,w,h], seed?: number,
  brush?: BrushParams, samples?: Uint8Array /* encoded */, color?: string,
  shape?: {...}, text?: {...}, patch?: {fileId, bbox}, pickup?: Uint8Array }
```

- **Merge down** is an op on the lower layer: `{k:'merge', fromLayer, ops:[...copied OpRecords], opacity, blend}`. The upper layer is then soft-deleted. Undo restores the layer and removes the merge op.
- **Duplicate layer** creates a new layer whose `ops` copies the source's records. They are cheap, small records; no pixels are copied.
- **Layer delete** sets `deleted: true` (a soft delete) so that undo, and concurrent edits on the layer, can be restored. Fully deleted layers are purged at compaction.

## 5.3 Transport

- **Hocuspocus server** (`apps/realtime`, Node 26, `ws`) using the y-protocols sync and awareness messages, which are binary. Message compression uses `permessage-deflate` threshold 1 KB.
- **Client:** `@hocuspocus/provider`, which handles connect, backoff reconnect, sync and awareness, plus `y-indexeddb` for offline persistence.
- **Room** = `project:<projectId>`, with one Y.Doc per room in server memory.

## 5.4 Event flows

### Join

```mermaid
sequenceDiagram
  participant C as Client
  participant W as Web API
  participant R as Realtime
  participant DB as MongoDB
  C->>C: load local IndexedDB copy (instant render if present)
  C->>W: POST /api/projects/:id/ticket
  W-->>C: ticket (60s)
  C->>R: connect(room, ticket)
  R->>R: onAuthenticate: verify JWT, re-check membership+role
  R->>DB: onLoadDocument (if not in memory): canvasdoc → zstd decode → Y.applyUpdate
  R-->>C: SyncStep1/2 (only missing updates via state vectors)
  C->>C: replay new ops → tiles; render
  C->>R: awareness {user, color, cursor:null, tool}
```

### Drawing (live + commit)

```mermaid
sequenceDiagram
  participant A as Alice
  participant R as Realtime
  participant B as Bob
  A->>A: pointermove → local stroke buffer (instant)
  loop every ~16-33ms while drawing
    A->>R: awareness.liveStroke {opId, layerId, brush, seed, samplesDelta}
    R->>B: awareness broadcast
    B->>B: render Alice's in-progress stroke into her ghost stroke buffer
  end
  A->>A: pointerup → Y transaction(origin LOCAL): ops.push(OpRecord)
  A->>R: Yjs update (~1KB)
  R->>R: validate (role, size, layer exists/not locked) → apply → debounce persist
  R->>B: Yjs update
  B->>B: drop ghost buffer for opId, replay committed op into tiles
```

The live stroke goes through awareness, which is ephemeral: it is never persisted, and it is cleared when the client drops. The committed op is authoritative. Because dabs are deterministic, the ghost and the committed render match.

### Undo

Alice presses Ctrl+Z. Her UndoManager reverts her last tracked transaction (deleting the op from `ops`), and that produces a normal Yjs update. Bob receives it, and his engine invalidates the op's bbox tiles and rebuilds them. Bob's own undo stack is unaffected.

### Reconnect

```mermaid
sequenceDiagram
  participant C as Client
  participant R as Realtime
  C--xR: network drops
  C->>C: status=Offline; keep drawing (Y.Doc + IndexedDB queue)
  loop backoff 0.5s → 30s (jitter)
    C->>C: fetch fresh ticket (if cookie session valid)
    C->>R: reconnect
  end
  R-->>C: SyncStep1 (server state vector)
  C->>R: SyncStep2 (only ops created offline)
  R-->>C: ops others made meanwhile
  C->>C: status=Saved once server acks
```

Offline edits merge cleanly because ops are append-only records. If the role was reduced to viewer while the client was offline, the server rejects the update in `beforeHandleMessage`. The client then shows "Your edits could not be saved: access changed" and offers to **export the local copy** or **duplicate it into a new project**, so no work is silently lost.

### Permission change or revocation

When the owner changes a role or removes a member, the web API writes Mongo and then calls the realtime admin endpoint (an internal, HMAC-signed HTTP call) `POST /internal/rooms/:pid/revalidate`. Realtime then closes or downgrades the affected connections. The client reconnects and gets its new role, or a 403 page.

## 5.5 Ordering & conflict handling

| Situation                                                   | Resolution                                                                                                                                                                                                                                               |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two users draw on the same layer at the same time           | Both ops are kept. Their order in `ops` is the Yjs CRDT order (deterministic on every client). Stacking order between near-simultaneous strokes may differ from wall-clock order, which is invisible in practice and consistent for everyone.            |
| Concurrent edits to the same layer property (opacity, name) | Last-writer-wins per Y.Map key (Yjs client-id tie-break)                                                                                                                                                                                                 |
| Concurrent reorder                                          | Reorder = delete id + insert at index in one transaction. A duplicate id from two concurrent moves is de-duplicated by a deterministic rule: keep the first occurrence by array position, and every client runs the same normalization on observe.       |
| A user deletes a layer that another user is drawing on      | Soft delete. A drawer whose commit targets a deleted layer has their op land there anyway; the client then detects `deleted:true`, **un-deletes** the layer in the same transaction, and shows a toast ("Layer restored because Bob was drawing on it"). |
| Layer locked while someone draws                            | Local tools check the lock before commit. A commit that races the lock is accepted (the lock is a UI guard, not a security boundary).                                                                                                                    |
| Canvas resized while drawing                                | Ops are in canvas coordinates; content outside the bounds is clipped at render, not destroyed.                                                                                                                                                           |
| Fill computed on stale pixels                               | A fill is a patch computed from what the user saw. Accepted as a documented, inherent limitation of raster fill in collaborative editing.                                                                                                                |

**Server validation** (`beforeHandleMessage` / `onChange`):

- The role must be editor or owner for any document update.
- Update ≤ 2 MB, doc ≤ 50 MB, layers ≤ 64.
- OpRecords that fail zod are rejected; the server decodes the update into a shadow doc to inspect it.
- `by` must equal the authenticated user id.

A rejected update closes the connection with code `4403` or `4413`, and the client resyncs.

## 5.6 Undo/redo semantics

- **Scope:** your own transactions only (`trackedOrigins = {LOCAL}`). That covers your strokes, shapes, fills, your layer creations, deletions, renames, opacity changes and reorders.
- If you undo creating a layer that others have since drawn on, the layer is restored as **soft-deleted**, and the redo stack keeps it. Others see the layer disappear, with a toast ("Alice removed layer 'Sky'"). Their own undo can't bring it back, but the owner can restore it from a version snapshot. This mirrors how Figma and other multiplayer tools treat undo.
- Undoing a property change restores the previous value only if nobody changed it since. Yjs handles this naturally: undo is a new write, and it is skipped if the key was overwritten.
- Redo is cleared when you make a new edit.
- Keyboard: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z or Ctrl+Y, two-finger tap (undo), three-finger tap (redo).

## 5.7 Presence & cursors (awareness)

```ts
awareness.setLocalState({
  user: { id, name, avatar, color },          // color assigned from a 12-hue palette per room
  cursor: { x, y } | null,                    // canvas coords, throttled 30 Hz
  tool: 'brush'|'eraser'|...,  brushSize: number,
  layerId: string,
  liveStroke: { opId, layerId, brush, seed, samples: Uint8Array /* delta since last */ } | null,
  selection: { kind, path } | null,           // dashed outline only
  viewport?: { x, y, w, h }                   // for "follow user" (later)
})
```

- Remote cursors are rendered in the overlay layer (DOM/CSS transforms, not WebGL) as a name tag in the user's color, with a brush-size ring.
- The presence bar shows avatars with a tooltip, and "×N more" when needed.
- Stale awareness times out after 30 s (Yjs default).

## 5.8 Persistence (realtime side)

- `onLoadDocument`: canvasdocs → `zstdDecompress` → `Y.applyUpdate`. If a checkpoint exists, its tile references are in `meta.checkpoint` for clients to fetch.
- `onStoreDocument`: debounce 2 s, maxDebounce 10 s → `Y.encodeStateAsUpdate` → zstd → upsert with `version+1`.
- Shutdown (SIGTERM): flush all docs, then close sockets with code 1012 (service restart) so clients reconnect.
- Auto snapshots every 15 minutes of activity, and compaction triggers; see [DB §3.6](DATABASE_DESIGN.md#36-persistence-lifecycle).

## 5.9 Scaling

- **MVP:** a single realtime instance. The rough capacity estimate is about 2–5k concurrent connections and about 500 active rooms per 2 vCPU/4 GB, dominated by doc memory (average doc 2–10 MB in memory).
- **Next step:** several instances behind a load balancer with **room-affinity routing**. A consistent hash of `projectId` in the client URL (`wss://rt-{n}`) or a lookup endpoint means each room lives on exactly one instance. The Hocuspocus Redis extension can be added for cross-instance fan-out if affinity isn't enough.
- **Limits per room:** 50 concurrent editors, 200 viewers. Over that, new viewers get a read-only snapshot with polling.

## 5.10 Testing collaboration

- **Unit:** conflict normalization (reorder dedupe, the restore-deleted-layer rule) on two Y.Docs exchanging updates in random interleavings (property-based, fast-check).
- **Integration:** an in-process Hocuspocus with `mongodb-memory-server`. Covers auth rejection, viewer read-only, size limits, persist and reload equality.
- **E2E (Playwright):** two browser contexts as different users. A draws and B sees it within 1 s; each user's undo is independent; offline (`context.setOffline`) then reconnect merges; a revoked role is downgraded.
- **Load:** a k6 or custom Node script that simulates 30 editors per room × 50 rooms streaming awareness at 30 Hz and committing a stroke every 2 s. Records p95 fan-out latency and memory.

## 5.11 As built (2026-12-12): rooms on Vercel with SSE and MongoDB change streams

The design above assumed a separate Hocuspocus server (ADR-010). The user chose a Vercel-only build with no new packages (ADR-013). What shipped:

### Rooms and canvases

- **`rooms`** holds the code, host, mode (`shared` | `side-by-side` | `relay`), settings, up to 16 participants, pending join requests (name, avatar, colour, canvas), status (`lobby` → `live` ⇄ `paused` → `ended`), the relay round and its clock (`round`, `totalRounds`, `roundEndsAt`, `pausedRemainingMs`), and `rev`, a compare-and-set guard.
- **Starting** creates the canvases in one transaction: ordinary projects with `roomId`, using each owner's canvas slot.
  - Shared: one canvas owned by the host; everyone else is an editor.
  - Side by side: one canvas each; the others are viewers.
  - Relay: one canvas each; the others are editors while it runs and viewers afterwards, so each canvas stays with the person who started it.
- The **server writes each canvas's first state** (settings and the first layer) with the engine's `YDocStore`, so devices never create competing first layers.

### Sync (`lib/sync`, `lib/drawing/canvas-sync.ts`)

- `canvasupdates`: one Yjs update per document, in arrival order. Reads merge them with `Y.mergeUpdates`. Past 200 rows they are compacted into one row; the originals are deleted by id after the merged row is written.
- `POST /api/projects/[id]/sync` sends the copy's state vector. The reply is `Y.diffUpdate` (what the copy lacks) plus an `X-State-Vector` header (what the server has). The client sends back anything the server lacks, such as strokes made offline.
- Local changes are batched for about 120 ms, then sent to `POST /api/projects/[id]/updates`. Failures are retried with backoff and remembered across reloads (localStorage flag). Refusals (not your turn, view only) are shown as a notice.
- Remote updates are applied with the `remote` origin, so they never enter your undo stack: undo only undoes your own changes.
- IndexedDB still keeps a local copy, for instant open and offline drawing.

### Live channel (`GET /api/rooms/[id]/stream`, Server-Sent Events)

- **One change stream per server instance** (`lib/sync/hub.ts`) on this app's database, filtered to the durable room collections (`rooms`, `canvasupdates`) and fanned out by room id.
- **Ephemeral events go over Redis** (since 2026-12-15, [REDIS_ARCHITECTURE.md](REDIS_ARCHITECTURE.md)): strokes in progress and presence, on one Pub/Sub channel per room, subscribed only by the instances serving that room.
- Events: `hello` (room, who's online, whether durable updates work (`live`) and whether Redis does (`realtime`)), `room`, `update` (base64 Yjs), `live`, `presence`, `realtime`, `resync`, `removed`.
- The stream closes itself after about 270 s (`maxDuration` 300); `EventSource` reconnects, and each connection starts with `hello`, after which clients re-sync their canvases. Nothing is lost across reconnects.
- **Presence**: one member `<room>:<user>:<conn>` per open stream in the room's Redis sorted set, renewed every 30 s, expiring after 90 s. Any instance's renewal sweeps the expired members and announces them.
- **Strokes in progress**: the brush's own samples (after its smoothing: `BrushTool.onLive`; canvas px and pressure, full pressure without a pressure channel, as the brush draws them), thinned and sent every 90 ms to `POST /live`, which publishes them on the room's Redis channel (never stored). While Redis is away the POST answers 503 and rooms show "Reconnecting"; the finished stroke still arrives as a canvas update.
  - The stroke id is the id the stroke's first op gets when committed, so a preview knows its own saved stroke.
  - Others draw them on a 2D overlay as a round line in the drawer's colour and size, with a name tag at the tip. Points play back at the pace they were drawn: each slice's points are spread over the time since the previous slice and shown about one interval (90 ms) later, more (up to 260 ms) when slices arrive unevenly, so the line grows smoothly instead of jumping a slice at a time. A stroke's first point shows as soon as it arrives.
  - Hand-over is per stroke: once that stroke's op is in the canvas (by the live update or a catch-up) and the renderer has drawn it, its preview cross-fades out (80 ms). Other previews, of the same person too, stay until their own strokes arrive. The two lines coincide within ~2 px (`e2e/live-handoff.spec.ts`), so the switch doesn't show a second copy.
  - A discarded stroke (Escape, pinch, tool switch) ends with `cancel`: its preview goes at once. A preview whose stroke never arrives (refused, offline) goes after 6 s; one that stops without ending (tab closed), after 4 s.
- **Development servers:** yjs deep-freezes decoded values when `NODE_ENV=development`, and `Object.freeze` throws on the stroke records' `samples` (Uint8Array). `instrumentation.ts` lets `Object.freeze` return typed arrays unchanged, in development only; without it, `next dev` refuses every canvas update ("Not a canvas update").
- **No change streams** (standalone MongoDB): `hello.live` is false, and clients poll (canvases every 3 s, room every 5 s).

### Relay schedule (`lib/rooms/schedule.ts`)

- In round r, participant i draws on canvas (i + r) mod N; with N rounds everyone draws on every canvas once.
- The clock advances lazily: any read after `roundEndsAt` (including the clients' "tick" at 0:00) moves it on once, using compare-and-set on `rev`. After the last round, the room ends.
- At a swap, the client locks the canvas (the stroke in progress is finished and sent within the 5 s grace), shows "Time's up! Next: …" for 2.4 s, then opens the next canvas.

### Party games (2026-12-13; `lib/games/`)

Three more room modes. They reuse rooms as they are (codes, lobby, presence, SSE, sync); what's new is a `game` object on the room and a few actions.

- **Draw Battle** (`battle`, 2+ people): theme (5 s) → draw (room's `roundSeconds`, default 3 min; everyone on their own canvas) → vote (1–5 stars for each other drawing, never your own; ~20 s per drawing, 45 s–2 min) → results (podium by average stars; equal averages share a place).
- **Impostor** (`impostor`, 3+): role (7 s; everyone sees the word except one random impostor, who sees its category) → turns (one stroke each on one shared canvas, in a shuffled order where the impostor never goes first; `rounds` 1–24 strokes each, default 2; `roundSeconds` per turn, default 30 s) → vote (60 s, one accusation each, not yourself) → guess (30 s; only if the most-accused is the impostor) → results. While voting everyone sees who has voted (not for whom). A tie opens a "tie" phase (15 s; the tied people are in `game.runoff`) where every player picks, openly and changeably (`tie-break` action, stored in `votes` as target "vote"/"draw"), how to settle it: the most picked wins, an even split or no picks means "vote". "vote": the vote starts again between the tied people only (votes for anyone else are refused); "draw": one more turn each in the same order, then a vote between everyone. `game.tieBreak` records it; a second tie, or no votes, lets the impostor win; a caught impostor still wins by naming the word (case, spaces, punctuation and a plural "s" ignored).
- **Telephone** (`telephone`, 3+): N steps for N players (or `rounds`, at most N). Book b starts with player b; at step s player (b + s) mod N handles it. Step 0 writes a sentence (60 s), odd steps draw it (`roundSeconds`, default 2 min) on a canvas made for that step, even steps describe the drawing (45 s). Unanswered steps keep an empty entry. Then the host reveals each book step by step for everyone, and the end shows every chain.
- **Phases.** `nextPhase` (pure) moves one phase at a time; `loadRoomFresh` runs every due phase (clock ran out, or everyone the phase waits for is done) with compare-and-set on `rev`, like the relay clock. Telephone canvases are created in the same transaction as the step change. Clients call `tick` at 0:00 and again every 3 s until the phase moves. The host can skip ahead or end; ending jumps to the results.
- **Who may draw.** `mayDrawInGame` checks `appendUpdate` and live slices: your own battle canvas while drawing; the shared impostor canvas on your turn; your telephone canvas in its step. Each keeps the 5 s grace after the phase ends. Nobody draws during a reveal, vote or results.
- **Secrets.** The room's `game` never leaves the server as stored: `gameView(state, ctx, viewer)` makes each person's view (see SECURITY_PLAN §7.17). Battle drawings get viewers only when voting starts; a telephone drawing only for the next player and then everyone at the reveal; the stream also drops canvas updates and live strokes a person may not see (`canSeeCanvas`).
- **Joining** after the start is closed, as for the relay.
- Game canvases are ordinary room canvases and count toward their owner's 100 canvases (Telephone makes ~N/2 per player).

### Limits

- Live previews are approximate (a round line, not the brush); the exact stroke replaces them on release.
- The author check covers inserted ops; deletions are allowed for anyone who may write to the canvas.
- Rate limits are per server instance.
- Every live slice is a database write; very busy rooms want Atlas M10+.
