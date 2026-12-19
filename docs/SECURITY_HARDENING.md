# GitHub, admin болон payment хамгаалалтын тайлан

## Хамрах хүрээ

Энэ нь defensive source review, local засвар болон тусгаарласан тестийн ажил.
GitHub дээр source харагддаг нь дангаараа account эсвэл төлбөрийг эвдэх эрх өгдөггүй.
Frontend, browser storage, browser role flag, checkout success UI-г backend-ийн эрхийн
шийдвэр гэж итгэж болохгүй. Private repository дангаараа deployed API-г хамгаалахгүй.

Baseline: `main`, `0ace663`; өмнөх admin ажлын 4 modified tracked болон 36 untracked
файлыг хадгалсан. Анхны fingerprint жагсаалт repository-ийн гаднах
`/tmp/canvastogether-security-wewzQc/baseline.json` дотор байна. Commit/push/deploy,
production DB, бодит Paddle төлбөр болон GitHub settings өөрчлөөгүй.

## Гол эрсдэл ба хамгаалалт

| Эрсдэл | Хамгаалалт / одоогийн төлөв |
| --- | --- |
| GitHub token, API key алдагдах | Current source дээр redacted credential-pattern checker нэмсэн. GitHub secret scanning + push protection + account MFA-г owner dashboard дээр идэвхжүүлж баталгаажуулна. Git history-г энэ checker шалгахгүй. |
| Хортой dependency, PR эсвэл install script | Lockfile, `npm ci --ignore-scripts`, read-only CI token, `persist-credentials: false`, immutable SHA Actions, Dependabot, CODEOWNERS. Untrusted PR-д production secrets өгөхгүй. |
| Account/session takeover | Admin-issued token namespace, DB lookup, current ID allowlist, `__Host-` HttpOnly/Secure cookies, absolute 8-hour server lifetime. Provider MFA/access gateway нь тусдаа production gate хэвээр. |
| Broken access control / IDOR | Admin data service request бүрт server-side session + ID allowlist шалгана. Frontend grant, email/domain grant, impersonation, mutation endpoint байхгүй. Payment portal нь signed-in хүний өөрийн subscription-оос үүснэ. |
| CSRF | Billing mutations-ийн existing same-origin check, Auth.js-ийн session/handshake хамгаалалт хэвээр. Admin business data API нь GET-only. Proxy/host trust тохиргоог staging дээр батална. |
| XSS | Record names React-escaped, explicit DTO, no raw HTML rendering. Existing CSP/security headers reuse хийсэн. CSP-д Next.js streaming-тэй холбоотой `unsafe-inline` үлдсэн; strict nonce CSP хэрэгжсэн гэж үзэхгүй. |
| Payment state эсвэл catalog өөрчлөгдөх | Price/catalog серверээс; шинэ subscription зөв server checkout reservation, environment, interval, price, product, quantity-тай таарсан үед л бүртгэнэ. |
| Webhook duplicate / ordering | Existing raw-body signature verification өөрчлөөгүй. Immutable provider owner, existing idempotency/order guards хадгалсан. Шинэ admission + entitlement update + reservation consumption нэг MongoDB transaction дотор. |
| API resource abuse | Admin keyset pagination, exact-ID lookup, explicit projections, query deadlines хэвээр. Authorized read loop-д per-instance 60/min guard нэмсэн. Distributed WAF/rate limit гэж үзэхгүй. |
| Data / secret exposure | Artwork, blobs, room passcodes, session tokens, checkout tokens, raw provider/job errors admin DTO-д орохгүй. API errors generic; credentials checker зөвхөн path/line/kind харуулна. |

## Батлагдсан source асуудлууд ба засвар

### Admin session issuance boundary — High

Cookie-ийн нэр тусдаа байсан боловч shared session collection дахь session-ийг admin
login-оос үүссэн эсэхээр backend ялгадаггүй байсан. `session-policy.ts`,
`session-adapter.ts` болон `auth.ts`-д тусдаа issuance namespace, allowlist recheck,
absolute lifetime нэмсэн. Namespace дангаараа эрх өгөхгүй: database session ба зөв owner
заавал таарна. Public session-ийг унших/сунгах/устгахаас өмнө няцаана. Old admin token-ууд
шинэ login шаардана; public хэрэглэгчдийн session-ийг өөрчлөхгүй. Schema/index/migration
нэмээгүй. Auth-only session lifecycle writes нь read-only dashboard-оос тусдаа хэвээр.

