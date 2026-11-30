# Décisions de la refonte

Décisions prises par le propriétaire, à respecter dans chaque phase. Une décision ne change qu'avec son accord explicite ; consigner alors la nouvelle version ici, datée. Les identifiants (P1, HS-4…) renvoient à [AUDIT.md](AUDIT.md).

Dernière mise à jour : 30 novembre 2026 (bascule en production faite).

## Usage et comptes

- **Deux utilisateurs, partage conservé.** Une réserve commune, deux comptes ; pas de mode démo ni de mode local.
- **Connexion par mot de passe conservée**, avec **réinitialisation par mail** à ajouter (PA-1). Pas de lien magique.

## Scanner

- **Session continue** avec une bascule **Ajout / Retrait** persistante (P1). Chaque lecture agit tout de suite ; la caméra ne se met plus en pause entre deux produits.
- **Produits inconnus dans une boîte « À compléter »** (P14) : le scan n'ouvre jamais de formulaire ni de clavier ; la fiche se complète plus tard.
- Phase 3b (26 novembre 2026) :
  - **toast par-dessus la caméra**, plus un **compteur de session** discret qui ouvre le récapitulatif de la session ;
  - **scans répétés regroupés en ×N** : le même produit présenté de nouveau ajuste le scan précédent au lieu d'en créer un autre ; « Annuler » annule le groupe ;
  - en mode **Retrait**, un code inconnu est **ignoré** avec un message et un bouton pour l'envoyer dans « À compléter » (stock 0) ; en Ajout, il y entre avec un stock de 1 ;
  - la caméra **redémarre seule** au retour sur le scanner quand l'autorisation est déjà accordée.

## Liste de courses

- **Calculée à partir des seuils** (P2), jamais écrite automatiquement en base.
- Chaque produit a un **seuil d'alerte** et une **cible optionnelle**. Sous le seuil, on achète `cible − stock` ; **sans cible, on rachète jusqu'au seuil** (`seuil − stock`).
- **Triée par catégorie** (voir ci-dessous).
- **Cocher ne touche jamais au stock.**
- **Écran « Ranger les courses »** au retour (P3) : on y confirme ce qui entre réellement en réserve, en une seule transaction.
- Un produit est **en alerte** quand `stock < seuil`. **Une seule ligne par produit** dans la liste (phase 1, 25 novembre 2026) :
  - en alerte, la quantité est celle de la partie automatique ; la **corriger** enregistre un **écart** au calcul (`shopping_marks.quantity_offset`), si bien que la ligne suit le stock tant que le produit reste en alerte ;
  - **ajouter à la main** un produit déjà en alerte agit sur cette ligne existante ;
  - un article manuel lié à un produit **hors alerte** reste une ligne manuelle normale ; s'il existe encore quand le produit passe en alerte, **la ligne manuelle gagne** et la partie automatique est masquée ;
  - une ligne automatique **ignorée** reste masquée jusqu'à ce que le stock remonte au seuil ; les marques (coché, ignoré, écart) s'effacent alors dans la même transaction que le mouvement de stock ;
  - les scans et les boutons de stock ne modifient plus les articles manuels.

## Catégories

- **Pas de rayons par magasin.** Une **seule taxonomie** de catégories logiques et classiques sert au stock, à la liste de courses et au tri.
- Plus riche que les 5 catégories actuelles (frais, surgelés, boissons, hygiène, entretien…) et **ajustable dans l'app**.
- La page « Votre stock » doit l'exploiter (regroupement, filtres).
- Phase 1 (25 novembre 2026) : une table de catégories **par réserve**, ordonnable, renommable, avec une icône. 18 catégories par défaut, dont le libellé est traduit tant qu'elles ne sont pas renommées. Pas de catégorie « Autres » : un produit sans catégorie est affiché « Sans catégorie », en dernier.
- Migration des 5 valeurs : Féculents, Conserves et Légumineuses vers leur équivalent ; Épicerie et Autres vers « Sans catégorie ». La répartition fine des produits réels se fait par un script **hors Git** (`.tmp/`), le dépôt étant public.

## Réseau et écritures

- **Regroupement des appuis (P5)**, sans file d'écriture hors ligne (P4 écarté). Hors ligne, l'app reste en consultation.
- Le **journal des intentions incertaines passe en stockage persistant** (HS-4), isolé par compte et par réserve, purgé à la déconnexion.

