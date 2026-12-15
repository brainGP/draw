# Performance and capacity

Related: [Realtime collaboration](REALTIME_COLLABORATION_DESIGN.md) · [Rendering performance](RENDERING_PERFORMANCE.md) · [Deployment](DEPLOYMENT.md) · [Load tools](../apps/web/load/README.md)

Measured December 2026. This covers full rooms (16 people), a range of devices, the games, and what it would take to serve 10,000 people.

> **Update 2026-12-15:** live strokes and presence moved from MongoDB to Redis Pub/Sub (stage 1 of the plan in §6.3; [REDIS_ARCHITECTURE.md](REDIS_ARCHITECTURE.md) §7 has the before/after numbers). MongoDB writes from realtime traffic fell about 90 %; relay latency at 24 rooms went from p95 330–513 ms to 15 ms; several instances now share rooms without losses, duplicates or leaks. The numbers below are the original (MongoDB transport) baseline.

## 1. How it was measured

- **Server.** `next start` (the production build), one Node process. It talks to a MongoDB in-memory replica set on the same machine, with the real indexes from `scripts/index-spec.mjs`. No production data or credentials are used. Bots are users and sessions inserted straight into the test database.
- **Load.** `apps/web/load/` (`npm run test:load -w web`; see its README) runs four worker threads as the bots. Each bot does what the app does:
  - opens the room's SSE stream;
  - draws real Yjs strokes;
  - sends a live slice every 90 ms (17 slices of 8 points, the way `LIVE_INTERVAL_MS` slices a stroke), then the canvas update;
  - waits 0.4–0.7 s and draws again.
  
  Relay latency is the time from a slice being sent to it arriving on every other listener's stream (same clock).
- **Browsers.** Playwright runs Chromium, WebKit and Firefox with device emulation:
  - Pixel 7 with the CPU slowed 4×;
  - Galaxy S8 class: 360 px wide, DPR 3, CPU slowed 6×;
  - iPhone 15, iPad Pro, laptop and desktop.
  
  The page is the host of a 16-person room while 15 bots draw. It measures frame times from `requestAnimationFrame`, long tasks, and JS heap.
- **Machine.** Apple M2, 8 cores, 8 GB. The load generator shares the machine and uses 130–190 % CPU of its own, so server numbers are conservative.
- **Caveat.** macOS accepts at most 128 pending connections (`kern.ipc.somaxconn`). Bursts of more than about 128 new connections at once see `ECONNRESET`. This is a limit of the test machine, not of the app, and it is marked where it shows.

## 2. Bugs found and fixed

| # | Problem | Effect | Fix |
| --- | --- | --- | --- |
| 1 | The hub waited for the change stream's `init` event, which MongoDB driver 7 never emits. | The first person to open a room stream on an instance waited the 5 s fallback for their first message. This happened on every cold instance, and again after each 30 s idle close. | `lib/sync/hub.ts` also treats `resumeTokenChanged` as "open". First hello max went from 5,022 ms to 39 ms. A regression test in `test/rooms-api.test.ts` requires under 2 s. |
| 2 | Game moves were compare-and-set on the room's `rev`, with no retry. | When a full room voted or submitted at the same moment, most people got "The room changed. Try again." and their move was lost. 4 rooms × 16: Impostor 22 of 64 votes lost; Draw Battle 56 of 60 ratings lost; Telephone 60 of 64 sentences lost. | `gameAction` now retries on the fresh room, up to 24 times with small random waits, and checks the move again against the new state each time. Now 64/64, 60/60 and 64/64 succeed; with 16 rooms at once, 256/256 ratings and submits succeed. |
| 3 | Joining had 4 tries. | 15 people entering the code together: 10 got "The room is busy". | 24 tries with jitter (`ROOM_JOIN_ATTEMPTS`). All 15 get in. |
| 4 | The SSE route ran `JSON.stringify` + `TextEncoder` per listener for every live slice and canvas update. | 15× the serialisation work in a full room. | Encoded once per event (`WeakMap`) and shared by every listener. |
| 5 | Every stream said `retry: 1500`. | After a deploy or crash, every client reconnects in the same instant (a thundering herd). | `retry` is 1.5–3 s, random per stream. |
| 6 | Mongo pool fixed at 10. | Six full rooms drawing: p50 relay 269 ms, p95 725 ms. With 40: 63 ms and 233 ms. | `MONGODB_MAX_POOL_SIZE` (default still 10). Use 30–50 on busy instances. |
| 7 | zod probes `new Function` once in the browser, and our CSP forbids eval. | Firefox logs a CSP error on every page. | `lib/zod-browser.ts` sets zod to jitless in the browser. |
| 8 | 375 px phones, room ended, 16 people. | The room bar was 19 px wider than the screen and the page scrolled sideways. | "Room ended" is shortened to "Ended" below 420 px. |
| 9 | Impostor vote list animation. | With 16 rows, the last row appeared about 1.7 s after the first. | The stagger is capped at about 1 s. |

