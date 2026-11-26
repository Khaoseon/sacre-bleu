# Product rules

This describes the behaviour implemented today on the `refonte` branch (phase 1 done: backend rules; phase 2 done: fluid writes; the screens are redesigned in later phases). Decisions: [refonte/DECISIONS.md](refonte/DECISIONS.md). See also [backend](BACKEND.md) and [testing](TESTING.md).

## Purpose and boundaries

Sacré bleu is a personal, mobile-first pantry PWA for two confirmed accounts sharing one reserve. The French (default) and English interface has Stock, Scanner and À acheter/Shopping views, keyboard/touch controls, themes and device-local sort preferences. Products count whole packages, not opened-package contents. Expiry dates and storage locations are out of scope.

Hosted (Cloud) mode has no public signup or reserve-creation UI: accounts are provisioned privately and the reserve already exists. Local development permits signup with Mailpit confirmation and reserve creation. There is no demo or local-only mode.

## Catalogue, stock and shopping

A product has a required name, optional barcode/brand/package size and unit, an optional category of the reserve's taxonomy, an optional alert threshold (minimum) with an optional target, and a quantity from 0 through 9999. Barcodes are strings; leading zeroes matter. A non-null barcode is unique within a reserve. Distinct brands/packages can have distinct products; no fuzzy merge by name. Zero stock preserves the product, displayed with exhausted items at the bottom. Search is accent-insensitive; alphabetical/recent sort is local.

Creating a product writes catalogue and stock together. Existing-product edits change metadata, threshold and target only; stock buttons apply deltas independently so a form cannot overwrite a newer quantity. Deletion requires confirmation and detaches linked shopping rows into free-text items transactionally.

Every product has an image: the household photo if any, else the OFF image, else the icon of its category. A household photo is resized and re-encoded on the phone (no EXIF/GPS), shared with the other member, online-only, limited to 40 per household and excluded from the JSON export, which says so. OFF images have separate provenance and licensing.

Categories form one taxonomy per reserve, used by products, free shopping items and sorting: 18 defaults (translated until renamed), ordered and adjustable. A product without category shows as « Sans catégorie », last.

The shopping list has two parts. The automatic part is computed, never written: a product is in alert while its stock is below its threshold, and its line asks for `target − stock`, or `threshold − stock` without target. Correcting that quantity stores an offset, so the line keeps following the stock; checking or dismissing it is stored too, and all of this is erased when the stock comes back to the threshold. Manual lines are free text (with an optional category) or product-linked. One line per product: adding by hand a product in alert corrects its automatic line; an existing manual linked line wins over the automatic one. Free-text items never merge by similar name; repeated manual additions accumulate. Checking never changes stock. Clearing removes every checked line at once. Putting groceries away applies the confirmed quantities and removes the listed cart lines in one transaction.

## Scanner

The app opens on the scanner. The camera starts by itself when this device already opened it (or the Permissions API says granted); otherwise one button asks for it. It stops in the background and when leaving the screen, and restarts by itself on return. EAN-13, EAN-8 and UPC-A are read with a checksum and a presentation latch: keeping a code visible counts once; taking it away for about a second and presenting it again counts again ([SCANNER.md](SCANNER.md)). Typing a code is a small button in the image; the keyboard only opens there.

**Session.** Each read acts at once, the camera never pauses and its frame never changes size. A **mode** Ajout / Retrait, remembered on the device, sits within thumb reach; in Retrait the whole frame is tinted and « Retrait » stays written in the image. The same product presented again in the same mode within 10 s joins the previous scan as **×N**: its first presentation sends a `scan`, the next ones send the wanted total (`adjust_scan`, an absolute correction), several presentations during a request becoming one correction. If the reserve changed meanwhile (the other phone wrote), the correction is refused and the presentations not yet counted are sent as a new scan: none is lost. Touching ×N proposes 1, 2, 3, 4, 6, 12.

**Toast.** Over the camera, one per group: « Envoi… », then « Ajouté · stock N » / « Retiré · stock N » with the stock of the **receipt**; « À vérifier · reprise automatique » when the answer was lost; « Plus de X en stock · rien n'a été retiré » when refused. Nothing says done before the receipt. « Annuler » undoes the whole group (`undo_scan`) and waits (« Envoi… ») while a request of the group is in flight. While a request is to be checked, a new presentation is not counted and says so. A discreet counter (« 7 scans ») opens the session recap; only the last group can be undone from the toast, the others are corrected from the stock.

