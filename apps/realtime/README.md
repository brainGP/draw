# Realtime service

The WebSocket service for rooms. It runs on Fly.io (app `drawtogether`, 2 Machines in Tokyo `nrt`), next to the Next.js app on Vercel (Seoul `icn1`), MongoDB Atlas (Seoul) and Upstash Redis. The design and its reasons are in [docs/REALTIME_SERVICE_REVIEW.md](../../docs/REALTIME_SERVICE_REVIEW.md) (§9 for what runs today).

**What it does today (stage B, part 1 and 2a):** strokes in progress go from the drawer's browser over this socket. The service checks each slice against a draw grant from Next.js and sends it straight to the other sockets in the room on this machine (every socket of a room is on one machine), to the people the grant names (in games, only those who may see that canvas now). It publishes on the room's Redis channel only for someone with the room open whom it didn't reach that way (an older tab, or no socket); they receive it through the site's room stream (SSE), as before. A browser that gets a slice both ways shows it once. MongoDB is never touched by this service. Anything the socket can't take goes by `POST /live`, so drawing never depends on it.

## The one rule: both sides share Redis and the secret

The site (Vercel Production) and this service must use:

| Setting        | Site (Vercel, Production)                               | Service (Fly)                                   |
| -------------- | ------------------------------------------------------- | ----------------------------------------------- |
| Redis database | `REDIS_URL`                                             | secret `REDIS_URL`, **same database**           |
| Key prefix     | `REDIS_PREFIX=dt-prod:`                                 | `fly.toml` `REDIS_PREFIX = "dt-prod:"`          |
| Ticket secret  | `REALTIME_TICKET_SECRET`                                | secret `REALTIME_TICKET_SECRET`, **same value** |
| Socket address | `REALTIME_URL=wss://drawtogether.fly.dev` (turns it on) | n/a                                             |
| Site origin    | n/a                                                     | `fly.toml` `ALLOWED_ORIGINS`                    |

If the Redis database or prefix differ, nothing fails loudly: sockets connect, tickets pass, and strokes are published where the site doesn't listen. Others then see a stroke only once it's saved, about 2 s after the pen lifts. To make this visible, both sides report an opaque **fingerprint** of Redis database + prefix + secret (an HMAC, no host or secret in it):

```sh
curl -s https://draw-henna-one.vercel.app/api/health   # … "realtime":{"redis":"<12 hex>"}
curl -s https://drawtogether.fly.dev/healthz            # … "redis":"<12 hex>"
```

**They must be equal.** The site reports it once `REALTIME_TICKET_SECRET` is set, even before `REALTIME_URL`, so you can check before turning the socket on. `npm run spike:check` compares them for you (the `config` line).

## Setting it up or changing it

You run these. Secrets are typed into your own terminal, never into chat, files or command history.

1. **Secrets on Fly.** Copy the values from Vercel Production (the same `REDIS_URL`; the same `REALTIME_TICKET_SECRET`). `read -rs` keeps them off the screen and out of history:
   ```sh
   cd apps/realtime
   read -rs "R?REDIS_URL: "; echo; read -rs "S?REALTIME_TICKET_SECRET: "; echo
   fly secrets set -a drawtogether REDIS_URL="$R" REALTIME_TICKET_SECRET="$S"; unset R S
   ```
   Setting secrets restarts the Machines; no deploy is needed. `fly secrets list` shows names and digests only.
