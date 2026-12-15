# Stage 2 review: a separate realtime service (option B)

Related: [Redis architecture](REDIS_ARCHITECTURE.md) · [Performance](PERFORMANCE.md) · [Security](SECURITY_PLAN.md) · [Deployment](DEPLOYMENT.md)

> **Status (2026-12-15): spike passed on Fly.** App `drawtogether`, 2 Machines in Tokyo (`nrt`), Redis prefix `spike:`. `npm run spike:check` from a laptop in Mongolia: routing PASS (6 rooms × 8 sockets, none split across machines, none refused), spread PASS (2 machines used), relay PASS, security PASS (no ticket → 401, foreign origin → 403, reused ticket → 401), latency: ping p50 185 ms, max 216 ms, measured from that laptop (its own network accounts for much of it: connecting to Vercel's Hong Kong edge alone took 120–430 ms). `fly-replay` worked on upgrades with the default status. **Stage B, part 1 is built** (§9): strokes in progress go over the service's socket when `REALTIME_URL` is set; nothing is switched on until the settings in §9 are made.
>
> Stack chosen:
> - Cloudflare: domain, DNS and TLS;
> - Vercel: Next.js, Auth.js and the API;
> - Fly.io: the realtime WebSocket service;
> - MongoDB Atlas: durable data;
> - Upstash Redis: realtime events and presence.
>
> Durable events: the realtime service reads the change stream (the recommendation; no other answer was given).
>
> The spike is `apps/realtime`. How to run it is in its README. Nothing in the app uses it yet.

## 1. Shape

```
Browser ──HTTPS──▶ Next.js on Vercel ──▶ MongoDB Atlas (durable: rooms, games, canvases, sessions)
   │                    │ mints a 60 s room ticket          ▲
   │                    ▼                                    │ change stream (durable room events)
   └──WSS──▶ realtime service (Node + ws, N instances) ──────┘
                        │
                        └──TLS──▶ Upstash Redis (room channels, presence, ownership, rate limits)
```

- **Next.js keeps:**
  - pages, sign-in and REST;
  - every durable write (canvas updates, room actions, games);
  - every authorisation rule.
- **The realtime service takes:**
  - the room connection (what SSE does today);
  - strokes in progress;
  - presence.
  
  The browser keeps one socket instead of an SSE stream plus a POST every 90 ms.
- **The code lives in a new workspace,** `apps/realtime`. It reuses `lib/realtime/*` (bus, presence, transport), and the room rules from `lib/rooms` and `lib/games` (who may draw on which canvas, which canvases a person may see) through a shared package. The rules then stay one copy.

## 2. Deployment

| | Fly.io (recommended) | Vercel Services (beta) | Render / Railway |
| --- | --- | --- | --- |
| Long-lived sockets | Yes: ordinary Node processes | A function: closed at max duration (300 s Hobby, 800 s Pro) | Yes |
| Send a room to one instance | Yes: the `fly-replay` header can replay a request to a given Machine ([docs](https://fly.io/docs/reference/fly-replay)) | No instance routing (only an experimental affinity id) | No |
| Same code locally | Yes: `node apps/realtime` | Needs the Vercel runtime hook (the problem with option A) | Yes |
| Graceful deploys | SIGTERM with a configurable kill timeout | 500 ms on SIGTERM | SIGTERM |
| Region | Pin next to Atlas and Upstash | Next to the project | Pin |
| Extra to run | A second app, its secrets, its deploys | One project | A second app |

**Recommendation: Fly.io.** It is the only one of the three that gives both long-lived sockets and room-to-instance routing, and routing is the main reason to choose B (§4).

Put all three in the same region: Fly, Atlas and Upstash.

## 3. Redis connection

- One command connection and one subscriber connection per realtime instance (as now), with TLS (`rediss://`).
- `pingInterval` 20 s keeps Upstash from closing idle connections.
- The offline queue is off: nothing is queued while Redis is away.
- Next.js on Vercel needs Redis only for stages 3 and 4 (cache, rate limits). Each warm function instance holds its connections, so check the connection limit of the Upstash plan. If it gets tight, use the REST client there, which needs no held connection.
- **Commands per second drop with routing.** When a room lives on one instance, its strokes are relayed in memory and Redis carries only:
  - presence;
  - ownership heartbeats;
  - the rare cross-instance message (during a hand-over).

  Without routing, every slice is a publish, and on Upstash's pay-as-you-go plan every command is billed.

## 4. Room routing

- **Owner.** `SET <prefix>room:<id>:owner <machineId> NX PX 15000`, renewed every 5 s while that instance has the room open.
- **Connecting.** The browser connects to `wss://rt.<domain>/rooms/<id>`. Whatever Machine Fly picks reads the owner:
  - itself: it accepts the socket;
  - another Machine: it answers with `fly-replay: instance=<owner>`;
  - none: it claims the room (the `NX` decides any race).
- **WebSocket caveat.** The browser can't set headers on a WebSocket. The replay must come from the server's answer to the upgrade request, before upgrading. Fly documents replay for this case, but community reports on WebSockets are mixed ([1](https://community.fly.io/t/does-fly-replay-work-with-websockets/10963), [2](https://community.fly.io/t/fly-replay-to-specific-instance-failing-despite-machine-being-started-and-responsive/26928)).
- **Fallback if replay is unreliable.** Rooms may also be served by several instances; the stage-1 bus already delivers across instances correctly (0 lost, duplicated or leaked in testing). It costs more CPU and Redis commands. **This must be proven on Fly in a spike before the rest is built.**
- **Owner dies.** The key expires within 15 s. Clients reconnect with backoff and jitter, and the first one to arrive makes its instance the new owner.

## 5. Security

| Topic | Plan |
| --- | --- |
| Who you are | No second sign-in. Next.js checks the Auth.js session and room membership, then mints a **room ticket**: HMAC-SHA256 over `{room, user, exp: 60 s, jti}` with `REALTIME_TICKET_SECRET`, a secret only the two services have. The service checks the signature and expiry, and spends the `jti` once (`SET NX`) so a ticket can't be replayed. The session cookie never goes to the realtime host. |
| Transport | `wss://` only. The `Origin` must be the app's origin. CSP `connect-src` gains the realtime host. |
| What you send | Every message is validated with zod. Room and user come from the ticket, never from the message. 16 KB per frame (`maxPayload`). Per connection: a token bucket of 30 messages/s with bursts to 60 (drawing needs about 11/s). Per user: at most 5 sockets. Per IP: new connections limited in Redis. |
| Drawing rules | "May draw on this canvas now" and "may see this canvas" are the same functions as today. They run on the room state the instance keeps fresh from durable events (§6), and are checked on every slice. |
| Removal | Kick, room closed or ended: a room event closes the person's socket (4403). Signed out or session deleted: Next.js publishes on `<prefix>user:<id>:revoke` and their sockets close (4401). Tickets live 60 s, and a reconnect needs a new one. |
| Slow clients | Above 1 MB of `bufferedAmount`, strokes in progress to that client are dropped (they are previews). If it stays above that for 10 s, the socket closes (1013) and the client reconnects and re-syncs. Other people are never held up. |
| Logs | JSON, no tokens or tickets, no URLs with secrets; user ids only. |

## 6. Durable events, and failures

Room state and canvas updates must still reach the sockets. There are two ways:
- **(a)** the realtime service keeps MongoDB's change stream. With routing, each instance filters to its own rooms (`roomId $in`, reopened as that set changes, resuming from the last token).
- **(b)** Next.js publishes a "changed" note to Redis after each durable write.

(b) is lighter, but the note can be lost after the write succeeded. **Recommended: (a).** It is the path that works today, and it can't lose an event while it runs.

| Failure | Behaviour |
| --- | --- |
| A realtime instance crashes | Its sockets close. Clients reconnect after 0.5–10 s with jitter and fetch a ticket and the canvases again. The room's owner key expires and a new owner takes it. Nothing durable is lost. |
| Deploy | SIGTERM: stop taking sockets, release owned rooms, tell clients `reconnect` (spread over a few seconds), close after a drain (`kill_timeout` 30 s). |
| Redis away | With routing, strokes in a room still relay in memory on its instance. Presence and ownership pause. New connections are refused (tickets can't be spent) and the client shows "Reconnecting". Durable work is unaffected. |
| MongoDB away | As today: durable writes fail in Next.js, and the realtime service pauses room events and sends `resync` when back. |
| Next.js away | Open sockets keep relaying strokes; new tickets can't be minted. |
| Client loses network | Backoff with jitter, a new ticket, then `hello` (room, online, canvases re-synced): the same contract as the SSE stream. |

## 7. Decisions

1. **Host:** Fly.io.
2. **Address:** `rt.<domain>` through Cloudflare DNS. Start DNS-only; the proxy can be turned on later (WebSockets work through it; the server pings every 30 s, under Cloudflare's 100 s idle cut). For the spike, `<app>.fly.dev`.
3. **Durable events:** the change stream in the realtime service.

## 8. Order of work once decided

1. **Spike (built: `apps/realtime`, 14 tests against a real `redis-server`; the Fly run is yours).** Two Fly Machines, `fly-replay` on a WebSocket upgrade, the room-owner key. It either proves routing or we fall back to the cross-instance bus. Nothing else is built until this is done.
2. `apps/realtime`, the ticket endpoint in Next.js, and moving the room rules into a shared package.
3. The client: `RoomConnection` over WebSocket with the same events, removing the SSE route and `POST /live` once e2e passes. One realtime system remains (no permanent SSE plus WebSocket).
4. Load tests against the service, and an outage test per row of §6.

## 9. Stage B, part 1: strokes in progress over the socket

The first step of §8.3, done so that it can be turned on and off with two settings and nothing else changes. Only the busiest path moves: a person drawing sent `POST /live` about 11 times a second, each one a Vercel invocation with a session lookup and a user query. Now it is one long-lived socket. Everything else (receiving strokes, presence, room changes, canvas saves) stays on the room stream and `POST` routes.

**How it works**

1. The browser asks Next.js for a socket ticket (`POST /api/rooms/:id/realtime`: members only, 30 a minute). It connects to `REALTIME_URL/rooms/:id` with it (§5).
2. Before drawing on a canvas it asks for a **draw grant** (`POST /api/rooms/:id/live-grant`, `{projectId}`, 120 a minute). Next.js checks it with the same rules as `POST /live` (`liveGrantFor` in `lib/rooms/live.ts`: lobby, relay turn, game phase, side-by-side owner). It signs `{room, user, canvas, expiry}` with a key derived from `REALTIME_TICKET_SECRET` for grants only, so a ticket never passes as a grant, nor a grant as a ticket. A grant lasts 20 s in started shared and side-by-side rooms, where the right can't change. It lasts 3 s in relay and games, where turns end on the clock; relay already allows 5 s of drawing past a turn. The browser renews a grant while drawing.
3. The service keeps each socket's grants. It accepts a slice only if:
   - the socket holds a grant for that canvas that hasn't expired, and the grant names this room and the ticket's user;
   - the slice is well formed, with the same bounds as `LiveSliceInput`.
   It publishes the slice on the room's channel `<prefix>room:<id>:events` in the web app's bus format (`{v:1, src:"rt:<id>", n, t:"live", d}`), with `userId` from the ticket. Every room stream on Vercel receives it as if `POST /live` had published it. The service no longer relays between its own sockets.
4. Anything the socket can't take goes by `POST /live` as before: the service is off or unreachable, the socket is reconnecting, a grant is missing or refused, or the service answers `refused`. Drawing never depends on the service.

**Turning it on** (all yours; nothing here is set by the code). The operating runbook, with checks and fixes, is [apps/realtime/README.md](../apps/realtime/README.md); `/api/health` and `/healthz` report a Redis fingerprint that must match:

- Fly: `REDIS_PREFIX` in `apps/realtime/fly.toml` must equal Production's `REDIS_PREFIX`. Production sets `REDIS_PREFIX=dt-prod:`, so `fly.toml` uses `dt-prod:` (it was `spike:` during the spike). Preview must keep a different prefix. Fly's `REDIS_URL` secret must be **the same Upstash database** as Production's. Then `fly deploy` from `apps/realtime`.
- Vercel (Production): `REALTIME_URL=wss://drawtogether.fly.dev` and `REALTIME_TICKET_SECRET` (the Fly secret's value), then redeploy (the CSP is built from `REALTIME_URL`).
- To turn it off, remove `REALTIME_URL` and redeploy: the app goes back to `POST /live`.

**Tested**

- Service: 15 tests against a real `redis-server`. They cover grant checks (another person's, another room's, forged, expired, too long-lived, a ticket used as a grant), slice validation, bus-format publishing, flood limits and routing.
- Web unit and API tests: tickets and grants through the real routes (members only, relay turn rules, a short life for timed modes, off without both settings, never plain `ws://`). They also cover the browser socket (backoff, new tickets, grant renewal, fallback), CSP, and a full-stack test: the web app signs, the real service runs, and the web app's own bus receives.
- e2e (production build, Chromium):
  - with `E2E_REALTIME=1` (the service running next to the app): live-handoff 5/5, including a test that the strokes went over the socket with no `POST /live`, and rooms + games 14/14;
  - without it: 18/18, the same path as today.
- Not yet measured: latency and load through Fly with real people. Measure after turning it on, before part 2.

**Next (part 2):** move receiving onto the socket too (the service subscribes to the room channel and sends to its sockets). Then retire the SSE route and `POST /live` (§8.3).

