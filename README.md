# Scores Famille

Web app de scores de jeux de société, synchronisée via Google Drive. Stateless côté serveur — un seul fichier JSON dans ton Drive sert de base de données partagée.

## Version 2.13.0

- **Changer de jeu** pendant une partie conserve les joueurs et les manches. Si les nouvelles règles entraînent la fin de la partie, une confirmation est demandée.

## Version 2.12.0

- **Palmarès animé** : un podium par jeu à faire défiler, des face-à-face où chaque joueur tire la barre de son côté (*Proie favorite*, *Bête noire*), et une course au sommet où les visages parcourent leur courbe. Glisser le doigt sur la courbe remonte le temps.
- Les animations démarrent quand le bloc arrive à l’écran et respectent le réglage **Animations**.

## Version 2.11.0

- **Titres de soirée & records** : le podium décerne des titres (*Remontada*, *Coup d’éclat*, *Métronome*, *Montagnes russes*) et signale les nouveaux records du jeu (manche et total) avec confettis.
- **Sons légers** : micro-sons synthétiques (Web Audio, désactivables dans **Réglages → Sons**).
- **Saisie rapide & outils de table** : boutons `0` et `+` pour additionner des cartes à la volée (`12+8+5`), tirage **À quoi on joue ?** sur l’accueil, et panneau **Dés / Pile ou face** en cours de partie.
- **Séries, rivalités & carte souvenir** : séries de victoires et duels serrés dans le Palmarès, export d’une **Carte souvenir** PNG du podium.
- **Collection** : 12 avatars et 8 icônes de jeu personnalisables (dans le formulaire ou en touchant l’icône).

## Version 2.10.3

- Les pages de présentation, de confidentialité et de conditions sont aussi accessibles depuis les réglages.

## Version 2.10.2

- Tous les liens suivent la langue : « Ouvrir l’app » sur une page publique ouvre l’app dans la langue de la page (`/scores/?lang=de`).
- La description d’installation, la base d’exemple et le sélecteur de fichiers Google sont aussi traduits.

## Version 2.10.1

- Les pages de présentation, de confidentialité et de conditions existent dans les six langues, et l’app ouvre celles de la langue affichée.

Modifier une page, c’est modifier les six (à la racine et dans `en/`, `es/`, `de/`, `it/`, `pt/`), date comprise. Les adresses françaises sont déclarées chez Google : ne pas les changer.

## Version 2.10.0

- **Langues** : français, anglais, espagnol, allemand, italien et portugais du Brésil. L’app suit la langue de l’appareil, l’anglais si elle n’y est pas. Le choix se fait sur l’écran d’accueil ou dans les réglages.
- Les noms de joueurs, de jeux et de bases ne sont jamais traduits.

Dans le code, le texte français sert de clé : `T('Étape {0} sur {1}', 1, 3)`. Les traductions sont dans `lang/`. `node test_i18n.mjs` échoue s’il en manque une.

## Version 2.9.0

- **Aide** : « Me montrer » lance un parcours qui va jusqu’au bout, au lieu de montrer un seul bouton. Il continue si on change d’écran, et s’arrête avec la croix.
- **Visite des écrans** : cinq étapes, à tout moment, sans rien modifier.

## Version 2.8.0

- **Premiers pas** : sur une base neuve, l’accueil montre quatre étapes qui se cochent seules. « Me guider » indique à chaque écran quoi faire et entoure le bouton à toucher.
- **Aide** : le bouton « ? » en haut répond aux questions courantes et peut montrer le bon bouton dans l’app.

Une étape se déduit de la base, jamais d’un compteur. Pour montrer un nouvel élément, l’ajouter à `TARGETS` (`guide.js`) et à la règle `[data-coach]` (`style.css`).

## Version 2.7.0

- **Écran d’accueil** : une nouvelle personne voit d’abord « Créer ma base », puis « On m’a partagé une base ». L’import et la base d’exemple sont dans « Autres options ».
- Si la recherche des bases échoue, l’app demande de réessayer au lieu de proposer d’en créer une.

## Version 2.6.0

- **Consultation seule** : avec un accès Lecteur, l’app l’indique et masque les commandes de saisie.
- Si l’accès change en cours d’utilisation, un message le dit. Les saisies non envoyées restent sur l’appareil et partent si l’accès Éditeur revient.

Pour toute nouvelle modification de `state.db`, appeler `mayEdit()` juste avant et donner la classe `edits` à la commande.

## Version 2.5.0