### New payment grant binding — High

Signature шалгалт нь provider event-ийн authenticity-г тогтооно; тухайн account-д шинэ
grant өгөх server purchase approval-ийг дангаараа тогтоохгүй. Шинэ subscription-д
`admission.ts` reservation болон approved catalog-ийг шалгана. Webhook дотор callback
retry бүрт latest transactional snapshot-оос binding/reservation дахин уншина.
`recordSubscription(input, session)` нь одоогийн owner entitlement gate-г ашиглана.
Reservation-ийг зөвхөн шинэ, амжилттай admission-д transaction дотор хэрэглэнэ.
Хуучин subscription event шинэ checkout reservation-ийг арилгахгүй.

Existing provider rows нь өөр account руу шилжихгүй. Өмнө бүртгэгдсэн legitimate
subscription-ийн legacy price, renewal, cancel, refund, chargeback behavior хэвээр.
Account deletion явж байхад шинэ Pro өгөхгүй: existing revoked/cancellation-outbox path
хадгалагдана. Account байхгүй болсон үеийн provider cancellation path хадгалагдсан.

**Rollout анхаарах зүйл:** бүртгэгдээгүй legacy/imported paid subscription-д reservation
байхгүй бол шинэ grant автоматаар өгөхгүй; 503/retry + operator reconciliation шаардлагатай.
Ийм event-ийг 200 success гэж чимээгүй орхихгүй. Үл таних subscription-ийг автоматаар
цуцлахгүй. Provider дээр мөнгө төлөгдсөн мөртлөө grant pending болсон тохиолдлыг owner
шалгаж, approved support/refund/cancellation процессоор шийдвэрлэнэ. Retroactive backfill
болон production repair энэ ажлаар хийгдээгүй. Release хийхээс өмнө эдгээр event-ийн alert,
reconciliation болон Paddle sandbox E2E-г батлах ёстой.

### Provider redirects — defense in depth

Server Paddle fetch нь redirect дагахгүй. Browser portal link нь standard HTTPS Paddle
destination байх ёстой; custom port хүлээж авахгүй. Server API key нь frontend/admin-д
гарахгүй. Card data хадгалах шинэ код байхгүй; PCI compliance claim хийхгүй.

## GitHub дээр owner өөрөө хийх checklist

Эдгээр remote settings-ийг эндээс шалгаагүй/өөрчлөөгүй. GitHub CLI болон authenticated
repository connector байхгүй; official GitHub/Paddle/OWASP баримт бичгийг судалсан.

1. GitHub account-д passkey/security-key MFA, recovery хамгаалалт; collaborators болон
   installed GitHub Apps/PAT/SSH keys-ийг review хийх. Shared account ашиглахгүй.
2. Repository Settings → Code security / Secret protection: Dependabot alerts/security
   updates, secret scanning, push protection болон private vulnerability reporting.
   Feature availability нь plan/visibility-аас хамаарна; UI дээр батална.
3. Main branch ruleset: direct/force pushes ба deletion-ийг хязгаарлах; required checks-д
   `Security and admin checks / service-free-security`-ийн бодит GitHub check нэрийг сонгох;
   stale approvals dismiss хийх, sensitive changes-д review шаардах. Solo maintainer бол
   өөрийн PR-ийг өөрөө approve хийж чаддаггүйг тооцож trusted reviewer/bypass policy-г
   ил тод шийдэх. CODEOWNERS дангаараа branch protection идэвхжүүлэхгүй.
4. Actions default permissions read-only; only approved actions; workflow approval-г
   external contributor-д шаардах. Untrusted PR-г secrets/production environment,
   privileged runner эсвэл `pull_request_target`-тай холбож ажиллуулахгүй.
