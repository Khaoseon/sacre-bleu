# Revue produit — phase 3a

Date : 26 novembre 2026 · branche `refonte` (après la phase 2) · aucun fichier de l'app modifié.

Ce document dit comment je concevrais Sacré bleu pour deux personnes qui gèrent une réserve commune depuis leurs téléphones. Il part de l'app telle qu'elle est après les phases 0 à 2, des décisions acquises ([DECISIONS.md](DECISIONS.md)) et de l'[audit](AUDIT.md). Les maquettes qui l'illustrent sont dans [maquettes/](maquettes/).

Méthode : parcours de l'app sur le backend en mémoire (`scripts/browser/core-mobile-harness.html` servi par Vite, Chrome en 375 × 812, tactile), écran par écran (stock, fiche, scanner avec saisie d'un code connu, liste de courses, réglages), lecture de `SPEC.md`, `BACKEND.md`, `PHASE2.md` et des captures de l'audit. La caméra réelle, iOS et le son n'ont pas été vérifiés ici.

Coûts : S ≈ ½ à 1 jour, M ≈ 2 à 4 jours, L ≈ 1 à 2 semaines. Phases (nouvel ordre, voir DECISIONS.md) : **3b** système visuel, cadre de l'app et scanner ; **4** liste de courses, « Ranger les courses », page stock, bascule en production ; **5** réglages, réinitialisation du mot de passe, historique, Realtime, accessibilité, performance.

---

## 1. Ce que je veux que l'app soit

Une réserve à deux vit trois moments, et chaque moment a son écran :

