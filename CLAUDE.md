@AGENTS.md

## Garde-fous (valables quoi que l'on restructure)

- **Données** : jamais de succès affiché avant l'écriture confirmée par le serveur (une écriture en attente ou incertaine se montre comme telle) ; quantités entières, jamais négatives ; RLS et RPC autorisées comme seul chemin d'écriture partagé ; `src/backend/database.generated.ts` ne se modifie jamais à la main (`npm run db:types`).
- **Hébergé** : aucun push, aucun déploiement, aucune commande contre le projet Supabase hébergé sans demande explicite du propriétaire dans le chat.
- **Dépôt public** : aucun secret ni aucune donnée réelle (produits, comptes, sauvegardes, captures de la vraie réserve) dans Git.
- **Sauvegarde** : l'outillage de sauvegarde et de restauration (`backup:*`, `backup:restore:local`, `config/cloud*`, `scripts/backend/cloud-*.sql`) reste jusqu'à la bascule en production.
- Avant tout choix qui supprimerait des données réelles ou ne pourrait pas être défait : demander au propriétaire.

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
- The Edge suite needs the functions served in another terminal: `npx supabase functions serve --no-verify-jwt`, then `npm run test:edge` (Open Food Facts lookup only).
- `.env.cloud.local` holds the hosted project's public URL and key; only `npm run build:cloud` reads it. Do not open it otherwise.
- Do not touch the ignored `.tmp/` and `.tools/` folders.
- Phone recipe on the local stack (`docs/refonte/RECETTE.md`): `npm run phone:cert -- --host IP_PC`, `phone:build -- --host IP_PC`, `phone:accounts`, `phone:serve -- --host IP_PC --allow IP_PHONE`. The name-constrained local authority, its key and the recipe passwords live outside the repository in `~/.sacre-bleu-recette` (`scripts/phone-dir.mjs` refuses a folder inside it).
