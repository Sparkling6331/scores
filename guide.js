// guide.js — premiers pas et aide.
//
// Le guide n'est pas un diaporama : l'étape se déduit de la base et de l'écran ouvert. On peut
// donc faire autre chose, quitter ou recharger la page sans le perdre.
// L'élément à toucher est désigné par <body data-coach="…"> et entouré en CSS : aucune mesure
// du layout, aucun voile par-dessus l'app (voir l'en-tête de fx.js).

const { T } = await import('./i18n.js' + new URL(import.meta.url).search);

const KEY = 'scores.guide'; // absent : jamais vu · 'run' : en cours · 'off' : terminé ou passé

// Les mêmes cibles que dans style.css.
const TARGETS = ['player:#new-player-name', 'add-game:.games .big', 'save-game:.game-form .primary', 'pick:#nm-players', 'start:#nm-start',
  'new-match:#btn-new-match', 'enter:.dock button', 'submit:#submit-round', 'trash:[data-mode=trash]', 'edit:.rounds tbody tr:first-child .edit-round-btn', 'resume:.hero button']
  .map(t => t.split(/:(.*)/)).map(([name, selector]) => `[data-coach=${name}] ${selector}`).join();

export function createGuide({ el, icon, panels, state, canEdit, goto, matchToShow, fileName }) {
  let tip = null;   // indication ou parcours demandé depuis l'aide
  let shown = '';
  const stored = () => localStorage.getItem(KEY);

  const steps = () => {
    const { players, games, matches } = state.db;
    return [
      { id: 'players', label: T('Ajouter les joueurs'), done: players.length >= 2 },
      { id: 'games', label: T('Ajouter un jeu'), done: games.length >= 1 },
      { id: 'match', label: T('Lancer une partie'), done: matches.length >= 1 },
      { id: 'round', label: T('Noter une première manche'), done: matches.some(m => m.rounds.length) },
    ];
  };
  const available = () => state.db && !state.demo && canEdit();
  const finished = () => steps().every(s => s.done);

  const addGame = step => document.querySelector('.game-form')
    ? { step, target: 'save-game', text: T('Donne son nom, dis qui gagne et quand la partie s’arrête. Puis touche « Enregistrer ».') }
    : { step, target: 'add-game', text: T('Touche « Ajouter un jeu ».') };
  const pickPlayers = () => state.newMatch.playerIds.length < 2
    ? { target: 'pick', text: T('Choisis le jeu, puis touche les prénoms dans l’ordre de la table.') }
    : { target: 'start', text: T('Tout est prêt : touche « Démarrer ».') };
  const enterScores = () => document.querySelector('.entering')
    ? { target: 'submit', text: T('Note le score de chacun, puis touche « Valider la manche ».') }
    : { target: 'enter', text: T('Quand la manche est jouée, touche « Saisir la manche ».') };

  // Où aller et quoi toucher pour l'étape en cours, selon l'écran ouvert.
  function instruction() {
    const next = steps().find(s => !s.done);
    const at = state.currentScreen;
    if (!next) return { text: T('Bravo, tu sais l’essentiel ! La partie s’arrête seule quand le jeu a une limite. Sinon, touche « Terminer ».'), end: T('C’est compris') };
    if (next.id === 'players') {
      if (at !== 'players') return { text: T('Commence par les prénoms des joueurs.'), go: () => goto('players') };
      return { target: 'player', text: state.db.players.length
        ? T('Très bien ! Ajoute au moins un autre joueur.')
        : T('Écris un prénom, puis touche « Ajouter ».') };
    }
    if (next.id === 'games') {
      if (at !== 'games') return { text: T('Les joueurs sont prêts. Il manque un jeu.'), go: () => goto('games') };
      return addGame();
    }
    if (next.id === 'match') {
      if (at === 'newMatch') return pickPlayers();
      return at === 'home' ? { target: 'new-match', text: T('Touche « Nouvelle partie ».') }
        : { text: T('Tu peux lancer ta première partie.'), go: () => goto('home') };
    }
    const match = matchToShow();
    if (at !== 'match') return { text: T('Ta partie est ouverte. Note la première manche.'), go: match ? () => goto('match', { matchId: match.id }) : null };
    return enterScores();
  }

  // ---------- Parcours lancés depuis l'aide ----------

  // De « Nouvelle partie » (ou d'une partie ouverte) jusqu'à une manche notée.
  function matchTour() {
    let id = null, before = 0;
    return () => {
      const at = state.currentScreen;
      if (at === 'newMatch') return { step: T('Étape {0} sur {1}', 2, 4), ...pickPlayers() };
      if (at !== 'match') return at === 'home'
        ? { step: T('Étape {0} sur {1}', 1, 4), target: 'new-match', text: T('Touche « Nouvelle partie ».') }
        : { text: T('La suite se passe dans Parties.'), go: () => goto('home') };
      const match = state.db.matches.find(m => m.id === state.currentMatchId);
      if (!match) return { text: T('La suite se passe dans Parties.'), go: () => goto('home') };
      if (match.id !== id) { id = match.id; before = match.rounds.length; }
      if (document.querySelector('.entering')) return { step: T('Étape {0} sur {1}', 4, 4), ...enterScores() };
      if (match.status === 'finished') return { text: T('La partie est finie ! Elle reste dans l’historique, et tu peux la rouvrir pour corriger.'), end: T('Terminer') };
      if (match.rounds.length > before) return { target: 'edit', text: T('C’est noté ! Une erreur ? Touche le crayon de la manche. Pour arrêter la partie, touche « Terminer » en haut.'), end: T('C’est compris') };
      return { step: T('Étape {0} sur {1}', 3, 4), ...enterScores() };
    };
  }

  // Un joueur, puis un jeu.
  function collectionTour() {
    const games = state.db.games.length;
    let players = true;
    return () => {
      if (state.db.games.length > games) return { text: T('Le jeu est prêt. Tu peux le choisir dans « Nouvelle partie ».'), end: T('Terminer') };
      if (players) {
        const next = () => { players = false; goto('games'); };
        return state.currentScreen === 'players'
          ? { step: T('Étape {0} sur {1}', 1, 2), target: 'player', text: T('Écris un prénom et touche « Ajouter ». Fais-le pour chaque joueur.'), next }
          : state.currentScreen === 'games' ? (players = false, addGame(T('Étape {0} sur {1}', 2, 2)))
          : { text: T('La suite se passe dans Collection.'), go: () => goto('players') };
      }
      return state.currentScreen === 'games' ? addGame(T('Étape {0} sur {1}', 2, 2))
        : { text: T('La suite se passe dans Collection, onglet Jeux.'), go: () => goto('games') };
    };
  }

  // Un tour des écrans, sans rien modifier.
  function visit() {
    const stops = [
      { screen: 'home', target: canEdit() ? 'new-match' : null, text: T('Ici, tu lances une partie et tu reprends celles en cours.') },
      { screen: 'players', text: T('Dans Collection, tu ajoutes les joueurs. Touche un visage pour le changer.') },
      { screen: 'games', target: canEdit() ? 'add-game' : null, text: T('L’onglet Jeux décrit chaque jeu : qui gagne, et quand la partie s’arrête.') },
      { screen: 'history', target: 'trash', text: T('L’historique garde toutes les parties et les records. Les parties supprimées restent 30 jours dans la corbeille.') },
      { screen: 'stats', text: T('Le palmarès compare les joueurs, par jeu et par période.') },
    ];
    let at = 0;
    return () => {
      const { screen, ...stop } = stops[at];
      const step = T('Étape {0} sur {1}', (at + 1), stops.length);
      if (state.currentScreen !== screen) return { step, text: T('Reprends la visite où tu en étais.'), go: () => goto(screen) };
      if (at === stops.length - 1) return { step, ...stop, end: T('Terminer') };
      return { step, ...stop, next: () => { at++; goto(stops[at].screen); } };
    };
  }

  function current() {
    if (!state.db) return null;
    // Un parcours ne s'arrête qu'à sa fin ou avec la croix, même si on change d'écran.
    if (tip?.tour) { const now = tip.tour(); return { skip: !now.end, ...now }; }
    if (tip) return tip.screen === state.currentScreen ? { ...tip, end: 'OK' } : (tip = null, current());
    if (!available() || stored() !== 'run') return null;
    const list = steps();
    const place = list.findIndex(s => !s.done);
    return { ...instruction(), step: place < 0 ? null : T('Étape {0} sur {1}', (place + 1), list.length), skip: place >= 0 };
  }

  // À appeler après chaque rendu et chaque action. Ne touche au DOM que si l'indication change.
  function update() {
    const bar = document.getElementById('coach');
    const now = current();
    if (now?.target) document.body.dataset.coach = now.target;
    else delete document.body.dataset.coach;
    const key = now ? [now.step, now.text, !!now.go, !!now.next].join('|') : '';
    if (key === shown) return;
    shown = key;
    if (now?.target) requestAnimationFrame(() => document.querySelector(TARGETS)?.scrollIntoView({ block: 'nearest' }));
    bar.hidden = !now;
    bar.replaceChildren(...!now ? [] : [
      el('div', { role: 'status' }, now.step ? el('small', {}, now.step) : null, el('span', {}, now.text)),
      now.go ? el('button', { class: 'coach-go', onclick: now.go }, T('Y aller')) : null,
      now.next ? el('button', { class: 'coach-go', onclick: now.next }, T('Suivant')) : null,
      now.end ? el('button', { class: 'coach-go', onclick: end }, now.end) : null,
      now.skip ? el('button', { class: 'coach-close', 'aria-label': T('Arrêter le guide'), title: T('Arrêter le guide'), onclick: end }, icon('close')) : null,
    ].filter(Boolean));
  }

  function start() { tip = null; localStorage.setItem(KEY, 'run'); update(); }
  function stop() { localStorage.setItem(KEY, 'off'); update(); if (state.currentScreen === 'home') goto('home'); }
  function end() { if (tip) { tip = null; update(); } else stop(); }
  function show(next) {
    tip = null;
    goto(next.screen, next.opts);
    tip = next.start ? { tour: next.start() } : next;
    update();
  }

  // La liste des premiers pas, sur l'accueil d'une base neuve.
  function checklist() {
    if (!available() || stored() === 'off') return null;
    if (finished()) {
      // Base déjà utilisée : cette personne n'a pas besoin des premiers pas.
      if (stored() !== 'run') localStorage.setItem(KEY, 'off');
      return null;
    }
    const list = steps();
    const next = list.find(s => !s.done);
    return el('section', { class: 'card first-steps' },
      el('div', { class: 'section-title' }, el('h2', {}, T('Premiers pas')), el('small', {}, T('{0} sur {1}', list.filter(s => s.done).length, list.length))),
      el('ol', {}, ...list.map(s => el('li', { class: s.done ? 'done' : s === next ? 'next' : '' },
        el('span', { class: 'tick' }, s.done ? icon('check') : String(list.indexOf(s) + 1)),
        el('span', {}, s.label, s.done ? el('span', { class: 'sr' }, ' ' + T('(fait)')) : null)))),
      el('div', { class: 'first-steps-actions' },
        stored() === 'run' ? null : el('button', { class: 'primary', onclick: start }, T('Me guider')),
        el('button', { onclick: help }, T('Voir l’aide')),
        stored() === 'run' ? null : el('button', { onclick: stop }, T('Passer'))));
  }

  const topics = () => {
    const match = matchToShow();
    return [
      { label: T('Lancer une partie'), text: T('Sur l’écran Parties, touche « Nouvelle partie ». Choisis le jeu, touche les prénoms dans l’ordre de la table, puis « Démarrer ».'),
        show: { screen: 'home', start: matchTour }, edits: true },
      { label: T('Noter ou corriger un score'), text: T('Dans la partie, touche « Saisir la manche ». Le bouton ± met un score en négatif. Pour corriger une manche, touche le crayon sur sa ligne.'),
        show: match && match.status === 'ongoing' && { screen: 'match', opts: { matchId: match.id }, start: matchTour }, edits: true },
      { label: T('Terminer une partie'), text: T('Elle se termine seule quand le jeu a un seuil ou un nombre de manches. Sinon, touche « Terminer » en haut de la partie. Une partie finie peut être rouverte.') },
      { label: T('Ajouter un joueur ou un jeu'), text: T('Dans Collection, l’onglet Joueurs sert à ajouter un prénom, et l’onglet Jeux à décrire un jeu : qui gagne, et quand la partie s’arrête.'),
        show: { screen: 'players', start: collectionTour }, edits: true },
      { label: T('Jouer à plusieurs téléphones'), text: T('Dans Google Drive, partage le fichier « {0} » en Éditeur avec l’adresse Google de l’autre personne. Elle ouvre Scores, se connecte, puis touche « On m’a partagé une base ».', (fileName() || 'scores-famille-db.json')) },
      { label: T('Retrouver une partie supprimée'), text: T('Elle reste 30 jours dans la corbeille : ouvre Historique, puis Corbeille, et touche « Restaurer ».'),
        show: { screen: 'history', target: 'trash', text: T('Les parties supprimées sont dans « Corbeille ».') } },
      { label: T('Changer de base'), text: T('Ouvre Réglages en haut à droite, puis « Changer de base ». Tu peux aussi y créer une nouvelle base, par exemple pour les vacances.') },
      { label: T('Installer Scores sur le téléphone'), text: T('Sur iPhone, ouvre Scores dans Safari, touche Partager, puis « Sur l’écran d’accueil ». Sur Android, ouvre le menu de Chrome, puis « Installer l’application » ou « Ajouter à l’écran d’accueil ».') },
    ];
  };

  async function help() {
    const list = topics();
    const resume = available() && !finished();
    const choice = await panels.choose({ title: T('Comment faire ?'), cancel: T('Fermer'), options: [
      ...(resume ? [{ value: 'guide', label: T('Me guider pas à pas'), detail: T('Jusqu’à la première manche'), current: true }] : []),
      { value: 'visit', label: T('Visite des écrans'), detail: T('Cinq étapes, sans rien modifier') },
      ...list.map((t, i) => ({ value: String(i), label: t.label })),
    ] });
    if (choice === null) return;
    if (choice === 'guide') { start(); if (state.currentScreen === 'home') goto('home'); return; }
    if (choice === 'visit') return show({ screen: 'home', start: visit });
    const topic = list[Number(choice)];
    const target = topic.show && (!topic.edits || canEdit()) ? topic.show : null;
    if (!target) { await panels.tell({ title: topic.label, text: topic.text }); return; }
    if (await panels.ask({ title: topic.label, text: topic.text, action: T('Me montrer'), cancel: T('Fermer') })) show(target);
  }

  // Certains choix (prénoms, formulaire) ne redessinent pas l'écran.
  document.addEventListener('click', () => setTimeout(update));
  return { update, start, help, checklist, show };
}
