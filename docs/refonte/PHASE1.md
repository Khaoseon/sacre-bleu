# Phase 1 — Backend consolidé

Plan validé par le propriétaire le 25 novembre 2026, tenu à jour à chaque étape. Décisions : [DECISIONS.md](DECISIONS.md). Un nouveau chat reprend à la première étape qui n'est pas « faite », après avoir lu ce fichier, `AGENTS.md` et `CLAUDE.md`.

Règles de la phase : un commit par étape ; on ne passe à l'étape suivante que si ses critères sont verts ; aucune commande contre un projet hébergé ; la copie réelle ne sort jamais de la machine et aucune donnée personnelle n'entre dans Git (le dépôt est public).

## Copie de référence

- Archive chiffrée : `C:\Users\david\Documents\sacre-bleu-sauvegardes\archives\app-reserve-2026-11-25T16-41-23Z-9a9ffa06.json.gz.gpg` (SHA-256 `f976a0e4…41554`), créée par `backup:cloud`, vérifiée par `backup:verify`, conservée.
- Extraction en clair : `C:\Users\david\Documents\sacre-bleu-sauvegardes\extraction-2026-11-25`, à supprimer après la répétition finale (accord du propriétaire).
- `backup:restore:local` : 13 empreintes de tables identiques, 0 violation d'audit. Import dans la pile locale : empreintes identiques à l'archive.

| Mesure                      | Avant migration                                         |
| --------------------------- | ------------------------------------------------------- |
| Comptes, réserves, membres  | 2 · 1 · 2                                               |
| Produits (lignes de stock)  | 47 (47)                                                 |
| Somme des stocks            | 60 (7 produits à zéro)                                  |
| Seuils renseignés           | 3                                                       |
| Catégories                  | Autres 28 · Féculents 12 · Conserves 6 · Légumineuses 1 |
| Articles de liste           | 0                                                       |
| Photos                      | 1                                                       |
| Reçus · scans · invitations | 396 · 77 · 1                                            |

## Schéma cible

- `public.categories` par réserve (`key` stable pour les 18 catégories par défaut, `name` saisi quand on renomme, `icon`, `position`) ; `category_id` sur `products` et `shopping_items`. Plus de colonne `category` ni de liste figée.
- `product_stock.target` optionnelle (`target ≥ minimum`) ; `minimum` reste le seuil d'alerte (`stock < minimum`).
- `public.shopping_marks` (`product_id`, `checked`, `dismissed`, `quantity_offset`) : seul état serveur des lignes automatiques, effacé dans la transaction du mouvement de stock qui fait remonter le produit au seuil. La partie automatique est calculée par `model.ts`, jamais écrite.
- `mutate_reserve` devient un répartiteur mince (idempotence, verrou, révision, reçu) ; une fonction `private.act_*` par action ; un seul chemin de stock `private.apply_stock_delta`. Nouvelles actions : `stock_batch`, `put_away`, `clear_checked`, catégories, marques, `set_photo`.
- Reçus : `revision` et `changes` (lignes modifiées, identifiants supprimés) ; `get_reserve_revision` pour le sondage léger.
- Erreurs : SQLSTATE conservé, message = code stable (`product_not_found`…). Côté client, phase 1 s'arrête à `errors.ts` (code vers texte existant).
- Rétention : reçus et scans de plus de 30 jours purgés au fil de l'eau ; clés étrangères vers `auth.users` en `on delete cascade`.
- Retraits : invitation par lien, restauration JSON, photos privées par fonction Edge. Photo légère : `private.product_images`, envoyée par `set_photo`, lue par `get_product_photo`.

## Étapes

