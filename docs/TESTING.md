# Tests

A script's existence is not proof that it ran on the current commit; CI and local runs are the evidence.

## Application checks (no Docker)

```sh
npm test            # Vitest unit tests in src/ + the phone-serve helper tests
npm run typecheck
npm run build
npm run format:check
```

`npm test` covers pure business and backup validation, scanner recognition and lifecycle, the shared store (confirmation, grouped taps, receipts applied or reread, journal reload and expiry, refusals, revision polling, privacy), receipt application, the session guard of the client's fetch, configuration and rendering. One file: `npx vitest run src/scan.test.ts`; one test: add `-t "name"`. A Stop hook in `.claude/settings.json` runs typecheck and unit tests at the end of each agent turn.

## Local backend (Docker)

Ports on loopback: API 55321, PostgreSQL 55322, Mailpit 55324. Use disposable fictitious accounts; fixture guards reject hosted endpoints.

```sh
npm run db:start
npm run db:reset          # erases the local database
npm run test:db           # pgTAP: RLS/grants, refusal codes, receipts, categories, computed list, put-away, retention
npm run db:lint
npm run test:db:concurrency
npm run test:db:api       # Auth/RLS through the Data API, the shared SDK suite (Mailpit, uncertain replay) and the contract scenarios on SQL
npm run db:types          # after a migration; never edit src/backend/database.generated.ts by hand
```

Contract scenarios ([`scripts/backend/contract.scenarios.ts`](../scripts/backend/contract.scenarios.ts)) are one list of business rules run twice: on the in-memory backend of the browser fixtures (`npm test`) and on the local SQL (`npm run test:db:api`). A rule changed on one side only fails one of the two runs.

Migration rehearsal on a real copy (local stack only): `node scripts/backend/rehearse.mjs <extraction folder> [--patch <untracked SQL>]` compares aggregate totals before and after the pending migrations ([BACKEND.md](BACKEND.md)).

Edge function: serve it in another terminal with `npx supabase functions serve --no-verify-jwt`, then `npm run test:edge` (OFF lookup authorization; it never calls Open Food Facts). `npm run test:backup` checks archive and restore planning (GnuPG needed for the encryption round trip).

## Browser suites

`npm run test:e2e` runs every kept suite through [`scripts/browser/run-e2e.mjs`](../scripts/browser/run-e2e.mjs) and fails if any suite fails.

| Option               | Effect                                                            |
| -------------------- | ----------------------------------------------------------------- |
| `-- --harness`       | Only suites on the in-memory reserve; no Docker needed            |
| `-- --stack`         | Only suites on the local stack (`db:start` and `env:local` first) |
| `-- --engine=webkit` | Only one engine (`chromium` or `webkit`)                          |

Chrome (system `channel: 'chrome'`) runs every suite. Playwright WebKit (`npx playwright install webkit`) also runs `courses`, `scanner`, `visual`, `foundations`, `finishing`, `i18n`, `off`, `photos` and `updates`. Playwright's Windows WebKit has no `MediaStream`: its camera is a stub track (`scripts/browser/camera-fixture.mjs`), so the camera session, the presentation latch, the scanning session and the layout run in WebKit while the decoder is synthetic in both engines. `polish` needs Chrome's CDP touch input; the stack suites stay on Chrome. WebKit here is the desktop engine, not iOS Safari, and never a real camera.

Harness suites mount the real `App` on [`scripts/browser/memory-backend.ts`](../scripts/browser/memory-backend.ts), an in-memory `ReserveBackend` that implements the same actions, refusal codes, receipts, revision and expired-request tombstones as the SQL (kept honest by the contract scenarios). Tests read the server state with `window.fixture.state()`, inject failures with `window.fixture.fail('rejected' | 'uncertain')`, `hold()` and `finish()`, add latency with `latency(ms)`, act as the other member with `remote(command)` and list received writes in `requests`. Each harness page starts with an empty write journal (`clearFixtureJournal()`). Stack suites (`phase5`, `two-scanners`, `writes`, `release`) use disposable confirmed accounts and real RPCs; the second member is added with `private.add_member`.

