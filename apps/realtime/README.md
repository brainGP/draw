# Realtime service

The WebSocket service for rooms. It runs on Fly.io, next to the Next.js app on Vercel. The design and its reasons are in [docs/REALTIME_SERVICE_REVIEW.md](../../docs/REALTIME_SERVICE_REVIEW.md).

> **Status: stage 2 spike.** It proves routing, tickets and limits on real Fly Machines. The app does not connect to it yet: rooms still use SSE and `POST /live` until the spike passes.

## Run it locally

```sh
cp apps/realtime/.env.example apps/realtime/.env.local   # then fill it in
node --env-file=apps/realtime/.env.local apps/realtime/src/server.ts
npm test -w @drawtogether/realtime                        # spawns its own redis-server
```

## The spike on Fly (you run these; nothing is deployed for you)

You need `flyctl`, signed in to your account.

1. **Create the app** in the region of Atlas and Upstash. Put its name in `fly.toml` (`app`), the region in `primary_region`, and your site in `ALLOWED_ORIGINS`.
   ```sh
   cd apps/realtime
   fly apps create <name>
   ```
2. **Secrets** (typed into your own terminal, never into chat or files):
   ```sh
   fly secrets set REDIS_URL='rediss://…' REALTIME_TICKET_SECRET="$(openssl rand -hex 32)"
   ```
   For the spike, use a separate Upstash database or a `REDIS_PREFIX` such as `spike:`. The ticket secret must be the same one the Next.js app will use; keep it in your password manager.
3. **Deploy two Machines:**
   ```sh
   fly deploy && fly scale count 2
   ```
4. **Run the check from your machine.** Export `REALTIME_TICKET_SECRET` in your shell first, then:
   ```sh
   REALTIME_URL=wss://<name>.fly.dev ORIGIN=https://<your site> npm run spike:check -w @drawtogether/realtime
   ```
   It prints PASS or FAIL for routing, spread, relay, security and latency. Paste that output back; it contains no secrets.

**If routing fails,** redeploy with `fly secrets set REPLAY_STATUS=101` and run the check again. Community reports differ on which response status Fly replays for upgrades. If it still fails, rooms fall back to the cross-instance bus (already tested, with more CPU and Redis commands).

## Cloudflare in front (after the spike)

1. Add `rt.<domain>` with `fly certs add rt.<domain>`.
2. In Cloudflare, create the CNAME `rt` pointing to `<name>.fly.dev`. Start with **DNS only** (grey cloud).
3. Turning on the Cloudflare proxy later works for WebSockets. Fly then needs the `_acme-challenge` CNAME that `fly certs add` shows.
4. Cloudflare closes WebSockets that stay idle for 100 s. The server pings every 30 s, so live sockets stay open.

## Limits (per socket unless stated)

|                  |                                                                           |
| ---------------- | ------------------------------------------------------------------------- |
| Frame            | 16 KB (closes with 1009)                                                  |
| Rate             | 30 messages/s, bursts to 60; over 200 dropped messages → closes with 1008 |
| Sockets per user | 5 per instance (distributed limit comes in stage 4)                       |
| Slow reader      | over 1 MB buffered: previews dropped; after 10 s → closes with 1013       |
| Ticket           | 60 s, one socket, one room                                                |
| Heartbeat        | ping every 30 s; no pong → terminated                                     |