| #   | Étape                                                                                                         | Critère                                                                                                                        | État    | Preuve                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | Décisions consignées                                                                                          | `git log -1 -- docs/refonte/DECISIONS.md`                                                                                      | faite   | `f89a625`                                                                                                                                 |
| 1   | Outillage de répétition (`scripts/backend/rehearse.mjs`, `rehearsal-totals.sql`)                              | `node scripts/backend/rehearse.mjs <extraction>` retrouve les totaux « avant »                                                 | faite   | `--before-only` : 47 produits, stock 60, 0 article, 1 photo, 13 empreintes identiques                                                     |
| 2   | Consolidation de `mutate_reserve`, codes d'erreur, reçus avec changements, `get_reserve_revision`             | `npm run db:reset && npm run test:db && npm run test:db:concurrency && npm run test:db:api` ; `npm test` ; `npm run typecheck` | faite   | pgTAP 6 fichiers / 216 tests ; concurrence 10/10 ; API 1+1 ; `db:lint` sans erreur ; Vitest 341 ; e2e `--stack` 3/3                       |
| 3   | Retraits (invitation par lien, restauration JSON, processeur photo Edge) et photo légère par `mutate_reserve` | pgTAP ; concurrence ; API ; Vitest ; e2e `--stack` et `--harness`                                                              | faite   | pgTAP 190 ; concurrence 8/8 ; API 1+1 ; Vitest 339 ; e2e `--stack` 3/3 ; `--harness` 17/17                                                |
| 4   | Catégories et migration des 5 valeurs                                                                         | pgTAP catégories ; suites backend ; `npm test` ; `npm run typecheck`                                                           | faite   | pgTAP 7 fichiers / 222 ; concurrence 8/8 ; API 1+1 ; Vitest 340 ; e2e complet 20/20                                                       |
| 5   | Seuil et cible, marques, `stock_batch`, `put_away`, `clear_checked`, scan découplé de la liste                | pgTAP ; test de concurrence `put_away` contre scan ; `npx vitest run src/model.test.ts`                                        | faite   | pgTAP 8 fichiers / 287 ; concurrence 9/9 dont `put_away` contre scan ; API 1+1 ; Vitest 345 dont `shoppingLines` ; e2e 20/20              |
| 6   | Rétention et cascades                                                                                         | pgTAP : purge à 30 jours, suppression d'un compte depuis `auth.users`                                                          | faite   | pgTAP 9 fichiers / 298 dont purge à 30 jours et suppression d'un compte membre ; concurrence 9/9 ; API 1+1                                |
| 7   | Client minimal et backend en mémoire                                                                          | `npm test && npm run typecheck && npm run build && npm run format:check` ; `npm run test:e2e`                                  | faite   | Client adapté au fil des étapes 3 à 5 (contrats, adaptateur, `errors.ts`, store, taxonomie, lignes automatiques) ; Vitest 352 ; e2e 20/20 |
| 8   | Scénarios de contrat sur les deux backends                                                                    | même liste verte en mémoire (Vitest) et sur la pile locale (`test:db:api`)                                                     | faite   | `contract.scenarios.ts` : 7 scénarios verts en mémoire (`npm test`) et sur la pile locale (`test:db:api`, 2 fichiers / 8 tests)           |
| 9   | Répétition finale sur la copie                                                                                | totaux avant et après comparés, écarts expliqués                                                                               | à faire |                                                                                                                                           |
| 10  | Documentation et procédure de mise en production                                                              | BACKEND.md, SPEC.md à jour ; `npm run format:check`                                                                            | à faire |                                                                                                                                           |
| 11  | Relecture indépendante des migrations                                                                         | rapport du relecteur, corrections confirmées commitées                                                                         | à faire |                                                                                                                                           |
| 12  | Suppression de l'extraction en clair                                                                          | le dossier n'existe plus ; l'archive chiffrée reste                                                                            | à faire |                                                                                                                                           |

## Journal

- 25 novembre 2026 : copie de référence obtenue et restaurée ; plan validé ; réponses consignées dans DECISIONS.md.
- 25 novembre 2026 : ordre des étapes 3 à 6 changé (les retraits passent avant les catégories, la restauration JSON dépendant de l'ancienne colonne `category`). Le répartiteur de l'étape 2 est rendu générique (`private.act_<action>`) pour qu'aucune étape suivante ne le recopie ; sa migration n'avait été appliquée qu'en local.
- 25 novembre 2026 : le test de compatibilité avec le client V1 publié (`legacy-client.mjs`) est retiré : la bascule change front et schéma ensemble.
- 25 novembre 2026 : le backend en mémoire est réécrit dès l'étape 5 (mêmes actions, codes et reçus que le SQL) ; le store affiche les lignes automatiques (`auto:<produit>`) dans l'écran de liste actuel jusqu'à la phase 4.
- 25 novembre 2026 : le compte propriétaire reste protégé (`restrict`) tant qu'il possède une réserve, pour ne pas supprimer la réserve de l'autre membre par effet de bord.
- 25 novembre 2026 : premier écart trouvé par les scénarios de contrat (ordre des catégories dans l'instantané en mémoire), corrigé.
