# Deploying CanvasTogether to Vercel

This guide covers the web app, `apps/web`. It's a single Next.js project: the pages (frontend) and the `/api/*` route handlers (backend) deploy together as one Vercel project, and the backend runs as Vercel Functions. MongoDB Atlas holds the data and Google provides sign-in.

> Every canvas is saved in the browser (IndexedDB, works offline) and on the server. Solo canvases: one compressed document each in `canvasdocs` (created automatically on the first save; it needs no index besides `_id`). **Drawing together** (rooms) runs on Vercel itself: Server-Sent Events plus MongoDB change streams, no extra server; room canvases are stored in `canvasupdates`. The server also stores accounts, sessions, projects and thumbnails.

## What's already prepared in the repo

| Item                                                                                                                      | Where                                            |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Vercel project config (Next.js framework)                                                                                 | `apps/web/vercel.json`                           |
| Node.js version for Vercel (`>=22.15`, so the newest available major)                                                     | `apps/web/package.json` `engines`                |
| No MongoDB server download during `npm install`. It's a test-only package; tests fetch the binary on first use            | root `package.json` `config.mongodbMemoryServer` |
| Secrets aren't needed to build: settings are checked when first used, and errors name a missing variable, never its value | `apps/web/lib/env.ts`                            |
| One database connection reused across warm Function invocations; no automatic index builds in production                  | `apps/web/lib/db/connect.ts`                     |
| Request bodies are well under Vercel's 4.5 MB limit (JSON ≤ 1 MB, thumbnails ≤ 256 KB)                                    | `lib/api/route.ts`, `lib/projects/constants.ts`  |
| Developer pages (`/dev/*`) return 404 in production                                                                       | `proxy.ts`, `lib/dev-pages.ts`                   |
| Health check: `GET /api/health` → `{ ok, db, dbMs }`, with no configuration details                                       | `app/api/health/route.ts`                        |
| Security headers (HSTS, nosniff, frame-deny, referrer, permissions)                                                       | `next.config.ts`                                 |
| Auth.js trusts the host automatically on Vercel; secure cookies over HTTPS                                                | `auth.ts`                                        |

## 1. MongoDB Atlas

1. **Choose the production database name** (`MONGODB_DB`).
   - The app reads and writes only that database on the cluster.
   - The existing `draw` database is treated as production. Development and tests use `draw_dev`.
2. **Database user:** give the production connection string a user with `readWrite` on that database only.
3. **Network access:** Vercel Functions don't have fixed outbound IPs on every plan. Either:
   - allow `0.0.0.0/0`, protected by the strong user password and TLS; or
   - use Vercel's Static IPs / Secure Compute (paid plans) and allow only those addresses.
4. **Indexes.** Production doesn't build them automatically, so create them once before going live.
   - These include the unique indexes on users, accounts and sessions, and the TTL indexes that expire old sessions and "recently opened" records.
   - The script refuses the `draw` database unless you name it explicitly.
   - Run these commands from your machine, with `.env.local` pointing at the production cluster:

     ```sh
     cd apps/web
     npm run db:indexes                                # dry run: lists what's missing
     npm run db:indexes -- --apply --allow-db=draw     # creates them (only after reviewing the dry run)
     ```

## 2. Google OAuth

In Google Cloud Console → APIs & Services → Credentials → your OAuth "Web application" client:

- **Authorized JavaScript origins:** `https://canvastogether.com`
- **Authorized redirect URIs:** `https://canvastogether.com/api/auth/callback/google`

The canonical public domain is `canvastogether.com` (without `www`). Set the web project's
production `AUTH_URL=https://canvastogether.com`; redirect `www` to this origin in Vercel.
Do not use the public origin for the separate admin application's AUTH_URL/callback.
Google needs every exact callback listed, so **preview deployments** (random `*.vercel.app`
URLs) can't complete Google sign-in without their own registration. Use isolated staging
configuration when testing previews. Do not remove legacy callbacks until existing-domain
and local IndexedDB recovery requirements have been reviewed.

You can keep the local `http://localhost:3000` entries for development.

## 2b. Facebook and Apple sign-in (optional)

