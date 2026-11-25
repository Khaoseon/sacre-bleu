# Repository conventions

Sacré bleu is a private pantry PWA shared by two people. The refonte (redesign) is under way: read `docs/refonte/DECISIONS.md` first, then `docs/refonte/AUDIT.md`. Behaviour: `docs/SPEC.md`; backend: `docs/BACKEND.md`.

## Data invariants

- Never show a mutation as successful before the write is confirmed. A pending or uncertain write is shown as such.
- Quantities are integers, never negative. A product at zero stock is kept.
- Pure business rules live in `src/model.ts`; test every rule you change.

## Backend

- Every shared write goes through an authorized RPC. Keep reads behind RLS, explicit grants, and an empty `search_path` on privileged functions.
- After a migration: `npm run db:reset`, then pgTAP, concurrency and Auth/API tests, then `npm run db:types`. Never edit `src/backend/database.generated.ts` by hand.
- Local fixtures and test accounts run on the local stack only, never on the hosted project.

## Boundaries

- No deployment and no write to the hosted Supabase project without an explicit request from the owner in the chat.
- Never commit secrets, personal data or `.env*` files. Keep dependencies few and locked in `package-lock.json`.

## Code

- Strict TypeScript. Interface text exists in French (default) and English through `src/i18n/` (`docs/I18N.md`); stored identifiers and user or Open Food Facts content are never translated.
- Mobile first: every control works by touch and keyboard.
- Before delivery: `npm test`, `npm run typecheck`, `npm run build`, `npm run format:check`.
