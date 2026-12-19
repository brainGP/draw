# Public discovery and private invitation previews

Baseline: `main`, `8cff056`, initially clean. No commit, push, deployment, domain setting,
environment secret or production data changes were made by this task.

## Behavior

- Default site preview now visibly identifies **CanvasTogether**, with the existing palette,
  Outfit typeface and brush-stroke composition. It uses the existing `next/og` renderer and
  local licensed font. No external image-generation service or dependency was introduced.
- `/room/K7MQ2XDP` describes **Room K7MQ-2XDP · CanvasTogether** and selects
  `/og/invite?code=K7MQ2XDP` for OG/Twitter. The signed-out screen displays the same code.
- Only the bounded, normalized code already in the URL is displayed. Room title, host name,
  artwork, passcode, members, existence, status and expiry are never read for metadata/images.
  Sign-in, membership, passcode and expiry checks remain in their existing services.
- Malformed, oversized, pasted-URL and ambiguous repeated image parameters use a generic
  invitation card. They are not echoed into text or image output. Known-looking codes do
  not prove a room exists: every valid-shaped code receives the same type of preview.
- Invitation pages remain `noindex, nofollow`; image responses also advertise noindex.
  Metadata uses no-referrer. Chat services may retain a preview/code after a room expires;
  expiration/joining rules still apply. No promise of deleting third-party preview caches
  or making a room code secret from its link recipients is made.

## Sitemap and public guide

`/draw-together` is a new public, canonical, indexable guide built with existing Brand,
Card, Heading, Text, Button and footer components. It explains create → invite → join,
with working links into the existing canvases flow. The home page links to it.

The sitemap contains only:

```text
https://canvastogether.com/
https://canvastogether.com/draw-together
https://canvastogether.com/data-deletion
https://canvastogether.com/privacy
https://canvastogether.com/terms
https://canvastogether.com/refund
```

Login was removed from the sitemap and marked noindex. No API, admin, private canvas,
room-code URL or non-existent marketing route is listed. The existing robots private-path
restrictions remain unchanged. Robots restrictions alone do not guarantee removal of an
already known URL; authentication remains the security boundary and Search Console can
be used to inspect previously indexed URLs. Discovery/indexing/ranking is not guaranteed.

## Validation and limitations

- Focused existing web test runner with cached MongoDB 8.2.6: **11/11 PASS**, three files,
  exit 0. Tests cover metadata normalization/scope, malformed image requests, sitemap
  public-only URLs, canonical brand behavior, and real distinct 1200×630 PNG output for
  default and different invitation codes. This test setup starts only a throwaway local
  Mongo process; preview code itself makes no database connection.
- An initial test accidentally matched `/canvas` in the domain name instead of pathname.
  It was corrected to check parsed URL paths; the first failed result was not called PASS.
- Actual PNG renders were visually inspected under `/tmp/canvastogether-invites-MeLsKz`.
  Visual review caught Satori's fragment layout placing invitation text horizontally; an
  explicit column container corrected clipping. The final code card fits the center area.
- Isolated localhost development server used a deliberately unusable **local** database
  URI and no real session. No production DB or Paddle/Redis/Fly calls were made. External
  browser HTTP requests were blocked. Functional DOM/metadata checks passed in Chromium
  160, Firefox 162 and WebKit 27.2 at 1440px and 390px, including Facebook/Twitter/Slack
  bot user-agents receiving exactly one code-specific OG image in the document head.
  Results: `/tmp/canvastogether-invite-functional-nmCe6p/results.json`.
- The initial screenshot run timed out in screenshot capture, after creating Chromium
  and Firefox screenshots under `/tmp/canvastogether-invite-browser-JtPy3D`. Those captures
  were inspected, but the run is not reported as a full screenshot-suite PASS. The later
  functional check deliberately tested DOM/metadata, not screenshots, and is labelled so.
- Next.js dev logged an internal `Route /room/[code] did not produce a static shell`
  invariant for bot requests even while returning 200 and the expected head metadata.
  This remains a framework/deployment verification concern, not a silently fixed warning.
- A dev-server-specific dist directory caused Next.js to add generated tsconfig includes.
  After stopping that server, those exact generated additions/formatting were restored
  only after verifying every other parsed setting matched the clean baseline. No custom
  TypeScript/build configuration remains. Ignored generated caches were retained.
- Web production build attempts were blocked by the existing Turbopack CSS-worker port
  binding `EPERM`, including the elevated retry. No alternate bundler or config bypass.
  A new normal-Terminal production build and real messaging-platform scrape remain needed.
- Final full root check **PASS, exit 0**: source scan, all configured typechecks, lint,
  formatting, web **887/887**, engine **395/395**, realtime **34/34**, admin **51/51**;
  **1,367 total**, none skipped. Focused 11-test results above overlap with this total.
  The unchanged allocation profiler passed this run; previous variability is not considered
  resolved by one pass. No profiler configuration or assertion was changed.

```sh
env -u REALTIME_TICKET_SECRET -u TEST_REDIS \
  MONGOMS_VERSION=8.2.6 \
  MONGOMS_SYSTEM_BINARY=/Users/brian/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6 \
  MONGOMS_RUNTIME_DOWNLOAD=false \
  REDIS_SERVER_BIN=/opt/homebrew/bin/redis-server npm run check
```

Final full-check log: `/tmp/canvastogether-invite-validation.log`. Existing test helpers
used fresh throwaway local MongoDB/Redis, never the application database. The early
`check` attempts stopped at the lint/format findings described below; only the final
run is reported as passing. No service started for diagnostics remains running.

Raw build logs: `/tmp/canvastogether-invite-build.log` and
`/tmp/canvastogether-invite-build-retry.log`. Earlier validation caught two JSX apostrophe
lint errors and an edited E2E test's formatting; those were corrected without weakening
assertions. Standard production browser E2E tests were updated but have not been run for
this revision; isolated development checks do not substitute for them.

## Changed files

- `apps/web/app/(app)/room/[code]/page.tsx`
- `apps/web/app/login/page.tsx`
- `apps/web/app/og/invite/route.tsx`
- `apps/web/app/page.tsx`
- `apps/web/app/sitemap.ts`
- `apps/web/app/draw-together/page.tsx` (new)
- `apps/web/components/rooms/invite-sign-in.tsx`
- `apps/web/e2e/site.spec.ts`
- `apps/web/lib/og/share-card.tsx`
- `apps/web/lib/site/invite.ts` (new)
- `apps/web/test/invite-preview.test.ts` (new)
- `apps/web/test/share-card.test.ts` (new)
- `docs/INVITATION_PREVIEWS.md` (new)

After deployment, resubmit the same `/sitemap.xml` URL in Search Console and inspect the
new public `/draw-together` URL. Do not submit private room invitations. Previously cached
chat previews may require a platform recrawl; local/browser proof is not deployed-cache proof.
