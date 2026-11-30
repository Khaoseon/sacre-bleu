# Recette sur téléphone — phases 3b et 4

Phase 4 (29 novembre 2026) : la recette se fait sur le **Samsung** (sections 1 à 3 bis) ; la recette iPhone a lieu **après la bascule**, dès que l'iPhone est disponible (DECISIONS.md). Pour la phase 4 : refaire en régression les points 1, 2, 4, 7, 9 et 14 de la section 3, puis la section 3 bis.

Une recette d'environ 15 minutes sur nos deux téléphones : l'iPhone (Safari en onglet, puis la PWA installée) et le Samsung (Chrome, puis la PWA). L'app est servie par le PC en réseau local et branchée sur la **pile Supabase locale** : aucune donnée réelle, aucun projet hébergé ([DECISIONS.md](DECISIONS.md), « Recette sur téléphone »). Pour chaque point, notez **OK**, **KO** (avec une phrase) ou joignez une capture ; en cas de doute, Réglages → Diagnostic → « Copier le rapport », et collez-le dans le chat.

## 1. Préparer le PC (une fois, 10 minutes)

Le PC et les deux téléphones sont sur le **même Wi-Fi**. Docker Desktop est lancé.

1. Trouver l'IP Wi-Fi du PC : `ipconfig`, ligne « Adresse IPv4 » de la carte Wi-Fi (par exemple `192.168.31.8`). Sur chaque téléphone, noter aussi son IP : iPhone, Réglages → Wi-Fi → (i) à côté du réseau ; Samsung, Paramètres → Connexions → Wi-Fi → roue dentée du réseau. Dans la suite, `IP_PC`, `IP_IPHONE`, `IP_SAMSUNG`.
2. Démarrer la pile locale et préparer la recette :

```bash
npm run db:start
```

```bash
npm run phone:cert -- --host IP_PC
```

```bash
npm run phone:build -- --host IP_PC
```

```bash
npm run phone:accounts
```

`phone:cert` crée, **hors du dépôt**, dans `C:\Users\<vous>\.sacre-bleu-recette\` (variable `SACRE_BLEU_RECETTE` pour un autre dossier), une autorité de certification locale et le certificat du PC. Sa clé privée ne quitte jamais ce dossier ; seule `sacre-bleu-ca.crt` va sur les téléphones. L'autorité est **contrainte par nom** (extension critique) : elle ne peut certifier que des adresses IPv4 privées (10/8, 172.16/12, 192.168/16) et aucun nom de domaine ni e-mail ; même volée, elle ne permettrait d'usurper aucun site public. `phone:accounts` crée deux comptes de recette sur la pile locale et affiche leurs mots de passe (aussi dans `comptes.txt`, même dossier) : un compte par téléphone. La réserve de recette est vide : on scanne les vrais produits du placard, les inconnus partent dans « À compléter », c'est voulu.

3. (Facultatif, pour que les codes inconnus reçoivent un nom d'Open Food Facts) dans un second terminal :

```bash
npx supabase functions serve --no-verify-jwt --env-file %USERPROFILE%\.sacre-bleu-recette\functions.env
```

Sans lui, les inconnus sont créés « Sans nom » : la recette reste valable.

4. Lancer le serveur (il ne répond qu'aux deux téléphones) :

```bash
npm run phone:serve -- --host IP_PC --allow IP_IPHONE --allow IP_SAMSUNG
```

Si Windows demande d'autoriser Node.js, cocher **Réseaux privés** uniquement. Le terminal affiche deux adresses : `https://IP_PC:4443/` (l'app) et `http://IP_PC:4080/sacre-bleu-ca.crt` (le certificat à installer).

> **Recette iPhone après la bascule** (décision du 29 novembre 2026). Les phases 3b et 4 sont recettées sur le Samsung ; une **seule recette iPhone couvrira les deux phases**, sur la pile locale, dès que l'iPhone est disponible. L'app est conçue pour rester utilisable si la caméra se comporte mal sur iOS (point 37). Elle doit couvrir au minimum : la caméra dans Safari en onglet **et** dans la PWA installée (points 1, 2, 4, 7, 9, 10, 11) ; l'autorisation de la caméra au lancement de la PWA (iOS peut la redemander à chaque lancement) ; le retour haptique (points 17 et 21) ; l'installation du certificat (section 2) et son retrait après la recette (fin de la section 2).