- **Réglages → Changer de base** permet de passer à une autre base, d’ouvrir une base partagée ou d’en créer une nouvelle.
- Une nouvelle base porte un nom et peut reprendre les joueurs et les jeux actuels. Les autres bases ne changent pas.
- Chaque base est un fichier Drive séparé, à partager séparément.

## Version 2.4.0

- Accès Google limité aux fichiers de Scores. L’app ne peut plus lire le reste du Drive.
- Un invité qui avait déjà la base partagée doit l’ouvrir une nouvelle fois. L’écran l’y guide.

## Version 2.3.0

- Connexion Google directe : il n’y a plus d’identifiant client à coller sur chaque appareil.

## Version 2.2.0

Les confirmations et les saisies s’ouvrent dans des panneaux aux couleurs de l’app, au lieu des fenêtres du navigateur. Toucher à côté, ou la touche Échap, revient à annuler.

## Version 2.1.0

- **Visages** : ils réagissent aux scores pendant la saisie, le meneur porte une couronne. Huit avatars au choix.
- **Classement animé** : après chaque manche, les totaux défilent puis les lignes changent de place, y compris quand la saisie vient d’un autre appareil.
- **Fin de partie** : podium et confettis. Touche le visage du vainqueur pour en relancer.
- **Qui commence ?** : tirage au sort du premier joueur, avant la première manche. Il n’est pas enregistré.
- **Réglages → Animations** coupe tous les mouvements sur l’appareil. Le réglage système « Réduire les animations » est aussi respecté.

Pour modifier les animations, lire d’abord l’en-tête de `fx.js` : il résume les règles tirées des blocages passés sur iOS.

## Version 2.0.0

Sur l’écran de connexion, **Essayer sans compte** ouvre une table fictive privée et temporaire. Cette démo est effacée au rechargement. Elle ne modifie aucun fichier Drive. Le bouton **Créer une base de démonstration** proposé après connexion crée en revanche un fichier dans Drive.

Les bases existantes restent compatibles. Le champ facultatif `avatar` d’un joueur enregistre son choix d’illustration. Pour le changer, touche son visage dans **Collection → Joueurs**. Dans **Réglages**, tu peux personnaliser la couleur ou te déconnecter après synchronisation.

## Contenu du dossier

- `index.html` — interface
- `style.css` — styles (mobile-first, dark/light auto)
- `app.js` — logique applicative
- `visuals.js` — illustrations, avatars et pictogrammes SVG
- `fx.js` — animations et confettis
- `panels.js` — panneaux de confirmation et de saisie
- `guide.js` — premiers pas et aide
- `fonts/` — police Bricolage Grotesque (licence OFL)
- `drive.js` — OAuth Google + Drive API + Picker
- `stats.js` — calculs de stats
- `seed.json` — exemple fictif, sans données personnelles

## Setup en 4 étapes

### 1. Créer un projet Google Cloud + OAuth Client ID

1. Va sur https://console.cloud.google.com — connecte-toi avec ton compte Google.
2. Crée un projet (bouton en haut, à côté du logo Google Cloud). Nom au choix, ex: `scores-famille`.
3. Active l'API Drive : APIs & Services → Library → cherche **Google Drive API** → Enable. Cherche aussi **Google Picker API** → Enable.
4. APIs & Services → OAuth consent screen :
   - User Type: **External**.
   - Remplis : nom de l'app `Scores Famille`, email de support (ton mail), email développeur (ton mail).
   - Scopes : laisse vide (les scopes sont demandés à la volée).
   - Test users : ajoute les emails Gmail des personnes invitées.
   - Save. Tu peux laisser l'app en mode "Testing" — pas besoin de publier (limite : 100 utilisateurs, on est largement sous).
5. APIs & Services → Credentials → Create Credentials → **OAuth client ID** :
   - Type : **Web application**.
   - Authorized JavaScript origins : ajoute l'URL où sera hébergée l'app (ex: `https://magnier-guillaume.github.io`). Ajoute aussi `http://localhost:8080` pour tests locaux.
   - Pas besoin de redirect URIs (on utilise GIS, pas le flow redirect).
   - Save. Copie le **Client ID** (format `xxxxx.apps.googleusercontent.com`) dans `GOOGLE_CLIENT_ID`, au début de `app.js`. Il est public. Ne publie jamais le code secret du client.

### 2. Déployer sur GitHub Pages

1. Crée un repo GitHub public (ou privé avec Pages activé).
2. Pousse tous les fichiers du dossier, y compris `fonts/`.
3. Settings → Pages → Source : `main` branch / `/ (root)` → Save.
4. Note l'URL générée (ex: `https://magnier-guillaume.github.io/scores-famille/`).
5. Retourne sur Google Cloud Console → ton OAuth Client ID → ajoute cette URL exacte dans "Authorized JavaScript origins" (sans slash final) → Save.