Tests added:
- `test/games-api.test.ts`, "a full room moving at once": 16 people submitting, rating, accusing and joining in the same instant. All four fail without the fixes above.
- `test/rooms-api.test.ts`: the first hello comes promptly.

## 3. Server measurements

### 3.1 One room, 16 people

All 16 drawing non-stop is the worst case:
- 114 requests/s and 1,720 SSE events/s;
- live relay p50 8 ms, p95 29 ms, p99 97 ms;
- server CPU 27 %.

One full room is easy.

Per live slice, the server does:
- a session lookup (1 read);
- the room check (1–2 reads);
- a `roomlives` insert (1 write, about 4–5 ms under majority/journal);
- a change-stream event, fanned out to 15 streams.

Reads cost about 0.05 ms each. Writes cost the time.

### 3.2 Many rooms on one instance

Realistic mix: 16 people per room, 4 of them drawing at any moment. One Node process:

| Rooms | People | Drawing | Pool | req/s | SSE events/s | Relay p50 / p95 / p99 | Canvas update p95 | Server CPU |
| ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 16 | 256 | 64 | 10 | 575 | 8,700 | 9 / 41 / 142 ms | — | 66 % |
| 16 | 256 | 64 | 40 | 562 | 8,455 | 8 / 19 / 28 ms | 17 ms | 67 % |
| 24 | 384 | 96 | 40 | 778 | 11,700 | 102–164 / 330–513 / 919–1,129 ms | 2.6–2.8 s | 85–91 % |
| 32 | 512 | 128 | 40 | 922 | 13,900 | 508 / 1,035 / 1,275 ms | 5.0 s | 108 % |

At 24 rooms or more, the generator itself also produced `ECONNRESET`/`EPIPE` (the somaxconn limit). The 24-room rows show two runs, before and after fixes 4 and 5. The difference is within run-to-run noise, since the generator shares the CPU.

All 16 drawing, 6 rooms (96 drawers, pool 40): relay p50 39 ms, p95 201 ms.

Profile of the server at 16 rooms:
- idle 55 %;
- Node internals (streams, `writev`) about 10 %;
- Next.js 7 %;
- mongodb + mongoose + bson 13 %;
- our code 4 %.

The event loop p99 stays at 12–34 ms even at saturation. Latency grows in the Mongo pool queue and in the write path, not in our JavaScript.

**One instance (about 1 vCPU) comfortably serves about 60–90 people drawing at once: about 250–350 people in rooms.** Past that, latency climbs to seconds.

### 3.3 Connections, presence and reconnects

- Idle streams cost about 80 KB of server memory each.
- 960 open streams: hello max 39 ms. A settings change fans out to 320 people in 89 ms (p95) and to 960 people in 200 ms.
- Reconnect storm, all 960 at once: those past the backlog limit were reset (a test artifact). The rest were back within about 0.8 s.
- Each open stream writes a presence heartbeat every 30 s. That is 33 writes/s per 1,000 people.

### 3.4 Games with a full room

Every move counts now (§2). Latency for 16 simultaneous moves, which includes the retries:

| | 4 rooms × 16 (p50 / p95) | 16 rooms × 16 (p50 / p95) |
| --- | --- | --- |
| Impostor accusations | 97 / 205 ms | 131 / 318 ms* |
| Draw Battle ratings | 105 / 131 ms | 547 / 652 ms |
| Telephone sentences | 125 / 187 ms | 693 / 929 ms |

\* 94 of the 256 connections were reset by the test machine's backlog (§1). No vote failed on the server.

Contention grows with the square of the crowd: each retry re-reads the room. A per-player write (`$push` with a guard, no `rev` bump) would make moves O(1). It is worth doing if rooms ever grow past 16.

