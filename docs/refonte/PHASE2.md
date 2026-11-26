# Phase 2 — Écritures fluides

Phase lancée le 26 novembre 2026, tenue à jour à chaque étape. Décisions : [DECISIONS.md](DECISIONS.md) (« Réseau et écritures »). Un nouveau chat reprend à la première étape qui n'est pas « faite », après avoir lu ce fichier, `AGENTS.md` et `CLAUDE.md`.

Règles de la phase : un commit par étape sur `refonte`, sans push ; aucune commande contre un projet hébergé ; l'interface n'est touchée que pour afficher l'état en attente (scanner : phase 3, liste : phase 4, refonte visuelle ensuite).

## Objectif

Sur un vrai réseau mobile, aucun appui n'est perdu et l'app ne se bloque plus pendant une écriture, sans jamais afficher comme réussie une écriture que le serveur n'a pas confirmée.

## Conception

- **Confirmé et en attente.** Le store garde l'instantané confirmé (instantané lu, ou reçu appliqué) et, à part, une file d'intentions. Une ligne affiche la valeur confirmée et le delta en attente (« +3 en attente », « +3 à vérifier »), jamais une somme présentée comme définitive.
- **Plus de verrou global.** Les intentions partent une par une, dans l'ordre ; l'interface reste utilisable. Seule la ligne concernée attend (ligne de courses, correction du dernier scan).
- **Regroupement (P5).** Les appuis « ± » s'ajoutent à la dernière intention `stock_batch` non encore envoyée (un delta par produit). Envoi 400 ms après le dernier appui, au plus tard 1,2 s après le premier ; tout de suite si une autre intention attend derrière. Pendant qu'un lot est en vol, les appuis suivants forment le lot suivant. Justification : un appui délibéré arrive toutes les 150 à 300 ms ; 400 ms couvrent une rafale en un seul lot, la confirmation arrive environ 400 ms plus un aller-retour après le dernier appui, et le plafond évite qu'un appui continu retarde l'envoi. La fenêtre ne règle que le nombre de requêtes : aucun appui n'est perdu, quelle que soit sa valeur.
- **Reçus.** Reçu de révision N+1 pour un instantané N : `changes` est appliqué (`src/backend/receipts.ts`) ; révision déjà connue : rien à faire ; sinon relecture de l'instantané. Plus de relecture après chaque écriture.
- **Sondage léger (P10).** `get_reserve_revision` toutes les 4 s quand la page est visible, et au retour au premier plan ou du réseau ; instantané seulement si la révision a changé. Un sondage perdu ne bloque pas l'app tant que le serveur a répondu dans les 15 dernières secondes.
- **Journal persistant (HS-4).** Une clé `localStorage` par intention, `app-reserve.pending.v2:<compte>:<réserve>:<intention>`, écrite avant tout envoi, datée, purgée à la déconnexion. Une intention envoyée au moins une fois n'est plus modifiée et se rejoue avec le même UUID ; le lot en cours de saisie est réécrit à chaque appui, il survit donc à un rechargement. Une intention de plus de 7 jours est abandonnée avec un message.
- **Échecs.** Refus serveur : définitif (`stock_batch` est tout ou rien), intention retirée, ligne marquée « Refusé », valeur confirmée relue. Un lot de plusieurs produits refusé pour une raison métier est rejoué produit par produit pour isoler le fautif. Pas de réponse : intention « à vérifier », rejouée automatiquement (sondage, réseau, « Reprendre la demande ») ; les appuis de stock restent acceptés derrière elle, les autres actions sont refusées jusqu'à sa résolution. `request_expired` et `idempotency_key_reused` abandonnent l'intention avec un message, sans la rejouer.
- **Session.** Le `getSession()` avant chaque RPC est remplacé par un contrôle sans coût dans le `fetch` du client : une requête REST qui partirait sans jeton utilisateur est arrêtée (« indisponible ») au lieu de recevoir un 42501 pris pour une révocation.

## Étapes

| #   | Étape                                                                                   | Critère                                                                                                      | État    | Preuve    |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------- | --------- |
| 0   | Plan consigné                                                                           | ce fichier commité                                                                                           | faite   | ce commit |
| 1   | Port du backend : `getRevision`, reçus appliqués, `request_expired` en mémoire, session | `npm test` ; `npm run typecheck` ; scénarios de contrat verts sur les deux backends (`test:db:api`)          | à faire |           |
| 2   | Store : file d'intentions, regroupement, reçus, sondage, journal persistant             | `npx vitest run src/backend/store.test.ts` ; `npm test` ; `npm run typecheck`                                | à faire |           |
| 3   | Interface : plus de verrou, état en attente par ligne                                   | `npm test` ; `npm run typecheck` ; `npm run test:e2e -- --harness`                                           | à faire |           |
| 4   | Suite navigateur des critères (`writes`, pile locale)                                   | 250 ms × 6 appuis ; pas de succès avant reçu ; refus ; rechargement ; < 1 ko / 30 s ; < 6 s entre téléphones | à faire |           |
| 5   | Nettoyage et documentation                                                              | `npm test && npm run typecheck && npm run build && npm run format:check` ; suites backend ; `test:e2e`       | à faire |           |
| 6   | Relecture indépendante du diff                                                          | rapport du relecteur, corrections confirmées commitées                                                       | à faire |           |

## Journal

- 26 novembre 2026 : plan présenté au propriétaire et exécuté sans attendre sa réponse (aucun choix irréversible : pas de migration SQL).
