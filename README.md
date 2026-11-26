<p align="center">
  <img src="public/icon-192.png" width="112" height="112" alt="Sacré bleu's illustrated blue grocery bag mascot" />
</p>

<h1 align="center">Sacré bleu</h1>
<p align="center">A small shared pantry for two people.</p>

Sacré bleu is a private, installable web app that two people use to track the same household pantry: what is left, what was just scanned, and what to buy next. The interface is in French (default) and English, designed for a phone beside the cupboard.

**Status: redesign in progress.** Phases 0 (cleanup), 1 (consolidated backend) and 2 (fluid writes) are done on the `refonte` branch. The decisions that drive the next phases are in [docs/refonte/DECISIONS.md](docs/refonte/DECISIONS.md); the audit behind them is [docs/refonte/AUDIT.md](docs/refonte/AUDIT.md).

## What it does today

- Search and edit products, adjust whole-package quantities, and keep products at zero stock.
- Scan EAN/UPC barcodes with the camera or type them; adjust or undo a scan while it is still current.
- Share a shopping list whose automatic part is computed from stock, alert thresholds and targets; manual lines add to it. Checking an item never changes stock.
- Prefill unknown products from Open Food Facts, with editable suggestions and a manual fallback.
- Read the last synchronized pantry offline (read-only) and export it as JSON.
- A per-household category taxonomy, and an image for every product (household photo, OFF image or category icon).

There is no demo or local-only mode: the app always works on a shared reserve.

## How it is built

React and strict TypeScript in a Vite PWA. Supabase provides Auth, PostgreSQL and one Edge Function (Open Food Facts lookup); Cloudflare Pages serves the static frontend. Synchronization polls the reserve revision every 4 seconds and downloads the snapshot only when it changed.

- PostgreSQL arbitrates shared changes: every shared write is an authorized RPC (`mutate_reserve`), serialized per reserve, idempotent by request UUID.
- RLS protects reads; privileged functions have explicit grants and an empty `search_path`.
- The client never shows a write as successful before the receipt and a fresh snapshot arrive. An uncertain write keeps its UUID and blocks new writes until it is resumed.

Pure rules: [`src/model.ts`](src/model.ts). Shared store and backend adapter: [`src/backend/`](src/backend/). Details: [docs/BACKEND.md](docs/BACKEND.md).

## Run and check it

Node.js 24+, npm, and Docker Desktop for the local Supabase stack.

```sh
npm ci
npm run db:start
npm run env:local
npm run dev
```

Open [127.0.0.1:5173](http://127.0.0.1:5173) and create a local account (confirmation mails land in Mailpit at [127.0.0.1:55324](http://127.0.0.1:55324)).

```sh
npm test
npm run typecheck
npm run build
npm run format:check
npm run test:e2e
```

Backend, Edge and browser suites are described in [docs/TESTING.md](docs/TESTING.md). The [documentation index](docs/README.md) lists the other guides.

## Credits and license

Mascot by **Eloane ROURE**, redistributed with permission under MIT ([artwork provenance](assets/branding/README.md)). Project code is [MIT licensed](LICENSE). Open Food Facts data (ODbL) and images (CC BY-SA) keep their own licenses.