## 4. Devices

The page is the host of a 16-person room with 15 bots drawing non-stop on the shared canvas (the worst case). Run with the machine's real GPU:

| Browser | Device | CPU | fps | Frame p95 | Long tasks | Heap |
| --- | --- | --- | ---: | ---: | --- | ---: |
| Chromium | Desktop 1280×720 | 1× | 59.4 | 16.7 ms | 0 | 21 MB |
| Chromium | Laptop 1366×768 | 1× | 59.8 | 16.7 ms | 1 (51 ms) | 23 MB |
| Chromium | Pixel 7 (DPR 2.6) | 4× slower | 59.2 | 16.8 ms | 1 (80 ms) | 27 MB |
| Chromium | Low-end phone (360 px, DPR 3) | 6× slower | 56.5 | 16.8 ms | 6 (466 ms total) | 27 MB |
| Chromium | iPhone 15 | 1× | 59.6 | 16.8 ms | 0 | 24 MB |
| Chromium | iPad Pro | 1× | 59.8 | 16.8 ms | 0 | 24 MB |
| WebKit | Desktop / laptop / iPhone / iPad | 1× | 55.8–57.9 | 20–25 ms | n/a | n/a |
| Firefox | Desktop / laptop | 1× | 58.6–59.1 | 17.5 ms | n/a | n/a |

Side by side: everyone on their own canvas, the page showing friends' live previews. All profiles ran at 58.8–60 fps. Only 5–9 canvases were alive at once: the WebGL budget and the off-screen release worked, and no context was lost.

No GPU (software WebGL, SwiftShader). This is what a machine with a blocklisted or missing GPU gets: some school Chromebooks, VMs, very old drivers.

| Drawing at once | Desktop | Mid phone (4×) | Low-end phone (6×) |
| ---: | --- | --- | --- |
| 4 | 53 fps, 2.0 s long tasks / 16 s | 50 fps | 49 fps |
| 15 | 29 fps, 11.7 s long tasks / 16 s | 31 fps | 32 fps |

The page profile in that case: our JavaScript about 3 %, idle 34 %, native GPU work 63 %. The cost is rasterising in software, not script. The app stays usable but choppy.

Not covered by emulation: real low-end Android GPUs (fill rate, thermals) and Safari's process limits on old iPhones. Check those on the reference devices in [RENDERING_PERFORMANCE.md](RENDERING_PERFORMANCE.md) §8.2 before calling them signed off.

## 5. A full room in the interface

Every phase of every game was screenshotted with 16 people, at 375 px (iPhone 13 mini) and 1440 px. The tool is `load/ui16.load.ts`, and it also flags anything wider than the screen.

- **No sideways scrolling** after fix 8.
- **Fine with 16:**
  - the waiting room (16-row "Who's here");
  - the room bar ("+12");
  - the Impostor turn strip (it scrolls; the current turn is in view);
  - the vote list (16 rows, one scroll on a phone);
  - the tie ballot;
  - the Battle podium and "Everyone else";
  - the side-by-side grid and the relay gallery.
- **Long games with 16** (defaults, nobody finishing early):

| Game | Phases | Longest |
| --- | --- | ---: |
| Draw Battle | 5 s word + 3 min draw + 16 × 20 s rating | 8.5 min |
| Impostor | 7 s role + 16 turns × 30 s + 60 s vote + 30 s guess | 9.6 min (+8 min if a tie goes to another round) |
| Telephone | 60 s write + 8 × 2 min drawing + 7 × 45 s guesses | 22 min, plus the reveal |

- **Telephone reveal with 16:** 16 chains × 16 steps. That is 256 taps of "Show the next step" for the host. Suggested (not built, as it changes the game): a "Show the whole chain" button, or fewer steps by default for big rooms (the host can already lower Rounds).

## 6. Ten thousand people

### 6.1 What load that means

"10,000 users" is not 10,000 at once. For a drawing party app, peak concurrency is usually 5–10 % of active users, and about a quarter of the people in a room are drawing at any moment.

| | Typical peak (10 %) | Extreme (everyone at once) |
| --- | ---: | ---: |
| People in rooms | 1,000 | 10,000 |
| Drawing at once (25 %) | 250 | 2,500 |
| Live requests/s (11 per drawer) | 2,800 | 28,000 |
| Mongo writes/s (live + presence + updates) | 3,200 | 32,000 |
| Mongo reads/s (3 per request) | 8,400 | 84,000 |
| SSE events out/s (×15) | 42,000 | 420,000 |
| Open streams | 1,000 | 10,000 |