## Fonctions retirées ou simplifiées (phase 1, 25 novembre 2026)

- **Photos** : un produit a toujours une image. Ordre : photo du foyer, sinon image Open Food Facts, sinon **icône de sa catégorie**. La photo du foyer devient **légère** : redimensionnée sur le téléphone, stockée en base par une action ordinaire, sans fonction Edge ni privilège serveur. Les photos existantes sont reprises.
- **Invitation par lien** : supprimée. Ajouter un membre passe par une requête SQL documentée.
- **Restauration JSON** : supprimée. L'**export JSON simple** est conservé ; il ne refuse jamais de s'exécuter à cause d'une image : il signale clairement que les photos sont exclues.
- **Suppression de compte** : pas de fonction dédiée ; les clés étrangères passent en `on delete cascade` pour qu'un compte puisse être supprimé depuis le tableau de bord Supabase.
- **Outillage de sauvegarde et de restauration administrateur** (`backup:*`, `backup:restore:local`, `config/cloud*`, `scripts/backend/cloud-*.sql`) : conservé **tant qu'il sert aux mises en production** (voir ci-dessous) ; sa suppression demande l'accord du propriétaire.

## Mise en production

- La production reste sur l'ancien front et ses 8 migrations **jusqu'au jour J**. D'ici là, les nouvelles migrations peuvent être incompatibles avec l'ancien front ; les tests se font en local et sur le projet de recette.
- **Jour J : après la phase 4 et sa recette sur le Samsung** (29 novembre 2026, remplace « sur les deux téléphones »). La phase 5 suivra la même procédure, documentée dans [BACKEND.md](../BACKEND.md) : sauvegarde, répétition sur copie fraîche, `db push`, déploiement, relevé des totaux.
- Aucune écriture sur un projet hébergé (production ou recette) sans demande explicite du propriétaire dans le chat.
- **Bascule faite le 30 novembre 2026** ([JOUR-J.md](JOUR-J.md), journal détaillé). Sauvegarde `app-reserve-2026-11-30T00-02-22Z-1e97a3f1.json.gz.gpg` (gel à 01 h 00), répétition sur copie fraîche, `db push` des 9 migrations de la refonte (17/17), fonction `product-lookup` redéployée, front déployé par la fusion #20 (`2662268`, version affichée `26622683c144`). Totaux de la production identiques à la répétition ; seuls écarts avec la sauvegarde : catégories (Autres → sans catégorie), table des invitations supprimée.
- Les 28 produits anciennement « Autres » sont « Sans catégorie » : le script de répartition (`.tmp/phase1-recategorize.sql`) ne faisait pas partie de la liste du jour J ; le classement se fait dans l'app, ou par ce script sur nouvelle demande explicite.
- **Cloudflare Pages ne construit pas d'aperçu** des branches : seule `main` est déployée. Une fusion vers `main` qui ne change pas l'app porte `[CF-Pages-Skip]` dans le message du commit de fusion (sinon la production est reconstruite et les téléphones voient une mise à jour). JOUR-J et BACKEND.md supposaient un aperçu : pour la phase 5, prévoir le contrôle directement sur la production, sans écriture, ou activer les aperçus.
- **`main` protégée par le jeu de règles « Protect main »** (30 novembre 2026) : fusion par PR uniquement, CI verte exigée (« Application et navigateurs », « Base locale, API et parcours connectés »), contournement réservé à l'administrateur, dans une PR. Renommer un job de la CI impose de mettre à jour ce jeu de règles.

## Recette sur téléphone

- **Phase 4 (29 novembre 2026) : la recette iPhone n'est plus un préalable à la bascule.** Le propriétaire n'a pas l'iPhone et ne l'attend pas : la bascule se fait après la recette Samsung, la recette iPhone (phases 3b et 4) a lieu après, dès que l'iPhone est disponible. En conséquence, l'app doit rester **pleinement utilisable si la caméra se comporte mal sur iOS** (autorisation redemandée à chaque lancement, caméra indisponible ou refusée, pas de vibration) : saisie d'un code toujours possible, Stock et Courses indépendants de la caméra.
- Phase 3b (26 novembre 2026, remplace la décision précédente) : la recette se fait avec **`phone:serve` en réseau local**, branché sur la **pile Supabase locale**, certificat de confiance installé sur l'iPhone ([RECETTE.md](RECETTE.md)). Un **projet Supabase de recette** distinct ne sera créé (par le propriétaire) que si un besoin apparaît. **Jamais sur la production.**

