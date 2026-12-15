# Redis realtime architecture

Related: [Performance](PERFORMANCE.md) · [Realtime collaboration](REALTIME_COLLABORATION_DESIGN.md) · [System architecture](SYSTEM_ARCHITECTURE.md) · [Security](SECURITY_PLAN.md) · [Deployment](DEPLOYMENT.md)

> **Status (2026-12-15): stage 1 of 6 is built and measured.** Live strokes and presence travel over Redis Pub/Sub instead of MongoDB. The browser still talks SSE and POST.
>
> Not yet built:
> - WebSocket (stage 2, waiting for a deployment decision, §8);
> - the session and membership cache (3);
> - shared rate limits (4);
> - change-stream narrowing (5);
> - weak-GPU rendering (6).
>
> **Not demonstrated:** 10,000 simultaneous people. That needs a distributed load test (§7).

## 1. Old and new

| | Before | Now (stage 1) |
| --- | --- | --- |
| Stroke in progress (every 90 ms per drawer) | `POST /live` → insert into `roomlive` (MongoDB, majority write, 2 min TTL) → change stream → every instance | `POST /live` → `PUBLISH` on the room's Redis channel → only the instances serving that room |
| Presence | One `roompresence` row per connection, heartbeat update every 30 s, TTL delete | A sorted set per room in Redis, renewed every 30 s; dead connections are swept atomically |
| Canvas updates, room state | MongoDB writes → change stream | Unchanged (durable, MongoDB is the source of truth) |
| Instances | Each reads every event of every room from the change stream | Each subscribes only to the rooms its connections are in |

## 2. Names in Redis

Every key and channel starts with `REDIS_PREFIX` (default `dt:`). Environments that share one Upstash database never mix:
- tests use a random `t…:` prefix on a throw-away local Redis;
- e2e uses `e2e:`;
- load tests use `load:`.

| Name | Type | Contents | Lifetime |
| --- | --- | --- | --- |
| `<prefix>room:<roomId>:events` | Pub/Sub channel | Live strokes, presence changes | Messages are not stored |
| `<prefix>room:<roomId>:presence` | Sorted set | Member `<roomId>:<userId>:<connId>`, score = expiry time (ms) | Key expires 180 s after the last renewal |

Names are only built from a validated 24-hex room id (`RoomBus.channel` throws on anything else). Browsers never see a channel name, a key or a credential.

## 3. Messages

On the wire (JSON, serialised once by the sender):

```json
{ "v": 1, "src": "3f2a9c1e", "n": 1042, "t": "live", "d": { "projectId": "…", "userId": "…", "strokeId": "…", "seq": 3, "pts": [x, y, p, …], "style": { … }, "done": false } }
```

- `src` is the sending instance; `n` is its sequence number. A receiver drops any `n` it has already seen from that `src`, so a doubled subscription or a replayed message delivers nothing twice.
- **There is no room id in the message.** The receiver takes the room from the channel it subscribed to, so a message can't claim another room.
- Each receiving instance parses a message once. Every connection on that instance gets the same object, and the SSE route encodes it to bytes once for all of them.
- Unknown types and malformed fields are dropped and counted (`stats.dropped`).
- Types:
  - `live`: a stroke slice, as before;
  - `presence`: `{ userId, key, online }`.

Locally generated, not on the wire:
- `realtime { ok }`: Redis was lost or came back;
- `resync`: after a recovery, fetch durable state again.

## 4. Who may publish and subscribe

- **Publishing a stroke** is `POST /api/rooms/[id]/live`. The checks are unchanged:
  - the Auth.js database session;
  - same-origin;
  - zod validation (≤ 600 points);
  - participant check;
  - may this person draw on this canvas now (relay turn, game rules);
  - the per-instance rate limit (stage 4 makes it shared).
  
  Only then does the server publish. The user id in the message is the session's, never the browser's.

  The room check for started **shared** and **side-by-side** rooms is kept per instance for 2 s, per user and room (`lib/rooms/live-room-cache.ts`): in those rooms the answer depends only on membership, which can't change once a room has started. Each instance's change stream clears a room's entries when the room changes. A refusal is never taken from the copy: the room is read again. Relay and game rooms are always read fresh (turns follow the clock, and reading moves the room forward). The session lookup still runs on every slice.
