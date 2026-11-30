# Offline access and JSON export

Current user-facing contract. Administrative backups including Auth are separate: [BACKUP.md](BACKUP.md). JSON restoration was retired in phase 1 of the redesign ([refonte/DECISIONS.md](refonte/DECISIONS.md)).

## Private read-only copy

After authentication and a successful consistent read, store the last stock/shopping snapshot in `localStorage` under `app-reserve.private.v1:<project Auth key>:<account>`. An active-account marker prevents an old instance rewriting it after signout/account change; an older revision cannot overwrite a newer tab's copy. Pending write intentions are journaled separately, one `localStorage` key per intention (`app-reserve.pending.v2:<account>:<reserve>:<intention>`), dated and given up after 7 days ([SPEC.md](SPEC.md), « Shared state »). Offline, nothing new is accepted: there is no offline write queue.

Offline reopening requires a previously loaded PWA shell and known local session/copy. An expired access token does not erase this local consultation permission, and grants no server access. No cache appears before first synchronization, after signout, or for another project/account. Display the last successful synchronization time and disable all writes until authentication and a fresh read succeed. Reconnect/focus/visibility, manual refresh and visible-page polling try to reread. SDK retry backoff after expiry can delay recovery by about a minute.

This copy is **unencrypted, evictable browser storage**, not a durable backup. A remote revocation is unknowable while offline. Membership refusal online clears the copy. Signout clears private views, pending intentions (and the phase 1 `sessionStorage` journal) and cache, propagates through the SDK to other tabs and guards against late responses restoring them. A removal failure is reported with site-storage cleanup instructions. The service worker caches public shell assets, never private API responses. Browser storage/format limits can prevent caching; failures are shown without pretending it succeeded.

## User export format

In Compte et réserve, either member can export the loaded snapshot as JSON. Offline export warns that it may be old. Download is local; there is no automatic third-party upload. The file is **confidential and unencrypted**: store it outside Git/hosting in protected personal storage. The export never refuses because of a photo: household photos are not included and the app says so.

The validator is [model.ts](../src/model.ts) (`validateBackup`), also used to check the offline copy. Format `sacre-bleu`, version 2, has exactly `format`, `version`, `exportedAt`, `products` and `shopping`. All object fields are required; optional values use null.

| Object   | Fields                                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Product  | `id`, `name`, `barcode`, `brand`, `size`, `unit`, `category`, `quantity`, `minimum`, `target`, `off_barcode`, `off_image_url`, `updatedAt` |
| Shopping | `id`, `product_id`, `name`, `quantity`, `checked`                                                                                          |

`category` is the household name of the category, or the key of a default category (`feculents`…), never a translated label. `target` is null or at least `minimum`. Shopping rows are the manual lines only: the automatic part of the list is computed from stock and thresholds. Lowercase UUIDs link rows within the file only. Limits: 2,000 products, 2,000 shopping rows, 2,000,000 bytes.

Excluded: accounts, emails, password hashes, sessions/tokens, memberships/rights, reserve name/UUID, household photos, automatic-line marks, secrets, server versions, receipts and scan history. A JSON export cannot recreate Auth and is not imported by the app; a real recovery uses the administrative archive.

## Unavailable or lost hosting

Consult your provider's current Dashboard/notifications and [pause guidance](https://supabase.com/docs/guides/platform/free-project-pausing); historical free-tier deadlines are not guarantees. Keep exports outside Supabase. There is no keepalive automation.

During an outage, consult/export the dated copy if needed. If the provider offers Resume, reactivate, wait for Auth/API, sign in and refresh. Do not overwrite an intact resumed project with an older file. If the project is lost, restore the administrative archive into a new project ([BACKUP.md](BACKUP.md)). Do not reuse old browser sessions blindly.

Local automated tests do not validate a real hosted disaster recovery or complete physical-device acceptance.
