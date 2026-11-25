# Product rules

This describes the behaviour implemented today on the `refonte` branch (phase 1 done: backend rules; the screens are redesigned in later phases). Decisions: [refonte/DECISIONS.md](refonte/DECISIONS.md). See also [backend](BACKEND.md) and [testing](TESTING.md).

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

Camera activation is explicit, in a secure context, with manual entry available. EAN-13, EAN-8 and UPC-A are supported with stable/checksummed recognition and a presentation lock. Keeping a code visible is not a request to add it repeatedly; withdrawal/re-presentation or an explicit repeat can create another intention. See [SCANNER.md](SCANNER.md) for timing and UPC representation.

Ajouter is the initial mode. A recognized known product automatically applies a positive or negative movement. Scans and stock buttons never change manual shopping lines; the automatic part follows the stock by itself. Stock buttons outside the scanner do not touch the scan counter.

Adjustments send an absolute processed total, not another blind delta. Undo is a targeted compensation. The scan author, scan version, stock version and reserve revision must still match. Any later reserve mutation can invalidate correction/undo; refuse explicitly instead of overwriting newer work. Example: stock 0 → scan +1 gives 1 → total 5 gives 5 → total 3 gives 3 → undo gives 0.

For an unknown code, personal catalogue lookup precedes OFF and editable manual entry remains available. In Ajouter, create at zero then submit an identified scan for the chosen amount. Interrupted movement recovery retains its UUID; undo keeps the created product at zero. In Retirer, an unknown product is created with the entered initial quantity without an automatic removal. No automatic product creation occurs before form validation.

Pause detection during a modal or uncertain operation. Leave the stream alive during a product lookup, but release camera tracks on exit/background and require explicit resumption after interruption. Late lookups cannot replace manual input. No camera frames are uploaded by the decoder.

## Shared state and privacy

PostgreSQL is authoritative. All shared mutations use authorized RPCs and idempotent intention UUIDs. The client requires a server receipt and current snapshot before success (receipts already carry the changed rows; phase 2 uses them to skip the full read); uncertain writes block further mutations and retain their exact intention in account/reserve-scoped `sessionStorage`. A replay returns the original receipt, followed by a current read. Poll every five seconds while visible, and refresh on foreground/reconnection or explicit request.

A reserve has at most two members. The second member is added by the project owner in SQL ([BACKEND.md](BACKEND.md)); there is no invitation link any more, and an old link is reported as invalid.

The last confirmed private snapshot is cached separately by backend project/account for read-only offline use. Signout removes private views, pending intentions and cache; late responses cannot restore them. Offline access cannot discover remote revocation and is not encrypted. No offline write queue. See [OFFLINE.md](OFFLINE.md) for expiry, cache failures and the JSON export.

## PWA and navigation

App-shell resources are cached by the service worker; private API responses are not. Camera decoding is a separate lazy-loaded same-origin chunk. Updates offer Actualiser/Plus tard and activate/reload only after the user's action and checks for forms, pending/uncertain work, scanner activity and other windows. No automatic clearing of Auth or private storage to force an update.

Mobile content swipes navigate Stock → Scanner → À acheter without wrapping; the outer 24px remain reserved for system gestures and buttons remain available. Interactive fields, vertical/multi-touch gestures and busy/modal states are protected. Android requests fullscreen; actual behavior and icon refresh depend on the browser/OS. Installed-device acceptance is separate from responsive/browser testing.

## Interface language

The existing settings include Français/English before sign-in and in the shared pantry. Switching is immediate and preserves forms, Auth and confirmed/pending operations. Only a separate device-local display preference is written; signout retains it. Missing, invalid or inaccessible storage defaults to French on startup. Storage-write failure keeps the selection in memory and announces the failure. Categories/units are translated only for display; user/provider text, backups and RPC contracts stay unchanged. See [I18N.md](I18N.md).