### 6.2 What happens with today's design

- **Typical peak (about 1,000 at once).** This works with 4–6 instances, pool 30–50, and an Atlas M30-class cluster. The writes (about 3,000/s, majority) are the heaviest part. Latency stays under about 50 ms p95 as long as no instance is past about 90 drawers.
- **Extreme (10,000 at once).** This breaks, for structural reasons rather than for lack of servers:
  1. **Every instance reads every event.** The hub opens one change stream per instance on the whole database and filters rooms in JavaScript. 40 instances × 28,000 events/s × `fullDocument` means every instance spends its CPU decoding other rooms' strokes. Adding instances adds load to every instance and to the oplog.
  2. **Live strokes go through MongoDB.** About 28,000 inserts/s of throw-away data (TTL 120 s), each a majority write, is a large sharded cluster's worth of work for data nobody keeps.
  3. **Connections.** 40 instances × pool 40 = 1,600 connections, plus 40 change streams. That is near the limit of mid Atlas tiers.
  4. **Rate limits are per instance** (in memory). With many instances, the real limit is N times the intended one.
  5. **Streams end after 270 s** (the 300 s function limit). 10,000 streams means about 37 reconnects/s, each repeating the hello reads (presence, room, session).
  6. **Presence** is 333 writes/s of heartbeats.

### 6.3 What to change, in order

1. **Done now** (§2): the hub open bug, retries for moves and joins, frames encoded once, reconnect jitter, pool size, the CSP noise, the phone overflow.
2. **Live strokes off MongoDB.** *(Done 2026-12-15 — see REDIS_ARCHITECTURE.md.)* Use a pub/sub channel per room, for example Redis through the Vercel Marketplace (Upstash), for the live relay, presence, and change notifications. Each instance then hears only the rooms it serves. Keep MongoDB for what must persist: canvas updates and room state. This removes about 90 % of the writes and the every-instance fan-in (problems 1, 2 and 6).
3. **One WebSocket per person instead of SSE + a POST every 90 ms.** Vercel Functions support WebSockets. Auth happens once per connection rather than per slice: no session lookup or room read 11 times a second, and no 270 s reconnect cycle. This roughly halves server CPU per drawer. It also lets the client send slices without HTTP overhead.
4. **Until then, cache what doesn't change per request.** Keep the session and the room membership for a few seconds per instance. The live POST then does 1 write and 0–1 reads instead of 3 reads.
5. **Shared rate limiting**, in Redis or with Vercel WAF rate-limit rules, so limits hold across instances.
6. **Narrow the change stream while it remains.** Put `$match` on `roomId` of rooms that have listeners on this instance, and project only the needed fields instead of `fullDocument: "updateLookup"`.
7. **Sizing.**
   - `MONGODB_MAX_POOL_SIZE` 30–50.
   - Atlas M30 or bigger for the typical peak; watch the opcounters for writes and the Connections chart.
   - Keep instances below about 80 drawing users each, and alert on relay p95 over 150 ms.
8. **Weak or no GPU.** Detect a software renderer (`SwiftShader`, `llvmpipe` in the caps probe) and lower the drawing-buffer DPR and the redraw rate of other people's live strokes.
9. **Product, for decision:** a "show whole chain" control for Telephone reveals in big rooms.

## 7. Re-running

From `apps/web` (needs `npm run build`; uses port 3219 by default and refuses to start if it is busy). Examples:

```sh
LOAD_SCENARIO=draw ROOMS=16 PLAYERS=16 DRAWERS=4 POOL=40 LOAD_OUT=out.json npm run test:load -- load/rooms.load.ts
LOAD_SCENARIO=idle ROOMS=60 PLAYERS=16 npm run test:load -- load/rooms.load.ts
LOAD_SCENARIO=game ROOMS=4 npm run test:load -- load/rooms.load.ts
GPU=1 BROWSERS=chromium,webkit,firefox PROFILES=desktop,phone-mid,phone-low,iphone,ipad npm run test:load -- load/browser.load.ts
LOAD_SHOTS=./shots npm run test:load -- load/ui16.load.ts
```

The full list of settings is in [apps/web/load/README.md](../apps/web/load/README.md).
