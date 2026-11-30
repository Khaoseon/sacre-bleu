# Audit de refonte — Sacré bleu

Date : 25 novembre 2026 · branche `codex/invisible-choreography` (commit audité `e14413d`) · audit seul : aucun fichier de l'app modifié, rien de déployé, aucun service hébergé contacté.

Contenu de `docs/refonte/` :

- `AUDIT.md` : ce document.
- `captures/` : 37 captures du parcours mobile (Pixel 7 pour Android, iPhone 15 pour iOS).
- `parcours-playwright.mjs` : le script du parcours, rejouable sur la pile locale.
- `parcours-mesures.json` : les mesures brutes relevées pendant le parcours.

---

## 1. Base de référence (avant toute modification)

Environnement : Windows 11, Node 24.20.0, npm 11.19.0, `npm ci` depuis le lockfile (406 paquets, OK). Docker Desktop démarré en local ; la pile Supabase locale a démarré à partir des images déjà en cache, avec ses 8 migrations déjà appliquées et une base vide.

| Commande                            | Résultat       | Détail                                                                                                                                                                                                     |
| ----------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                          | ✅             | 28 fichiers, 359 tests Vitest et 5 tests node                                                                                                                                                              |
| `npm run typecheck`                 | ✅             |                                                                                                                                                                                                            |
| `npm run build`                     | ✅ avec alerte | chunk principal de 665 kB (190 kB gzip) au-dessus du seuil de 500 kB ; décodeur de 478 kB chargé à la demande ; précache PWA de 1,09 Mo                                                                    |
| `npm run build:cloud`               | ✅             | compile avec `.env.cloud.local`, sans contacter le projet hébergé                                                                                                                                          |
| `npm run format:check`              | ✅             |                                                                                                                                                                                                            |
| `npm run notices:check`             | ✅             |                                                                                                                                                                                                            |
| `npm run test:phone`, `test:backup` | ✅             | 5 et 13 tests                                                                                                                                                                                              |
| `typecheck:7a`, `build:7a`          | ✅             | prototype d'exploration, encore compilé en CI                                                                                                                                                              |
| `npm audit`                         | ⚠️ 4 modérées  | toutes en dépendances de dev (`glob` et `minimatch` via `workbox-build` et `vite-plugin-pwa`) ; 0 en production (`npm audit --omit=dev`)                                                                   |
| `npm run test:db` (pgTAP)           | ✅             | 5 fichiers, 181 assertions                                                                                                                                                                                 |
| `npm run db:lint`                   | ✅             |                                                                                                                                                                                                            |
| `test:db:concurrency`               | ✅             | 10 tests                                                                                                                                                                                                   |
| `test:db:api`, `test:shared`        | ✅             | 1 et 1                                                                                                                                                                                                     |
| Suites navigateur existantes        | ✅ 6/7, ⚠️ 1   | `ui`, `i18n`, `pwa`, `off`, `phase5` et `scanners` passent ; **`test:motion:browser` a échoué au premier lancement** (timeout `dialog[open]`, ligne 243), puis a réussi deux fois de suite → test instable |

Non lancés : `test:themes:browser` (il écrit dans `docs/design/maison/`, donc hors périmètre autorisé), `test:release:browser` et `test:off:edge` (il faut le runtime Edge local, désactivé dans `supabase/config.toml`).

En bref : la base est verte et très testée. Les défauts constatés plus bas relèvent de l'UX et de l'architecture, pas de régressions.

---

## 2. Méthode et limites

- J'ai lu `SPEC.md`, `PLAN.md`, `BACKEND.md`, `TESTING.md`, `SCANNER.md` et tout le code central : `App.tsx`, `Shopping.tsx`, `components.tsx`, `CameraScanner.tsx`, `scanner/camera.ts`, `backend/store.ts`, `usePantry.ts`, `adapter.ts`, `model.ts`, la migration transactionnelle et le schéma.
- Le parcours réel ([script](parcours-playwright.mjs)) tourne sur la **pile Supabase locale** avec Vite en dev et **deux comptes fictifs** (`@example.test`), supprimés à la fin :
  - « Android » : Chrome avec le profil Playwright `Pixel 7` (412×839, tactile, `isMobile`) ;
  - « iPhone » : Chrome avec le profil `iPhone 15` (393×659, user agent iOS, tactile) ;
  - 320 px : profil `Galaxy S9+` réduit à 320×640.
- La caméra est simulée par `--use-fake-device-for-media-stream`. Le **décodeur ZXing est remplacé par un décodeur factice** qui renvoie un code piloté par le script, comme dans `scripts/browser/two-scanners.integration.mjs`. Toute la chaîne applicative est donc réelle (reconnaissance, pause, RPC, instantané), mais pas l'optique.
- La latence est simulée : +250 ms sur chaque appel RPC, une valeur réaliste en 4G.

**Non vérifié** (impossible ici) :

- le comportement réel de la caméra sur iOS Safari et en PWA installée sur iPhone (permission redemandée, mise au point, objectif, lampe) ;
- le moteur WebKit : l'émulation « iPhone » utilise le moteur Chrome, et je n'ai pas téléchargé Playwright WebKit pour respecter la consigne « aucun service distant » ;
- le clavier virtuel : je constate le **focus** sur un champ texte, et j'en déduis l'ouverture du clavier sur un vrai téléphone ;
- la vibration et le son sur appareil ;
- le décodage optique réel des codes EAN-8 et UPC-A ;
- le comportement en arrière-plan d'une PWA tuée par l'OS.

---

## 3. Défauts

Gravité :

- **Bloquant** : empêche ou décourage l'usage quotidien prévu.
- **Majeur** : frustration récurrente, risque de données faussées ou coût de maintenance important.
- **Mineur** : finition.

