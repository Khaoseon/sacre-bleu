# Jour J — liste de contrôle de la bascule

La bascule met en production la refonte (phases 0 à 4) : la base hébergée passe des 8 migrations historiques aux 17 migrations de la branche `refonte`, le front Cloudflare Pages passe à la nouvelle interface, et la PWA est remplacée sur les téléphones. Procédure de référence : [BACKEND.md](../BACKEND.md), « Production rollout procedure ». Cette liste la déroule dans l'ordre, avec ce qu'il faut voir à chaque étape.

**Règles** : la bascule se fait dans un chat dédié, sur demande explicite du propriétaire ; chaque commande contre le projet hébergé est annoncée avant d'être lancée. Rien n'est irréversible avant l'étape 5 (`db push`) : jusque-là, s'arrêter ne coûte rien. La recette iPhone a lieu **après** la bascule (DECISIONS.md, 29 novembre 2026).

## Journal de la bascule (à lire en premier pour reprendre)

Chat de bascule ouvert le 30 novembre 2026. Autorisation du propriétaire, pour ce chat seulement : les commandes de cette liste contre le projet hébergé et Cloudflare Pages, et seulement elles. Points d'arrêt imposés : (1) preuve locale de `backup:cloud --before-refonte` ; (2) totaux avant/après de la répétition montrés, puis « go » explicite avant toute écriture sur la production ; (3) au moindre imprévu : arrêt, explication, retour arrière proposé, rien d'autre.

| Étape                           | État                        | Détail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Point d'arrêt 1 : preuve locale | **faite** (30 nov.)         | Pile locale remise aux 8 migrations de production (`db reset --version 20261031000100`), remplie de données fictives par les anciennes fonctions (2 comptes, 30 produits, 4 lignes de courses, 3 scans, 2 photos, 1 invitation). Le code de `cloud-backup.mjs` tourne inchangé ; seul `--linked` devient `--local`. `create --before-refonte`, `verify`, `extract` : OK. Lecture seule : dump complet de la base identique avant/après, compteurs d'insertion/modification/suppression inchangés, 269 instructions journalisées sans aucune écriture (`COPY … TO stdout`, transactions `READ ONLY`). Répétition `rehearse.mjs` sur l'extraction : totaux identiques, seuls écarts attendus (catégories, invitations).                                                                                                                                                                                                                                                                                                                |
| Fichier d'identifiants          | créé, à remplir             | `.env.jourj.local` (ignoré par Git), rempli par le propriétaire ; lu seulement par `node --env-file=.env.jourj.local …`. Jamais affiché. À supprimer à l'étape 9.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 1. Préparer                     | **faite** (30 nov.)         | Projet « app-reserve » (référence finissant par `njcl`) confirmé comme production par le propriétaire. `supabase link` puis `migration list --linked` : 8 historiques appliquées, les 9 de la refonte en attente, rien d'autre. Commit recetté : `ef088ad`, arbre propre hors ce journal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2. Geler                        | **fait**                    | Samsung gelé à **01 h 00** (30 nov.) ; l'autre personne prévenue de ne plus ouvrir l'app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 3. Sauvegarder                  | **faite**                   | Archive `app-reserve-2026-11-30T00-02-22Z-1e97a3f1.json.gz.gpg` (SHA-256 `ddbb079f…fa67`) dans `%USERPROFILE%/Sauvegardes/sacre-bleu/2026-11-30` : 8 migrations appliquées, les 9 de la refonte en attente, 13 tables. `backup:verify` OK ; extraction dans `…/2026-11-30-extraction` (en clair, à supprimer à l'étape 9). Copie sur un second support : à faire par le propriétaire.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 4. Répéter                      | **faite**                   | `rehearse.mjs` sans `--patch` (le script `.tmp/phase1-recategorize.sql` n'est pas appliqué en production par cette liste ; les 28 produits « Autres » seront « Sans catégorie »). Copie importée conforme aux 13 empreintes. Totaux identiques avant/après : 2 comptes, 1 réserve, 2 membres, 47 produits, 47 lignes de stock, somme des quantités 57, 9 à zéro, 3 avec seuil, 47 avec code, 46 avec image OFF, 1 photo, 0 ligne de courses, 399 reçus, 78 scans. Écarts attendus : catégories (Féculents 12, Conserves 6, Légumineuses 1 vers leur clé ; Autres 28 vers sans catégorie ; 18 catégories créées), invitations (1, table supprimée), 0 marque, 0 code supplémentaire. pgTAP 456/456 sur la copie. App locale (mot de passe de répétition posé sur la copie seulement) : Stock (47 produits, groupés), Courses (vide, cohérent : aucun produit sous son seuil), fiche d'un produit ; aucune erreur, aucune écriture (reçus toujours 399). La pile locale contient des données réelles : `npm run db:reset` à l'étape 9. |
| Point d'arrêt 2                 | **franchi**                 | Totaux montrés vers 01 h 10 ; « go » explicite du propriétaire dans le chat.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 5. Pousser la base              | **faite** (30 nov.)         | `migration list` (8 + 9 en attente), `db push --dry-run` (les 9, aucune graine ni rôle), `db push --linked` OK, `functions deploy product-lookup` OK, `migration list` : 17/17 appliquées.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 7. Relever les totaux           | **faite** (avant l'étape 6) | `db query --linked -f scripts/backend/rehearsal-totals.sql` : totaux de la production **identiques** à ceux de la répétition après migration, aucun écart.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 6. Déployer le front            | en cours                    | Commit des docs puis `git push origin refonte` (aperçu), contrôle de l'aperçu sans écriture, puis fusion `refonte` → `main` (déploiement de production).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 8 et 9                          | à faire                     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Les modifications de ce journal restent dans l'arbre de travail (non commitées) jusqu'à l'étape 6 : aucun `git push` avant le `db push`, sinon Pages construirait un aperçu du nouveau front branché sur l'ancien schéma.

