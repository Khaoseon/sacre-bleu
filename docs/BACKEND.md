# Backend contracts

Current architecture and invariants after phase 1 of the redesign ([refonte/PHASE1.md](refonte/PHASE1.md)). The SQL migrations in `supabase/migrations/` are the executable schema: the eight historical ones (still applied on the hosted project) and the phase 1 ones (`20261126*`, local and staging only until the cutover described below). Generated TypeScript describes structure, not permissions.

## Data and authorization

| Schema/table                  | Responsibility                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `public.reserves`             | Owner and monotonic reserve revision                                                                                                                                     |
| `public.reserve_members`      | Owner/member roles, maximum two                                                                                                                                          |
| `public.categories`           | Per-reserve taxonomy: default `key` or household `name`, `icon`, `sort_order`                                                                                            |
| `public.products`             | Catalogue, per-reserve main barcode, package, `category_id`, photo and OFF reference; `incomplete_since` while « À compléter » (name may then be null, barcode required) |
| `public.product_barcodes`     | Extra barcodes of a product (old and new packaging); a code belongs to one product of the reserve, main or extra (triggers on both tables)                               |
| `public.product_stock`        | One row per product: quantity 0–9999, `minimum` (alert threshold), `target`                                                                                              |
| `public.shopping_items`       | Manual lines: free text (with `category_id`) or product-linked; `created_by` author (null for older lines or a deleted account)                                          |
| `public.shopping_marks`       | State of automatic lines only: checked, dismissed, `quantity_offset`                                                                                                     |
| `private.requests`            | Per-user/request UUID parameters and receipt (purged after 30 days)                                                                                                      |
| `private.scan_operations`     | Scan totals and versions needed for correction and undo (purged after 30 days)                                                                                           |
| `private.product_photos`      | Household JPEG bytes (≤ 500 kB, 40 per reserve)                                                                                                                          |
| `private.product_lookup_gate` | Project-wide OFF slot and cooldown reason                                                                                                                                |

Composite foreign keys prevent cross-reserve links (products, stock, categories, marks, shopping). RLS is enabled on every application table; authenticated members get SELECT through membership policies; no client has INSERT/UPDATE/DELETE. `private` is not an API schema. Privileged functions are `security definer` with an empty `search_path`, qualified names and explicit grants; default public execution is revoked. Anonymous clients cannot read pantry data or execute application RPCs.

A member account can be deleted from the Supabase dashboard: membership, receipts and scan records cascade. The owner account is protected (`restrict`) while it owns a reserve, so the other member's reserve is never deleted as a side effect.

Members are added by the project owner in the SQL editor, never by a client RPC:

```sql
select private.add_member('<reserve id>', '<confirmed email>');
```

## Public functions

| Function                                                          | Contract                                                                                                                               |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `create_reserve(p_request_id, p_name)`                            | Empty reserve, owner membership and the 18 default categories                                                                          |
| `get_reserve_snapshot(p_reserve_id)`                              | One consistent read under RLS: reserve, members, categories, products (with stock, minimum, target, extra `barcodes`), marks, shopping |
| `get_reserve_revision(p_reserve_id)`                              | The revision alone, for light polling; null for an outsider                                                                            |
| `mutate_reserve(p_request_id, p_reserve_id, p_action, p_payload)` | Every reserve write (actions below)                                                                                                    |
| `read_product_photo(p_reserve_id, p_product_id, p_path)`          | Base64 photo bytes for a member, `Cache-Control: no-store`                                                                             |
| `claim_product_lookup_slot(p_cooldown_seconds)`                   | Authorized project-wide OFF budget with reason/delay, a requested delay capped at 600 s (`claim_product_lookup` is its boolean form)   |

`mutate_reserve` is a thin dispatcher: it checks the idempotency key, locks the reserve row, calls `private.act_<action>(reserve, request, payload)`, increments the revision once and stores the receipt. Adding an action means adding one such function; the dispatcher is never copied. Every stock change goes through `private.apply_stock_delta`.

