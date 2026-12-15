# Stage 2 review: a separate realtime service (option B)

Related: [Redis architecture](REDIS_ARCHITECTURE.md) · [Performance](PERFORMANCE.md) · [Security](SECURITY_PLAN.md) · [Deployment](DEPLOYMENT.md)

> **Status (2026-12-15): spike built, waiting for a run on Fly.**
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
