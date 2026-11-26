# Phase 3b — Système visuel, cadre de l'app et scanner

Phase lancée le 26 novembre 2026, tenue à jour à chaque étape. Décisions : [DECISIONS.md](DECISIONS.md) (sections « Scanner », « Phase 3b »), revue produit : [PRODUIT.md](PRODUIT.md), maquette retenue : [maquettes/chaleureux.html](maquettes/chaleureux.html). Un nouveau chat reprend à la première étape qui n'est pas « faite », après avoir lu ce fichier, `CLAUDE.md` et `AGENTS.md`.

Règles de la phase : un commit par étape sur `refonte`, sans push ; aucune commande contre un projet hébergé ; la liste de courses, « Ranger les courses » et la page stock ne sont pas redessinées (phase 4) mais passent sur les nouveaux jetons.

## Objectif

On ouvre l'app, la caméra est déjà là ; on présente les produits l'un après l'autre sans toucher l'écran ; chaque lecture est comptée une fois, regroupée en ×N quand le même produit revient, et le toast dit honnêtement « Envoi… », puis le stock confirmé par le serveur. Un code inconnu ne bloque jamais la session : il part dans « À compléter ».

## Conception

- **Session de scan** (`src/scanner/session.ts`) : une classe pure, testée sans navigateur, entre la reconnaissance (`ScanRecognition`, une présentation = une lecture) et le store. Elle tient le **groupe courant** (même produit, même mode, moins de 10 s entre deux présentations) : la première présentation envoie un `scan`, les suivantes un `adjust_scan` au **total voulu** (correction absolue, déjà en base), coalescées si un envoi est en vol. Un ajustement refusé parce que la réserve a bougé (`scan_stale`) n'est pas perdu : le reste part en nouveau `scan`, affiché comme un nouveau groupe. « Annuler » envoie `undo_scan` pour tout le groupe ; il est désactivé (« Envoi… ») tant qu'un envoi du groupe est en vol.
- **États affichés** : recherche (OFF), envoi, confirmé avec le stock du reçu, à vérifier (réponse perdue, reprise automatique), refusé, annulation, annulé. Le son et la vibration à la lecture disent « code lu », jamais « enregistré » ; seul le texte « Ajouté · stock N » dit que c'est fait, et il n'apparaît qu'au reçu.
- **Store** : `submit()` rend l'issue définitive d'une intention (reçu, refus ou échec), y compris après une réponse perdue puis rejouée ; `mutate()` garde son contrat booléen.
- **Produits incomplets** : colonne `products.incomplete_since` (nul = complet), nom nul permis seulement tant que le produit est incomplet et a un code. Action `create_incomplete` (création et, en Ajout, un scan de N enregistré comme les autres pour ×N et Annuler) ; `undo_scan` d'un scan qui a créé le produit supprime le produit (rien n'a bougé entre-temps : c'est la condition de la correction) ; `complete_product` ; `merge_product` (« C'est un produit que j'ai déjà » : le code et le stock passent sur le produit existant, l'incomplet disparaît).
- **Retrait et code inconnu** : rien n'est écrit ; le toast propose « Mettre dans À compléter » (stock 0).
- **Cadre** : ouverture sur le scanner, barre du bas Stock · Scanner · Courses, pastille d'état unique (rien quand tout va bien), un seul emplacement de toast, Réglages en écran plein avec Diagnostic.
- **Système visuel** : `src/ui/tokens.css` (palettes Terracotta et Bleu, clair et sombre, `prefers-color-scheme`), `base.css` (composants), une feuille par zone (`frame.css`, `scanner.css`, `screens.css`). Polices Fraunces 400 et Manrope 400/600 auto-hébergées (OFL), `font-synthesis: none`.

## Étapes

| #   | Étape                                                                           | Critère                                                             | État    | Preuve    |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------- | --------- |
| 0   | Plan, décisions, garde-fous dans `CLAUDE.md`                                    | ce fichier commité                                                  | faite   | ce commit |
| 1   | Backend : incomplets, `created_by`, plafond `claim_product_lookup_slot`         | pgTAP, concurrence, API (contrat sur les deux backends), `db:types` | à faire |           |
| 2   | Store : issues définitives, actions des incomplets                              | `npm test`, `typecheck`                                             | à faire |           |
| 3   | Système visuel : jetons, polices, composants ; anciennes feuilles supprimées    | `npm test`, `typecheck`, `build`                                    | à faire |           |
| 4   | Cadre : navigation, pastille, Réglages et Diagnostic, balayage supprimé         | `npm test`, `typecheck`, `build`                                    | à faire |           |
| 5   | Scanner en session continue                                                     | tests de `session.ts`, `npm test`, `typecheck`                      | à faire |           |
| 6   | Boîte « À compléter »                                                           | `npm test`, `typecheck`                                             | à faire |           |
| 7   | Suites navigateur des critères (Chromium et WebKit), anciennes suites réécrites | critères de fin (voir ci-dessous), `npm run test:e2e` vert          | à faire |           |
| 8   | `RECETTE.md` et environnement `phone:serve`                                     | recette rédigée, `phone:serve` vérifié en local                     | à faire |           |
| 9   | Relecture indépendante du diff                                                  | rapport du relecteur, corrections confirmées commitées              | à faire |           |

Critères de fin (étape 7) : 5 codes différents sans appui → 5 mouvements ; un code maintenu 3 s → 1 ; retiré 1,2 s puis représenté → 2, ×2 dans le toast ; boîte caméra stable (≤ 2 px) et aucun champ texte actif ; code inconnu → « À compléter » et la session continue ; « Annuler » rétablit le stock en base, aucun succès avant le reçu ; Retrait → Stock → Scanner garde le mode et relance la caméra ; deux palettes en clair et en sombre : contraste AA, cibles ≥ 44 px, pas de débordement à 320 px, aucune erreur console.

## Journal

- 26 novembre 2026 : plan posé et exécuté sans attendre (aucun choix irréversible ; la migration est additive et ne touche que la pile locale).
