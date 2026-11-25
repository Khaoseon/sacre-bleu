@AGENTS.md

## Verification

- A Stop hook (`.claude/settings.json`) runs `npm run typecheck` and `npm test` (about 3 s) and blocks the end of a turn while either fails.
- Full check before delivery: `npm test && npm run typecheck && npm run build && npm run format:check`.
- One unit test file: `npx vitest run src/backend/store.test.ts`; one test by name: add `-t "part of the name"`.
- Browser suites: `npm run test:e2e` (all, about 5 min), `-- --harness` (in-memory reserve, no Docker), `-- --stack` (local Supabase), `-- --engine=webkit`. One suite directly: `node scripts/browser/polish.integration.mjs`, or `E2E_BROWSER=webkit node scripts/browser/i18n.integration.mjs`. Browser outputs go to the ignored `test-results/`.
- Playwright uses the system Chrome (`channel: 'chrome'`) and Playwright WebKit (`npx playwright install webkit`).

## Local Supabase stack

- Requires Docker Desktop running. `npm run db:start` (ports 55321 API, 55322 DB, 55324 Mailpit), `npm run db:stop`.
- `npm run env:local` writes `.env.local` for `npm run dev`. Without it, the app shows an unconfigured sign-in screen.
- Backend suites: `npm run db:reset && npm run test:db && npm run test:db:concurrency && npm run test:db:api`.
- Edge suites need the functions served in another terminal: `npx supabase functions serve --no-verify-jwt`, then `npm run test:edge`. `test:e2e -- --stack` starts `product-photo` by itself when needed.
- `.env.cloud.local` holds the hosted project's public URL and key; only `npm run build:cloud` reads it. Do not open it otherwise.
- Do not touch the ignored `.tmp/` and `.tools/` folders.