| Moment                                   | Geste                                  | Écran                            |
| ---------------------------------------- | -------------------------------------- | -------------------------------- |
| On prend ou on range un produit chez soi | scanner sans réfléchir                 | **Scanner** (ouverture de l'app) |
| On fait les courses                      | lire et cocher d'une main, en marchant | **Courses**                      |
| On revient avec les sacs                 | confirmer d'un coup ce qui entre       | **Ranger les courses**           |

Le **Stock** est l'écran de consultation et de réglage (seuils, catégories, corrections), pas l'écran du quotidien.

Cinq principes guident toutes les propositions :

1. **Le geste avant la saisie.** Scanner, cocher, appuyer sur ±, choisir une icône. Le clavier n'apparaît que si l'on touche un champ texte.
2. **Ce qui est sûr se voit.** Confirmé, en attente, à vérifier, refusé : quatre états, toujours les mêmes mots, la même forme, partout (toast, ligne de stock, bouton). C'est l'invariant de l'app rendu visible.
3. **Le seuil est la donnée centrale.** La liste en dépend : régler un seuil doit être aussi simple que changer un stock.
4. **Le calme.** Rien quand tout va bien. Un seul indicateur quand quelque chose ne va pas. Aucun bruit technique hors de l'écran Diagnostic.
5. **À deux.** On doit pouvoir répondre à « qui l'a ajouté ? » et « c'est déjà pris ? » sans se parler.

---

## 2. Écran par écran

Légende : **Garder**, **Changer**, **Fusionner**, **Supprimer**, **Ajouter**.

### 2.1 Cadre de l'app

| Élément actuel                                    | Verdict   | Ce que je ferais                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Barre du bas Stock · Scanner · À acheter          | Garder    | Trois onglets, **Scanner au centre et plus grand**, c'est l'onglet d'ouverture. Libellé « Courses » plutôt qu'« À acheter » (plus court, couvre la liste et le rangement). Badges : nombre de lignes non cochées sur Courses, nombre de produits « À compléter » sur Stock. |
| En-tête logo + « Sacré bleu » + nom de la réserve | Changer   | En-tête mince sur Stock et Courses (logo 32 px, titre d'écran). **Pas d'en-tête sur le scanner** : la caméra prend tout l'écran. Le nom de la réserve passe dans Réglages (il n'y en a qu'une).                                                                             |
| Statut « Synchronisé » permanent                  | Changer   | **Rien quand tout va bien.** Une seule pastille quand il le faut : « Hors ligne · consultation », « 2 en attente », « 1 à vérifier » (appui : détail et « Reprendre »). Corrige HS-3.                                                                                       |
| Bouton Réglages (roue) dans l'en-tête             | Garder    | Seulement dans l'en-tête du Stock (une cible de 44 px). Ouvre un écran plein, pas une feuille.                                                                                                                                                                              |
| Balayage horizontal entre pages (`usePageSwipe`)  | Supprimer | Il entre en conflit avec le balayage des lignes de courses et la session de scan, et coûte 190 lignes et des tests fragiles. Les onglets suffisent. Réversible si vous y tenez.                                                                                             |
| Toasts                                            | Changer   | Une seule zone, au-dessus de la barre du bas, jamais sur le contrôle qu'on vient de toucher. Un toast porte un état (en attente → confirmé) au lieu d'en empiler deux.                                                                                                      |
| Bandeau de mise à jour (Actualiser / Plus tard)   | Garder    | Même règle de sécurité, présenté comme la pastille d'état.                                                                                                                                                                                                                  |

### 2.2 Scanner

| Élément actuel                                                 | Verdict   | Ce que je ferais                                                                                                                                                                                                                                    |
| -------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bascule Ajouter / Retirer                                      | Changer   | Grande bascule à deux positions, **à portée de pouce** (bas de l'écran, au-dessus de la barre). En Retrait, **tout le cadre caméra change de couleur** et un libellé « Retrait » reste affiché dans l'image : on ne peut pas l'oublier (SC-7).      |
| Bouton « Activer la caméra »                                   | Changer   | La caméra se relance seule à l'ouverture et au retour sur l'onglet si la permission est accordée. Le bouton ne reste qu'au premier lancement et après un refus ; son appui déverrouille aussi le son.                                               |
| Carte résultat, « Continuer à scanner », « Scanner à nouveau » | Supprimer | Remplacés par le toast de scan (ci-dessous). La caméra ne se met jamais en pause et garde sa taille (SC-1, SC-2, SC-4).                                                                                                                             |
| Stepper ± sur le résultat                                      | Fusionner | Devient la puce « ×N » du toast : elle compte les présentations du même produit et, touchée, propose 1, 2, 3, 4, 6, 12 (correction absolue `adjust_scan`, déjà en base).                                                                            |
| « Annuler »                                                    | Garder    | Dans le toast. Annule tout le groupe ×N. Désactivé pendant l'envoi (`view.scanPending`), avec le libellé « Envoi… » plutôt qu'un bouton grisé muet.                                                                                                 |
| Lampe                                                          | Garder    | Bouton rond dans l'image, seulement si l'appareil la propose (déjà détecté par `camera.ts`). Utile dans un placard.                                                                                                                                 |
| Saisie manuelle d'un code                                      | Garder    | Petit bouton « Saisir un code » dans l'image ; le clavier ne s'ouvre qu'à cet appui. Pour les étiquettes abîmées.                                                                                                                                   |
| Indicateur OFF, « Diagnostic du scanner »                      | Supprimer | Déplacés dans Réglages → Diagnostic (SC-8).                                                                                                                                                                                                         |
| Formulaire produit inconnu                                     | Supprimer | Remplacé par la boîte « À compléter » (2.3).                                                                                                                                                                                                        |
| —                                                              | Ajouter   | **Retour multisensoriel** : flash du bord (couleur du mode), deux sons courts distincts pour Ajout et Retrait, un troisième plus doux pour « inconnu », vibration sur Android. Le visuel suffit seul (iOS sans vibration, téléphone en silencieux). |
| —                                                              | Ajouter   | **Compteur de session** discret (« 7 scans ») qui ouvre la liste des mouvements de la session. Seul le dernier reste annulable (règle de correction du serveur) ; les autres se corrigent depuis le stock.                                          |

### 2.3 Boîte « À compléter »

N'existe pas encore (ni en base ni à l'écran).

- **Où** : une carte en tête du Stock (« 2 produits à compléter »), le badge de l'onglet Stock, et un lien depuis le toast « inconnu ».
- **Création au scan** : le produit est créé tout de suite (Ajout : stock +1 ; Retrait : stock 0, rien n'est retiré, le toast le dit). Le nom vient d'Open Food Facts s'il existe, sinon le produit s'affiche « Sans nom » avec son code. Le toast passe de « Recherche… » au nom trouvé sans bloquer la session.
- **Compléter** : la fiche s'ouvre sans focus. Trois choses à donner, dans cet ordre : la **catégorie** (grille de 18 icônes, un appui, sans clavier), le **seuil** (stepper, « Ne pas surveiller » par défaut), le **nom** si OFF n'en a pas donné. « C'est bon » retire le produit de la boîte.
- **Associer à un produit existant** : quand un produit change d'emballage, son nouveau code arrive en inconnu. Un bouton « C'est un produit que j'ai déjà » propose les produits de la même catégorie et y reporte le code et le stock (N6).
- **Backend (3b)** : une colonne `products.incomplete boolean` (ou un horodatage), un nom nullable tant que le produit est incomplet (contrainte `check`), et une action `complete_product` ; tests pgTAP et contrat comme d'habitude.

### 2.4 Stock

| Élément actuel                                      | Verdict   | Ce que je ferais                                                                                                                                                                                                                             |
| --------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vue « étagère » (2 produits par écran)              | Supprimer | Une seule vue : **liste compacte regroupée par catégorie**, en-têtes collants avec icône et nombre de produits, 8 à 10 produits par écran (ST-4).                                                                                            |
| Vue compacte et son bouton                          | Fusionner | Devient la vue unique ; plus de bouton de vue.                                                                                                                                                                                               |
| Tri « Nom A → Z » / « Modifiés récemment »          | Supprimer | Ordre fixe : catégories dans l'ordre de la réserve, produits par nom, épuisés en bas de leur groupe. « Modifiés récemment » trompe (ST-7) ; l'historique (phase 5) répondra mieux.                                                           |
| Puces de catégories (filtre)                        | Changer   | Les puces **sautent** au groupe au lieu de filtrer, et défilent avec un indice visuel. Un filtre « Sous le seuil » s'ajoute en tête : c'est le seul filtre utile au quotidien.                                                               |
| Recherche                                           | Changer   | Toujours visible, insensible aux accents (déjà le cas). **Sans résultat, elle propose de créer** : « Ajouter « Citrons » au stock » ou « … à la liste » (N7).                                                                                |
| Bouton « + Ajouter » de l'en-tête                   | Supprimer | Les créations passent par le scan ou par la recherche qui crée.                                                                                                                                                                              |
| Ligne : vignette, nom, format, ±                    | Changer   | Vignette 40 px (photo, image OFF ou icône de catégorie), nom, marque · format, **seuil visible** (« seuil 3 ») et marque « sous le seuil », stepper 44 px, delta en attente à côté de la valeur confirmée (déjà en place depuis la phase 2). |
| Saisie directe d'une quantité                       | Ajouter   | Appui sur le nombre : pavé « fixer à N », envoyé comme un delta. Arbitré en **phase 4**.                                                                                                                                                     |
| « Les quantités sont sauvegardées automatiquement » | Supprimer | Faux depuis la phase 2 (elles sont confirmées, pas sauvegardées localement) ; les états par ligne le disent mieux.                                                                                                                           |

### 2.5 Fiche produit

Aujourd'hui : une feuille de détail (stock, « Ajouter aux courses », « Modifier le produit ») qui ouvre une seconde feuille d'édition, avec le seuil caché dans un bloc replié.

- **Fusionner** détail et édition en **une seule fiche** : image, nom, marque et format, catégorie (grille d'icônes), **stock** (stepper, effet immédiat), **seuil** et **cible** côte à côte (« Alerter sous 3 », « Racheter jusqu'à 6 »), code-barres, source OFF repliée, « Ajouter à la liste », « Supprimer » en bas.
- Les steppers agissent tout de suite (comme le stock) ; les champs texte s'enregistrent par un bouton « Enregistrer » qui n'apparaît que s'il y a une modification. Jamais de focus automatique (A-2).
- Photo : « Prendre une photo » avec `capture="environment"` au lieu du champ fichier natif (SC-9).

### 2.6 Liste de courses

| Élément actuel                                   | Verdict   | Ce que je ferais                                                                                                                                                                                          |
| ------------------------------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bandeau « À réapprovisionner » et sa feuille     | Supprimer | La partie automatique est déjà dans la liste (phase 1).                                                                                                                                                   |
| « Parcourir » et champ « Rechercher ou ajouter » | Fusionner | Un seul champ « Ajouter un article » : suggestions du catalogue (ligne liée), sinon article libre ; la catégorie d'un article libre est proposée d'après les fois précédentes, modifiable d'un appui.     |
| Lignes : rond, nom, quantité derrière « 1 ⌄ »    | Changer   | Case 44 px, nom, une ligne de contexte (auto : « stock 1 · seuil 3 » ; manuelle : initiale de qui l'a ajoutée), quantité en clair ; appui sur la quantité : stepper en place. Plus de `<details>` (LC-6). |
| Ordre « non cochés puis cochés »                 | Changer   | **Groupes par catégorie** (ordre de la réserve) ; dans un groupe, les cochées descendent en bas, barrées. On garde le fil du rayon sans perdre ce qui est déjà dans le caddie.                            |
| Balayage pour supprimer                          | Garder    | Balayage = « Ignorer jusqu'au réassort » (ligne auto) ou « Supprimer » (ligne manuelle), avec un équivalent clavier dans le menu de la ligne.                                                             |
| « Effacer les cochés »                           | Changer   | Rangé dans le menu de l'écran : l'action principale devient « Ranger les courses ».                                                                                                                       |
| Note « Un scan en mode Ajouter réduit… »         | Supprimer | Plus vraie depuis la phase 1.                                                                                                                                                                             |
| —                                                | Ajouter   | **Barre « Ranger les courses (N) »** collée en bas dès qu'une ligne est cochée.                                                                                                                           |
| —                                                | Ajouter   | **Mode magasin** : l'écran reste allumé tant que la liste est affichée (Wake Lock), lignes un peu plus hautes (N11).                                                                                      |

### 2.7 Ranger les courses

Nouveau (le backend `put_away` existe depuis la phase 1).

- Ouvert depuis la barre de la liste. Il reprend **les lignes cochées** : pour chaque produit, la quantité de la liste préremplie, un stepper, et « avant → après » (« 1 → 4 »).
- **« Pas trouvé »** sur une ligne : elle sort du rangement et reste dans la liste, décochée (N12).
- Un article libre est affiché « quitte la liste, pas de stock » ; plus tard, « Associer à un produit » (phase 5 au plus tôt).
- Un seul bouton « Ranger N produits » → état **« Rangement… »** → toast confirmé « 6 produits rangés » seulement au reçu. Une seule transaction, une seule révision (déjà testé en base).
- Pas d'« Annuler » après coup : l'écran lui-même est la confirmation. Une erreur rend l'écran tel quel, quantités conservées.

### 2.8 Réglages

| Élément actuel                            | Verdict   | Ce que je ferais                                                                                                                              |
| ----------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Langue                                    | Garder    |                                                                                                                                               |
| Trois thèmes nommés (Sauge, Maison, Nuit) | Changer   | **Le thème suit le téléphone** (décision) ; un réglage « Clair / Sombre / Comme le téléphone ». Un seul système visuel décliné en deux modes. |
| « Dernière synchronisation » + Actualiser | Fusionner | Dans Diagnostic. La pastille d'état suffit au quotidien.                                                                                      |
| « Compte et réserve » replié              | Changer   | Section claire : compte connecté, déconnexion, changer le mot de passe, nom de la réserve.                                                    |
| Version, « Vérifier les mises à jour »    | Fusionner | Dans « À propos » avec les crédits (logo d'Eloane Roure, données OFF).                                                                        |
| « Diagnostic d'affichage »                | Changer   | Devient **Diagnostic** : scanner (capacités, temps de décodage, 50 derniers événements), synchro, version, bouton « Copier le rapport ».      |
| —                                         | Ajouter   | **Catégories** : renommer, réordonner, changer l'icône (décision phase 1, pas encore d'écran).                                                |
| —                                         | Ajouter   | **Export JSON** (déjà en code), au même endroit.                                                                                              |

### 2.9 Connexion, hors ligne, première fois

- **Connexion** : garder e-mail + mot de passe, un écran calme avec le logo ; « Mot de passe oublié ? » en phase 5.
- **Hors ligne** : une pastille, les boutons d'écriture restent visibles mais un appui explique « Hors ligne : consultation seulement » au lieu d'être grisés sans raison.
- **Réserve vide** : le scanner dit « Scannez votre premier produit » ; le stock vide renvoie au scanner (N21).

---

## 3. Les décisions acquises, concrètement

| Décision                                | Comment je la concrétise                                                                                                                                                                                                                                                   | Phase |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Scan continu avec bascule Ajout/Retrait | Caméra plein écran qui ne s'arrête jamais ; bascule en bas, mémorisée par appareil ; Retrait teinte tout le cadre et reste écrit dans l'image. À l'ouverture de l'app en Retrait, le libellé pulse une fois (N22). Lectures répétées regroupées en ×N (arbitrage phase 2). | 3b    |
| Toast « Annuler » et « ×N »             | Un toast par produit : « Envoi… » puis « Stock 4 » au reçu ; le même produit revient → ×2, ×3 (ajustement du dernier scan au lieu d'un nouveau scan) ; « ×N » touché → 1, 2, 3, 4, 6, 12 ; « Annuler » annule le groupe. Refus : « Plus de thon en stock, rien retiré ».   | 3b    |
| Boîte « À compléter »                   | Voir 2.3 : création immédiate, nom OFF ou « Sans nom », catégorie par icônes, seuil par stepper, association à un produit existant.                                                                                                                                        | 3b    |
| Liste calculée                          | Lignes auto marquées par leur raison (« stock 1 · seuil 3 »), qui apparaissent et disparaissent avec le stock ; lignes manuelles avec l'initiale de leur auteur.                                                                                                           | 4     |
| Cocher sans toucher au stock            | Cocher barre la ligne et la fait descendre dans son groupe ; la barre « Ranger les courses » rappelle que le stock n'a pas bougé.                                                                                                                                          | 4     |
| « Ranger les courses »                  | Voir 2.7 : lignes cochées préremplies, « avant → après », « Pas trouvé », une transaction, confirmation au reçu.                                                                                                                                                           | 4     |
| 18 catégories                           | Une icône par catégorie (jeu Lucide déjà en dépendance), une teinte douce par catégorie pour les vignettes sans photo, en-têtes de groupe identiques dans le stock et la liste. Écran de réglage en phase 5.                                                               | 3b–5  |
| Ouverture sur le scanner                | L'onglet Scanner est la page d'accueil, la caméra se relance seule si la permission est accordée ; sinon un seul gros bouton. Lien PWA « Liste de courses » pour ouvrir directement la liste au magasin (N16).                                                             | 3b    |
| Thème qui suit le téléphone             | Jetons de couleur clairs et sombres d'un seul système, `prefers-color-scheme` par défaut, réglage manuel conservé ; `theme-color` du manifeste et de la barre d'état suivent.                                                                                              | 3b    |
| Nom et logo conservés                   | Le sac bleu reste l'icône et apparaît dans l'en-tête ; son bleu marine et l'orange de « SACREBLEU » donnent les couleurs d'accent de la maquette libre.                                                                                                                    | 3b    |

---

## 4. Propositions nouvelles

| #   | Proposition                                                                                                                           | Valeur                                                                           | Coût      | Phase                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------- | ---------------------- |
| N1  | **Toast de scan à états** (envoi, confirmé, à vérifier, refusé) avec ×N groupé et quantités rapides 1 à 12                            | Le cœur de la session continue ; rend l'invariant visible au moment où il compte | M         | 3b                     |
| N2  | **Retour multisensoriel** : flash du bord à la couleur du mode, trois sons, vibration Android                                         | On scanne sans regarder l'écran                                                  | S         | 3b                     |
| N3  | **Compteur et journal de session** (« 7 scans », liste des mouvements)                                                                | Vérifier d'un coup d'œil ce qu'on vient de ranger                                | S         | 3b                     |
| N4  | **Pastille d'état unique** (rien quand tout va bien)                                                                                  | Supprime quatre messages redondants (HS-3)                                       | S         | 3b                     |
| N5  | **Catégorie par grille d'icônes** dans « À compléter » et la fiche ; plus tard, catégorie proposée depuis les `categories_tags` d'OFF | Compléter un produit en deux appuis, sans clavier                                | S, puis M | 3b, puis 4             |
| N6  | **Associer un code inconnu à un produit existant** (changement d'emballage)                                                           | Évite les doublons « Penne » / « Penne (nouveau code) »                          | M         | 4                      |
| N7  | **Recherche qui crée** : sans résultat, « Ajouter « X » au stock / à la liste »                                                       | Supprime le bouton « + Ajouter » et le parcours « Parcourir »                    | S         | 4                      |
| N8  | **Filtre « Sous le seuil »** et **jauge** seuil/cible sur chaque ligne de stock                                                       | Voir ce qui va manquer avant que ce soit dans la liste                           | S         | 4                      |
| N9  | **Fiche produit unique** avec seuil et cible en steppers                                                                              | Le seuil devient aussi simple que le stock (ST-3)                                | M         | 4                      |
| N10 | **Auteur des lignes manuelles** (initiale) — colonne `created_by` sur les articles de courses                                         | « Qui a mis ça ? » sans se parler                                                | S         | 4                      |
| N11 | **Mode magasin** : écran allumé (Wake Lock) sur la liste, lignes plus hautes                                                          | Ne plus déverrouiller le téléphone à chaque rayon                                | S         | 4                      |
| N12 | **« Pas trouvé »** dans Ranger les courses                                                                                            | Le produit en rupture reste dans la liste pour la prochaine fois                 | S         | 4                      |
| N13 | **Raccourcis PWA** (appui long sur l'icône Android : « Liste de courses », « Scanner en retrait »)                                    | Ouvrir la liste au magasin sans passer par le scanner ; iOS ne les gère pas      | S         | 3b                     |
| N14 | **Suppression du balayage entre pages**                                                                                               | −190 lignes, plus de conflit avec les gestes des lignes                          | S         | 3b                     |
| N15 | **Partager la liste en texte** (Web Share) pour quelqu'un qui n'a pas l'app                                                           | Envoyer la liste à un tiers qui fait les courses                                 | S         | 5                      |
| N16 | **Premier lancement utile** (« Scannez votre premier produit », stock vide qui renvoie au scanner)                                    | La réserve vide n'est plus une impasse                                           | S         | 3b                     |
| N17 | **Rappel du mode Retrait** à l'ouverture (le libellé pulse une fois)                                                                  | Évite un retrait par erreur le lendemain                                         | S         | 3b                     |
| N18 | **Prévision de rupture** (« au rythme actuel, plus de café dans 5 jours ») à partir de l'historique                                   | Anticiper ; utile seulement après des mois de données                            | L         | écartée pour l'instant |

Je déconseille toujours : une file d'écriture hors ligne (P4, déjà écartée), des listes par magasin (écartées), les animations décoratives qui retardent une confirmation.

---

## 5. Ce que je supprimerais du code en passant

À chaque phase, quand l'écran concerné est refait : `LookupIndicator` et le diagnostic dans le scanner (3b) ; `usePageSwipe` (3b) ; vue étagère, tri par date, bouton de vue (4) ; bandeau et feuille « À réapprovisionner », « Parcourir », `<details>` de quantité (4) ; trois thèmes nommés et `theme.css` (3b) ; les couches CSS par phase (`style.css`, `mobile.css`, `finishing.css`, `motion.css`, `foundations.css`) remplacées par une feuille de jetons et une feuille par composant (3b, DT-5).

---

## 6. Les trois maquettes

Dans [maquettes/](maquettes/), à ouvrir de préférence sur un téléphone ([index.html](maquettes/index.html)) :

- **chaleureux.html** — esprit cuisine : crème, terracotta et sauge, coins très arrondis, Fraunces pour les titres.
- **contraste.html** — moderne et ludique : noir et blanc, vert et rouge francs, bordures épaisses, gros chiffres, bascule de mode en deux énormes boutons.
- **libre.html** — « le ticket » : la réserve tenue comme un ticket de caisse ; la session de scan s'imprime ligne à ligne, le rangement se tamponne.

Toutes montrent le scanner (Ajout, Retrait, toast avec « Annuler » et « ×N », inconnu vers « À compléter »), le stock par catégories, la liste (automatique, manuelle, cochée, par catégorie), « Ranger les courses » et la navigation. Les boutons « Simuler » du scanner ne font pas partie de l'interface : ils remplacent la caméra pendant la revue.