Durée prévue : environ 1 h 30, dont 30 minutes d'attente (sauvegarde, répétition). Les deux téléphones restent sans écriture de l'étape 2 à l'étape 8.

## La veille

- [ ] Recette Samsung de la phase 4 faite et consignée ([RECETTE.md](RECETTE.md), [PHASE4.md](PHASE4.md)).
- [ ] Toutes les suites vertes sur `refonte` au dernier commit (`npm test`, `typecheck`, `build`, `format:check`, pgTAP, concurrence, API, `npm run test:e2e`).
- [ ] Sur le PC : Docker Desktop, la CLI Supabase connectée (`npx supabase login`), GnuPG 2.4+, un dossier privé **hors du dépôt** pour l'archive (par exemple `D:\Sauvegardes\sacre-bleu\2026-12-xx`), une phrase de passe neuve notée hors du PC.
- [ ] Cloudflare Pages, projet de Sacré bleu : commande de build `npm run build:cloud`, dossier `dist-cloud`, variables `VITE_SUPABASE_URL` et `VITE_SUPABASE_PUBLISHABLE_KEY` présentes pour la **production** et pour les **aperçus** (sans elles, le build échoue ; la politique de sécurité du contenu est générée à partir de l'URL).
- [ ] Les deux mots de passe des comptes de production à portée de main : l'effacement des données du site, à l'étape 8, déconnecte les deux téléphones.
- [ ] Sur chaque téléphone, la pastille d'état de l'ancienne app est vide (aucune demande « à vérifier »).

## 1. Préparer (PC, 5 minutes)

- [ ] `git switch refonte && git status` : propre, au commit recetté. Noter le commit : `__________`.
- [ ] `npx supabase link --project-ref <ref>` sur le projet de production, puis `npx supabase migration list --linked` : les 8 migrations historiques appliquées (`20261026000100` à `20261031000100`), les 9 de la refonte en attente (`20261126000100` à `20261129000300`), **rien d'autre**. Sinon : arrêter et examiner.

## 2. Geler (téléphones, 2 minutes)

- [ ] Fermer l'app sur les deux téléphones (glisser hors des apps récentes). Plus aucun scan ni coche jusqu'à l'étape 8.
- [ ] Heure du gel : `__h__`.

## 3. Sauvegarder (PC, 10 minutes)

- [ ] `npm run backup:cloud -- --project-ref <ref> --destination <dossier privé> --before-refonte` dans un terminal interactif (phrase de passe à l'invite, jamais en argument).
- [ ] `npm run backup:verify -- --archive <archive>` : vérification complète.
- [ ] `npm run backup:extract -- --archive <archive> --destination <dossier privé neuf>` pour la répétition.
- [ ] Noter le nom de l'archive : `__________`. Copier l'archive sur un second support.

## 4. Répéter sur une copie fraîche (PC, 15 minutes)

- [ ] `npm run db:start`, puis `node scripts/backend/rehearse.mjs <extraction>` (avec `--patch <fichier hors Git>` si la répartition des catégories est prête).
- [ ] Totaux avant et après identiques (produits, stocks, somme des quantités, lignes de courses, comptes, membres), chaque différence attendue expliquée ([PHASE1.md](PHASE1.md)) : produits « Épicerie » et « Autres » sans catégorie, invitations supprimées, reçus et scans antérieurs non corrigeables.
- [ ] Sur la copie migrée : `npm run test:db`, puis ouvrir l'app locale (`npm run env:local`, `npm run dev`) avec un compte de répétition et vérifier Stock, Courses, la fiche d'un produit réel.
- [ ] **Si un total diffère sans explication : arrêter ici.** Rien n'a été touché sur le projet hébergé.

## 5. Pousser la base (PC, 5 minutes) — point de non-retour

- [ ] `npx supabase migration list --linked` une dernière fois (même résultat qu'à l'étape 1).
- [ ] `npx supabase db push --linked`, relire la liste annoncée (9 migrations de la refonte), confirmer.
- [ ] `npx supabase functions deploy product-lookup` (le code partagé de la recherche Open Food Facts a changé depuis la production).
- [ ] `npx supabase migration list --linked` : les 17 migrations appliquées.

Retour arrière après cette étape : restauration de l'archive dans un **nouveau** projet ([BACKUP.md](../BACKUP.md)) ; c'est pourquoi l'étape 4 doit être verte.

## 6. Déployer le front (PC, 10 minutes)

- [ ] `git push origin refonte` : Cloudflare Pages construit un **aperçu** branché sur la production (désormais au bon schéma). Ouvrir l'adresse de l'aperçu dans un navigateur du PC, se connecter, vérifier Stock, Courses, une fiche ; **aucune écriture** (pas de scan, pas de coche).
- [ ] Ouvrir la demande de fusion `refonte` → `main`, la fusionner : Pages déploie la production.
- [ ] Dans le navigateur du PC, l'adresse de production affiche la nouvelle interface ; Réglages → À propos montre le commit noté à l'étape 1.

## 7. Relever les totaux (PC, 5 minutes)

- [ ] Lire sur le projet hébergé les mêmes totaux agrégés (`scripts/backend/rehearsal-totals.sql`, comptes seulement, par une fonction temporaire de session) et les comparer à ceux de la répétition : identiques.

## 8. Mettre à jour la PWA sur les deux téléphones (10 minutes)

L'ancienne version ne doit plus jamais s'exécuter : son service worker, sa copie hors ligne et son journal appartiennent à l'ancien schéma.

**Samsung**

- [ ] Chrome → ⋮ → Paramètres → Paramètres des sites → Toutes les sites → l'adresse de Sacré bleu → **Effacer et réinitialiser**.
- [ ] Ouvrir l'adresse dans Chrome : écran de connexion crème et terracotta, avec le sac bleu. Se connecter.
- [ ] Si l'icône installée n'ouvre plus l'app : la désinstaller, puis Chrome → ⋮ → **Installer l'application**. Appui long sur l'icône : « Liste de courses » et « Scanner en retrait ».
- [ ] Réglages → À propos : le commit de l'étape 1.

**iPhone** (si disponible le jour J ; sinon, à sa première ouverture)

- [ ] Réglages → Apps → Safari → Avancé → Données des sites web → l'adresse de Sacré bleu → Supprimer ; supprimer l'icône de l'écran d'accueil.
- [ ] Ouvrir l'adresse dans Safari, se connecter, Partager → **Sur l'écran d'accueil**.
- [ ] La caméra peut demander l'autorisation à chaque lancement de l'app installée : si elle est refusée, le scanner garde « Activer la caméra » et « Saisir un code à la main » ; Stock et Courses marchent sans caméra.

**Les deux**

- [ ] Réglages → Compte et réserve → **Votre prénom** (son initiale apparaît sur les articles ajoutés à la liste).
- [ ] Premier usage réel : scanner un produit connu (« Ajouté · stock N »), l'annuler ; cocher puis décocher une ligne de courses ; l'autre téléphone suit en quelques secondes.

## 9. Nettoyer (PC, 5 minutes)

- [ ] Supprimer l'extraction en clair (étape 3) ; garder l'archive chiffrée et sa phrase de passe, séparément.
- [ ] Retirer le certificat de recette du Samsung et supprimer `%USERPROFILE%\.sacre-bleu-recette` si la recette iPhone n'a plus besoin de la pile locale ([RECETTE.md](RECETTE.md), section 2).
- [ ] Consigner dans DECISIONS.md : date de la bascule, commit, archive (nom seulement), totaux identiques.

## Après la bascule

- **Recette iPhone** (phases 3b et 4) dès que l'iPhone est disponible, sur la pile locale ([RECETTE.md](RECETTE.md)).
- **Outil de sauvegarde** : avant sa prochaine utilisation, l'étendre au nouveau schéma (historique pris en charge et tables dans `backup-plan.mjs`, `restore-import.mjs`, `cloud-audit.sql`) ; `--before-refonte` ne sert qu'au jour J.
- **Phase 5** : même procédure, même liste, avec ses propres migrations.