Identifiants par zone : `SC` scan, `ST` stock, `LC` liste de courses, `PA` partage et auth, `HS` hors ligne et synchro, `I` i18n, `A` accessibilité, `PF` performance, `DT` dette technique, `T` tests, `SD` scripts et dossiers inutiles, `SE` sécurité.

### 3.1 Bloquants

**SC-1 — Impossible d'enchaîner les scans.** _Constaté._

- Après chaque lecture réussie, la caméra se met en « Lecture en pause » jusqu'à un appui sur « Continuer à scanner ».
- Mesure : avec le résultat Penne affiché, présenter le Thon pendant 1,5 s ne change rien (stock 1 → 1) ; il passe à 2 seulement après l'appui sur « Continuer ».
- Preuve : [22](captures/22-android-scan-enchainement-bloque.jpg), [20](captures/20-android-scan-resultat-stable.jpg). Dans le code, `paused` inclut `scanHeld` ([App.tsx:1035-1043](../../src/App.tsx)), et le bouton « Continuer » le relâche ([App.tsx:1161-1182](../../src/App.tsx), `continueScanning` à [App.tsx:219](../../src/App.tsx)).
- Piste : un mode « session continue ». Le résultat devient un toast non bloquant ; on garde le verrou de présentation de `ScanRecognition` (une présentation = une intention), mais on ne met plus la caméra en pause.

**SC-2 — La caméra rétrécit après chaque scan.** _Constaté._

- La zone caméra passe de 372×361 px à 372×176 px sur le Pixel 7, et à 353×138 px sur l'iPhone 15.
- Preuve : [19](captures/19-android-scanner-camera.jpg) puis [21](captures/21-android-scan-resultat.jpg), [30](captures/30-iphone-scan-resultat.jpg) ; classe `has-result` sur `.scanner-session` ([App.tsx:1000](../../src/App.tsx)) avec les styles associés.
- Piste : caméra plein écran fixe, et retours affichés en surimpression (toast, pastille).

**SC-3 — Le clavier s'ouvre tout seul pour un produit inconnu, et le formulaire bloque la session.** _Focus constaté, clavier déduit._

- Après la lecture d'un code inconnu, une feuille modale s'ouvre avec le focus sur « Nom du produit ».
- Preuve : [23](captures/23-android-scan-inconnu-formulaire.jpg), mesure `focus: input[name=name]`. Deux causes cumulées : `autoFocus` à [components.tsx:476](../../src/components.tsx), et la modale qui donne le focus au premier `input` à [components.tsx:210-213](../../src/components.tsx).
- Piste : une boîte « À compléter ». Le produit inconnu est créé à partir du nom Open Food Facts (OFF) s'il existe, sinon il est mis de côté, et la session continue. Le clavier ne s'ouvre que quand l'utilisateur ouvre la fiche.

**SC-4 — Deux paquets identiques à la suite : le second n'est pas compté.** _Constaté._

- Après « Continuer », présenter à nouveau le même Thon laisse le stock à 2 au lieu de 3.
- Cause : pendant la pause, la caméra n'observe plus ([camera.ts:207-214](../../src/scanner/camera.ts) appelle `suspend()`), donc la règle « retrait de 1 s » ([model.ts:468-475](../../src/model.ts)) ne voit jamais le produit partir, et le verrou sur le code reste actif.
- Le seul moyen est le lien « Scanner à nouveau ».
- Piste : en session continue, la caméra continue d'observer pendant l'affichage du résultat. On ajoute un bouton « +1 » dans le toast, et un compteur « ×N » quand le même produit revient.

**LC-1 — La liste ne se remplit jamais toute seule.** _Constaté, et conforme à la spec actuelle._

- Avec Penne (seuil 2), Thon (1, seuil 3) et Lait (0, seuil 4), la liste reste vide. Le remplissage passe par un bandeau « N produits à réapprovisionner » puis une feuille avec un bouton par produit.
- Preuve : [12](captures/12-android-courses-vide-malgre-seuils.jpg), [13](captures/13-android-reapprovisionner.jpg) ; la spec dit _« Minimum thresholds suggest entries but never add them automatically »_ ([SPEC.md](../SPEC.md)), voir aussi [model.ts:366-375](../../src/model.ts) et [Shopping.tsx:346-416](../../src/Shopping.tsx).
- Piste : voir la proposition P2 (liste dérivée du stock).

**ST-1 / HS-1 — Les modifications partagées sont strictement sérialisées : les appuis rapides sont perdus.** _Constaté._

- Avec 250 ms de latence, 4 appuis sur « + » espacés de 150 ms donnent : 1 appui accepté, puis 3 boutons désactivés. Résultat : **+1 au lieu de +4**.
- Sans latence (en local), les 4 passent. Sur un vrai réseau mobile, c'est la règle.
- Preuve : [17](captures/17-android-stock-taps-latence.jpg), mesure `rapid-taps-250ms` dans [parcours-mesures.json](parcours-mesures.json).
- Cause, dans [store.ts](../../src/backend/store.ts) :
  - `writable` vaut faux tant que `busy` est vrai (lignes 151-160) ;
  - chaque mutation fait un appel `mutate_reserve` **puis** un appel `get_reserve_snapshot` complet (lignes 319-339) ;
  - pendant ce temps, tous les boutons de l'app passent en `locked`.
- La même cause empêchera aussi de scanner vite.
- Piste : une file locale d'intentions, affichée comme « en attente » et non comme réussie (l'invariant est respecté). Les deltas sont envoyés en lot, et le reçu porte le nouvel état : plus besoin de relire tout l'instantané à chaque fois.

### 3.2 Majeurs

**Scan**

