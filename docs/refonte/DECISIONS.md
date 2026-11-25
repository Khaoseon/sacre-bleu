# Décisions de la refonte

Décisions prises par le propriétaire, à respecter dans chaque phase. Une décision ne change qu'avec son accord explicite ; consigner alors la nouvelle version ici, datée. Les identifiants (P1, HS-4…) renvoient à [AUDIT.md](AUDIT.md).

Dernière mise à jour : 25 novembre 2026 (fin de la phase 0).

## Usage et comptes

- **Deux utilisateurs, partage conservé.** Une réserve commune, deux comptes ; pas de mode démo ni de mode local.
- **Connexion par mot de passe conservée**, avec **réinitialisation par mail** à ajouter (PA-1). Pas de lien magique.

## Scanner

- **Session continue** avec une bascule **Ajout / Retrait** persistante (P1). Chaque lecture agit tout de suite ; la caméra ne se met plus en pause entre deux produits.
- **Produits inconnus dans une boîte « À compléter »** (P14) : le scan n'ouvre jamais de formulaire ni de clavier ; la fiche se complète plus tard.

## Liste de courses

- **Calculée à partir des seuils** (P2), jamais écrite automatiquement en base.
- Chaque produit a un **seuil d'alerte** et une **cible optionnelle**. Sous le seuil, on achète `cible − stock` ; **sans cible, on rachète jusqu'au seuil** (`seuil − stock`).
- **Triée par catégorie** (voir ci-dessous).
- **Cocher ne touche jamais au stock.**
- **Écran « Ranger les courses »** au retour (P3) : on y confirme ce qui entre réellement en réserve, en une seule transaction.

## Catégories

- **Pas de rayons par magasin.** Une **seule taxonomie** de catégories logiques et classiques sert au stock, à la liste de courses et au tri.
- Plus riche que les 5 catégories actuelles (frais, surgelés, boissons, hygiène, entretien…) et **ajustable dans l'app**.
- La page « Votre stock » doit l'exploiter (regroupement, filtres).
- La conception exacte (liste par défaut, ordre, personnalisation, migration des 5 valeurs actuelles) est **à proposer en phase 1**.

## Réseau et écritures

- **Regroupement des appuis (P5)**, sans file d'écriture hors ligne (P4 écarté). Hors ligne, l'app reste en consultation.
- Le **journal des intentions incertaines passe en stockage persistant** (HS-4), isolé par compte et par réserve, purgé à la déconnexion.

## Fonctions en sursis

- **Photos privées, invitation par lien et restauration JSON** : suppression ou simplification **décidée en phase 1**, pas avant. Le besoin réel derrière les photos : **un produit a toujours une image**, même quand Open Food Facts n'en fournit pas.
- **Outillage de sauvegarde et de restauration administrateur** (`backup:*`, `backup:restore:local`, `config/cloud*`, `scripts/backend/cloud-*.sql`) : conservé **jusqu'à ce que la migration de la phase 1 ait été répétée en local**.

## Ordre des phases

0. Nettoyage et fondations — **faite** (branche `refonte`).
1. Backend consolidé (schéma des catégories, seuil et cible, rangement, écritures groupées, décisions en sursis).
2. Écritures fluides (P5 et journal persistant).
3. Scanner en session continue et boîte « À compléter ».
4. Liste de courses calculée et « Ranger les courses ».
5. Stock, réglages et finitions (réinitialisation par mail, accessibilité, performance).

Les écritures passent avant le scanner : la session continue suppose que les appuis rapides ne sont plus perdus (ST-1). Chaque phase a son propre chat ; ce qu'elle sait de la refonte vient d'`AGENTS.md`, de `CLAUDE.md` et de `docs/refonte/`.

## Réponses en attente

Les réponses aux questions Q1, Q2, Q3 et Q6 de l'audit viendront compléter ce document.
