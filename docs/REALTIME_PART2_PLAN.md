# Realtime, stage B part 2: receiving over the socket

Status (2026-12-15): **2a built and tested, not deployed** (deploy the service first, then the site; see Rollout). 2b: plan only. Part 1 is live: strokes in progress go *out* over the Fly socket (`apps/realtime`), machines stop when idle, and nothing is published while nobody else has the room open. See [REALTIME_SERVICE_REVIEW.md](REALTIME_SERVICE_REVIEW.md) §9 and the runbook [apps/realtime/README.md](../apps/realtime/README.md).

Part 2 has two steps that can ship separately:

- **2a: strokes in progress come *in* over the socket too.** Small and safe. It cuts latency and most of the remaining Redis `PUBLISH`es. Vercel's costs stay the same.
- **2b: everything else moves onto the socket, and the SSE stream is retired.** Large. It is what cuts Vercel function time. Do it only when Vercel usage shows the stream costing real money.

## Where a slice goes today

```
Ada's browser ──WS──▶ Fly (owner of the room) ──PUBLISH──▶ Upstash ──▶ Vercel /stream (icn1) ──SSE──▶ Bo's browser
```

Every slice crosses Redis and a Vercel function before reaching Bo, although both sockets are already on the same Fly machine: room routing (`fly-replay`) puts every socket of a room on its owner.

## 2a: fan out on the machine

```
Ada's browser ──WS──▶ Fly (owner) ──WS──▶ Bo's browser
                         └─PUBLISH (only for someone in the room without a socket here)
```

### What changes

1. **Who may see the slice comes with the draw grant.**
   - `liveGrantFor` (apps/web/lib/rooms/live.ts) also returns the canvas's audience: `"*"` in shared and side-by-side rooms; in games, the participants for whom `canSeeCanvas` is true now.
   - The grant signs it: `{r, u, c, e, a}` under a new key label (`dt-grant-v2`). The service still accepts v1 grants (no audience: publish only) during the rollout.
   - Grants in games last 3 s, so the audience is at most 3 s old. While drawing is allowed, a canvas's audience only grows (battle and telephone reveal canvases after drawing ends, never during it), so the delay can't show a canvas to someone who mustn't see it.
2. **The service sends each accepted slice to its own sockets in the room**: `{t: "live", d: {...slice, userId}}`, to each socket whose user is in the audience, except the sender's.
   - Previews only: a socket with more than 1 MB buffered (`bufferedAmount`) is skipped, and one that stays above for 10 s is closed (1013). Others are never held up.
3. **`PUBLISH` only for whom the machine can't reach.**
   - Today's presence read (`anyoneElse`) becomes: users in the presence set, minus the sender, minus users with a socket in this room on this machine.
   - Anyone left (an older client, a socket that failed, a room split across machines during a hand-over) gets the slice the old way, through Redis and the stream. The stream keeps applying its own `hidden()` rule.
4. **The browser takes `live` from either path, once.**
   - `RealtimeSocket` passes incoming `live` messages to the room's `RoomConnection`, which hands them to the canvas listeners (`onLive`) like the SSE ones.
   - One de-duplication key for both paths: `userId|strokeId|seq`, remembered for the last ~2,000 slices.
   - Every participant already opens the room's socket from the waiting room on (`RoomView`), and the canvas page through the studio, so viewers need nothing new.

### What it gains

- **Latency:** one hop instead of three. Fly in Tokyo straight back to the browser, instead of Tokyo → Redis → Seoul (Vercel) → browser.
- **Redis:** `PUBLISH` drops to about zero while everyone is on the socket. Presence reads stay (at most 1 a second per room while drawing).
- **Not Vercel:** each viewer's SSE stream stays open for room events, so function time doesn't change. That is 2b.

### Safety

- **Finished strokes don't change path.** They are canvas updates: `POST …/updates`, then MongoDB, then the stream. Nothing here can lose one.
- **Every failure falls back to what works today.** No socket, a refused grant, or an older service image all mean the slice goes through `POST /live` or Redis and the stream. A rollback is the previous Fly image.
- **Visibility:**
  - The service sends only to sockets whose ticket user is in the audience Next.js signed.
  - It never takes the audience from the client.
  - The tests check that game canvases don't leak (battle while drawing, telephone before reveal).

### Tests to write first

- **Service:**
  - Fan-out reaches the other sockets in the room and never the sender.
  - The audience is respected: a user outside it gets nothing.
  - A v1 grant publishes only.
  - A buffered socket is skipped, then closed after 10 s.
  - `PUBLISH` happens only when someone is present without a local socket.
- **Web:**
  - `liveGrantFor` computes the audience for each mode and game phase.
  - De-duplication when a slice arrives on both paths.
  - `RoomConnection` delivers socket slices to `onLive`.
- **Full stack** (`test/realtime-service.test.ts`): two sockets in a room. Bo receives Ada's slices over the socket, with no publish; Carol, who has only a stream, receives them through Redis.
- **E2E** (`E2E_REALTIME=1`): the live-handoff specs pass unchanged. A new spec checks that Bo's WS frames contain Ada's `live` slices and that battle canvases stay hidden while drawing.

### Rollout

1. Deploy the service first. It accepts v1 and v2 grants, and fans out only for v2.
2. Then Vercel: v2 grants and socket receiving in the browser.
3. Check: `stats` lines show a new `local` count (slices sent on the machine) next to `relayed` (published) and `skipped`. Upstash commands fall.

Rough size: 2–3 days with tests.

## 2b: room events on the socket, SSE retired

This is the part that saves Vercel money: each open room page holds a `/stream` function for up to 300 s at a time, reconnecting all along.

It needs:

1. **MongoDB from Fly:**
   - a database user for the service, with read access to the change stream only;
   - Atlas network access: Fly machines have changing outbound addresses, so either allow all addresses (with a strong password and TLS), or pay for a static egress IP on Fly.
2. **The room rules shared:**
   - `canSeeCanvas`, presence and the room DTO move to a shared package (`packages/rooms`), used by both apps;
   - one copy of the rules, as the review requires (§1).
3. **One change stream per machine**, filtered to the rooms it owns, resumed from its last token.
4. **Removal:** a room event closes the removed person's socket (4403). Signing out publishes on `<prefix>user:<id>:revoke` (4401).
5. **Then the client switches:**
   - `RoomConnection` runs over the socket, with the same events (`hello`, `room`, `update`, `live`, `presence`, `realtime`, `resync`, `removed`);
   - the SSE route and `POST /live` are deleted once e2e passes;
   - one realtime system remains.

Rough size: 1–2 weeks. **Decide with numbers.** In Vercel → Usage, look at function duration and provisioned memory for `/api/rooms/[id]/stream`. If it is a small share of the bill, 2b can wait.

## Before either

- **Load test** (outside this plan): many rooms of 2–8 people, from more than one place, against a separate Fly app and Redis prefix. It must pass before any capacity claim is made. Mocks and a single laptop don't count.
- **Settings that are yours:** a monthly budget on Upstash (Fly's billing limit is set).