**SC-5 — La caméra s'éteint dès qu'on quitte l'onglet Scanner.** _Constaté._

- Au retour, `data-status=idle` : il faut appuyer de nouveau sur « Activer la caméra ».
- Preuve : [26](captures/26-android-scanner-retour-navigation.jpg) ; `CameraScanner` n'est monté que si `page === 'scanner'` ([App.tsx:1031](../../src/App.tsx)).
- Libérer la caméra quand on quitte l'écran est voulu, mais demander un geste à chaque retour est pénible.
- Piste : relancer automatiquement la caméra en entrant dans le scanner une fois la permission accordée (sur iOS, l'API Permissions est limitée : non vérifié). Le bouton ne reste qu'en cas d'échec.

**SC-6 — Retours de scan trop discrets.**

- Haptique : `navigator.vibrate(45)` ([App.tsx:296](../../src/App.tsx)), qui n'existe pas dans Safari iOS (connu, non vérifié ici).
- Son : aucun.
- Toast : masqué sur l'écran Scanner tant qu'un résultat est affiché ([App.tsx:1400](../../src/App.tsx)).
- Piste :
  - un son court en Web Audio, déverrouillé par l'appui « Activer la caméra » ;
  - la vibration sur Android ;
  - sur iOS, une astuce d'haptique (bascule `<input switch>` d'iOS 18, **non vérifié**) ;
  - un flash visuel (bord vert pour l'ajout, rouge pour le retrait) qui marche partout.

**SC-7 — Le mode Retirer est trop discret pour une action destructive.**

- La bascule reste mémorisée après navigation (vérifié, `aria-pressed=true`) ; seule la couleur du bouton change.
- Preuve : [25](captures/25-android-scan-retrait.jpg).
- Piste : dans la bascule plein écran, mettre une teinte sur tout le cadre caméra en mode Retrait, et une libellé permanent.

**SC-8 — Bruit technique dans l'écran de scan.**

- « OFF · délai vérifié à la recherche », « Diagnostic du scanner » (révision, numéro de version de la réserve) et les codes de démonstration apparaissent dans l'interface utilisateur.
- Preuve : [20](captures/20-android-scan-resultat-stable.jpg) ; [LookupIndicator.tsx:38](../../src/LookupIndicator.tsx), [App.tsx:1233-1243](../../src/App.tsx).
- Piste : déplacer ces informations dans un écran « Diagnostic » sous Réglages.

**Stock**

**ST-2 — Saisir une quantité est fastidieux.**

- Sur un produit existant, le champ quantité est en lecture seule ([components.tsx:493](../../src/components.tsx)). Passer de 2 à 12 demande 10 appuis, chacun avec un aller-retour serveur (voir ST-1).
- Piste : un appui long ou un appui sur le nombre ouvre un pavé « fixer à N », envoyé comme un delta (le serveur reste maître du calcul).

**ST-3 — Le seuil minimum est difficile à régler.**

- Il est caché dans le bloc replié « Informations produit » ([components.tsx:519](../../src/components.tsx)).
- Il est **absent** quand le produit est créé depuis un scan ([components.tsx:566](../../src/components.tsx), `!editor.fromScan`).
- Avec le remplissage automatique demandé, le seuil devient central.
- Piste : un réglage visible sur la fiche et en ligne dans la liste (« alerte sous N »).

**ST-4 — Liste de stock peu dense.**

- En vue « étagère », un écran de 839 px montre 2 à 3 produits, avec de grandes vignettes vides quand il n'y a pas de photo.
- La vue compacte existe mais n'est pas mémorisée : `useState('shelf')` à [App.tsx:124](../../src/App.tsx).
- Preuve : [10](captures/10-android-stock-rempli.jpg), [27](captures/27-iphone-stock.jpg).
- Piste : une liste compacte par défaut, regroupée par catégorie, avec une vignette de 40 px.

**ST-5 — Catégories figées, inadaptées au tri par rayon.**

- Cinq valeurs codées en dur côté client ([model.ts:3](../../src/model.ts)) et contrôlées en base (`check category in (...)`, schéma ligne 34) : Féculents, Conserves, Légumineuses, Épicerie, Autres.
- Rien pour le frais, les surgelés, les boissons, l'hygiène ou l'entretien.
- Piste : une table `aisles` par réserve, ordonnable, et un `aisle_id` sur les produits **et** sur les articles libres.

**Liste de courses**

**LC-2 — Pas de tri par rayon.**

- La liste est affichée dans l'ordre « non cochés puis cochés » ([Shopping.tsx:91-93](../../src/Shopping.tsx)).
- Les articles libres n'ont aucune catégorie.
- Preuve : [28](captures/28-iphone-courses.jpg), [15](captures/15-android-courses-liste.jpg).

**LC-3 — L'état de la liste se désynchronise du stock.**

- Seul un scan en mode Ajouter réduit la liste. Le bouton « + » du stock ne la touche pas ([migration 300](../../supabase/migrations/20261026000300_reserve_transactions.sql), action `stock`).
- Un produit revenu au-dessus de son seuil reste donc dans la liste. Une note dans l'interface tente de l'expliquer ([Shopping.tsx:296-299](../../src/Shopping.tsx)).
- Piste : dans la liste dérivée de P2, la ligne disparaît d'elle-même quand le stock remonte.

**LC-4 — Pas de passage du caddie à la réserve.**

- Cocher ne touche pas le stock : c'est conforme à votre décision (vérifié, stock inchangé après coche, `stock-after-check`).
- Mais il n'existe aucun flux « J'ai rangé les courses » : il faut ensuite scanner ou appuyer sur « + » produit par produit.
- Piste : P3, « Ranger les courses ».

**LC-5 — Effacer N articles cochés coûte 2N allers-retours séquentiels.**

- Une commande `delete_shopping` par article, chacune suivie d'un instantané complet ([store.ts:553-559](../../src/backend/store.ts)).
- Piste : une seule action RPC `clear_checked`.

**Partage et auth**

**PA-1 — Aucune réinitialisation de mot de passe dans l'app.**

- Aucun appel à `resetPasswordForEmail` ou `updateUser` dans `src/`. Un mot de passe oublié bloque l'accès au téléphone concerné.
- C'est une limite documentée dans PLAN.md.
- Piste : un lien magique ou une réinitialisation par email (le flux de confirmation existe déjà).

**Hors ligne et synchro**

**HS-2 — Hors ligne, aucune écriture possible.**

- Hors ligne, tout passe en lecture seule (boutons désactivés, vérifié).
- Preuve : [31](captures/31-android-hors-ligne.jpg), [32](captures/32-android-hors-ligne-courses.jpg).
- Si la réserve se trouve dans une cave ou un cellier mal couvert, scanner est impossible.
- Piste : P4, une file d'attente hors ligne (les UUID d'intention idempotents existent déjà).

