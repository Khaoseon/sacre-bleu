# Tests

A script's existence is not proof that it ran on the current commit; CI and local runs are the evidence.

## Application checks (no Docker)

```sh
npm test            # Vitest unit tests in src/ + the phone-serve helper tests
npm run typecheck
npm run build
npm run format:check
```

`npm test` covers pure business and backup validation, scanner recognition and lifecycle, the shared store (confirmation, uncertain writes, privacy), configuration and rendering. One file: `npx vitest run src/scan.test.ts`; one test: add `-t "name"`. A Stop hook in `.claude/settings.json` runs typecheck and unit tests at the end of each agent turn.

## Local backend (Docker)

Ports on loopback: API 55321, PostgreSQL 55322, Mailpit 55324. Use disposable fictitious accounts; fixture guards reject hosted endpoints.

```sh
npm run db:start
npm run db:reset          # erases the local database
npm run test:db           # pgTAP: RLS/grants, constraints, rollback, idempotency, scan compensation, OFF budget, restore
npm run db:lint
npm run test:db:concurrency
npm run test:db:api       # Auth/RLS through the Data API, then the shared SDK suite (Mailpit, legacy client, uncertain replay)
npm run db:types          # after a migration; never edit src/backend/database.generated.ts by hand
```

The shared SDK suite needs commit `9eca5d11a42d8839d822f56dadc9fbbb7aa6c801` in local history (full clone).

Edge functions: serve them in another terminal with `npx supabase functions serve --no-verify-jwt`, then `npm run test:edge` (private photo processor and OFF lookup authorization; neither calls Open Food Facts). `npm run test:backup` checks archive and restore planning (GnuPG needed for the encryption round trip).

## Browser suites

`npm run test:e2e` runs every kept suite through [`scripts/browser/run-e2e.mjs`](../scripts/browser/run-e2e.mjs) and fails if any suite fails.

| Option               | Effect                                                            |
| -------------------- | ----------------------------------------------------------------- |
| `-- --harness`       | Only suites on the in-memory reserve; no Docker needed            |
| `-- --stack`         | Only suites on the local stack (`db:start` and `env:local` first) |
| `-- --engine=webkit` | Only one engine (`chromium` or `webkit`)                          |

Chrome (system `channel: 'chrome'`) runs every suite. Playwright WebKit (`npx playwright install webkit`) also runs `foundations`, `finishing`, `i18n`, `off`, `photos`, `updates` and `release`. The other suites need Chrome-only CDP touch input or Chrome's fake camera. `phase5` stays on Chrome: Playwright WebKit does not intercept the restore request the suite drops. WebKit here is the desktop engine, not iOS Safari, and never a real camera.

Harness suites mount the real `App` on [`scripts/browser/memory-backend.ts`](../scripts/browser/memory-backend.ts), an in-memory `ReserveBackend` that mirrors `mutate_reserve`. Tests read the server state with `window.fixture.state()` and inject failures with `window.fixture.fail('rejected' | 'uncertain')`, `hold()` and `finish()`. Stack suites (`phase5`, `two-scanners`, `release`) use disposable confirmed accounts and real RPCs; the runner starts the local `product-photo` function when it is not already served.

Run one suite directly: `node scripts/browser/motion.integration.mjs`, or `E2E_BROWSER=webkit node scripts/browser/off.integration.mjs`. Captures and traces go to the ignored `test-results/`.

The unit tests `src/scan.test.ts` and `src/shoppingRestore.test.ts` and the `shop-scanner`, `two-scanners`, `polish` and `motion` suites lock today's scanner and shopping behaviour (pause after a read, "Continuer à scanner", native sheets). They will be rewritten with phases 3 and 4.

Known gap: the PWA update suite now checks blockers on the sign-in screen only. The signed-in blockers (open editor, shopping draft, scanner page) ran on the removed demo and need a reachable backend in a production build.

## CI

[verify.yml](../.github/workflows/verify.yml) runs on pull requests to `main`. The application job runs unit tests, types, format, a Cloud build with placeholder public values, and `test:e2e -- --harness` on Chrome and WebKit. The backend job resets a local stack and runs pgTAP, lint, type regeneration, concurrency, Auth/API, Edge, backup planning and `test:e2e -- --stack`. CI never deploys or touches hosted data.

## Not covered by automation

Real phone cameras (focus, torch, EAN-8/UPC-A optics), iOS Safari and the installed PWA on iPhone, haptics and sound, OS-killed background PWAs, and a fresh hosted installation. See the device strategy in [refonte/AUDIT.md](refonte/AUDIT.md).
