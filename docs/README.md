# Documentation

| Need                                       | Guide                                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------------- |
| What the redesign must achieve             | [refonte/DECISIONS.md](refonte/DECISIONS.md), then [refonte/AUDIT.md](refonte/AUDIT.md) |
| Current product rules                      | [SPEC.md](SPEC.md)                                                                      |
| Tables, RPCs, locking and idempotency      | [BACKEND.md](BACKEND.md)                                                                |
| Camera scanner and Open Food Facts         | [SCANNER.md](SCANNER.md), [OPEN_FOOD_FACTS.md](OPEN_FOOD_FACTS.md)                      |
| Offline copy and JSON export               | [OFFLINE.md](OFFLINE.md)                                                                |
| Administrator backups (kept until phase 1) | [BACKUP.md](BACKUP.md)                                                                  |
| French and English interface               | [I18N.md](I18N.md)                                                                      |
| Tests and how to run them                  | [TESTING.md](TESTING.md)                                                                |

`docs/refonte/` also holds the audit's mobile captures and its replayable journey script (`parcours-playwright.mjs`, local stack only).

Earlier phase reports, handoffs, validation logs and design captures were removed in phase 0; Git history keeps them (last commit containing them: `f335257`).

`config/cloud` and `config/cloud-email` record the reviewed hosted Auth settings and confirmation template; the backup tool archives them. `docs/cloud-env.example` shows the two public values `npm run build:cloud` expects in `.env.cloud.local`.