## Interface (phase 3b, 26 novembre 2026)

- **Maquette « Chaleureux » retenue.** Les propositions de [PRODUIT.md](PRODUIT.md) marquées 3b sont validées.
- **Deux palettes** dans cette ambiance : **Terracotta** (celle de la maquette, par défaut) et **Bleu**, accordée au bleu du logo. Chacune existe en clair et en sombre et **suit le réglage du téléphone**. La palette se choisit dans Réglages ; les trois thèmes nommés (Sauge, Maison, Nuit) disparaissent.
- **Le balayage entre pages est supprimé** ; les onglets suffisent.
- **Auteur des lignes manuelles** : colonne `shopping_items.created_by` ajoutée dès la phase 3b ; l'initiale s'affichera en phase 4.

## Arbitrage des propositions de la phase 2 (26 novembre 2026)

- **Scans répétés regroupés en « ×N »** (ajustement du dernier scan au lieu d'un nouveau scan par lecture) : **phase 3b**.
- **Saisie directe d'une quantité** (« fixer à N », envoyée comme un delta) : **phase 4**.
- **Historique** des mouvements, **Supabase Realtime**, **sondage ralenti au repos**, **verrou entre onglets** du journal, **découpage du bundle** : **phase 5**.
- **Annulation d'un appui avant envoi** (retirer un appui ± du lot pas encore parti) : **écartée**.

## Arbitrage des propositions de la phase 3b (27 novembre 2026)

- **Plusieurs codes-barres par produit** : **phase 4**. Aujourd'hui un produit n'a qu'un code et « C'est un produit que j'ai déjà » remplace l'ancien ; avec plusieurs codes, l'ancien emballage et le nouveau seront reconnus tous les deux.
- **« Ranger les courses » par le même mécanisme d'écriture que le scanner** (intention silencieuse `submit` du store, état « Rangement… », issue définitive au reçu, rejouée avec la même clé après une réponse perdue) : **phase 4**.
- **Manrope 700** ajoutée (source officielle `googlefonts/manrope`, OFL) pour les boutons, la bascule de mode et le toast de scan.
- **Recette** : l'autorité de certification locale est contrainte par nom aux adresses IPv4 privées et conservée hors du dépôt ; le propriétaire installera le certificat sur l'iPhone pour sa recette (après la bascule, sur la pile locale) puis le retirera ([RECETTE.md](RECETTE.md)).

## Ordre des phases

Nouvel ordre au 26 novembre 2026 (remplace l'ordre du 25 novembre) :

- **0** Nettoyage et fondations — **faite** (branche `refonte`).
- **1** Backend consolidé — **faite**.
- **2** Écritures fluides (P5 et journal persistant) — **faite**.
- **3a** Revue produit et maquettes ([PRODUIT.md](PRODUIT.md), [maquettes/](maquettes/)) — **faite**, sans toucher au code de l'app.
- **3b** Système visuel, cadre de l'app et scanner (session continue, toast ×N, boîte « À compléter ») — **faite** (26 novembre 2026), recette sur téléphone à faire ([RECETTE.md](RECETTE.md)).
- **4** Liste de courses, « Ranger les courses » et page stock, puis **bascule en production** (jour J, voir « Mise en production ») — **faite** (29 novembre 2026, [PHASE4.md](PHASE4.md)), recette Samsung faite sans KO ; jour J fait le 30 novembre 2026 ([JOUR-J.md](JOUR-J.md)). Recette iPhone après la bascule.
- **5** Réglages, réinitialisation du mot de passe, historique, Realtime, accessibilité, performance.

Les écritures passent avant le scanner : la session continue suppose que les appuis rapides ne sont plus perdus (ST-1). Le système visuel est posé en 3b avec le cadre et le scanner, puis appliqué aux autres écrans en phase 4. Chaque phase a son propre chat ; ce qu'elle sait de la refonte vient d'`AGENTS.md`, de `CLAUDE.md` et de `docs/refonte/`.