| Action                                                                        | Effect                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_product`, `update_product`, `delete_product`                          | Catalogue and stock row together; metadata edits never overwrite stock; deletion detaches manual lines                                                                                                                                                                |
| `stock`, `scan`, `adjust_scan`, `undo_scan`                                   | Integer deltas; scans record their total for the author's absolute correction or undo; no shopping side effect                                                                                                                                                        |
| `create_incomplete`                                                           | Unknown scanned code: product created incomplete (name from OFF or null); `quantity` > 0 is recorded as a scan of the caller, so `adjust_scan` (×N) and `undo_scan` apply; undoing that scan removes the product                                                      |
| `complete_product`, `merge_product`                                           | Leave « À compléter » (name required, category, threshold, target); merge an incomplete product into an existing one (its codes are added to the existing product, which keeps its own; the stock moves; the incomplete one is removed, its manual lines become free) |
| `add_barcode`, `remove_barcode`                                               | Another code for a product (the main one when it has none); removing the main code promotes the oldest extra code; an incomplete product keeps its last code; at most 20 codes                                                                                        |
| `stock_batch`                                                                 | Several deltas (one per product, ≤ 200), all or none, one revision                                                                                                                                                                                                    |
| `add_shopping`, `update_shopping`, `delete_shopping`                          | Manual lines; adding a product in alert without a manual line corrects its automatic line instead                                                                                                                                                                     |
| `mark_shopping`                                                               | Check, dismiss or correct an automatic line (`quantity` is the wanted total, stored as an offset)                                                                                                                                                                     |
| `clear_checked`                                                               | Removes every checked manual item and automatic mark; never touches stock                                                                                                                                                                                             |
| `put_away`                                                                    | Confirmed quantities enter stock, the listed cart lines leave the list and the lines « Pas trouvé » (`unchecked_items`, `unchecked_marks`) are unchecked, in one transaction and one revision                                                                         |
| `create_category`, `update_category`, `reorder_categories`, `delete_category` | Taxonomy edits; deletion moves products and free items to a replacement or to no category                                                                                                                                                                             |
| `photo`                                                                       | Replace or remove the household photo (digest and JPEG signature checked, bytes never kept in receipts)                                                                                                                                                               |

### Computed shopping list

A product is in alert when `minimum` is set and `quantity < minimum`; its automatic line asks for `coalesce(target, minimum) − quantity`. The line is computed by the client (`model.shoppingLines`), never written. One line per product: an existing manual linked line wins over the automatic one; a dismissed automatic line stays hidden until the stock comes back. `shopping_marks` rows exist only while their product is in alert: the stock movement or threshold change that ends the alert erases them in the same transaction.

### Receipts and refusals

A receipt carries `revision` and `changes`: changed `products` (snapshot shape), their `marks` (exactly the current mark of each listed product, none when absent), changed `shopping` and `categories`, and removed ids. A client that knows revision N applies the receipt of revision N+1 directly; a known revision at or after the receipt already contains it; otherwise it reads the snapshot. A replay returns the historical receipt. The client polls `get_reserve_revision` and reads the snapshot only when it moved ([SPEC.md](SPEC.md)).

Refusals keep their SQLSTATE class and carry a stable code as message (`product_not_found`, `stock_insufficient`, `barcode_taken`, `invalid_payload`, `category_not_found`…). Conflicts (`scan_stale`, `photo_stale`, `not_in_alert`, `manual_line`) travel as SQLSTATE `PGRST` so PostgREST answers HTTP 409 with JSON code `40001` without retrying. The client maps codes to texts in [errors.ts](../src/backend/errors.ts).

## Locking, idempotency and retention

Each intention has one UUID. A transaction-level lock per user and request serializes retries; a reused UUID with different parameters is refused (`idempotency_key_reused`). Business effects and the receipt commit together. All reserve writers lock the reserve row first: coarse, simple serialization for two people. Scan correction belongs to its author and requires the same scan version, stock version and reserve revision; any later reserve write refuses it explicitly.

Receipts and scan records older than 30 days are purged as writes happen: the idempotency promise lasts 30 days, so the client gives up uncertain intentions well before.

## Tests

- `supabase/tests/database/`: pgTAP (authorization, grants, constraints, every refusal code, receipts, categories, computed list, put-away, retention).
- `scripts/backend/concurrency.integration.mjs`: overlapping real connections (concurrent deltas, withdrawals, idempotency races, stale corrections, put-away against a scan, member limit).
- `scripts/backend/contract.scenarios.ts`: one list of business scenarios run against the in-memory backend of the browser fixtures (`npm test`) and against the local SQL (`npm run test:db:api`), including that every receipt applied to snapshot N gives snapshot N+1 (`src/backend/receipts.ts`), `get_reserve_revision`, and `request_expired` after the 30-day purge.
- Auth/API and shared SDK tests cover sessions, outsiders, mail confirmation and the HTTP shape of refusals.

After a migration: `npm run db:reset`, then `npm run test:db`, `npm run test:db:concurrency`, `npm run test:db:api`, then `npm run db:types`. Never edit generated types by hand or run fixtures against a hosted project.

## Production rollout procedure

Reusable for the cutover (after phase 4, checklist in [refonte/JOUR-J.md](refonte/JOUR-J.md)) and for phase 5. Every step that touches a hosted project needs the owner's explicit request in the chat, in a chat dedicated to the rollout. Nothing here is run by the tests or the CI.

1. **Freeze**: both phones stop using the app (close it, no scan, no list change); note the time. Any intention still « à vérifier » on a phone is settled first (pill empty), otherwise it would be replayed against the new schema after the update.
2. **Backup**: `npm run backup:cloud -- --project-ref <ref> --destination <folder outside Git> --before-refonte` in an interactive terminal (cutover day: the eight historical migrations applied, only the refonte ones pending; without the flag the tool refuses), then `npm run backup:verify` and `npm run backup:extract` ([BACKUP.md](BACKUP.md)). After the cutover, extend the tool to the new schema before its next use (supported history and tables in `backup-plan.mjs`, `restore-import.mjs`, `cloud-audit.sql`).
3. **Rehearsal on a fresh copy**: `node scripts/backend/rehearse.mjs <extraction> [--patch <untracked data patch>]` on the local stack. Before and after totals must match, or every difference must be explained (see [refonte/PHASE1.md](refonte/PHASE1.md) for the expected kinds). Run the backend and browser suites on the migrated copy's schema.
4. **Push**: review `npx supabase migration list --linked` (only the expected migrations pending), then `npx supabase db push --linked`; redeploy the Edge function when its shared code changed (`npx supabase functions deploy product-lookup`; it did change for the cutover).
5. **Deploy** the matching front. Cloudflare Pages builds `npm run build:cloud` (output `dist-cloud`) with `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` set in its environment; the build fails without them, and the Content-Security-Policy is generated from the URL. Pushing a branch makes a preview deployment wired to the same project: push only after step 4, check the preview, then merge into `main` for production.
6. **Update the PWA on both phones**, old version erased: the old front must never talk to the new schema, and its service worker, cached snapshot and journal belong to the old version.
   - Android (Chrome or installed app): Chrome → ⋮ → Paramètres → Paramètres des sites → Toutes les sites → the app's address → **Effacer et réinitialiser**; then open the address in Chrome, sign in again, and install the app again (⋮ → Installer l'application) if its icon no longer opens it.
   - iPhone (Safari or home screen app): Réglages → Apps → Safari → Avancé → Données des sites web → the app's address → Supprimer; remove the home screen icon, open the address in Safari, sign in again, Partager → Sur l'écran d'accueil.
   - Check: Réglages → À propos shows the version of the deployed commit; Diagnostic → « Copier le rapport » shows the same build.
7. **Totals**: read the same aggregate totals on the hosted project (`scripts/backend/rehearsal-totals.sql`: aggregate counts only, through a session-temporary function) and compare them with the rehearsal.
8. **Clean up**: delete the plaintext extraction; keep the encrypted archive and its passphrase separately.

Rollback after a push is a restore from the archive into a new project ([BACKUP.md](BACKUP.md)); this is why step 3 must be green before step 4. Before step 4, stopping costs nothing: the hosted project and the old front are untouched.