5. `.github/workflows/security.yml` review: checkout/setup-node official release SHA-тай,
   no credential persistence, no install lifecycle scripts, no deploy/secrets/OIDC grant.
   Dependabot PR-г автоматаар merge хийхгүй; code review хийнэ.
6. Нууц түлхүүр өмнө алдагдсан бол устгасан commit хангалтгүй: revoke/rotate хийж, history
   болон provider access logs-ийг тусад нь шалгана. Энэ task keys rotate хийгээгүй.

## Paid release / admin production gate

- Separate admin domain/deployment, dedicated Auth secret, exact OAuth callback/host trust,
  HTTPS, provider MFA эсвэл нэмэлт access gateway-г staging дээр турших.
- Admin/public cookies болон issuance boundary, absolute expiry, logout, ID revocation-ийг
  бодит Auth.js + isolated DB + browser урсгалаар шалгах. Unit tests нь provider E2E биш.
- DB-level least privilege: metadata reads + шаардлагатай session lifecycle writes; business
  collection writes/DDL хориглох. Admin `autoCreate/autoIndex=false` хэвээр.
- Paddle sandbox monthly/yearly, concurrent checkout, refund→revoke+cancel,
  deletion→confirmed cancel, past_due grace, missing/delayed/out-of-order event, unknown
  legacy grant reconciliation-г эхнээс нь дуустал шалгах.
- Audit access logs, pending cancellation/admission alerts, incident response, backup/restore
  verification болон reconciliation ажиллагаа. Browser console эсвэл dashboard green badge
  эдгээрийн нотолгоо биш.
- Existing strict-CSP/step-up-MFA/durable-audit-trail gaps, deployment checks болон F6
  production budgets хэвээр; `100% secure` эсвэл production-ready гэж зарлахгүй.

## Validation record

- `env -u REALTIME_TICKET_SECRET npm run test:security`: credential-checker controls,
  service-free payment tests, admin tests. Бодит MongoDB rollback/concurrency-г mocks-оор
  баталсан гэж үзэхгүй.
- Focused `test/paddle-billing.test.ts`: cached mongod 8.2.6, шинэ throwaway local replica
  set ба local Redis, all Paddle calls fake; эхний **34 passed**, rollback/concurrent-intent
  хоёр нэмэлт regression-ийн дараах эцсийн run **36 passed**. Нэг intent-д хоёр зэрэг шинэ
  subscription-оос зөвхөн нэг зөвшөөрөгдсөн. Reservation consumption-ийг тасалдуулахад
  subscription ба grant MongoDB дээр хамт rollback болж, дараагийн retry амжилттай болсон.
  Production URI ашиглаагүй;
  binary download идэвхгүй. Existing test helpers зөвхөн өөрийн temp resources-ийг цэвэрлэсэн.
- Full `env -u REALTIME_TICKET_SECRET ... npm run check`: **exit 1**. Source scan,
  web/engine/realtime/admin TypeScript, ESLint, formatting PASS. Web **878 passed**,
  engine **394 passed / 1 failed**, realtime **34 passed**, admin **32 passed**.
  Failure: unchanged `packages/engine/test/predict.test.ts:92`, `allocates nothing per
  sample (P3)`, **5792 sampled bytes** versus the existing zero assertion. Gate-г өөрчлөөгүй,
  green болгох хүртэл давтаж ажиллуулаагүй. Энэ нь дангаараа memory leak-ийн нотолгоо биш.
  Бүтэн run-ийн дараа зөвхөн дээрх хоёр integration regression нэмсэн; focused suite болон
  web TypeScript-ийг дахин шалгасан. Full-run 878 болон focused 36 нь давхардсан evidence,
  хооронд нь нэмж нийт тестийн тоо гаргахгүй.
- Service-free security command: **13 payment + 32 admin + 2 checker controls passed**.
- Admin presentation: Chromium 160, Firefox 162, WebKit 27.2, desktop/mobile PASS;
  `/var/folders/__/9_w8pwyd61v9f8rp6__dcn7c0000gn/T/canvastogether-admin-xmGVpg` дотор
  screenshot/results байна. Энэ нь OAuth/session integration биш.