## 2. Faire confiance au certificat (une fois par téléphone, 3 minutes)

**iPhone**

1. Dans **Safari**, ouvrir `http://IP_PC:4080/sacre-bleu-ca.crt` → « Autoriser » le téléchargement du profil.
2. Réglages → **Profil téléchargé** (en haut) → Installer → code de l'iPhone → Installer.
3. Réglages → Général → Informations → **Réglages des certificats** (tout en bas) → activer « Sacre bleu recette locale » → Continuer. Sans cette étape, Safari refuse la caméra.

**Samsung**

1. Dans **Chrome**, ouvrir `http://IP_PC:4080/sacre-bleu-ca.crt` (le fichier se télécharge).
2. Paramètres → Sécurité et confidentialité → Autres paramètres de sécurité → **Installer depuis la mémoire** → Certificat CA → Installer quand même → choisir `sacre-bleu-ca.crt`.

**Retirer le certificat** (après la dernière recette sur la pile locale, iPhone compris) :

- iPhone : Réglages → Général → **VPN et gestion de l'appareil** → « Sacre bleu recette locale » → **Supprimer le profil** → code de l'iPhone. La confiance accordée dans « Réglages des certificats » disparaît avec lui.
- Samsung : Paramètres → Sécurité et confidentialité → Autres paramètres de sécurité → **Certificats utilisateur** → « Sacre bleu recette locale » → Supprimer.
- PC : supprimer le dossier `%USERPROFILE%\.sacre-bleu-recette` (clé privée de l'autorité comprise).

## 2 bis. Effacer une ancienne recette (une fois par téléphone)

Jusqu'au 26 novembre 2026, `phone:serve` servait sur la **même adresse** `https://IP_PC:4443` le build « cloud », branché sur le **projet hébergé** (la vraie réserve). Un téléphone qui l'a déjà ouvert garde ce vieux service worker : il affiche l'ancienne interface (« Votre stock. », « Synchronisé », « Essayer la démonstration ») et les comptes de recette y sont refusés, puisqu'ils n'existent que sur la pile locale. Avant la première ouverture :

- **Samsung** : Chrome → ⋮ → Paramètres → **Paramètres des sites** → **Toutes les sites** (ou « Données stockées ») → `192.168.31.8:4443` (votre IP_PC) → **Effacer et réinitialiser**. Si une ancienne icône Sacré bleu ouvre cette adresse depuis l'écran d'accueil, la désinstaller.
- **iPhone** : Réglages → Apps → Safari → Avancé → **Données des sites web** → l'IP du PC → Supprimer ; supprimer aussi une ancienne icône de PWA pointant vers cette adresse.

La nouvelle interface se reconnaît à l'écran de connexion crème et terracotta (brun en mode sombre) avec le sac bleu, puis à l'ouverture sur le scanner.

## 3. Scénario (15 minutes, à faire sur chaque téléphone)

Ouvrir `https://IP_PC:4443/`, se connecter avec le compte du téléphone. Préparer cinq produits différents du placard, deux paquets identiques et, si possible, un produit dont le code est abîmé.

| #   | Geste                                                                                                                           | Attendu                                                                                                                                                                                                                  | iPhone onglet | iPhone PWA | Samsung Chrome | Samsung PWA |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ---------- | -------------- | ----------- |
| 1   | Ouvrir l'app                                                                                                                    | Elle s'ouvre sur le scanner. Premier lancement : un bouton « Activer la caméra » ; ensuite la caméra démarre seule                                                                                                       |               |            |                |             |
| 2   | Présenter 5 produits à la suite sans toucher l'écran                                                                            | Un bip et un flash vert par produit ; le toast passe de « Envoi… » à « Ajouté à « À compléter » · stock 1 » (inconnus) ; le compteur dit « 5 scans »                                                                     |               |            |                |             |
| 3   | Laisser un produit devant la caméra 3 s                                                                                         | Compté une seule fois                                                                                                                                                                                                    |               |            |                |             |
| 4   | Le retirer une seconde, le présenter de nouveau ; puis le second paquet identique                                               | Le toast passe à **×2**, puis **×3** ; « Ajouté · stock N » seulement après « Envoi… »                                                                                                                                   |               |            |                |             |
| 5   | Toucher ×3 → choisir 6                                                                                                          | Le stock affiché devient celui du serveur pour 6                                                                                                                                                                         |               |            |                |             |
| 6   | « Annuler » dans le toast                                                                                                       | « Annulation… » puis « Annulé · retiré de « À compléter » » (ou « Annulé · stock N »)                                                                                                                                    |               |            |                |             |
| 7   | Passer en **Retrait**, scanner un produit connu                                                                                 | Tout le cadre est rouge, « Retrait » écrit dans l'image ; son différent ; « Retiré · stock N »                                                                                                                           |               |            |                |             |
| 8   | En Retrait, scanner un produit jamais vu                                                                                        | « Code inconnu · rien n'a été retiré » ; le bouton « À compléter » le met de côté (stock 0)                                                                                                                              |               |            |                |             |
| 9   | Aller sur Stock, puis revenir sur Scanner                                                                                       | Toujours en Retrait ; la caméra repart **sans appui**                                                                                                                                                                    |               |            |                |             |
| 10  | Écran verrouillé 10 s puis déverrouillé (ou passer à une autre app et revenir)                                                  | La caméra repart sans appui                                                                                                                                                                                              |               |            |                |             |
| 11  | Lampe (si le bouton apparaît), « Saisir un code » pour le code abîmé                                                            | La lampe s'allume ; le clavier ne s'ouvre qu'avec « Saisir un code »                                                                                                                                                     |               |            |                |             |
| 12  | Couper le Wi-Fi du téléphone, scanner                                                                                           | Pastille « Hors ligne · consultation » ; le toast dit « Non compté : réserve hors ligne » ; rétablir le Wi-Fi : la pastille disparaît                                                                                    |               |            |                |             |
| 13  | Stock → la carte « À compléter » → un produit : choisir une icône de catégorie, un seuil, un nom ; « C'est bon »                | Aucun clavier à l'ouverture de la fiche ; le produit quitte la boîte                                                                                                                                                     |               |            |                |             |
| 14  | Un autre produit à compléter → « C'est un produit que j'ai déjà » → un produit existant                                         | Le stock passe sur le produit choisi, qui **garde son code** et gagne le nouveau (phase 4)                                                                                                                               |               |            |                |             |
| 15  | Pendant que l'autre téléphone scanne le même produit                                                                            | Les deux stocks convergent en quelques secondes ; aucun mouvement compté deux fois                                                                                                                                       |               |            |                |             |
| 16  | Réglages → Couleurs → Bleu ; basculer le téléphone en mode sombre                                                               | Palette bleue ; l'app suit le mode sombre ; tout reste lisible                                                                                                                                                           |               |            |                |             |
| 17  | Réglages → Diagnostic → « Tester le son et la vibration »                                                                       | Son ; vibration sur le Samsung. **iPhone : sentez-vous un léger retour haptique ?** (expérimental, noter oui/non) Android coupe la vibration en mode **Muet** (comportement du système) : tester en mode Son ou Vibreur. |               |            |                |             |
| 18  | Réglages → Diagnostic → « Copier le rapport »                                                                                   | Le rapport se colle dans une note ; le joindre au compte rendu                                                                                                                                                           |               |            |                |             |
| 19  | Scanner un produit inconnu puis **aussitôt** un produit connu (avec le serveur d'Open Food Facts lancé, étape 1.3)              | Le connu est compté tout de suite (« Ajouté · stock N ») pendant que l'inconnu affiche encore « Recherche sur Open Food Facts… » ; l'inconnu reçoit ensuite son nom                                                      |               |            |                |             |
| 20  | Stock → recherche « Citrons » (un produit sans code-barres, absent) → « Ajouter « Citrons » au stock » → quantité → Enregistrer | Le produit apparaît dans le stock, sans code-barres                                                                                                                                                                      |               |            |                |             |
| 21  | iPhone uniquement : pendant une session, scanner 3 produits en tenant le téléphone                                              | **Juger le retour haptique** : rien, faible, net ? Utile ou gênant ? (le son et le flash suffisent-ils ?)                                                                                                                |               |            | —              | —           |

**Installer la PWA**, puis refaire les points 1, 2, 4, 7, 9, 10, 17 et 21 dans l'app installée :

- iPhone : dans Safari, bouton Partager → « Sur l'écran d'accueil ». L'iPhone peut redemander l'autorisation de la caméra à chaque lancement de la PWA : noter si c'est le cas (point 1).
- Samsung : Chrome → menu ⋮ → « Installer l'application ». Appui long sur l'icône : « Liste de courses » et « Scanner en retrait » doivent apparaître.

## 3 bis. Scénario de la phase 4 (25 minutes, Samsung ; iPhone après la bascule)

Préparer dans Stock, avant de commencer : trois produits scannés au point 2, chacun avec un **seuil** supérieur à son stock (fiche → « Seuil d'alerte » +), pour que la liste ait des lignes automatiques. Le second compte peut être ouvert sur le PC (Chrome, `https://IP_PC:4443/`, autorisé par `--allow` pour l'IP du PC) si l'iPhone n'est pas là.

| #   | Geste                                                                                                                                                                                        | Attendu                                                                                                                                                                                                         | Samsung Chrome | Samsung PWA | iPhone (après) |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------- | -------------- |
| 22  | Réglages → Compte et réserve → **Votre prénom** (sur chaque compte)                                                                                                                          | « Enregistrer » n'apparaît qu'après la saisie ; le prénom reste après rechargement                                                                                                                              |                |             |                |
| 23  | Courses                                                                                                                                                                                      | Lignes groupées par catégorie, dans l'ordre de la réserve ; les lignes automatiques disent « auto · stock 1 · seuil 3 »                                                                                         |                |             |                |
| 24  | Ajouter un article : taper le début d'un produit connu, choisir la suggestion ; puis un article libre (« Allumettes ») ; le même produit une seconde fois                                    | Ligne liée au produit, puis « déjà dans la liste · +1 » (×2, une seule ligne) ; l'article libre va dans « Sans catégorie », avec l'initiale de votre prénom                                                     |                |             |                |
| 25  | Sur l'autre compte, ajouter un article libre                                                                                                                                                 | Sur le Samsung, en quelques secondes : la ligne avec l'**initiale de l'autre** et « ajouté par … »                                                                                                              |                |             |                |
| 26  | Cocher une ligne                                                                                                                                                                             | La case passe en pointillés (envoi), puis cochée ; la ligne descend en bas de son groupe, barrée ; **Stock : le stock du produit n'a pas bougé**                                                                |                |             |                |
| 27  | Toucher la quantité « ×2 » d'une ligne ; +, puis la catégorie de l'article libre ; balayer une autre ligne vers la gauche → Supprimer → **Annuler**                                          | La quantité change après « envoi » ; l'article change de groupe ; la ligne revient avec sa quantité                                                                                                             |                |             |                |
| 28  | **Mode magasin** (en haut de Courses) ; mettre la mise en veille du téléphone à 30 s ; attendre 1 minute sur la liste                                                                        | L'écran reste allumé, les lignes sont plus hautes. Aller sur Stock : l'écran s'éteint de nouveau après 30 s. Revenir sur Courses : il reste allumé. Désactiver le mode                                          |                |             |                |
| 29  | Cocher trois lignes → « Ranger les courses · 3 » ; + sur un produit ; « Pas trouvé » sur un autre ; « Ranger N produits »                                                                    | « Stock 2 → 4 » avant validation ; « Rangement… » puis « N produits rangés · stock à jour » ; Stock : les quantités ajoutées ; Courses : la ligne « pas trouvée » est revenue décochée, les autres sont parties |                |             |                |
| 30  | Cocher une ligne, ouvrir « Ranger », **couper le Wi-Fi**, toucher « Ranger »                                                                                                                 | Pastille « Hors ligne » ; « Ranger » reste inactif, rien d’écrit ; rétablir le Wi-Fi : « Ranger » rangé une seule fois                                                                                          |                |             |                |
| 31  | Stock : une puce de catégorie ; puis « Sous le seuil »                                                                                                                                       | La liste saute au groupe ; seuls les produits sous leur seuil restent ; chaque ligne montre son seuil et une jauge                                                                                              |                |             |                |
| 32  | Toucher le **nombre** d'un produit → pavé → 12 → « Fixer à 12 »                                                                                                                              | Le clavier du téléphone ne s'ouvre pas ; « +N » à côté de l'ancienne valeur, puis 12                                                                                                                            |                |             |                |
| 33  | Ouvrir la fiche d'un produit : seuil + jusqu'à dépasser le stock, cible + ; changer la marque                                                                                                | « Envoi… » puis la valeur ; le produit apparaît dans Courses ; « Enregistrer » n'apparaît qu'après avoir changé la marque                                                                                       |                |             |                |
| 34  | Stock → rechercher « Pamplemousses » → « Ajouter … au stock » (catégorie, stock 2) ; rechercher « Kiwis » → « … à la liste »                                                                 | Le produit est créé dans son groupe ; « Kiwis » est dans Courses, sans stock                                                                                                                                    |                |             |                |
| 35  | **Plusieurs codes** : scanner le nouveau paquet d'un produit connu (code inconnu) → À compléter → « C'est un produit que j'ai déjà » → le produit ; scanner l'ancien paquet, puis le nouveau | Le stock passe sur le produit, qui **garde son ancien code** ; les deux paquets donnent le même produit (×2) ; sa fiche liste les deux codes                                                                    |                |             |                |
| 36  | Ranger sur le Samsung pendant que l'autre compte scanne le même produit                                                                                                                      | Les deux mouvements comptent (somme), aucun en double                                                                                                                                                           |                |             |                |
| 37  | Chrome → ⋮ → Paramètres des sites → Caméra → **bloquer** pour l'adresse de recette ; ouvrir l'app                                                                                            | Le scanner affiche « Activer la caméra » et « Saisir un code à la main » ; un code saisi est compté ; Stock et Courses marchent. Rétablir l'autorisation                                                        |                |             |                |
| 38  | Palette Bleu, mode sombre : Stock, Courses, Ranger, fiche, pavé                                                                                                                              | Tout reste lisible, rien ne déborde                                                                                                                                                                             |                |             |                |
| 39  | **Répétition de la mise à jour du jour J** : Chrome → Paramètres des sites → l'adresse de recette → Effacer et réinitialiser ; rouvrir, se reconnecter, réinstaller                          | La nouvelle interface s'ouvre ; la procédure de [JOUR-J.md](JOUR-J.md) (étape 8) se suit telle quelle                                                                                                           |                |             |                |

Points 22 à 39 dans l'onglet Chrome ; dans la PWA installée, refaire au moins 26, 28, 29 et 32.

## 4. Ce que la recette ne peut pas dire, et ce que je regarde dans vos réponses

- Les suites automatiques simulent la caméra (Chromium, et WebKit sans flux vidéo réel) : elles ne prouvent ni la mise au point, ni l'objectif choisi, ni la vitesse de lecture, ni iOS. C'est précisément l'objet de cette recette.
- Le rapport du Diagnostic donne le mode (onglet ou PWA), l'autorisation caméra, la résolution et les capacités obtenues (mise au point continue, lampe, zoom), le temps moyen de décodage et les 50 derniers événements : il me suffit pour diagnostiquer un KO sans Mac.

## 5. Après la recette

`Ctrl+C` dans les terminaux, puis `npm run db:stop`. Les comptes et la réserve de recette restent dans la pile locale (rien sur un projet hébergé) ; `npm run db:reset` les efface.