**HS-3 — Quatre messages pour un seul état « hors ligne ».**

- On voit à la fois : le statut en en-tête, le texte « Hors ligne · consultation uniquement. », un encadré avec « Actualiser », et un **toast rouge d'erreur**.
- Preuve : [31](captures/31-android-hors-ligne.jpg) ; [App.tsx:769-784](../../src/App.tsx) et [App.tsx:281-285](../../src/App.tsx).
- Piste : un seul indicateur d'état, sans rouge pour un état normal.

**HS-4 — Le journal des intentions incertaines vit en `sessionStorage`.**

- Voir [Root.tsx:714](../../src/Root.tsx). Si l'OS tue la PWA pendant une écriture incertaine (fréquent sur iOS), le journal disparaît. L'utilisateur peut alors refaire l'action avec un nouvel UUID, d'où un risque de double comptage.
- _Déduit du code, non reproduit sur appareil._
- Piste : `localStorage` ou IndexedDB, isolé par compte et par réserve, purgé à la déconnexion (c'est déjà fait pour le cache).

**HS-5 — Synchronisation par sondage complet toutes les 5 s.**

- Mesure : 6 appels `get_reserve_snapshot` en 30 s pour une réserve de 5 produits, soit 19,8 ko ; environ 500 octets par produit.
- Extrapolation à 200 produits (non mesurée) : environ 100 ko toutes les 5 s, soit environ 70 Mo par heure d'app ouverte.
- La propagation vers l'autre téléphone a pris 1,9 s (mesuré).
- Code : [usePantry.ts:11](../../src/backend/usePantry.ts).
- Piste : sonder seulement la révision (`select revision`) et ne télécharger l'instantané que s'il a changé, ou utiliser Supabase Realtime.

**Dette technique**

**DT-1 — `App.tsx` est un composant monolithique.**

- 1 784 lignes, 36 `useState`, 14 `useRef`.
- Il gère deux modes (démo locale et réserve partagée) avec des branches `shared ? … : …` partout, et duplique la logique : `commit()` local d'un côté, `store.*` de l'autre.
- Piste : supprimer la démo (P6) et découper par écran avec un store unique.

**DT-2 — La logique dépend du texte des messages.**

- Exemples : `view.completionLabel === 'Produit enregistré.'` ([App.tsx:298](../../src/App.tsx)), `=== 'Produit supprimé.'` ([App.tsx:306](../../src/App.tsx)), `view.notice === 'Article supprimé.'` ([App.tsx:283](../../src/App.tsx)).
- Changer un texte casse le comportement.
- Piste : des événements typés (`{kind: 'productSaved'}`) et des clés de message.

**DT-3 — i18n fondée sur le texte français comme clé.**

- `catalog.ts` fait 2 075 lignes indexées par la phrase française. Les erreurs SQL et du store sont en français puis retraduites par recherche exacte, avec des suffixes bricolés ([i18n/index.ts:97-100](../../src/i18n/index.ts)).
- Il existe aussi des fichiers nommés par phase (`phase7a.ts`, `phase7a2.ts`).
- Piste : des clés sémantiques ; le serveur renvoie des **codes** d'erreur, pas des phrases.

**DT-4 — `mutate_reserve` est recopiée en entier dans trois migrations.**

- Définie dans la migration 300 et redéfinie intégralement dans `product_sources` et `scan_conflict_http`. C'est une fonction de 120 lignes où toute modification se fait par copier-coller.
- Piste : une migration de consolidation, puis une fonction par action (`private.do_add_shopping`, etc.) appelée par un répartiteur mince.

**DT-5 — CSS empilé par couches de phases.**

- `style.css` (2 571 lignes), `ui/mobile.css` (1 046), `finishing.css`, `foundations.css`, `motion.css`, `theme.css` : environ 4 500 lignes et 78 ko.
- Piste : repartir d'une feuille de jetons et de composants.

**Tests**

**T-1 — Test navigateur instable.** `test:motion:browser` a échoué 1 fois sur 3 (voir la section 1). Le dernier commit de la branche (« await native sheet exit before recovery ») montre que cette zone est déjà fragile.

**T-2 — Les tests figent le comportement indésirable.**

- `two-scanners`, `motion`, `polish` et d'autres verrouillent « Continuer à scanner », la pause et les feuilles natives.
- Il faudra les **réécrire**, pas seulement les adapter. Je compte une vingtaine de scripts navigateur et cinq « harnais » HTML dans `scripts/browser/`.

**Scripts et dossiers inutiles**

**SD-1 — Le dépôt pèse 57 Mo, dont 33 Mo de `docs/`.**

- 557 images suivies par Git : captures de phases `docs/design/**`, preuves de mouvement.
- 44 fichiers Markdown, dont un journal de validation de 98 ko, des « HANDOFF » et des « RAPPORT » historiques.
- Piste : archiver hors de l'arbre (l'historique Git les conserve) et garder 4 documents vivants : README, SPEC, ARCHITECTURE, TESTING.