`writes` is the phase 2 acceptance suite: through Playwright routes it adds 250 ms to every RPC, holds a request or its reply, drops a reply after the commit and counts RPC body bytes. It checks 6 taps in one second (+6 in the database), that nothing is shown as done while a committed reply is held, a refused batch (« Refusé », confirmed value reread), a lost reply across a reload (same key, applied once), the idle polling cost (bodies under 1 kB per 30 s; local HTTP/1.1 headers reported apart) and propagation between two phones under 6 s.

`courses` is the phase 4 acceptance suite (Chromium and WebKit, `phase4-harness`: two members with first names): Courses grouped in the order of the reserve with reasons and author initials; checking waits for its receipt (pending box) and never moves stock; line editor (quantity, category, deletion with Undo); store mode requests the Wake Lock on Courses and releases it elsewhere (recording stub); « Ranger les courses » shows « Rangement… » and no success before the receipt, enters the stock once in one `put_away`, keeps « Pas trouvé » lines unchecked, replays a lost answer with the same key and keeps the quantities after a refusal; Stock chips jump to their group and « Sous le seuil » filters; « Fixer à 7 » is one delta, pending beside the confirmed value; threshold from the sheet « Envoi… » then confirmed, the list follows; codes added and removed; the search creates a product or a free line; without a camera (refused or absent) manual entry, Courses and Stock work. Every success on screen is checked in the fixture's server state.

`scanner` is the phase 3b acceptance suite (synthetic decoder, real camera pipeline): five different codes without a tap give five movements; a code held 3 s gives one, taken away 1.2 s then shown again gives two grouped as ×2; the camera box keeps its size and no text field ever has the focus; an unknown code enters « À compléter » and the session goes on; « Envoi… » until the receipt, then « Annuler » restores the stock in the database; Retrait → Stock → Scanner keeps the mode and restarts the camera alone; completion sheet and merge (phase 4: the chosen product keeps its code and gains the new one; both codes then count on it as ×2). `visual` audits both palettes in light and dark at 320 px (phase 4 adds a checked Courses list with its line editor, store mode, « Ranger les courses » with « Pas trouvé », the product sheet, the « Fixer à N » keypad, « Sous le seuil » and the search that creates): AA contrast of every visible text against its effective background, 44 px targets, no page or sheet overflow, no console error, with captures in `test-results/phase3b/`.

Run one suite directly: `node scripts/browser/scanner.integration.mjs`, or `E2E_BROWSER=webkit node scripts/browser/off.integration.mjs`. Captures and traces go to the ignored `test-results/`.

Phase 3b rewrote the suites that locked the old scanner (`shop-scanner` keeps the shopping list and the camera refusal, `two-scanners` runs the continuous session on two real accounts, `off` the « À compléter » naming) and removed `navigation` (page swipe, removed), `maison` (three named themes, replaced by `visual`) and `motion` (swipe and themes; its sheet, undo, refusal and uncertainty checks live in `polish`, `finishing` and `scanner`). Phase 4 rewrote `polish` (swipe arbitration on the new lines, keyboard editor with focus on Undo, confirmed writes, offline and uncertain recovery, camera window sizes), `shop-scanner` (one add field, accumulation, free items, ignore and re-add, menu clear, refusals, camera refusal) and the creation step of `i18n` (creation sheet kept across a language switch).

Known gap: the PWA update suite now checks blockers on the sign-in screen only. The signed-in blockers (open editor, shopping draft, scanner page) ran on the removed demo and need a reachable backend in a production build.

## CI

[verify.yml](../.github/workflows/verify.yml) runs on pull requests to `main`. The application job runs unit tests, types, format, a Cloud build with placeholder public values, and `test:e2e -- --harness` on Chrome and WebKit. The backend job resets a local stack and runs pgTAP, lint, type regeneration, concurrency, Auth/API, Edge, backup planning and `test:e2e -- --stack`. CI never deploys or touches hosted data.

## Not covered by automation

Real phone cameras (focus, torch, EAN-8/UPC-A optics), iOS Safari and the installed PWA on iPhone, haptics and sound, OS-killed background PWAs, and a fresh hosted installation: that is the scripted phone recipe, [refonte/RECETTE.md](refonte/RECETTE.md) (`phone:cert`, `phone:build`, `phone:accounts`, `phone:serve`, local stack only).