2. **Code or `fly.toml` changed:** `fly deploy . --config apps/realtime/fly.toml --dockerfile apps/realtime/Dockerfile` from the repository root (the locked workspace build needs the root `package-lock.json`). Run it only after separate deployment approval; no deployment or account setting change is part of the local checks.
3. **Vercel Production:** `REDIS_PREFIX`, `REALTIME_TICKET_SECRET`, then `REALTIME_URL` last, and redeploy (variables, and the page's CSP, only change on a deployment). Production only: Preview keeps its own `REDIS_PREFIX` (for example `dt-preview:`) and never gets `REALTIME_URL`. Never set `AUTH_URL` on Vercel (sign-in would send people to localhost).

## Checking it

```sh
cd apps/realtime
fly machine start --wait $(fly machine list -q -a drawtogether)   # both up, for `spread`
read -rs "REALTIME_TICKET_SECRET?Secret: "; echo; export REALTIME_TICKET_SECRET
REALTIME_URL=wss://drawtogether.fly.dev ORIGIN=https://draw-henna-one.vercel.app npm run spike:check
unset REALTIME_TICKET_SECRET
```

Six lines, all `PASS`: routing, spread, strokes, security, latency, config. It uses random room ids, so real rooms aren't touched. Then the real test: two accounts in one room. The other person sees your line while you draw, about 0.2–0.3 s behind. In DevTools, Network → WS shows `drawtogether.fly.dev` with `granted` and `live` frames, and no `POST …/live` requests while drawing.

## Cost: machines run only while someone is in a room

- The service exits after `IDLE_STOP_MS` (fly.toml: 1 min) with no socket open. Exit code 0 leaves the machine stopped (`[[restart]] policy = "on-failure"`); a crash is still restarted.
- The next connection starts a machine again (Fly's proxy, `auto_start_machines`): about 3 s. Strokes go by `POST /live` meanwhile, so others still see them live.
- The browser opens the room's socket from the waiting room on, so the machine is usually up before the first stroke. It closes the socket after 5 minutes without drawing (`IDLE_CLOSE_MS` in `apps/web/lib/realtime/socket.ts`) and doesn't retry until someone draws again.
- Fly's own `auto_stop_machines` stays off: it decides by load and could stop a machine that has sockets open. The service never exits while one is open.
- Usually one machine is enough: the proxy starts the second only when the first is full (`soft_limit`).
- `fly status` showing machines `stopped` is normal when nobody is playing.
- A woken machine listens at once and connects to Redis meanwhile; a socket that arrives first waits for Redis (up to 5 s). Its log shows `realtime listening` with `bootMs`, then `redis ready` with `ms`.
- The waiting room keeps the socket while something happens there (people join, settings change, the game starts), so the machine is up when drawing begins.
- What it did: a `stats` line every 5 minutes while in use, and one (`"final":true`) when it stops: sockets `accepted`, slices `relayed` (published), sent `local` (one per socket reached here) and `skipped` (not published), `rejected`, `refused`. `fly logs -a drawtogether | grep '"stats"'`.
- Redis: a slice is published only while someone else has the room open (the site's presence set, read about once a second per room while someone draws) and wasn't reached over their socket here. Someone drawing alone, or with everyone on current tabs, costs no `PUBLISH`; a newcomer gets previews within about 1.5 s. Finished strokes don't use Redis at all.

## When something's wrong

| What you see                                                           | Cause                                                                                      | Fix                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Others see a stroke only after it's finished (~2 s)                    | Fly's Redis database or prefix differ from the site's (`config` FAIL, fingerprints differ) | Step 1 with the site's `REDIS_URL`; check `REDIS_PREFIX` on both sides                               |
| No `drawtogether.fly.dev` socket in DevTools, or it keeps reconnecting | Secret differs (`security`/`strokes` FAIL), or `REALTIME_URL` unset or not yet deployed    | Step 1 with the site's secret; redeploy Vercel. Drawing keeps working through `POST /live` meanwhile |
| Sign-in goes to `localhost`                                            | `AUTH_URL` set on Vercel                                                                   | Delete it, redeploy                                                                                  |
| `fly deploy`: "missing an app name"                                    | Config path omitted                                                                        | Use the explicit root-context command above                                                          |

**Turning it off** (rooms go back to `POST /live`, live previews keep working):

- at once: `fly scale count 0 -a drawtogether` (back on: `fly scale count 2 -a drawtogether`);
- for good: delete `REALTIME_URL` on Vercel and redeploy.

## Run it locally

```sh
cp apps/realtime/.env.example apps/realtime/.env.local   # then fill it in
node --env-file=apps/realtime/.env.local apps/realtime/src/server.ts
npm test -w @drawtogether/realtime                        # spawns its own redis-server
```

End to end with the site: `REALTIME_URL=ws://localhost:3299 npm run build` in `apps/web`, then `E2E_REALTIME=1 npx playwright test e2e/live-handoff.spec.ts` (it starts this service next to the app).

## Cloudflare in front (optional, later)

1. Add `rt.<domain>` with `fly certs add rt.<domain>`.
2. In Cloudflare, create the CNAME `rt` pointing to `drawtogether.fly.dev`. Start with **DNS only** (grey cloud).
3. Turning on the Cloudflare proxy later works for WebSockets. Fly then needs the `_acme-challenge` CNAME that `fly certs add` shows.
4. Cloudflare closes WebSockets that stay idle for 100 s. The server pings every 30 s, so live sockets stay open.
5. Then `REALTIME_URL=wss://rt.<domain>` on Vercel, and the site's domain in `ALLOWED_ORIGINS`.

## Limits (per socket unless stated)

|                  |                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Frame            | 16 KB (closes with 1009)                                                                                                    |
| Rate             | 30 messages/s, bursts to 60; over 200 dropped messages → closes with 1008                                                   |
| Sockets per user | 5 per instance                                                                                                              |
| Draw grants      | 16 canvases per socket; 20 s (shared, side by side) or 3 s (relay, games)                                                   |
| Ticket           | 60 s, one socket, one room, spent once                                                                                      |
| Heartbeat        | ping every 30 s; no pong → terminated                                                                                       |
| Publishing       | only for someone with the room open not reached on this machine (re-checked every 1 s, trusted 1.5 s; 5 s while publishing) |

## Local image acceptance (no Fly deployment)

From the repository root, with a local Docker engine installed and running:

```sh
node --experimental-strip-types apps/realtime/scripts/docker-smoke.mjs
```

This builds with `docker build --file apps/realtime/Dockerfile --tag <unique-test-tag> .`,
uses disposable Redis/app containers, and checks `/healthz` and a signed WebSocket hello.
It pins a local Unix socket instead of using a possibly remote Docker context. No production
secret is read: a random test secret is forwarded privately. Only this invocation's fixture
containers are removed; image/build caches remain. Missing Docker is BLOCKED, not runtime PASS.
