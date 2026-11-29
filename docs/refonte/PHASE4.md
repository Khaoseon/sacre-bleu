# Phase 4 — Courses, « Ranger les courses », Stock, préparation de la bascule

Phase lancée le 29 novembre 2026, tenue à jour à chaque étape. Décisions : [DECISIONS.md](DECISIONS.md) (« Liste de courses », « Catégories », arbitrages des phases 2 et 3b), revue produit : [PRODUIT.md](PRODUIT.md) (§ 2.4 à 2.7, propositions N6 à N12), maquette retenue : [maquettes/chaleureux.html](maquettes/chaleureux.html), passation : [PHASE3B.md](PHASE3B.md) (« Ce que la phase 4 doit savoir »). Un nouveau chat reprend à la première étape qui n'est pas « faite », après avoir lu ce fichier, `CLAUDE.md` et `AGENTS.md`.

Règles de la phase : un commit par étape sur `refonte`, sans push ; aucune commande contre un projet hébergé (la bascule se fera dans un chat dédié, sur demande du propriétaire) ; la recette iPhone n'est plus un préalable à la bascule (DECISIONS.md, 29 novembre 2026).

## Objectif

À la fin de la phase, l'app est celle du quotidien. Les trois moments de PRODUIT.md ont chacun leur écran au niveau du scanner : **scanner** chez soi, **Courses** au magasin (lire et cocher d'une main, écran allumé), **Ranger les courses** au retour (confirmer d'un coup, une transaction, « Rangement… » puis le reçu). Le **Stock** devient l'écran de consultation et de réglage : groupes par catégorie, seuil et cible visibles, une seule fiche produit, saisie directe d'une quantité, recherche qui crée.

## Conception

- **Plusieurs codes-barres par produit** : `products.barcode` reste le code principal ; une table `public.product_barcodes` (code, produit, réserve) porte les codes supplémentaires. Unicité d'un code dans la réserve, tous codes confondus, vérifiée en base (déclencheurs sur les deux tables, sous le verrou de réserve que prend tout écrivain). `merge_product` (« C'est un produit que j'ai déjà ») **ajoute** le code de l'incomplet au produit choisi au lieu de remplacer le sien. Action `remove_barcode` depuis la fiche. Le snapshot et les reçus portent `barcodes` (codes supplémentaires) sur chaque produit ; le scanner reconnaît tous les codes.
- **Ranger les courses** : `put_away` reçoit aussi les lignes « Pas trouvé » (`unchecked_items`, `unchecked_marks`), décochées dans la même transaction. Le client passe par `store.submit` (intention silencieuse) : bouton « Rangement… », issue définitive au reçu (y compris après une réponse perdue puis rejouée avec la même clé), refus affiché sur l'écran avec les quantités conservées. Le plan de rangement (entrées, lignes retirées, lignes décochées) est une fonction pure de `model.ts`, testée.
- **Courses** : lignes groupées par catégorie (ordre de la réserve, « Sans catégorie » en dernier), cochées en bas de leur groupe ; ligne automatique avec sa raison (« stock 1 · seuil 3 · cible 6 »), ligne manuelle avec l'initiale de son auteur ; case de 44 px ; quantité en clair, stepper en place à l'appui ; balayage = Ignorer (auto) ou Supprimer (manuelle), avec équivalent au clavier ; un seul champ « Ajouter un article » (catalogue, sinon article libre) ; menu de l'écran (Effacer les cochés, Mode magasin) ; barre « Ranger les courses · N » dès qu'une ligne est cochée ; **mode magasin** : Wake Lock tant que la liste est affichée, lignes plus hautes, rétabli au retour au premier plan.
- **Stock** : liste compacte groupée par catégorie, en-têtes collants (icône, nombre) ; puces qui sautent au groupe et filtre « Sous le seuil » ; produits par nom, épuisés en bas du groupe ; ligne : vignette, nom, marque · format, jauge seuil/cible et marque « sous le seuil », stepper 44 px avec le delta en attente à côté de la valeur confirmée ; appui sur le nombre : pavé « Fixer à N », envoyé comme un delta par le même lot que les ± ; recherche insensible aux accents qui, sans résultat, propose « Ajouter « X » au stock » (fiche de création) ou « … à la liste ».
- **Fiche produit unique** : image, nom, marque, format, catégorie (grille d'icônes), stock (stepper, effet immédiat), seuil et cible côte à côte en steppers (envoyés après une courte pause, état « Envoi… » puis confirmé), codes-barres (principal et supplémentaires, retrait d'un code), « Ajouter à la liste », source OFF repliée, « Supprimer » en bas. Les champs texte s'enregistrent par « Enregistrer », qui n'apparaît que s'il y a une modification. Jamais de focus automatique.
- **iOS sans recette préalable** : l'app reste pleinement utilisable si la caméra se comporte mal (autorisation redemandée à chaque lancement, caméra indisponible ou refusée, pas de vibration) : le scanner garde le bouton « Activer la caméra » et « Saisir un code », explique le refus, et Stock et Courses ne dépendent jamais de la caméra.
- **Bascule** : procédure de BACKEND.md mise à jour (mise à jour de la PWA sur les deux téléphones, effacement de l'ancienne version en cache), liste de contrôle du jour J dans [JOUR-J.md](JOUR-J.md). Rien n'est exécuté contre le projet hébergé.

## Étapes

| #   | Étape                                                                          | Critère                                                             | État    | Preuve |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ------- | ------ |
| 0   | Plan et critères de fin, décision iPhone dans DECISIONS.md                     | ce fichier commité                                                  | faite   | ce commit |
| 1   | Backend : codes multiples, fusion qui ajoute, `remove_barcode`, « Pas trouvé » | pgTAP, concurrence, API (contrat sur les deux backends), `db:types` | à faire |        |
| 2   | Modèle et store : liste groupée, plan de rangement, fixer à N, codes multiples | `npm test`, `typecheck`                                             | à faire |        |
| 3   | Écran Courses et mode magasin                                                  | `npm test`, `typecheck`, `build`                                    | à faire |        |
| 4   | Écran « Ranger les courses »                                                   | `npm test`, `typecheck`, `build`                                    | à faire |        |
| 5   | Écran Stock et fiche produit unique                                            | `npm test`, `typecheck`, `build`                                    | à faire |        |
| 6   | iOS sans caméra fiable, anciennes suites réécrites                             | suites concernées vertes                                            | à faire |        |
| 7   | Suites navigateur des critères (Chromium et WebKit)                            | critères de fin, `npm run test:e2e` vert                            | à faire |        |
| 8   | Bascule : BACKEND.md, JOUR-J.md ; SPEC, RECETTE (points de la phase 4)         | documents relus                                                     | à faire |        |
| 9   | Relecture indépendante du diff (correction, sécurité des données)              | rapport du relecteur, corrections confirmées commitées              | à faire |        |
| 10  | Preuve finale, captures, résumé                                                | critères de fin cochés ci-dessous                                   | à faire |        |

## Critères de fin

Chacun est prouvé par un test nommé dans la colonne « Preuve » ou ci-dessous, à la fin de la phase.

**En base (pgTAP, concurrence, contrat sur la pile locale et en mémoire)**

1. Un code supplémentaire est reconnu comme le code principal : un second produit ne peut prendre aucun des deux (`barcode_taken`), ni par création, ni par modification, ni par `create_incomplete`.
2. « C'est un produit que j'ai déjà » : le produit choisi garde son code et gagne celui de l'incomplet ; scanner ensuite l'ancien ou le nouveau code donne le même produit ; le stock est reporté une fois.
3. `remove_barcode` retire un code supplémentaire ; le code redevient libre ; un membre extérieur ne peut ni lire ni écrire les codes d'une autre réserve.
4. `put_away` : quantités confirmées entrées, lignes rangées retirées, lignes « Pas trouvé » décochées et conservées, en une transaction et une révision ; un refus (ligne supprimée par l'autre téléphone, produit supprimé) n'écrit rien ; rejouer la même clé rend le même reçu sans doubler le stock ; un rangement concurrent d'un scan donne la somme des deux.
5. Cocher une ligne (manuelle ou automatique) ne change jamais le stock.

**Aucun succès avant le reçu (tests unitaires du store et suites navigateur)**

6. « Ranger » affiche « Rangement… » tant que le reçu n'est pas là ; le toast « N produits rangés » n'apparaît qu'au reçu ; une réponse perdue reste « à vérifier » puis se termine au reçu rejoué, sans double entrée en stock ; un refus laisse l'écran tel quel, quantités conservées.
7. « Fixer à N » passe par le lot des ± : la ligne montre la valeur confirmée et le delta en attente, jamais leur somme ; le stock en base vaut N après le reçu.
8. Seuil et cible modifiés depuis la fiche : « Envoi… » puis la valeur confirmée ; la liste suit (ligne qui apparaît sous le seuil, disparaît au-dessus).

**Interface (Chromium et WebKit)**

9. Courses : groupes par catégorie dans l'ordre de la réserve, cochées en bas de leur groupe, initiale de l'auteur sur les lignes manuelles, raison sur les lignes automatiques ; cocher puis décocher ne change pas le stock en base ; le mode magasin demande le Wake Lock et le relâche en quittant l'écran.
10. Stock : groupes par catégorie, filtre « Sous le seuil », puces qui sautent au groupe, recherche qui crée (stock et liste).
11. Deux palettes (Terracotta, Bleu) en clair et en sombre sur Stock, Courses, Rangement et fiche : contraste AA, cibles ≥ 44 px, aucun débordement horizontal à 320 px, aucune erreur console.
12. Sans caméra (refusée ou absente) : le scanner reste utilisable par « Saisir un code », Stock et Courses fonctionnent entièrement.

**Toutes les suites vertes** : `npm test`, `typecheck`, `build`, `format:check`, pgTAP, concurrence, API et contrat, `npm run test:e2e` (Chromium et WebKit).

## Journal

- 29 novembre 2026 : phase lancée. Plan posé et exécuté sans attendre : la migration est additive et ne touche que la pile locale ; aucun choix irréversible.
