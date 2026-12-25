# Scores Famille

Web app de scores de jeux de société. JS natif en modules ES, sans build ni dépendances, hébergée en statique (GitHub Pages). La base est un fichier JSON dans Google Drive. Répondre en français.

## Carte

- `app.js` : contrôleur principal, gros fichier (~145 Ko). Ne pas le lire en entier : chercher les titres `// ---------- … ----------` (State, Save, DB merge, Match screen, Stats, History…).
- `stats.js` : calculs purs, testés.
- `drive.js` : OAuth, Drive, Picker.
- `visuals.js` (SVG), `fx.js` (animations), `panels.js` (dialogues), `guide.js` (premiers pas et aide).
- `i18n.js`, `lang/{en,es,de,it,pt}.js` : traductions.
- `index.html`, `style.css`, `sw.js` (service worker).
- `presentation.html`, `confidentialite.html`, `conditions.html` : pages publiques.

## Vérification (avant tout commit)

    node test_i18n.mjs
    node test_stats.mjs

En local : `python3 -m http.server 8080`, puis « Essayer sans compte » (démo sans Drive).

## Règles

- Texte affiché : `T('texte français')`, avec un littéral. Le français sert de clé ; ajouter la traduction dans les 5 fichiers de `lang/`.
- Toute modification de `state.db` : appeler `mayEdit()` juste avant et donner la classe `edits` à la commande.
- Animations : lire d'abord l'en-tête de `fx.js` (freezes iOS).
- Élément montré par l'aide : l'ajouter à `TARGETS` (`guide.js`) et à la règle `[data-coach]` (`style.css`).
- Pages publiques : toute modification se fait dans les 6 langues (racine, `en/`, `es/`, `de/`, `it/`, `pt/`), date comprise. Ne pas changer les adresses françaises, déclarées chez Google.
- La base existante des utilisateurs doit rester compatible.
- Jamais de données personnelles ni de sauvegarde JSON dans le dépôt, ni de code secret OAuth.

## Publier une version

- Mettre le même numéro dans `app.js` (`assetVersion` et `APP_VERSION`) et `index.html` (`release`).
- Incrémenter `CACHE` dans `sw.js` si les fichiers mis en cache changent.
- Ajouter une section en tête des versions dans `README.md`.