Each button appears only when both of its variables are set. Without them the app offers Google alone.

**Facebook** (Meta for Developers → create an app → add **Facebook Login**):

- Valid OAuth Redirect URI: `https://canvastogether.com/api/auth/callback/facebook`.
- Permissions: `email` and `public_profile` (the defaults). Switch the app to **Live** mode, or only its developers can sign in.
- Set `AUTH_FACEBOOK_ID` (App ID) and `AUTH_FACEBOOK_SECRET` (App Secret).
- Facebook accounts without an email address can't sign in; the login page explains it.

**URLs Meta (and Apple) ask for** (App settings → Basic):

- Privacy Policy URL: `https://canvastogether.com/privacy`
- Terms of Service URL: `https://canvastogether.com/terms`
- User data deletion → "Data deletion instructions URL": `https://canvastogether.com/data-deletion`
- Optional: set `CONTACT_EMAIL` (a public support address) and the pages show it.

Don't add the Facebook JavaScript SDK or its login button: sign-in runs on the server through Auth.js, and the CSP blocks outside scripts.

**Apple** (Apple Developer → Certificates, Identifiers & Profiles; needs a paid developer account):

1. An **App ID** with "Sign in with Apple" enabled.
2. A **Services ID** (this is `AUTH_APPLE_ID`) with "Sign in with Apple" configured: domain `canvastogether.com`, return URL `https://canvastogether.com/api/auth/callback/apple`. Apple needs HTTPS and a real domain: it can't be tested on localhost or on random preview URLs.
3. A **Key** with "Sign in with Apple". Turn it into the client secret JWT with `npx auth add apple` (it asks for the Team ID, Key ID, Services ID and the `.p8` file). The result is `AUTH_APPLE_SECRET`. **It expires after at most 6 months**: put a reminder in the calendar to make a new one.
4. Keep the `.p8` file out of the repository and out of chats; only the generated secret goes into Vercel.

Apple shares the person's name only on their very first sign-in, and the email may be a private relay address (`…@privaterelay.appleid.com`). Both work.

**One account, several providers.** An email that already has an account isn't merged automatically. The person signs in the way they did before, then uses Profile → "Connect another way to sign in".

## 3. Create the Vercel project

1. Push the repository to GitHub, GitLab or Bitbucket, then in Vercel choose **Add New → Project** and import it.
2. **Root Directory:** `apps/web`. Keep "Include files outside the root directory" on: the app uses the `packages/engine` workspace.
3. **Framework preset:** Next.js (from `vercel.json`). Leave the build, install and output commands at their defaults. Vercel installs the npm workspace from the repository root, using `package-lock.json`.
4. **Node.js version:** 24.x or 26.x (Project Settings → Build and Deployment). The app is tested on Node 26.
5. **Function region:** set in `apps/web/vercel.json` (`"regions": ["icn1"]`, Seoul), which takes precedence over Project Settings → Functions. The Atlas cluster is GCP Seoul (`asia-northeast3`), a few ms away. Upstash has no Seoul region: use Tokyo (`ap-northeast-1`, about 30 ms from Seoul). Each request makes several database queries but at most one Redis command per live slice, so the functions belong next to the database.

## 4. Environment variables

Set these in Project Settings → Environment Variables. Mark the secret ones **Sensitive**.