- `npm audit --omit=dev --json --fetch-retries=0 --fetch-timeout=15000`: normal sandbox
  DNS failure-ийн дараах зөвшөөрөгдсөн network retry **exit 0**, runtime dependency known
  advisories **0**. Dev dependencies, unknown vulnerabilities, private provider configuration
  эсвэл нийт supply chain compromise байхгүй гэсэн баталгаа биш. Raw result:
  `/tmp/canvastogether-security-wewzQc/npm-audit.json`.
- Workflow/Dependabot YAML-г existing `js-yaml`-аар parse хийж, read-only permissions,
  event сонголт, 40-character SHA pins болон credential persistence disabled эсэхийг шалгасан.
  GitHub runner дээр workflow ажиллаагүй; actual remote check/ruleset идэвхтэй гэж үзэхгүй.
- Credential checker нь зөвхөн одоогийн tracked/untracked source, өндөр магадлалтай
  credential patterns шалгана; ignored environment files, binary assets, git history,
  provider settings эсвэл бүх төрлийн secret-ийг шалгасан гэсэн үг биш.
- Remote GitHub workflow, Dependabot PR, GitHub advisory gate, actual Paddle sandbox болон
  production build/deployment-ийг local unit pass-аар баталсан гэж үзэхгүй. Өмнөх admin
  build internal-port EPERM gate шийдэгдээгүй; bundler bypass хийгээгүй.

## Энэ task-ийн file inventory

Өмнөх admin ажлаас 29 файл byte-for-byte өөрчлөгдөөгүй; өмнө байсан файл алга болоогүй.
Доорх нь **энэ security task-ийн** өөрчлөлт, өмнөх admin implementation-ийн бүх файлын
жагсаалт биш. Baseline comparison:
`/tmp/canvastogether-security-wewzQc/change-inventory.json`.

- Existing task baseline-д нэмэлт өөрчлөлт: `README.md`, `package.json`,
  `apps/admin/README.md`, `apps/admin/auth.ts`, `apps/admin/app/api/admin/route.ts`,
  `apps/admin/lib/admin/service.ts`, `apps/admin/lib/auth/options.ts`,
  `apps/admin/test/auth.test.ts`, `apps/admin/test/service.test.ts`,
  `apps/admin/vitest.config.mts`, `docs/ADMIN_ARCHITECTURE.md`.
- Урьд нь цэвэр tracked файлуудын өөрчлөлт: `apps/web/package.json`,
  `apps/web/lib/billing/paddle/api.ts`, `apps/web/lib/billing/paddle/webhook.ts`,
  `apps/web/test/paddle-billing.test.ts`.
- Шинэ: `.github/CODEOWNERS`, `.github/dependabot.yml`, `.github/workflows/security.yml`,
  `SECURITY.md`, `apps/admin/lib/admin/rate-limit.ts`,
  `apps/admin/lib/auth/session-adapter.ts`, `apps/admin/lib/auth/session-policy.ts`,
  `apps/admin/test/session-adapter.test.ts`, `apps/web/lib/billing/paddle/admission.ts`,
  `apps/web/test/payment-admission.test.ts`, `apps/web/test/payment-api-security.test.ts`,
  `apps/web/test/payment-boundary.test.ts`, `apps/web/vitest.security.config.mts`,
  `docs/SECURITY_HARDENING.md`, `scripts/security-source-check.mjs`,
  `scripts/security-source-check.test.mjs`.

Package versions, baseline lockfile, env files, schemas/indexes, billing limits, Free/Pro
room budgets, checkpoint policy, engine code болон production configuration өөрчлөгдөөгүй.

## Primary references

- [OWASP payment integration](https://cheatsheetseries.owasp.org/cheatsheets/Third_Party_Payment_Gateway_Integration_Cheat_Sheet.html)
- [OWASP authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [Paddle signature verification](https://developer.paddle.com/webhooks/signature-verification)
- [Paddle webhook delivery](https://developer.paddle.com/webhooks/respond-to-webhooks)
- [Paddle custom data](https://developer.paddle.com/build/transactions/custom-data)
- [GitHub secure use](https://docs.github.com/en/actions/reference/security/secure-use)
- [GitHub security settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-security-and-analysis-settings-for-your-repository)