**Feedback.** A border flash in the colour of the mode on every read (everywhere), two short sounds for Ajout and Retrait and a softer one for an unknown code (Web Audio, unlocked by the first touch, can be turned off in Settings), vibration where `navigator.vibrate` exists (Android); on iOS a system switch tick is attempted (to confirm on the phone). The sound means « read », never « saved ».

**Unknown code.** In Ajout, the product is created at once in « À compléter » (`create_incomplete`), named and categorised from Open Food Facts when it answers (waiting for the shared 6 s slot when needed), with a stock of 1 recorded as a scan, so ×N and Annuler work as for any product; undoing it removes the product. In Retrait, nothing is written: the toast says the code is unknown and offers to put it in « À compléter » with a stock of 0. A product to complete has no name until OFF or the household gives one.

**À compléter.** A card at the top of the stock and a badge on the Stock tab list the products created by a scan, newest first. Their sheet takes no focus: a grid of category icons, a threshold stepper (« Ne pas surveiller » by default), the name (proposed again from OFF when missing), a light photo (`capture="environment"`), and « C'est un produit que j'ai déjà », which moves the new code and the stock to an existing product (its old code is replaced) and removes the incomplete one. « C'est bon » (`complete_product`) needs a name.

Adjustments and undo keep their server checks: the scan author, scan version, stock version and reserve revision must match; any later reserve write refuses them explicitly. Scans and stock buttons never change manual shopping lines.

## Shared state and privacy

PostgreSQL is authoritative. All shared mutations use authorized RPCs and idempotent intention UUIDs. The client shows two things apart: the **confirmed** state (a snapshot read, or a receipt of revision N+1 applied to snapshot N; otherwise the snapshot is read again) and what is **pending**. Nothing is shown as done before its receipt. There is no global lock: intentions are sent one at a time while the app stays usable, and only the row concerned waits.

Taps on ± are grouped per product into one `stock_batch`, sent 400 ms after the last tap and at most 1.2 s after the first; taps made while a batch is on the network form the next one. The row shows the confirmed quantity with the pending delta beside it (« +3 en attente », « +3 à vérifier »), never their sum. A refusal is final: the row shows « Refusé », the confirmed quantity is read again, and a refused batch of several products is retried product by product to isolate the refusal.

Every intention is journaled in `localStorage` before it is sent, one key per intention scoped by account and reserve, dated, cleared at sign-out and given up after 7 days. Once sent, an intention is never changed: without an answer it stays « à vérifier » and is replayed automatically with the same key (polling, reconnection, « Reprendre la demande »), also after a reload; a replay returns the original receipt. While an intention is to be checked, stock taps are still accepted behind it, other actions are refused. `request_expired` and `idempotency_key_reused` abandon it with a message. Polling reads the revision alone every 4 s while visible and the snapshot only when it moved; foreground and reconnection poll at once.

A reserve has at most two members. The second member is added by the project owner in SQL ([BACKEND.md](BACKEND.md)); there is no invitation link any more, and an old link is reported as invalid.

The last confirmed private snapshot is cached separately by backend project/account for read-only offline use. Signout removes private views, pending intentions and cache; late responses cannot restore them. Offline access cannot discover remote revocation and is not encrypted. No offline write queue. See [OFFLINE.md](OFFLINE.md) for expiry, cache failures and the JSON export.

## PWA and navigation

App-shell resources are cached by the service worker; private API responses are not. Camera decoding is a separate lazy-loaded same-origin chunk. Updates offer Actualiser/Plus tard and activate/reload only after the user's action and checks for forms, pending/uncertain work, scanner activity and other windows. No automatic clearing of Auth or private storage to force an update.

A bottom bar holds Stock, Scanner (centre, larger, the opening screen) and Courses, with badges for the products to complete and the lines to buy; there is no page swipe. Settings are a full screen reached from the Stock header, with Diagnostic for phone testing. Sync is shown by a single pill that only appears when something needs attention (offline, copy to refresh, a request to check, writes waiting more than 2 s); tapping it explains and offers the action. Android long press on the icon offers « Liste de courses » and « Scanner en retrait » (`?page=` and `?mode=`, removed from the address at once). The palette (Terracotta or Bleu) is a device setting; light or dark follows the phone. Android requests fullscreen; actual behavior and icon refresh depend on the browser/OS. Installed-device acceptance is separate from responsive/browser testing.

## Interface language

The existing settings include Français/English before sign-in and in the shared pantry. Switching is immediate and preserves forms, Auth and confirmed/pending operations. Only a separate device-local display preference is written; signout retains it. Missing, invalid or inaccessible storage defaults to French on startup. Storage-write failure keeps the selection in memory and announces the failure. Categories/units are translated only for display; user/provider text, backups and RPC contracts stay unchanged. See [I18N.md](I18N.md).