| Name                 | Environments                     | Value                                                                                                                      |
| -------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_SECRET`        | Production (and Preview if used) | A new random value: `openssl rand -base64 32`. Use a different one from local development.                                 |
| `AUTH_GOOGLE_ID`     | Production, Preview              | OAuth client ID                                                                                                            |
| `AUTH_GOOGLE_SECRET` | Production, Preview              | OAuth client secret                                                                                                        |
| `AUTH_FACEBOOK_ID`, `AUTH_FACEBOOK_SECRET` | Production (optional) | Facebook app ID and secret (§2b) |
| `AUTH_APPLE_ID`, `AUTH_APPLE_SECRET` | Production (optional) | Apple Services ID and the generated client secret (§2b) |
| `GOOGLE_SITE_VERIFICATION` | Production (optional) | The `content` value of Google Search Console's HTML tag |
| `CONTACT_EMAIL` | Production (optional) | Public support address shown on /privacy, /terms and /data-deletion |
| `MONGODB_URI`        | Production, Preview              | Atlas connection string (`mongodb+srv://…`)                                                                                |
| `MONGODB_DB`         | Production, Preview              | Production database name. Use a separate one (for example `draw_dev`) for Preview so previews never write production data. |
| `REDIS_URL` | Production, Preview | Upstash Redis TCP URL (`rediss://default:<token>@<host>:6379`), Sensitive. Without it, or with an invalid value (the `https://` REST URL, `redis://`, `memory:`), live stroke previews and presence are off (rooms show "Reconnecting") and one error is logged; everything else works. See [REDIS_ARCHITECTURE.md](REDIS_ARCHITECTURE.md). |
| `REDIS_PREFIX` | Preview (optional) | A different prefix (for example `dt-preview:`) if Preview shares the Upstash database with Production. |
| `REALTIME_URL` | Production (optional) | The realtime service on Fly.io, `wss://drawtogether.fly.dev` (`wss://` only). With it and `REALTIME_TICKET_SECRET` set, strokes in progress are sent over the service's WebSocket; without them, by `POST /live` as before. Read at build time too (the page's CSP allows exactly this origin), so redeploy after changing it. The service must use the **same Upstash database and the same `REDIS_PREFIX`** as this environment, or nobody receives what it publishes. See [REALTIME_SERVICE_REVIEW.md](REALTIME_SERVICE_REVIEW.md) §9. |
| `REALTIME_TICKET_SECRET` | Production (optional) | The same value as the Fly app's secret of that name (at least 32 characters, `openssl rand -hex 32`), Sensitive. It signs socket tickets and draw grants. Once it's set, `/api/health` reports `realtime.redis`, which must equal the service's `/healthz` `redis` (same Redis database, prefix and secret). Operating it (checks, fixes, turning it off): [apps/realtime/README.md](../apps/realtime/README.md). |

**Don't set these on Vercel:**

- `AUTH_URL` and `AUTH_TRUST_HOST`: Vercel provides the host. An `AUTH_URL` copied from a local `.env` (`http://localhost:3000`) sends everyone to localhost when they sign in.
- `DRAWTOGETHER_DEV_PAGES`: it would expose the developer pages.

Changing a variable takes effect on the next deployment.

### Usernames need their index before this release

Usernames are unique through an index on `users.username`. **Create it before deploying this version**, or two people could briefly claim the same name. Run the dry run first, read it, then apply:

```sh
cd apps/web
npm run db:indexes                                  # lists what's missing
npm run db:indexes -- --apply --allow-db=<prod db>  # creates username_unique
```

The index only covers accounts that have a username, so existing accounts can't conflict and the build is quick.

### Firewall (recommended at launch)

In the Vercel dashboard → Firewall: add a rate-limit rule for `/api/*` (for example 600 requests per minute per IP, action: deny for a minute) and enable Bot Protection. The app's own limits count per server instance; this is the global layer (SECURITY_PLAN §7.14).

## 5. Deploy and verify

1. Deploy (the import does the first one; later, every push to the production branch deploys).
2. Open `https://<your-domain>/api/health`. Expect `{"ok":true,"db":"up",…}`. `503 {"ok":false,"db":"down"}` means the connection string, the network access list or the database user is wrong.
3. Sign in with Google, create a canvas, draw, then reload. The drawing is still there, and the lobby shows its thumbnail.
4. Drawing together: in a second browser (another Google account), start a room in the lobby, join it with the code, start, and draw. The other browser shows the stroke while it's drawn.
5. Check that `/dev/caps` returns 404.

## 6. Before each deployment

From the repository root:

```sh
npm run check        # typecheck, lint, formatting, unit tests
npm run test:e2e     # production build + browser tests (in-memory MongoDB; never touches Atlas)
```

## Troubleshooting

| Symptom                                      | Likely cause                                                                                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login shows "Sign-in couldn't be completed"  | The redirect URI isn't in the Google client, `AUTH_SECRET` is missing, or the Google secret is wrong. Look for `[auth]` lines in the Vercel Function logs. |
| `/api/health` returns 503                    | The Atlas network access list or user, or the `MONGODB_URI` / `MONGODB_DB` values                                                                          |
| A log line says "Invalid server environment" | A required variable is missing in that environment (the log names it)                                                                                      |
| Slow API responses                           | The Function region is far from the Atlas cluster                                                                                                          |