**SD-2 — `explorations/7a/` est un prototype mort encore compilé en CI.**

- 11 Mo dans l'arbre. Il est compilé en CI (`typecheck:7a`, `build:7a` dans [verify.yml](../../.github/workflows/verify.yml)), et des tests y lisent des images (`motion.integration.mjs:511`).
- Piste : le supprimer.

**SD-3 — Outillage d'une publication open source qui n'aura pas lieu.**

- `package.json` contient 50 scripts.
- Sauvegarde administrateur chiffrée : `scripts/backend/cloud-backup.mjs`, `backup-*`, `restore-*`, 4 fichiers SQL d'audit Cloud.
- Configuration « instance indépendante » (`instance-config`, `instance-init`).
- `config/` contient quatre jeux de configuration historiques ; `THIRD_PARTY_NOTICES` et `notices:*`, `RELEASE.md`, `SECURITY.md`, `CONTRIBUTING.md`, et un modèle de PR.
- C'est utile pour une publication publique, inutile pour un usage privé à deux.
- Piste : supprimer, en gardant un export JSON simple (voir P7).

**SD-4 — Dossiers locaux lourds, ignorés par Git mais présents.**

- `.tmp/` (84 Mo, environ 50 scripts et images d'audits passés), `.tools/` (55 Mo, `gh.zip`), `dist/` et `dist-cloud/`.
- Sans risque pour Git, mais bruyant. Piste : nettoyage manuel, à faire vous-même ou à me confier explicitement.

### 3.3 Mineurs

**Scan**

**SC-9 — Le champ photo est un `input type=file` natif.**

- Pas d'attribut `capture` ([components.tsx:593](../../src/components.tsx)). Le libellé natif « Choose File / No file chosen » reste dans la langue du navigateur ([23](captures/23-android-scan-inconnu-formulaire.jpg)).
- Piste : un bouton « Prendre une photo » avec `capture="environment"`.

**SC-10 — La carte résultat s'affiche grisée pendant la confirmation.**

- Pendant environ 0,5 s en local (plus longtemps sur réseau mobile), la carte « Résultat confirmé » est grisée avec les boutons désactivés, ce qui la rend peu lisible ([21](captures/21-android-scan-resultat.jpg) puis [20](captures/20-android-scan-resultat-stable.jpg)).

**SC-11 — Code spécifique à la démo dans le rendu partagé.**

- `product.id === 'thon' ? Fish : …` ([components.tsx:67](../../src/components.tsx)).
- L'exemple de démo « Thon au naturel » `3019081234567` a une **somme de contrôle EAN invalide** : il ne peut pas être lu à la caméra.

**Stock**

**ST-6 — Le toast « Produit enregistré » recouvre la liste.**

- Il cache le contenu au-dessus de la barre de navigation pendant 5 s ([10](captures/10-android-stock-rempli.jpg)).
- Les filtres de catégories débordent : « Ép… » est coupé sans indice de défilement.

**ST-7 — Tri « Modifiés récemment » trompeur.** Il trie sur `updated_at` du produit, qui change à chaque mouvement de stock : un produit consulté et ajusté remonte, ce qui brouille le tri.

**Liste de courses**

**LC-6 — Contrôles de ligne de liste peu ergonomiques.**

- Quantité et suppression sont cachées derrière un `<details>` « 1 ⌄ » sur chaque ligne ; la suppression se fait aussi par balayage.
- Le bouton « Parcourir » et le champ de recherche se chevauchent fonctionnellement.
- Preuve : [14](captures/14-android-courses-recherche.jpg).

**Partage et auth**

**PA-2 — Impossible de supprimer un compte.**

- `private.requests.actor_id … on delete restrict` empêche de supprimer un utilisateur. Constaté : le nettoyage de mes comptes fictifs a échoué sur cette contrainte de clé étrangère, puis réussi après purge manuelle.
- Les reçus d'idempotence ne sont jamais purgés : une ligne par appui, à vie ([BACKEND.md](../BACKEND.md), « Receipts have no automatic purge »).
- Piste : une purge des reçus de plus de 30 jours, et `on delete cascade`.

**PA-3 — Flux d'invitation lourd pour un besoin déjà satisfait.**

- Il comprend : un lien à fragment, une expiration de 24 h, la reprise d'une invitation incertaine, et un écran « Accepter / Ignorer ».
- Il a fonctionné dans le parcours ([06](captures/06-android-invitation.jpg), [08](captures/08-iphone-apres-connexion.jpg)), mais vos deux comptes sont déjà liés.
- Voir la question Q6.

**i18n**

**I-1 — Bilan i18n.**

- La bascule en anglais fonctionne : écrans et libellés ARIA traduits ([34](captures/34-android-en-courses.jpg)).
- Les contenus utilisateur restent en français, ce qui est voulu (« Ma réserve », noms de produits).
- Petits défauts : libellés génériques genrés (« Ajouter un {nom} » donne « Ajouter un Lentilles vertes », lu par les lecteurs d'écran) ; l'accessible name de l'onglet courses inclut le badge (« À acheter 2 »).

**Accessibilité**

**A-1 — Cibles tactiles trop petites.** Bouton Réglages, poubelle des lignes de courses et croix du toast : 35×44 et 23×44 px, sous le minimum de 44×44.

**A-2 — Focus forcé à l'ouverture de chaque modale.** Il ouvre le clavier même en simple consultation (voir SC-3).

**Performance**

**PF-1 — Bundle principal de 665 kB minifié.** Supabase-js, React et l'ensemble de l'app sont dans un seul chunk ; seul le décodeur est découpé. Acceptable en Wi-Fi, mais le premier chargement en 4G est lent.

**PF-2 — Deux allers-retours par écriture.** `mutate_reserve` puis l'instantané complet, plus un appel `auth.getSession()` avant chaque RPC ([adapter.ts:32](../../src/backend/adapter.ts)).

**Sécurité**

L'ensemble est solide :

- RLS et privilèges explicites, fonctions privilégiées avec `search_path` vide ;
- CSP stricte dans `public/_headers` ;
- `verify_jwt=true` sur les fonctions Edge ;
- aucun secret suivi par Git (`.env*` est ignoré).

Points relevés :

**SE-1 — Données privées en clair sur l'appareil.** Le cache hors ligne en clair dans `localStorage` est documenté et accepté. Il contient les données du ménage, sans secret.

**SE-2 — Clé de projet hébergé dans le répertoire local.** `.env.cloud.local` contient l'URL du projet hébergé et une clé publishable. Elle n'est pas suivie par Git et ce n'est pas un secret, mais elle entre dans la compilation `build:cloud`.

**SE-3 — Photos privées stockées en base.** Elles sont en `bytea` dans Postgres, jusqu'à 40 photos et 20 Mo par ménage, via une fonction Edge dédiée avec un privilège serveur. La surface est importante pour une fonction secondaire (voir P8).

**SE-4 — Dépendances de dev.** 4 vulnérabilités modérées dans les dépendances de dev, sans exposition en production.

---

## 4. Propositions (à trancher)

Coût : S ≈ ½ à 1 jour, M ≈ 2 à 4 jours, L ≈ 1 à 2 semaines de travail assisté.

| #   | Proposition                                                                                                                                                                                                                                                                                                                                                            | Valeur attendue                                                                                        | Coût                      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------- |
| P1  | **Scanner « session continue ».** Caméra plein écran, bascule Ajout/Retrait persistante, chaque lecture agit tout de suite. Toast avec « Annuler » et « +1 ». Compteur ×N quand le même produit revient. Flash de bord, son, vibration sur Android. On garde la règle « une présentation = une intention » de `ScanRecognition`, mais la caméra continue d'observer.   | Corrige SC-1 à SC-6, le cœur de votre frustration                                                      | M                         |
| P2  | **Liste dérivée du stock.** Les produits sous leur seuil apparaissent **d'office**, calculés et non stockés : `à acheter = seuil − stock` (ou `cible − stock`, voir Q2). Les articles manuels (libres ou liés) s'ajoutent par-dessus. Un article automatique « ignoré » reste masqué jusqu'à ce que le stock remonte. Plus de désynchronisation possible (LC-1, LC-3). | Remplissage automatique fiable, sans lignes fantômes ni double comptage                                | M                         |
| P3  | **« Ranger les courses ».** Les articles cochés forment un « caddie ». Au retour, un écran récapitule chaque article avec une quantité préremplie, modifiable avec + et −. Une seule validation applique tout en **une seule transaction**, puis vide le caddie.                                                                                                       | Votre règle « je décide ce qui entre en réserve », en 10 secondes au lieu de N scans                   | S–M                       |
| P4  | **File d'écriture hors ligne (outbox).** Les intentions sont mises en file dans IndexedDB avec leur UUID et rejouées dans l'ordre au retour du réseau. Le serveur reste maître : un refus métier est montré explicitement. Affichage « 3 en attente », jamais « réussi ».                                                                                              | Scanner sans réseau. Corrige aussi ST-1 (appuis rapides) et HS-4                                       | M–L                       |
| P5  | **Appuis groupés plutôt que verrou global.** Sans aller jusqu'à P4 : les appuis sont agrégés localement pendant 400 ms, puis envoyés en un delta ; le reçu RPC renvoie l'état de la ligne modifiée, et l'instantané complet n'est plus relu.                                                                                                                           | Corrige ST-1 avec peu de code ; inutile si P4 est retenu                                               | S                         |
| P6  | **Supprimer le mode démo.** Il double tous les chemins d'`App.tsx` (DT-1) ; vous êtes les deux seuls utilisateurs. Supprimer aussi `demo.ts`, `storage.ts` (côté démo) et les codes d'exemple.                                                                                                                                                                         | Environ −30 % de code front, bien plus simple à tester                                                 | S                         |
| P7  | **Alléger l'outillage.** Supprimer `explorations/`, l'outillage de sauvegarde chiffrée et d'audit Cloud, `instance:*`, les `notices`, les docs historiques et les 557 captures. Remplacer la restauration JSON transactionnelle par un export JSON simple (plus une restauration en cas d'urgence via SQL local).                                                      | Dépôt d'environ 57 Mo à moins de 10 Mo, environ 15 scripts au lieu de 50, une CI plus rapide           | S                         |
| P8  | **Photos privées : les retirer ou les simplifier.** Garder les images OFF ; pour une photo personnelle, passer à Supabase Storage avec RLS, ou supprimer la fonctionnalité.                                                                                                                                                                                            | Retire une fonction Edge privilégiée et environ 1 000 lignes                                           | S (retrait) / M (Storage) |
| P9  | **Rayons personnalisables.** Une table `aisles` par réserve, ordonnable par glisser-déposer, dans l'ordre de votre magasin. Rayon par produit **et** par article libre. Remplace les 5 catégories codées en dur.                                                                                                                                                       | Tri par rayon exact (LC-2, ST-5)                                                                       | M                         |
| P10 | **Synchronisation légère.** Sonder la révision seule (quelques octets), ou Supabase Realtime (désactivé aujourd'hui), avec un instantané seulement en cas de changement.                                                                                                                                                                                               | Données mobiles divisées par 50 ou plus ; propagation quasi instantanée avec Realtime                  | S                         |
| P11 | **Codes d'erreur serveur et i18n par clés.** `mutate_reserve` lève des codes (`STOCK_INSUFFICIENT`…) et le client les traduit. Le catalogue est réindexé par clés.                                                                                                                                                                                                     | Supprime DT-2 et DT-3, et les traductions fragiles                                                     | M                         |
| P12 | **Consolider le backend.** Une migration de base unique (l'historique hébergé est préservé par une migration « squash » appliquée avec précaution). Une fonction privée par action, des reçus purgés à 30 jours, la suppression de compte rendue possible.                                                                                                             | Maintenabilité (DT-4, PA-2)                                                                            | M                         |
| P13 | **Stock compact et réglages en ligne.** Liste compacte par rayon, nombre modifiable directement (pavé « fixer à N »), seuil visible, recherche toujours accessible.                                                                                                                                                                                                    | Corrige ST-2 à ST-4                                                                                    | M                         |
| P14 | **Boîte « À compléter ».** Les produits inconnus scannés sont créés avec le nom OFF quand il existe, sinon marqués « sans nom » avec leur code. On les complète plus tard, au calme.                                                                                                                                                                                   | Le scan n'est plus jamais bloqué par un formulaire (SC-3)                                              | S–M                       |
| P15 | **Connexion par lien magique et réinitialisation.** Remplace le mot de passe exigeant de 12 caractères.                                                                                                                                                                                                                                                                | Corrige PA-1 ; plus simple sur deux téléphones                                                         | S                         |
| P16 | **Historique des mouvements.** Un journal « qui a fait quoi » lisible, construit à partir des reçus existants : « Hier, Android : +2 Penne ».                                                                                                                                                                                                                          | Lever les doutes à deux (« qui a pris le dernier lait ? ») ; coût faible car les données existent déjà | S                         |

Ce que je déconseille :

- La réécriture complète du backend : le socle RPC, RLS et idempotence est bon et très testé. Je propose de le consolider.
- Une mise à jour optimiste non signalée : elle violerait votre invariant. P4 et P5 affichent explicitement l'état « en attente ».

Points où je nuance vos décisions :

1. **« Chaque scan agit immédiatement. »** D'accord, avec une condition : garder le verrou de présentation (un produit laissé devant l'objectif ne doit pas compter 10 fois) et prévoir « +1 » ou « ×N » pour les paquets identiques. Sinon, le passage SC-4 revient sous une autre forme.
2. **« Pas de clavier. »** Un code inconnu sans fiche OFF a forcément besoin d'un nom un jour. Je propose de différer la saisie (P14) plutôt que de l'interdire.
3. **« Remplissage automatique. »** Je recommande une liste **calculée** (P2) plutôt qu'une écriture automatique de lignes en base. Sinon il faut gérer « supprimé par l'utilisateur mais toujours sous le seuil », les doublons, et la ligne qui ne disparaît plus quand le stock remonte.

---

## 5. Découpage en phases

Chaque phase se livre sur sa propre branche, se termine par une démonstration sur vos deux téléphones, et doit garder **verts** `npm test`, `npm run typecheck`, `npm run build` et `npm run format:check`. Un critère « par test » désigne un test nouveau ou réécrit, nommé dans la phase.

### Phase 0 — Nettoyage et fondations (S)

Objectif : un dépôt allégé et un harnais de test fiable avant de toucher à l'UX.

- Suppressions de P6 et P7 (et de P8 si vous le validez). Remplacer le test instable `motion` par des tests déterministes.
- Ajouter un script de parcours mobile reproductible (base : `docs/refonte/parcours-playwright.mjs`) et l'installation de Playwright WebKit.

Critères :

- `git ls-files | wc -l` inférieur à 250 ;
- taille de l'arbre suivi inférieure à 10 Mo (`git ls-files -z | xargs -0 du -ch | tail -1`, l'historique n'est pas réécrit) ;
- `npm run` liste au plus 20 scripts ;
- la suite navigateur passe **10 fois de suite** (`for i in $(seq 10); do npm run test:e2e || exit 1; done`) ;
- `grep -rn "demo\|explorations" src package.json` ne renvoie rien.

### Phase 1 — Backend consolidé (M)

Objectif : un schéma prêt pour les rayons, la liste dérivée, le rangement et les écritures groupées, sans perdre de données.

- Migration de consolidation : `aisles`, `aisle_id`, `target` optionnel (selon Q2), action `put_away` (rangement transactionnel), `clear_checked`, delta multiple, erreurs codées, purge des reçus, `on delete cascade`.
- Script de migration des 5 catégories existantes vers des rayons.

Critères :

- `npm run db:reset && npm run test:db` vert, avec de nouveaux tests pgTAP pour chaque action ;
- `test:db:concurrency` vert, plus un nouveau test « `put_away` concurrent avec un scan » ;
- `npm run db:types` ne produit aucun diff non commité ;
- une restauration locale d'une copie de la base hébergée (fournie par vous) puis la migration donnent les mêmes totaux de stock (requête de contrôle `select sum(quantity)`).

### Phase 2 — Scanner session continue (M)

Objectif : P1 et P14.

Critères (Playwright avec décodeur factice, Android **et** WebKit) :

- 5 codes différents présentés à la suite sans aucun appui donnent 5 mouvements en base ;
- un même code maintenu 3 s donne 1 seul mouvement ;
- le même code retiré 1,2 s puis représenté donne 2 mouvements ;
- la boîte englobante de la caméra garde la même taille avant et après un scan (écart de 2 px au plus) ;
- `document.activeElement` n'est jamais un champ texte pendant une session ;
- un code inconnu crée une entrée « À compléter » et la session continue ;
- « Annuler » dans le toast rétablit le stock (vérifié en base) ;
- le passage Retrait → Stock → Scanner garde le mode et la caméra se relance seule (si la permission est accordée).

### Phase 3 — Écritures fluides (P5, ou P4 si choisi) (M à L)

Critères, avec 250 ms de latence simulée :

- 6 appuis sur « + » en 1 s donnent +6 en base ;
- la vérification « aucun succès affiché avant reçu » passe : un test intercepte le RPC et vérifie l'état « en attente » ;
- avec P4 : 10 scans hors ligne (`context.setOffline(true)`), puis le retour du réseau, donnent +10 sans doublon, même en rejouant deux fois l'outbox ;
- l'intention incertaine survit à un rechargement de page (stockage local, et non `sessionStorage`).

### Phase 4 — Liste de courses repensée (M)

Objectif : P2, P3 et P9.

Critères :

- passer un produit sous son seuil le fait apparaître dans la liste sans action ;
- le remonter au-dessus le fait disparaître ;
- un article automatique ignoré ne réapparaît pas avant d'être remonté puis redescendu ;
- l'ordre affiché suit l'ordre des rayons ;
- cocher ne change pas le stock (assertion en base) ;
- « Ranger » 3 articles avec des quantités modifiées produit exactement ces deltas en **une** révision de réserve ;
- l'autre téléphone voit le changement en moins de 6 s (ou moins de 1 s avec Realtime).

### Phase 5 — Stock, réglages et finitions (M)

Objectif : P13, P10, P11, P15 et P16, plus l'accessibilité.

Critères :

- aucune cible interactive sous 44×44 px (script de mesure du parcours) ;
- aucun débordement horizontal à 320 px ;
- 0 erreur console ;
- sondage au repos inférieur à 1 ko pour 30 s ;
- `grep -rn "=== '.*\.'" src` (comparaisons de messages) ne renvoie rien ;
- un test vérifie que toutes les clés i18n existent dans les deux langues ;
- le chunk principal pèse moins de 450 kB minifié.

### Stratégie de test sur un vrai iPhone

1. **Sans Mac**, l'inspecteur Safari n'est pas disponible. Je propose :
   - un **écran Diagnostic** intégré (Réglages → Diagnostic) qui affiche le mode d'affichage (onglet ou PWA), les capacités de la caméra (`getCapabilities` : mise au point, lampe, zoom), les résolutions obtenues, le temps de décodage moyen, l'état de la permission, la prise en charge des vibrations et de l'audio, et les 50 derniers événements du scanner ;
   - un bouton « Copier le rapport », que vous me collez.
2. **Accès HTTPS au téléphone** :
   - soit en réseau local via le `phone:serve` existant, avec un certificat de confiance installé sur l'iPhone, branché sur la pile Supabase **locale** ;
   - soit, avec votre autorisation, un **déploiement de prévisualisation** Cloudflare Pages par branche, branché sur un **projet Supabase de recette** distinct (jamais la production).
3. **Une recette scénarisée de 15 minutes** à chaque phase, dans `docs/refonte/RECETTE.md` à écrire : Safari onglet **et** PWA installée, 10 scans enchaînés, codes EAN-8 et UPC-A réels, paquet identique ×3, lampe, passage en arrière-plan puis retour, perte de réseau, son et retour haptique. Pour chaque point : OK, KO ou capture.
4. Playwright WebKit en CI comme filet automatique (moteur seulement : ni iOS ni caméra réelle).

---

## 6. Questions ouvertes (par priorité)

1. **Réseau dans la pièce de la réserve.** Le signal mobile ou le Wi-Fi est-il fiable là où vous scannez ? La réponse décide entre P4 (file hors ligne, environ une semaine) et P5 (groupage simple, une demi-journée).
2. **Quantité à acheter.** Quand un produit passe sous son seuil, faut-il acheter de quoi revenir **au seuil** (seuil − stock) ou jusqu'à une **cible** distincte (par exemple seuil 2, cible 6) ? La réponse change le schéma de la phase 1.
3. **Rayons.** Un seul magasin habituel avec un ordre fixe, ou plusieurs magasins dont l'ordre varie ? Le second cas demande des listes d'ordre par magasin.
4. **Rangement.** Au retour des courses, voulez-vous l'écran récapitulatif P3, ou préférez-vous scanner chaque article (le caddie servant alors seulement de mémo) ? Les deux sont possibles ; P3 change le backend (`put_away`).
5. **Données hébergées actuelles.** Combien de produits et d'articles, à peu près, et puis-je obtenir une **copie locale** (dump) pour répéter la migration de consolidation ? Sans elle, la phase 1 doit rester rétrocompatible, ce qui est plus coûteux.
6. **Fonctions à supprimer.** Je vous propose de supprimer d'un bloc : le mode démo, les photos privées, l'invitation par lien, la restauration JSON transactionnelle, et l'outillage de publication et de sauvegarde administrateur. Y en a-t-il une que vous utilisez réellement ?
7. **Déploiement de test.** M'autorisez-vous, dans une phase ultérieure, à créer un déploiement de prévisualisation et un projet Supabase de recette pour tester sur l'iPhone ? Sinon : HTTPS en réseau local uniquement.
8. **Connexion.** Lien magique par email (P15) à la place du mot de passe : oui ou non ? La réponse change l'écran d'accueil et la gestion des sessions longues sur les deux téléphones.