Alternative locale rapide pour test : `python3 -m http.server 8080` dans le dossier, puis `http://localhost:8080`.

### 3. Premier lancement (propriétaire de la base)

1. Ouvre l'URL GitHub Pages.
2. Clique "Se connecter avec Google", autorise les permissions Drive.
3. Choisis **Créer une nouvelle base**, **Importer un fichier JSON** (une sauvegarde compatible avec Scores) ou **Créer une base de démonstration** (données fictives). L’app crée un fichier dans ton Drive sans écraser une base existante.
4. Va dans ton Drive Google, retrouve le fichier `scores-famille-db.json` (recherche par nom), clic droit → **Partager** → ajoute les emails Gmail de la famille en **Éditeur**.

### 4. Configuration des autres joueurs

1. Tu leur envoies l'URL de l'app.
2. Ils ouvrent l'URL et se connectent avec leur Google.
3. Si la base ne s’ouvre pas automatiquement, choisir **Ouvrir une base partagée**.
4. Le Google Picker s'ouvre, ils choisissent `scores-famille-db.json` partagé par toi → c'est fait, accès permanent depuis cet appareil.

> **Autorisations Google** — L’app demande seulement `drive.file` : elle accède aux fichiers qu’elle a créés et à ceux que la personne choisit, pas au reste du Drive. Un invité doit donc ouvrir la base partagée une première fois. La démo sans compte ne demande aucune autorisation.

## Utilisation

- **Parties** reprend la partie la plus récente. Pour en créer une, sélectionne les joueurs dans l’ordre de la table. Cet ordre reste fixe pendant la saisie.
- **Saisir la manche** réserve la saisie pour cet appareil pendant deux minutes, avec renouvellement en cas d’activité. Entrée passe au joueur suivant. Un score vide est différent de zéro. Une option explicite permet d’ignorer des cases vides après vérification.
- **Classement** affiche les totaux et les ex æquo. Le graphique dépliable apparaît dès la deuxième manche. Le crayon corrige une manche en cours de partie.
- **Résultat final** permet une revanche, une réouverture ou le partage du classement en texte si le navigateur le permet.
- **Palmarès** regroupe les statistiques, les podiums, les face-à-face et les courbes de victoire.
- **Historique** donne accès aux parties terminées, aux records et à la corbeille.

## Vérification

Exécuter `node test_stats.mjs` avec Node.js 24. Dans la démo, reprendre Skyjo et saisir −2, 12, 8 et 44. Le seuil de 100 est franchi et Léa termine en tête avec 26 points. Tester ensuite la revanche.

## Synchro

- Polling Drive toutes les 5 s pendant une partie active, 30 s sinon.
- En cas d'écriture concurrente, l'app refetch + fusionne + réécrit automatiquement. Latence typique : 2–5 s entre la saisie sur un appareil et l'apparition sur les autres.
- Stratégie de merge : union pour joueurs/jeux/parties ; pour les tours, la dernière saisie (timestamp) gagne par (matchId, n).

## Ajouter un nouveau jeu

Onglet **Collection → Jeux** → formulaire en bas. Choisis nom, sens (bas/haut gagne), condition de fin (seuil / nb manches / manuel).

## Sauvegarde / récupération

Le fichier `scores-famille-db.json` dans ton Drive est la seule source. Tu peux le télécharger pour backup à tout moment. Versions Drive disponibles via clic droit → "Versions précédentes" (Drive garde l'historique 30 jours).

## Limites connues

- Pas d'offline complet : si Drive est inaccessible, les saisies récentes restent en mémoire mais ne se synchronisent qu'au retour réseau.
- Pas de notifications push : seule la synchro par polling.
- Picker : un invité doit refaire la sélection sur chaque nouveau navigateur/appareil (une seule fois par device).

## Importer une sauvegarde privée

Garde ton fichier de sauvegarde JSON sur ton appareil : ne l’ajoute pas au dépôt GitHub. Après connexion, dans **Base de données**, utilise **Importer un fichier JSON**. Le navigateur lit et vérifie le fichier, puis l’app crée une nouvelle base dans ton Drive si tu confirmes. L’import ne fusionne ni n’écrase une base existante.

Si tu as déjà une base Scores, continue à l’utiliser ; les autres joueurs peuvent toujours la sélectionner avec Google Picker. Pour sauvegarder les données, télécharge ton fichier JSON depuis ton Drive.