## Drawing together on Vercel

- **MongoDB must support change streams.** Atlas clusters do (replica sets, including M0). A standalone `mongod` doesn't: rooms then fall back to refreshing every 3–5 seconds and show a reconnecting icon.
- **Indexes for rooms** (`rooms`, `canvasupdates`, `roomlive`, `roompresence`) are never created automatically (the models set `autoIndex: false, autoCreate: false`). Review the dry run, then apply them like the others: `MONGODB_DB=<db> npm run db:indexes`, then `-- --apply` (`--allow-db=draw` for production, only after review). Rooms work without them but slower, and room codes are only checked for uniqueness by the unique index.
- **Function duration.** The room stream (`/api/rooms/[id]/stream`) sets `maxDuration = 300` and closes itself after about 270 s; browsers reconnect at once and catch up. On the Hobby plan, keep Fluid Compute on (the default) so one instance serves many open streams with one change stream.
- **Atlas M0 limits.** A drawing person sends about 11 small writes a second (live stroke slices). Busy rooms on M0 may hit its operation limits; use M10+ for many simultaneous rooms.

## Link previews, icons and search engines
- Share images and canonical links use the site's address. On Vercel it comes from `VERCEL_PROJECT_PRODUCTION_URL` (set by Vercel automatically). Elsewhere it comes from `AUTH_URL`, or `http://localhost:3000` as a fallback.
- `/robots.txt` and `/sitemap.xml` are generated. Signed-in pages are `noindex`, and robots.txt keeps crawlers out of the API, lobby, canvases, rooms and settings.
- **Room invite links** (`/room/CODE`) show signed-out visitors, including link-preview bots, an invite card. Its title and image (`/og/invite`) are the same for every room, so a preview never reveals a room's name or people.

### Getting found on Google ("draw online", "online drawing canvas", …)

The site is ready for search: the title, description, `<h1>` and FAQ use the words people search for (`lib/site/seo.ts`); the landing page carries WebSite, WebApplication and FAQPage structured data; the sitemap lists the public pages. What only you can do:

1. **Use a custom domain** (Vercel → Domains). A `*.vercel.app` address works, but a short own domain ranks and gets clicked better, and every link earned goes to an address you keep.
2. **Google Search Console** (search.google.com/search-console): add the site. Easiest: a Domain property verified by DNS. Or the URL-prefix property with the HTML tag: copy the tag's `content` value into the `GOOGLE_SITE_VERIFICATION` environment variable, redeploy, then press Verify.
3. **Submit the sitemap** there: `https://<your-domain>/sitemap.xml`. Then "URL inspection" → `/` → "Request indexing".
4. **Check the rich result** at search.google.com/test/rich-results with your address.
5. **Links from elsewhere** count the most for competitive words like "draw online": list the app in directories (Product Hunt, alternativeTo, art and teacher communities) and share drawings with the link.

New sites take days to appear and weeks to move up; Search Console's Performance report shows the words people found you with.

## Sign-in fails on Vercel ("Sign-in couldn't be completed", `?error=Configuration`)
1. **The error appears right after clicking, before Google's page opens:** the server couldn't start sign-in.
   - `AUTH_SECRET`, `AUTH_GOOGLE_ID` or `AUTH_GOOGLE_SECRET` is missing in the Vercel project (Production scope), or was added without a redeploy.
   - Or `AUTH_URL` points somewhere else, such as `http://localhost:3000`: delete it on Vercel.
   - The Function log shows `[auth] couldn't start Google sign-in <ErrorName>`.
2. **The error appears after choosing your Google account:** Atlas Network Access doesn't allow Vercel (add `0.0.0.0/0`), or `MONGODB_URI` / `MONGODB_DB` is wrong. `/api/health` then returns 503.
3. **Google shows `redirect_uri_mismatch`:** add `https://<your-domain>/api/auth/callback/google` to the OAuth client.