- **Subscribing** happens only inside the stream route, after `getRoomForParticipant`. A room the person was removed from stops their stream (`removed`).
- Party games hide some canvases from some people. The stream filters each `live` and `update` event per connection with `canSeeCanvas`, exactly as before.

## 5. Failure handling

| Situation | What happens |
| --- | --- |
| Redis unreachable | `RealtimeUnavailable`. `POST /live` answers **503 `REALTIME_UNAVAILABLE`** at once: the offline queue is off, so nothing is queued. Streams stay open and send `realtime {ok:false}`, and rooms show "Reconnecting". |
| What keeps working | Canvas saves, room actions and games. They are MongoDB-only, so the finished stroke still arrives as a durable canvas update. |
| Redis returns | The client reconnects (backoff 0.1 s → 10 s with jitter) and re-subscribes by itself. Every listener gets `realtime {ok:true}` and `resync`; clients fetch canvases and room state from MongoDB. Each connection announces its presence again. |
| Messages lost | Pub/Sub is at-most-once. Strokes in flight while Redis drops are lost; only a moving preview is affected, and the finished stroke arrives durably. Presence is rebuilt on recovery. |
| An instance dies | Its presence entries stop renewing. The next renewal in that room, from any instance, removes them with one Lua script (so only one instance announces each) and tells the room. |
| No `REDIS_URL` in production | Live strokes and presence are off and say so. A single error is logged. Nothing falls back to MongoDB. |
| Invalid Redis setting (any environment) | Checked apart from the MongoDB settings (`lib/realtime/config.ts`): a malformed `REDIS_URL` (for example Upstash's `https://` REST URL, or `redis://` to a remote host) or `REDIS_PREFIX` turns live strokes and presence off, with one error line naming the rule, never the value. Rooms, canvases and games keep working. |
| `REDIS_URL=memory:` in production | Refused (off, as above): with several server instances it would split each room without saying so. |
| Development and tests | `REDIS_URL=memory:` (the default when unset, outside production only) keeps it in one process, with the same serialisation path. API tests and e2e run against a real local `redis-server`. |

Logs are JSON lines with `scope: "realtime"`, the event, and the error's name and code. Never the URL, the token, or the error text (it can hold the host).

## 6. Persistence boundaries

- **In MongoDB (durable, unchanged):**
  - rooms, games, votes and submissions;
  - canvas updates;
  - users, sessions, projects;
  - the existing compare-and-set (`rev`) and transactions.
- **In Redis (ephemeral):**
  - strokes in progress;
  - who has a room open.
  
  Losing all of Redis loses no artwork and no game state.
- **Not removed yet:** the `RoomLive` and `RoomPresence` models stay for one release, for account deletion of leftover rows and the index spec. Nothing writes to them any more; their TTL indexes empty them. They can be dropped after a release has run without them.

## 7. Measured (stage 1)

Setup: M2 8 GB laptop; production build; MongoDB and Redis in memory on the same machine; the load generator on the same machine. 16 people per room. Pool 40. 20 s of drawing per run.

| Run | Before (MongoDB transport, 1 instance) | Now (Redis, 1 instance) |
| --- | --- | --- |
| 1 room, all 16 drawing: relay p50 / p95 / p99 | 8 / 29 / 97 ms | **2.8 / 6.5 / 21 ms** |
| 16 rooms, 4 drawing: MongoDB inserts/s | 495 | **27** (−94 %) |
| 16 rooms: all MongoDB writes/s (insert + update + delete) | ≈ 528 | **≈ 55** (−90 %) |
| 24 rooms (384 people): relay p50 / p95 / p99 | 102–164 / 330–513 / 919–1,129 ms | **4.7 / 15 / 69 ms** |
| 24 rooms: server CPU | 85–91 % | 68 % |
| 32 rooms (512 people): relay p50 / p95 | 508 / 1,035 ms | 7 / 88 ms (CPU 90 %; generator connection resets) |

Several instances share one Redis. The people of each room are spread over all instances, the worst case: every stroke crosses instances.

| Run | Relay p50 / p95 / p99 | CPU per instance | Lost / duplicated / leaked between rooms |
| --- | --- | --- | --- |
| 24 rooms, 2 instances | 3.4 / 32 / 58 ms | 67 % + 9 %* | 0 / 0 / 0 of 32,606 |
| 32 rooms, 2 instances | 4.3 / 83 / 421 ms | 63 %, 66 % | 0 / 0 / 0 of 43,314 |
| 32 rooms, 4 instances | **3.9 / 24 / 54 ms** | 49 %, 51 %, 48 %, 49 % | 0 / 0 / 0 of 43,486 |
| 16 rooms, 2 instances, Redis stopped for 3 s mid-run | 3.3 / 9.3 / 24 ms | 35 %, 34 % | 19 lost (in flight at the cut), 0 / 0; 2,457 slices refused with 503; canvas saves all succeeded; refusals stopped about 2 s after Redis returned |

\* The first 24-room 2-instance run had every drawer on instance 0 (a bug in the load spread, since fixed). Its relay numbers are valid; its CPU split is not.

- Redis itself used 1–3 % CPU at about 1,000 commands/s and one channel per active room.
- **MongoDB reads (at the time of this run).** 1,500–3,000 queries/s came from the session and room lookups on every `POST /live`. The room lookup is now cached for 2 s in started shared and side-by-side rooms (§4), so in those rooms about one in 20 slices reads the room; the session lookup remains (stage 2, WebSocket: once per connection). This load test has not been re-run since.
- **Spreading a room over every instance costs CPU.** Each instance parses every message of every room it serves: 4 instances used about 196 % CPU in total, against 90 % for one. Routing a room's connections to one instance would make this near-linear (§8).
- **Limits of these numbers:**
  - one machine;
  - the generator competes for CPU (it used up to 300 %);
  - macOS refuses bursts of more than 128 new connections, and 48 rooms could not be set up.
  
  None of this shows 10,000 simultaneous people. That needs the generator on separate machines against a real deployment (Upstash plus Atlas plus Vercel or another host). Run `load/` from several machines, each with its own set of rooms.

## 8. Next stages and the decisions they need

1. **WebSocket (stage 2): option B chosen (a separate realtime service), under review in [REALTIME_SERVICE_REVIEW.md](REALTIME_SERVICE_REVIEW.md).** Background: On Vercel, Next.js routes upgrade through `upgradeWebSocket()` from `@vercel/functions`, which needs `ws`.
   - It takes the raw socket from the Vercel runtime's request context, so it does not work under `next start` or `next dev`. Local development, e2e and these load tests would need a small custom Node server that provides that hook, or a separate realtime service.
   - Connections still end at the function's max duration: 300 s on Hobby, up to 800 s on Pro. Reconnect handling is needed either way.
   - The options are in the stage-1 report.
2. **Cost check before production.** Upstash bills per command on its pay-as-you-go plan, and every published slice is a command. At the report's extreme estimate (28,000 slices/s), check the Upstash plan and price first. Two changes cut commands sharply:
   - batching slices per room per instance;
   - room affinity.
3. Session and membership cache (stage 3), shared rate limits (stage 4), change-stream narrowing (stage 5), weak-GPU rendering (stage 6).

## 9. Configuration

| Variable | Where | Value |
| --- | --- | --- |
| `REDIS_URL` | Server only (Vercel: Production, Preview; mark Sensitive) | Upstash's TCP URL: `rediss://default:<token>@<host>:6379`. `rediss://` (TLS) is required for any host but this machine. `memory:` = one process only, refused in production. An invalid value turns realtime off; it never breaks the MongoDB routes. |
| `REDIS_PREFIX` | Optional | Default `dt:`. Use a different one per environment that shares a database (for example `dt-preview:`). |

Client library: `@redis/client` (the official node-redis core, no dependencies). It speaks TCP/TLS, which Pub/Sub needs (a held subscription). Upstash supports it, and the same code runs against a local `redis-server` in tests. The REST client (`@upstash/redis`) can't hold a subscription the same way and can't be tested against a local Redis without an extra proxy.
