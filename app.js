// app.js — main controller for Scores Famille
const assetVersion = new URL(import.meta.url).searchParams.get('v') || '2.13.0';
const { T, LANGS, lang, chosen, locale, setLang, translatePage } = await import('./i18n.js?v=' + encodeURIComponent(assetVersion));
const [drive, stats, ui, fx, { createPanels }, { createGuide }] = await Promise.all([
  import('./drive.js?v=' + encodeURIComponent(assetVersion)),
  import('./stats.js?v=' + encodeURIComponent(assetVersion)),
  import('./visuals.js?v=' + encodeURIComponent(assetVersion)),
  import('./fx.js?v=' + encodeURIComponent(assetVersion)),
  import('./panels.js?v=' + encodeURIComponent(assetVersion)),
  import('./guide.js?v=' + encodeURIComponent(assetVersion))
]);

// Application release number (independent of the database revision).
const APP_VERSION = '2.13.0';
translatePage(document.body);
if (lang !== 'fr') {
  document.querySelector('link[rel=manifest]').href = `manifest-${lang}.json`;
  document.querySelector('meta[name=description]').content = T('Tracker de scores pour jeux de société, synchronisé via Google Drive');
}
document.querySelector('#topbar h1').prepend(ui.mark());

// ---------- State ----------
const DEVICE_ID = (() => {
  let v = localStorage.getItem('scores.deviceId');
  if (!v) { v = 'd_' + Math.random().toString(36).slice(2, 12); localStorage.setItem('scores.deviceId', v); }
  return v;
})();

const state = {
  db: null,
  demo: false,
  revisionId: null,
  currentScreen: 'home',
  rankingSort: { key: 'winRate', direction: -1 },
  currentMatchId: null,
  newMatch: { gameId: null, playerIds: [] },
  saveQueued: false,
  pendingSave: false,
  pendingGeneration: 0,
  retryTimer: null,
  storageFailed: false,
  saving: false,
  access: 'edit', // 'read' or 'lost' when Drive no longer accepts changes
  myName: localStorage.getItem('scores.myName') || '',
};
// Public by design: it names the app, gives access to nothing, and Google only accepts it from the declared addresses.
const GOOGLE_CLIENT_ID = '473514495249-dijt7e05gff630dkufs8coadcdmo2g8i.apps.googleusercontent.com';
const LOCK_TTL_MS = 120000;
const LOCK_REFRESH_MS = 30000;
let lastLockActivity = 0;

// Empty DB skeleton
function emptyDb() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    players: [],
    games: [],
    matches: [],
    trash: {},
    locks: {},
  };
}

// Trash records keep a small tombstone after purge to prevent stale clients
// from resurrecting deleted matches during a conflict merge.
const TRASH_TTL_MS = 30 * 86400000;
function normalizeTrash(db) {
  db.trash ||= {};
  let changed = false;
  const now = Date.now();
  for (const [id, record] of Object.entries(db.trash)) {
    if (record.status === 'deleted' && now - Date.parse(record.at) >= TRASH_TTL_MS) {
      db.trash[id] = { status: 'purged', at: record.at };
      changed = true;
    }
    if (db.trash[id].status !== 'restored') {
      const count = db.matches.length;
      db.matches = db.matches.filter(m => m.id !== id);
      if (db.matches.length !== count) changed = true;
      if (db.locks?.[id]) { delete db.locks[id]; changed = true; }
    }
  }
  return changed;
}
function adoptDb(db, revisionId) {
  state.db = db;
  state.revisionId = revisionId;
  // Unsent changes stay on the device until the right to edit comes back.
  if (!canEdit()) { normalizeTrash(db); return; }
  const pending = readPending();
  if (pending) {
    state.db = mergeDbs(pending.db, db);
    scheduleSave();
  } else if (normalizeTrash(db)) scheduleSave();
}

// ---------- Right to edit ----------
function canEdit() { return state.access === 'edit'; }
function setAccess(access) {
  state.access = access;
  document.documentElement.toggleAttribute('data-readonly', !canEdit());
}
// To call right before any change to state.db. Controls marked `edits` are hidden as well.
function mayEdit() {
  if (canEdit()) return true;
  tell(accessMessage());
  render();
  return false;
}
function accessMessage() {
  const { owner } = drive.currentFile();
  return state.access === 'lost'
    ? { title: T('Base inaccessible'), text: T('Cette base a été supprimée ou ne t’est plus partagée. Tes parties affichées ici peuvent ne plus être à jour.') }
    : { title: T('Consultation seule'), text: T('Tu peux consulter cette base, mais pas la modifier. Demande un accès Éditeur à {0}.', (owner || T('la personne qui l’a partagée'))) };
}
function accessNote() {
  const { title, text } = accessMessage();
  return el('div', { class: 'card access-note', role: 'status' }, el('strong', {}, title), el('p', {}, text),
    readPending() ? el('p', {}, T('Tes saisies non envoyées sont gardées sur cet appareil. Elles partiront si ton accès revient.')) : null,
    el('button', { onclick: () => { goto('home'); chooseDatabase(); } }, T('Changer de base')));
}
// An entry interrupted by the loss of access is over: do not open it again.
function dropOwnLocks() {
  let changed = false;
  for (const [id, rounds] of Object.entries(state.db.locks || {})) {
    for (const [n, lock] of Object.entries(rounds)) {
      if (lock?.deviceId === DEVICE_ID) { delete rounds[n]; changed = true; }
    }
    if (!Object.keys(rounds).length) delete state.db.locks[id];
  }
  if (changed) scheduleSave();
}
async function accessChanged(access) {
  if (access === state.access) return;
  setAccess(access);
  clearTimeout(saveTimer); saveTimer = null;
  clearTimeout(state.retryTimer);
  state.saveQueued = false;
  if (!canEdit()) { state.pendingSave = false; clearLockRefresh(); } // the copy on the device is kept
  const { id } = drive.currentFile();
  try {
    if (access !== 'lost') {
      const { db, revisionId } = await drive.loadDb();
      if (id !== drive.currentFile().id || access !== state.access) return;
      adoptDb(db, revisionId);
      if (canEdit()) dropOwnLocks();
    }
  } catch (e) { console.warn('[access]', e); }
  render();
  if (canEdit()) { syncbar('ok', T('Tu peux de nouveau modifier la base · synchronisé')); return; }
  syncbar('', '');
  tell(accessMessage());
}

function trashEntries() {
  return Object.values(state.db.trash || {}).filter(r => r.status === 'deleted' && r.match && Date.now() - Date.parse(r.at) < TRASH_TTL_MS);
}
function restoreMatch(id) {
  const record = state.db.trash?.[id];
  if (!record || record.status !== 'deleted' || !record.match || Date.now() - Date.parse(record.at) >= TRASH_TTL_MS) {
    if (normalizeTrash(state.db)) scheduleSave();
    render(); return;
  }
  if (!mayEdit()) return;
  const match = record.match;
  state.db.matches = state.db.matches.filter(m => m.id !== id);
  state.db.matches.push(match);
  state.db.trash[id] = { status: 'restored', at: new Date().toISOString() };
  scheduleSave();
  render();
}

async function purgeMatch(id) {
  if (!await ask({ title: T('Supprimer définitivement ?'), text: T('Tu ne pourras plus restaurer cette partie dans Scores.'),
    picture: ui.icon('trash'), action: T('Supprimer'), danger: true })) return;
  const record = state.db.trash?.[id];
  if (!record || record.status !== 'deleted' || !record.match) { render(); return; }
  if (!mayEdit()) return;
  state.db.trash[id] = { status: 'purged', at: new Date().toISOString() };
  state.db.matches = state.db.matches.filter(m => m.id !== id);
  if (state.db.locks?.[id]) delete state.db.locks[id];
  scheduleSave();
  render();
}

// ---------- Helpers ----------
const $ = sel => document.querySelector(sel);
const el = (tag, attrs = {}, ...children) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') e.innerHTML = v;
    else if (v === true) e.setAttribute(k, '');
    else if (v === false || v == null) {}
    else e.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null) continue;
    e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return e;
};
const { ask, askText, choose, tell, showText } = createPanels({ el, calm: fx.calm });
const matchById = id => state.db.matches.find(m => m.id === id);
const guide = createGuide({
  el, icon: ui.icon, state, goto, canEdit: () => canEdit(),
  panels: { ask, choose, tell },
  matchToShow: () => state.db.matches.findLast(m => m.status === 'ongoing') || state.db.matches.at(-1),
  fileName: () => drive.currentFile().name,
});
const listNames = names => names.length < 2 ? names.join('') : T('{0} et {1}', names.slice(0, -1).join(', '), names.at(-1));
const tpl = id => document.getElementById(id).content.firstElementChild.cloneNode(true);
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = iso => { const d = new Date(iso); return d.toLocaleDateString(locale); };
const fmtDateTime = iso => { const d = new Date(iso); return d.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }); };

let lastSyncTime = null;
let syncbarFadeTimer = null;
function syncbar(state_, msg) {
  if (state.demo) return;
  const b = $('#syncbar');
  if (state.pendingSave && state_ !== 'warn') {
    state_ = state.storageFailed ? 'error' : 'warn';
    msg = state.storageFailed ? T('Sauvegarde locale impossible : ne ferme pas l’application.') : T('Données sauvegardées localement · synchronisation en attente');
  }
  b.className = state_ || '';
  if (state_ === 'ok') {
    lastSyncTime = new Date();
    const hhmm = lastSyncTime.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    b.textContent = T('{0} à {1}', (msg || T('Synchronisé')), hhmm);
    if (syncbarFadeTimer) clearTimeout(syncbarFadeTimer);
    syncbarFadeTimer = setTimeout(() => {
      if (b.className === 'ok') { b.className = ''; b.textContent = T('Dernière sync : {0}', hhmm); }
    }, 5000);
  } else if (state_ === 'error') {
    b.textContent = msg || T('Problème de synchronisation : vérifie ta connexion internet.');
  } else {
    b.textContent = msg || '';
  }
}

// ---------- Haptic feedback ----------
function haptic(type = 'light') {
  if (!navigator.vibrate) return;
  if (type === 'light') navigator.vibrate(10);
  else if (type === 'medium') navigator.vibrate(25);
  else if (type === 'success') navigator.vibrate([10, 50, 10]);
  else if (type === 'error') navigator.vibrate([50, 30, 50]);
}

// ---------- Accent color theme ----------
function _hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function applyAccentColor(color) {
  const root = document.documentElement;
  root.style.setProperty('--accent', color);
  try {
    const [r, g, b] = _hexToRgb(color);
    root.style.setProperty('--accent-fg', (r*299 + g*587 + b*114) > 145000 ? '#10241e' : '#fff');
    root.style.setProperty('--accent-soft', `rgba(${r},${g},${b},0.10)`);
    root.style.setProperty('--accent-glow', `rgba(${r},${g},${b},0.35)`);
  } catch (e) { /* ignore — fallback values from CSS are fine */ }
  localStorage.setItem('scores.accentColor', color);
}
function initAccentColor() {
  const saved = localStorage.getItem('scores.accentColor');
  if (saved) applyAccentColor(saved);
}

// ---------- Toast notification ----------
function showToast(msg, duration = 1800) {
  document.querySelector('.toast')?.remove();
  const toast = el('div', { class: 'toast', role: 'status' }, msg);
  document.body.appendChild(toast);
  // Double rAF : pas de forced layout (même correctif que render())
  requestAnimationFrame(() => requestAnimationFrame(() => toast.classList.add('show')));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

const _celebratedMatches = new Set();

// ---------- DB merge (conflict resolution) ----------
function mergeDbs(local, remote) {
  // Union players by id (newer name wins by updatedAt tiebreak if present, else local)
  const byId = arr => Object.fromEntries(arr.map(x => [x.id, x]));
  const lp = byId(local.players), rp = byId(remote.players);
  const players = Object.values({ ...rp, ...lp });

  const lg = byId(local.games), rg = byId(remote.games);
  const games = Object.values({ ...rg, ...lg });

  // Matches: union by id; for each match, merge fields and rounds
  const lm = byId(local.matches), rm = byId(remote.matches);
  const allIds = new Set([...Object.keys(lm), ...Object.keys(rm)]);
  const matches = [];
  for (const id of allIds) {
    const a = lm[id], b = rm[id];
    if (!a) { matches.push(b); continue; }
    if (!b) { matches.push(a); continue; }
    // merge rounds by n, keeping the round with the latest "at"
    const byN = {};
    for (const r of a.rounds) byN[r.n] = r;
    for (const r of b.rounds) {
      const ex = byN[r.n];
      if (!ex || (r.at || '') > (ex.at || '')) byN[r.n] = r;
    }
    const rounds = Object.values(byN).sort((x, y) => x.n - y.n);
    // status: if either finished, finished
    const status = (a.status === 'finished' || b.status === 'finished') ? 'finished' : 'ongoing';
    const endedAt = a.endedAt && b.endedAt ? (a.endedAt > b.endedAt ? a.endedAt : b.endedAt) : (a.endedAt || b.endedAt);
    const winnerIds = a.winnerIds || b.winnerIds;
    // playerIds: take union (in case a device added a player)
    const playerIds = Array.from(new Set([...(a.playerIds || []), ...(b.playerIds || [])]));
    const mergedMatch = { ...a, ...b, rounds, status, endedAt, winnerIds, playerIds };
    // Le jeu et sa règle de fin doivent venir de la même version.
    const source = a.status !== b.status ? (a.status === 'finished' ? a : b)
      : (a.gameChangedAt || '') > (b.gameChangedAt || '') ? a : b;
    mergedMatch.gameId = source.gameId;
    mergedMatch.gameChangedAt = source.gameChangedAt;
    mergedMatch.endOverride = source.endOverride;
    matches.push(mergedMatch);
  }

  // Locks: take remote (server is source of truth); also drop expired
  const now = Date.now();
  const locks = {};
  for (const [mid, perRound] of Object.entries(remote.locks || {})) {
    locks[mid] = {};
    for (const [n, lk] of Object.entries(perRound)) {
      if (lk && lk.expiresAt && new Date(lk.expiresAt).getTime() > now) {
        locks[mid][n] = lk;
      }
    }
    if (!Object.keys(locks[mid]).length) delete locks[mid];
  }

  const trash = { ...(remote.trash || {}) };
  for (const [id, record] of Object.entries(local.trash || {})) {
    const other = trash[id];
    // A final purge wins even over a restore from a device with a later clock.
    const purged = record.status === 'purged';
    const otherPurged = other?.status === 'purged';
    if (!other || (purged && !otherPurged) || (purged === otherPurged && record.at > other.at)) {
      trash[id] = record;
    }
  }
  const merged = {
    version: Math.max(local.version || 0, remote.version || 0) + 1,
    updatedAt: new Date().toISOString(),
    players, games, matches, locks, trash,
  };
  normalizeTrash(merged);
  return merged;
}

// ---------- Save (debounced + conflict-resolving) ----------
let saveTimer = null;
function pendingKey() {
  const id = drive.currentFile().id, email = drive.getUser().email;
  return id && email ? 'scores.pending.' + id + '.' + email : null;
}
function readPending() {
  try { const key = pendingKey(); return key ? JSON.parse(localStorage.getItem(key) || 'null') : null; }
  catch (_) { return null; }
}
function persistPending() {
  state.pendingSave = true;
  try {
    const key = pendingKey();
    if (!key) throw new Error(T('Identité ou fichier indisponible'));
    localStorage.setItem(key, JSON.stringify({ db: state.db }));
    state.storageFailed = false;
  } catch (_) { state.storageFailed = true; }
}
function clearPending() {
  try { const key = pendingKey(); if (key) localStorage.removeItem(key); }
  catch (_) { /* retain copy if removal fails */ }
  state.pendingSave = false;
  state.storageFailed = false;
}
function scheduleSave() {
  if (state.demo) return;
  if (!canEdit()) { console.warn('Modification ignorée : consultation seule'); return; }
  state.pendingGeneration++;
  persistPending();
  syncbar('warn', state.storageFailed ? T('Sauvegarde locale impossible : ne ferme pas l’application.') : T('Synchronisation en attente'));
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; doSave(); }, 800);
}
function retryPending() {
  if (!state.db || !state.pendingSave || state.saving || saveTimer || !navigator.onLine) return;
  doSave();
}
window.addEventListener('online', retryPending);
window.addEventListener('offline', () => {
  if (state.db) syncbar('warn', state.storageFailed ? T('Sauvegarde locale impossible') : T('Hors connexion · synchronisation en attente'));
});
window.addEventListener('beforeunload', e => {
  if (state.pendingSave && state.storageFailed) { e.preventDefault(); e.returnValue = ''; }
});

async function doSave() {
  if (state.saving) { state.saveQueued = true; return; }
  if (!navigator.onLine) { syncbar('error', ''); return; }
  state.saving = true;
  const generation = state.pendingGeneration;
  // AbortController : ac.abort() annule réellement le fetch en cours (contrairement à l'ancien
  // pattern où on resetait juste state.saving pendant qu'un fetch pouvait encore tourner).
  // Évite la race condition de deux doSave() simultanés après un safety timeout.
  const ac = new AbortController();
  const safetyTimer = setTimeout(() => {
    if (state.saving) ac.abort(); // AbortError → catch → finally → state.saving = false
  }, 15000);
  syncbar('warn', T('Sync…'));
  try {
    normalizeTrash(state.db);
    state.db.updatedAt = new Date().toISOString();
    state.db.version = (state.db.version || 0) + 1;
    try {
      state.revisionId = await drive.saveDb(state.db, state.revisionId, ac.signal);
      if (generation === state.pendingGeneration) clearPending();
      syncbar('ok', T('Synchronisé'));
    } catch (e) {
      if (e.code === 'CONFLICT') {
        const { db: remote, revisionId } = await drive.loadDb(ac.signal);
        state.db = mergeDbs(state.db, remote);
        persistPending();
        state.revisionId = revisionId;
        state.revisionId = await drive.saveDb(state.db, state.revisionId, ac.signal);
        if (generation === state.pendingGeneration) clearPending();
        syncbar('ok', T('Synchronisé (fusion)'));
        render();
      } else throw e;
    }
  } catch (e) {
    if (e.code === 'REFUSED') accessChanged(e.access);
    else syncbar('error', '');
    console.error('[doSave]', e);
  } finally {
    clearTimeout(safetyTimer);
    state.saving = false;
    if (state.saveQueued) { state.saveQueued = false; scheduleSave(); }
    if (state.retryTimer) clearTimeout(state.retryTimer);
    if (state.pendingSave) state.retryTimer = setTimeout(retryPending, 15000);
  }
}

// ---------- Bootstrap ----------
init();

async function init() {
  initAccentColor();
  renderWelcome({ waiting: true });
  await drive.init({
    clientId: GOOGLE_CLIENT_ID,
    onDbChange: (db) => { if (state.pendingSave || state.saving || saveTimer) { state.db = mergeDbs(state.db, db); state.revisionId = drive.getCachedRevision(); scheduleSave(); } else { adoptDb(db, drive.getCachedRevision()); } render(); },
    onSyncStatus: (s, m) => syncbar(s, m),
    onAccessChange: accessChanged,
  });
  if (state.demo) return;
  renderWelcome();
}

// ---------- Welcome / setup ----------
function readScoresImport(text) {
  let db;
  try { db = JSON.parse(text); }
  catch (_) { throw new Error(T('Ce fichier ne contient pas de JSON valide.')); }

  const obj = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const name = x => typeof x === 'string' && x.trim().length > 0;
  const id = x => name(x) && !['__proto__', 'constructor', 'prototype'].includes(x);
  const date = x => typeof x === 'string' && Number.isFinite(Date.parse(x));
  const unique = rows => new Set(rows.map(r => r.id)).size === rows.length;
  const rule = r => obj(r) && (r.type === 'manual' ||
    (['rounds', 'threshold'].includes(r.type) && Number.isFinite(r.value) && r.value > 0));
  const match = m => obj(m) && id(m.id) && id(m.gameId) && date(m.startedAt) &&
    ['ongoing', 'finished'].includes(m.status) &&
    (m.endedAt == null || date(m.endedAt)) &&
    Array.isArray(m.playerIds) && m.playerIds.every(id) &&
    (m.winnerIds == null || (Array.isArray(m.winnerIds) && m.winnerIds.every(id))) &&
    (m.endOverride == null || rule(m.endOverride)) &&
    Array.isArray(m.rounds) && m.rounds.every(r => obj(r) && Number.isInteger(r.n) &&
      r.n >= 1 && obj(r.scores) && Object.entries(r.scores).every(([pid, score]) =>
        id(pid) && (score === null || Number.isFinite(score))));
  const trashValid = trash => obj(trash) && Object.entries(trash).every(([mid, r]) =>
    id(mid) && obj(r) && date(r.at) &&
    (r.status === 'deleted' ? match(r.match) && r.match.id === mid :
      ['restored', 'purged'].includes(r.status)));

  if (!obj(db) || !Array.isArray(db.players) ||
      !db.players.every(p => obj(p) && id(p.id) && name(p.name)) || !unique(db.players) ||
      !Array.isArray(db.games) || !db.games.every(g => obj(g) && id(g.id) &&
        name(g.name) && ['low', 'high'].includes(g.scoreDir) && rule(g.end)) || !unique(db.games) ||
      !Array.isArray(db.matches) || !db.matches.every(match) || !unique(db.matches) ||
      (db.trash != null && !trashValid(db.trash))) {
    throw new Error(T('Choisis un fichier JSON de sauvegarde compatible avec Scores.'));
  }
  return {
    version: Number.isSafeInteger(db.version) && db.version > 0 ? db.version : 1,
    updatedAt: date(db.updatedAt) ? db.updatedAt : new Date().toISOString(),
    players: db.players,
    games: db.games,
    matches: db.matches,
    trash: db.trash || {},
    locks: {},
  };
}

async function renderWelcome({ waiting = false } = {}) {
  const screen = $('#screen');
  screen.innerHTML = '';
  $('#tabs').innerHTML = '';
  $('#userbox').innerHTML = '';
  const bar = $('#tabbar');
  if (bar) bar.hidden = true;
  const v = tpl('tpl-welcome');
  screen.appendChild(v);
  v.querySelector('.hero').append(ui.cards());
  v.querySelector('#try-demo').onclick = startDemo;
  v.append(languageField());
  const btn = v.querySelector('#btn-signin');
  btn.disabled = waiting;
  if (waiting) btn.textContent = T('Chargement de Google…');
  btn.onclick = async () => {
    btn.disabled = true;
    v.querySelector('#try-demo').hidden = true;
    try {
      await drive.signIn();
      await afterSignIn(v);
    } catch (e) { btn.disabled = false; v.querySelector('#try-demo').hidden = false; tell({ title: T('Connexion échouée'), text: e.message }); }
  };
}

async function afterSignIn(welcomeEl) {
  // Render user box
  renderTopbar();
  // Try cached fileId first
  let fid = drive.cachedFileId();
  if (fid) {
    try {
      return enterDb(await drive.readDbFile(fid));
    } catch (e) {
      console.warn('Impossible de charger le fichier en cache:', e);
    }
  }
  // Search Drive
  // A failed search must not look like an empty Drive: the person would create a second database.
  let found;
  try { found = await drive.listDbFiles(); }
  catch (e) { throw new Error(T('Impossible de chercher tes bases dans Google Drive. Vérifie ta connexion, puis réessaie.')); }
  if (found.length === 1) return enterDb(await drive.readDbFile(found[0].id));
  // Otherwise show setup actions
  if (welcomeEl) {
    welcomeEl.querySelector('#btn-signin').hidden = true;
    welcomeEl.querySelector('#setup-actions').hidden = false;
    welcomeEl.querySelector('#intro').hidden = true;
    const setup = welcomeEl.querySelector('#setup-actions');
    const create = setup.querySelector('#btn-create-db');
    const explain = (title, text) => {
      setup.querySelector('#setup-title').textContent = title;
      setup.querySelector('#setup-text').textContent = text;
      create.classList.remove('primary');
      create.textContent = T('Créer une nouvelle base');
    };
    if (found.length) {
      explain(T('Quelle base ouvrir ?'), T('Tu pourras en changer dans les réglages.'));
      setup.querySelector('#found-dbs').append(...found.map(f => el('button', { type: 'button', onclick: async () => {
        try { enterDb(await drive.readDbFile(f.id)); }
        catch (e) { tell({ title: T('Ouverture impossible'), text: e.message }); }
      } }, drive.dbLabel(f.name) + ' · ' + dbDetail(f))));
    } else if (fid) {
      // This device already had a database: lead back to it rather than to a new one.
      const pick = setup.querySelector('#btn-pick-db');
      explain(T('Retrouve ta base'), T('Tes parties sont dans une base partagée. Ouvre-la et choisis le fichier « scores-famille-db ». Google ne le demande qu’une fois par compte.'));
      pick.textContent = T('Ouvrir la base partagée');
      pick.classList.add('primary');
      create.before(pick);
    }
    const importInput = setup.querySelector('#import-db-file');
    const buttons = [...setup.querySelectorAll('button')];
    let creating = false;
    async function createNewDb(getDb) {
      if (creating) return;
      creating = true;
      buttons.forEach(b => { b.disabled = true; });
      try {
        const db = await getDb();
        if (!db) return;
        const name = found.length ? await askDbName() : '';
        if (name === null) return;
        normalizeTrash(db);
        enterDb({ ...await drive.createDbFile(db, name), db });
      } catch (e) { tell({ title: T('Création de la base impossible'), text: e.message }); }
      finally {
        creating = false;
        buttons.forEach(b => { b.disabled = false; });
      }
    }
    create.onclick = () => createNewDb(emptyDb);
    setup.querySelector('#btn-import-db').onclick = () => importInput.click();
    importInput.onchange = () => {
      const file = importInput.files[0];
      importInput.value = '';
      if (!file) return;
      return createNewDb(async () => {
        if (file.size > 20 * 1024 * 1024) throw new Error(T('Le fichier dépasse la limite de 20 Mo.'));
        const db = readScoresImport(await file.text());
        const ok = await ask({
          title: T('Créer cette base ?'),
          text: T('Elle contiendra {0} joueur(s) et {1} partie(s) dans ton Google Drive. Une base existante ne sera pas remplacée.', db.players.length, db.matches.length),
          action: T('Créer'),
        });
        return ok ? db : null;
      });
    };
    setup.querySelector('#btn-create-db-seed').onclick = () => createNewDb(async () => {
      const res = await fetch('./seed.json?v=' + encodeURIComponent(assetVersion), { cache: 'no-store' });
      if (!res.ok) throw new Error(T('Exemple de démonstration indisponible.'));
      const seed = JSON.parse(await res.text());
      const names = { 'Joueur démo A': T('Joueur démo A'), 'Joueur démo B': T('Joueur démo B'), 'Jeu de démonstration': T('Jeu de démonstration') };
      for (const row of [...seed.players, ...seed.games]) row.name = names[row.name] ?? row.name;
      return readScoresImport(JSON.stringify(seed));
    });
    welcomeEl.querySelector('#btn-pick-db').onclick = async () => {
      try {
        enterDb(await drive.readDbFile((await drive.pickFile()).id));
      } catch (e) {
        if (e.message !== 'Picker annulé') tell({ title: T('Ouverture impossible'), text: e.message });
      }
    };
  }
}

// ---------- Databases ----------
// Opens a database that is already loaded. Everything here is synchronous, so that
// nothing from the previous database can slip into the new one.
function enterDb(file) {
  clearLockRefresh();
  drive.useDbFile(file);
  setAccess(file.canEdit === false ? 'read' : 'edit');
  state.currentMatchId = null;
  state.newMatch = { gameId: null, playerIds: [] };
  adoptDb(file.db, file.revisionId);
  drive.startPoll(30000);
  goto('home');
}

function dbDetail(f) {
  return [f.ownedByMe === false && T('partagée par {0}', (f.owners?.[0]?.displayName || T('un proche'))),
    f.modifiedTime && T('modifiée le {0}', fmtDate(f.modifiedTime))].filter(Boolean).join(' · ');
}

// A change that is not in Drive yet belongs to the open database: never switch before it is saved.
function switchBlocker() {
  if (['match', 'newMatch'].includes(state.currentScreen)) return T('Reviens d’abord à l’écran Parties.');
  if (state.pendingSave || state.saving || saveTimer || state.saveQueued) return T('Attends la fin de la synchronisation.');
  return null;
}

// `load` returns the database to open, or null when the person gives up.
async function switchDb(load) {
  try {
    const file = await load();
    if (!file) return false;
    const blocker = switchBlocker();
    if (blocker) { showToast(blocker, 2600); return false; }
    enterDb(file);
    showToast(T('Base ouverte : {0}', drive.dbLabel(file.name)), 2600);
    return true;
  } catch (e) {
    if (e.message !== 'Picker annulé') tell({ title: T('Ouverture impossible'), text: e.message });
    return false;
  }
}

async function askDbName() {
  const name = await askText({ title: T('Nouvelle base'), text: T('Donne-lui un nom, par exemple « Vacances ».'), label: T('Nom de la base'), action: T('Continuer') });
  if (name === null) return null;
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!clean) { showToast(T('Donne un nom à la base.'), 2600); return null; }
  return clean;
}

async function newDatabase() {
  const name = await askDbName();
  if (!name) return;
  const content = state.db.players.length + state.db.games.length === 0 ? 'empty' : await choose({
    title: T('Que contient « {0} » ?', name), text: T('La base actuelle ne change pas.'),
    options: [
      { value: 'copy', label: T('Mêmes joueurs et mêmes jeux'), detail: T('Sans aucune partie') },
      { value: 'empty', label: T('Rien, je pars de zéro') },
    ],
  });
  if (!content) return;
  const created = await switchDb(async () => {
    const blocker = switchBlocker();
    if (blocker) { showToast(blocker, 2600); return null; }
    const db = emptyDb();
    if (content === 'copy') {
      db.players = structuredClone(state.db.players);
      db.games = structuredClone(state.db.games);
    }
    return { ...await drive.createDbFile(db, name), db };
  });
  if (created) tell({ title: T('Base créée'), text: T('Pour l’instant, elle n’est visible que par toi. Pour jouer à plusieurs, partage le fichier « {0} » en Éditeur depuis Google Drive.', drive.currentFile().name) });
}

async function chooseDatabase() {
  const blocker = switchBlocker();
  if (blocker) return showToast(blocker, 2600);
  let files;
  try { files = await drive.listDbFiles(); }
  catch (e) { return tell({ title: T('Bases introuvables'), text: T('Vérifie ta connexion, puis réessaie.') }); }
  const current = drive.currentFile();
  if (!files.some(f => f.id === current.id)) files.unshift(current);
  const choice = await choose({
    title: T('Changer de base'),
    options: [
      ...files.map(f => ({ value: f.id, label: drive.dbLabel(f.name), current: f.id === current.id,
        detail: [f.id === current.id && 'ouverte', dbDetail(f)].filter(Boolean).join(' · ') })),
      { value: 'shared', label: T('Ouvrir une base partagée'), detail: T('Choisir le fichier dans Google Drive') },
      { value: 'new', label: T('Créer une nouvelle base') },
    ],
  });
  if (!choice || choice === current.id) return;
  if (choice === 'new') return newDatabase();
  if (choice === 'shared') return switchDb(async () => drive.readDbFile((await drive.pickFile()).id));
  return switchDb(() => drive.readDbFile(choice));
}

// This session never calls Drive save, reads pending scores or persists matches.
function startDemo() {
  state.demo = true;
  const players = ['Léa', 'Hugo', 'Jade', 'Paul'].map((name, i) => ({ id: 'demo' + i, name }));
  const games = ['Skyjo', 'Qwixx', 'Rami', '6 qui prend !'].map((name, i) => ({
    id: 'g' + i, name, scoreDir: i === 1 ? 'high' : 'low',
    end: i === 0 || i === 3 ? { type: 'threshold', value: i ? 66 : 100 } : { type: 'manual' },
  }));
  const matches = [
    [[12,16,8,22], [7,13,22,9], [-2,5,8,12], [11,8,16,20]],
    [[87,112,68,72]], [[35,49,12,60]], [[7,14,20,19]],
  ].map((rounds, i) => {
    const date = new Date(Date.now() - i * 86400000).toISOString();
    const playerIds = players.map(p => p.id);
    return {
      id: 'match' + i, playerIds, gameId: games[i].id, startedAt: date,
      status: i ? 'finished' : 'ongoing', endedAt: i ? date : null,
      rounds: rounds.map((r, j) => ({
        n: j + 1, at: date, by: 'demo', scores: Object.fromEntries(playerIds.map((id, k) => [id, r[k]])),
      })),
    };
  });
  state.db = { ...emptyDb(), players, games, matches };
  $('#syncbar').textContent = T('Démo · les modifications seront perdues en quittant');
  guide.show({ screen: 'home', target: 'resume', text: T('Pour essayer, touche « Reprendre », puis note une manche.') });
}

function face(p, size, mood) {
  return ui.avatar(p, state.db.players.indexOf(p), size, mood);
}
function tileOf(game) {
  return ui.gameTileFor(game, Math.max(0, state.db.games.indexOf(game)));
}
// Visage avec couronne éventuelle : le meneur se repère d’un coup d’œil.
function portrait(p, { size, mood, crowned = false } = {}) {
  return el('span', { class: 'portrait' + (crowned ? ' crowned' : '') },
    face(p, size, mood), crowned ? ui.crownIcon() : null);
}
const inkOf = p => ui.playerInk(p, state.db.players.indexOf(p));

// Marches 1, 2, 3 dans l’ordre du DOM ; le CSS place le premier au centre.
function podiumStage(entries, players, sizes = [62, 46]) {
  return el('ol', { class: 'stage' }, ...entries.map(({ pid, rank, value }, i) =>
    el('li', { class: 'step-' + rank, style: `--slot:${i}; order:${[2, 1, 3][i] ?? i + 1}` },
      el('div', { class: 'who' },
        portrait(players[pid], { size: sizes[rank === 1 ? 0 : 1], mood: rank === 1 ? 'happy' : null, crowned: rank === 1 }),
        el('strong', {}, players[pid]?.name || '?')),
      el('div', { class: 'block' }, el('b', {}, String(rank)), el('span', {}, value)))));
}

// Tirage au sort d'un jeu (« À quoi on joue ? »).
function openGameRoulette() {
  const games = state.db.games;
  if (games.length < 2) return;
  let timer = null;
  let chosenGame = null;
  const close = () => {
    clearTimeout(timer);
    dialog.classList.add('closing');
    setTimeout(() => { dialog.close(); dialog.remove(); }, fx.calm() ? 0 : 160);
  };
  const title = el('h2', { id: 'roulette-title' }, T('À quoi on joue ?'));
  const sub = el('p', {}, T('Tirage au sort dans ta collection'));
  const grid = el('div', { class: 'roulette-grid' });
  const items = games.map(g => {
    const item = el('div', { class: 'roulette-item' }, tileOf(g), el('span', {}, g.name));
    grid.append(item);
    return item;
  });
  const playBtn = el('button', {
    type: 'button', class: 'primary edits', hidden: true,
    onclick: () => {
      if (!chosenGame) return;
      state.newMatch = { gameId: chosenGame.id, playerIds: [] };
      close();
      goto('newMatch');
    },
  }, T('Jouer'));
  const spinBtn = el('button', { type: 'button', onclick: spin }, T('Relancer'));
  const closeBtn = el('button', { type: 'button', onclick: close }, T('Fermer'));
  const sheet = el('div', { class: 'sheet' },
    title, sub, grid,
    el('div', { class: 'sheet-actions' }, closeBtn, spinBtn, playBtn));
  const dialog = el('dialog', {
    class: 'overlay', 'aria-labelledby': 'roulette-title',
    onclick: e => { if (e.target === dialog) close(); },
    oncancel: e => { e.preventDefault(); close(); },
  }, sheet);
  document.body.append(dialog);
  dialog.showModal();

  function spin() {
    clearTimeout(timer);
    chosenGame = null;
    playBtn.hidden = true;
    spinBtn.disabled = true;
    items.forEach(x => x.classList.remove('spot', 'picked'));
    const winner = Math.floor(Math.random() * games.length);
    const hops = fx.calm() ? 0 : Math.max(12, games.length * 3) + winner;
    const step = i => {
      if (!dialog.isConnected) return;
      const idx = i % games.length;
      items.forEach((x, k) => x.classList.toggle('spot', k === idx));
      if (i < hops) {
        fx.sfx('tick'); haptic('light');
        timer = setTimeout(step, 50 + 230 * (i / hops) ** 3, i + 1);
        return;
      }
      chosenGame = games[winner];
      items.forEach(x => x.classList.remove('spot'));
      items[winner].classList.add('picked');
      fx.hop(items[winner].querySelector('.tile'), { iterations: 2 });
      fx.sfx('lead'); haptic('success');
      sub.textContent = T('C’est parti pour {0} !', chosenGame.name);
      playBtn.textContent = T('Jouer à {0}', chosenGame.name);
      playBtn.hidden = false;
      spinBtn.disabled = false;
    };
    step(fx.calm() ? winner : 0);
  }
  spin();
}

// Outils de table en cours de partie : 1 dé, 2 dés, pile ou face.
function openTableTools() {
  let timer = null;
  const close = () => {
    clearTimeout(timer);
    dialog.classList.add('closing');
    setTimeout(() => { dialog.close(); dialog.remove(); }, fx.calm() ? 0 : 160);
  };
  const stage = el('div', { class: 'tool-stage', role: 'status', 'aria-live': 'polite' },
    el('div', { class: 'tool-sub' }, T('Choisis un tirage ci-dessous')));
  const roll = mode => {
    clearTimeout(timer);
    const steps = fx.calm() ? 1 : 9;
    fx.sfx('roll'); haptic('light');
    const draw = i => {
      if (!dialog.isConnected) return;
      if (mode === 'coin') {
        const heads = Math.random() < 0.5;
        const faceNode = el('div', { class: 'coin-face' }, heads ? T('Pile') : T('Face'));
        stage.replaceChildren(faceNode, el('div', { class: 'tool-sub' }, i === steps ? T('Résultat du tirage') : '…'));
        if (i === steps) { fx.hop(faceNode); fx.sfx('lead'); haptic('success'); }
      } else {
        const count = mode === '2d6' ? 2 : 1;
        const vals = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * 6));
        const diceWrap = el('div', { class: 'tool-dice' }, ...vals.map(v => el('div', { class: 'die-face' }, String(v))));
        const subTxt = count === 2 ? T('Total : {0}', vals[0] + vals[1]) : (i === steps ? T('Résultat du dé') : '…');
        stage.replaceChildren(diceWrap, el('div', { class: 'tool-sub' }, subTxt));
        if (i === steps) {
          diceWrap.querySelectorAll('.die-face').forEach(d => fx.hop(d));
          fx.sfx('lead'); haptic('success');
        }
      }
      if (i < steps) timer = setTimeout(draw, 45 + i * 22, i + 1);
    };
    draw(1);
  };
  const sheet = el('div', { class: 'sheet' },
    el('h2', { id: 'tools-title' }, T('Dés et pile ou face')),
    stage,
    el('div', { class: 'sheet-actions' },
      el('button', { type: 'button', class: 'primary', onclick: () => roll('1d6') }, T('1 dé')),
      el('button', { type: 'button', class: 'primary', onclick: () => roll('2d6') }, T('2 dés')),
      el('button', { type: 'button', onclick: () => roll('coin') }, T('Pile ou face')),
      el('button', { type: 'button', onclick: close }, T('Fermer'))));
  const dialog = el('dialog', {
    class: 'overlay', 'aria-labelledby': 'tools-title',
    onclick: e => { if (e.target === dialog) close(); },
    oncancel: e => { e.preventDefault(); close(); },
  }, sheet);
  document.body.append(dialog);
  dialog.showModal();
}

// Génère une carte-souvenir PNG du podium sur un <canvas> 2x.
async function renderShareCardBlob(m, game, players, rankedPids, totals, awards) {
  const W = 720, H = 900;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Fond tapis vert
  ctx.fillStyle = '#103d39';
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.85, H * 0.14, 10, W * 0.85, H * 0.14, 420);
  glow.addColorStop(0, 'rgba(44,117,101,0.9)');
  glow.addColorStop(1, 'rgba(16,61,57,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // En-tête
  ctx.fillStyle = '#ddfa76';
  ctx.font = '700 20px "Bricolage", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(T('Scores Famille').toUpperCase(), W / 2, 64);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 50px "Bricolage", system-ui, sans-serif';
  ctx.fillText(game.name.slice(0, 26), W / 2, 126);

  ctx.fillStyle = '#cbe0da';
  ctx.font = '600 22px system-ui, sans-serif';
  ctx.fillText(`${fmtDate(m.endedAt || m.startedAt)} · ${T('{0} manche(s)', m.rounds.length)}`, W / 2, 166);

  // Podium (jusqu'à 3)
  const top3 = rankedPids.filter(id => totals[id] != null).slice(0, 3);
  const slotX = top3.length === 2 ? [W * 0.36, W * 0.64] : [W * 0.5, W * 0.24, W * 0.76];
  const heights = [190, 140, 108];
  const blockColors = ['#ddfa76', '#bcb1fc', '#ff9b77'];
  const baseY = 470;
  top3.forEach((pid, i) => {
    const x = slotX[i], h = heights[i], w = 156;
    const rank = top3.findIndex(id => totals[id] === totals[pid]) + 1;
    // Bloc
    ctx.fillStyle = blockColors[i];
    ctx.beginPath();
    ctx.roundRect(x - w / 2, baseY - h, w, h, [20, 20, 8, 8]);
    ctx.fill();
    // Rang & points
    ctx.fillStyle = '#103d39';
    ctx.font = '800 46px "Bricolage", system-ui, sans-serif';
    ctx.fillText(String(rank), x, baseY - h + 56);
    ctx.font = '700 24px system-ui, sans-serif';
    ctx.fillText(T('{0} pts', totals[pid]), x, baseY - h + 92);
    // Pastille avatar + nom
    ctx.fillStyle = ui.playerTint(players[pid], state.db.players.indexOf(players[pid]));
    ctx.beginPath();
    ctx.arc(x, baseY - h - 74, i === 0 ? 34 : 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#203936';
    ctx.font = `800 ${i === 0 ? 28 : 22}px "Bricolage", system-ui, sans-serif`;
    ctx.fillText((players[pid]?.name || '?').slice(0, 2).toUpperCase(), x, baseY - h - (i === 0 ? 64 : 66));
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 24px "Bricolage", system-ui, sans-serif';
    ctx.fillText((players[pid]?.name || '?').slice(0, 14), x, baseY - h - 18);
  });

  // Mini-courbe d'évolution si >= 2 manches
  let cursorY = 515;
  if (m.rounds.length >= 2) {
    const chartX = 72, chartW = W - 144, chartH = 140;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.roundRect(chartX - 16, cursorY - 12, chartW + 32, chartH + 24, 20);
    ctx.fill();
    const inks = ui.distinctInks(m.playerIds.map(id => inkOf(players[id])));
    const series = m.playerIds.map((id, i) => {
      let tot = 0;
      return { color: inks[i], pts: m.rounds.map(r => (tot += Number(r.scores[id] ?? 0))) };
    });
    let min = 0, max = 0;
    for (const s of series) for (const v of s.pts) { min = Math.min(min, v); max = Math.max(max, v); }
    for (const s of series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      s.pts.forEach((v, idx) => {
        const px = chartX + idx * chartW / (s.pts.length - 1);
        const py = cursorY + chartH - ((v - min) / (max - min || 1)) * chartH;
        if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    cursorY += chartH + 46;
  }

  // Titres de soirée ou classement complet
  ctx.textAlign = 'center';
  if (awards.length) {
    ctx.fillStyle = '#ddfa76';
    ctx.font = '700 22px system-ui, sans-serif';
    awards.forEach((a, idx) => {
      ctx.fillText(a.summary, W / 2, cursorY + idx * 36);
    });
    cursorY += awards.length * 36 + 18;
  }
  const rest = rankedPids.slice(3).filter(id => totals[id] != null);
  if (rest.length) {
    ctx.fillStyle = '#cbe0da';
    ctx.font = '600 20px system-ui, sans-serif';
    ctx.fillText(rest.map(id => `${players[id]?.name || '?'} : ${totals[id]}`).join(' · '), W / 2, Math.min(H - 42, cursorY + 12));
  }

  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

let lastSlot = 0;
function languageField() {
  return el('label', { class: 'language' }, T('Langue'), el('select', {
    onchange: e => {
      if (state.pendingSave || state.saving) { e.target.value = chosen; return showToast(T('Attends la fin de la synchronisation.'), 2600); }
      setLang(e.target.value);
      location.reload();
    },
  }, el('option', { value: '' }, T('Automatique')),
  ...Object.entries(LANGS).map(([code, name]) => el('option', { value: code, lang: code, selected: code === chosen }, name))));
}

/** Un nouvel onglet : quitter l'app obligerait à se reconnecter. */
function publicPages() {
  const folder = lang === 'fr' ? '' : `${lang}/`;
  return [['presentation', T('Présentation')], ['confidentialite', T('Confidentialité')], ['conditions', T('Conditions')]]
    .map(([page, label]) => el('a', { href: `${folder}${page}.html`, target: '_blank', rel: 'noopener' }, label));
}

function renderTopbar() {
  const u = drive.getUser();
  const ub = $('#userbox');
  ub.replaceChildren();
  if (state.demo) {
    ub.append(el('button', { onclick: () => location.reload() }, T('Quitter la démo')));
  } else {
    const menu = el('details', {}, el('summary', {}, T('Réglages')));
    const box = el('div', { class: 'settings card' },
      el('strong', {}, u.name || u.email || T('Compte Google')),
      el('small', {}, T('Scores · v{0}', APP_VERSION)),
      state.db ? el('div', {}, T('Base : {0}', drive.dbLabel(drive.currentFile().name))) : null,
      state.db ? el('button', { onclick: () => { menu.open = false; chooseDatabase(); } }, T('Changer de base')) : null,
      languageField(),
      el('label', {}, T('Couleur'), el('input', {
        type: 'color', value: localStorage.getItem('scores.accentColor') || '#103d39',
        oninput: e => applyAccentColor(e.target.value),
      })),
      el('button', { onclick: () => {
        localStorage.removeItem('scores.accentColor');
        for (const prop of ['--accent', '--accent-soft', '--accent-glow', '--accent-fg']) {
          document.documentElement.style.removeProperty(prop);
        }
        renderTopbar();
      } }, T('Couleur par défaut')),
      el('label', {}, T('Animations'), el('input', {
        type: 'checkbox', class: 'switch', checked: fx.animationsEnabled(),
        onchange: e => { fx.setAnimations(e.target.checked); fx.pop(e.target); },
      })),
      el('label', {}, T('Sons'), el('input', {
        type: 'checkbox', class: 'switch', checked: fx.soundsEnabled(),
        onchange: e => { fx.setSounds(e.target.checked); if (e.target.checked) fx.sfx('tap'); fx.pop(e.target); },
      })),
      el('button', { onclick: () => {
        if (state.pendingSave || state.saving) return showToast(T('Attends la fin de la synchronisation.'), 2600);
        drive.signOut();
        location.reload();
      } }, T('Déconnexion')),
      el('small', { class: 'pages' }, ...publicPages()),
    );
    menu.append(box);
    ub.append(menu);
  }
  if (state.db) ub.prepend(el('button', { class: 'help', 'aria-label': T('Aide'), title: T('Aide'), onclick: guide.help }, '?'));

  const nav = [['home',T('Parties'),'home'], ['history',T('Historique'),'time'],
    ['stats',T('Palmarès'),'stats'], ['players',T('Collection'),'box']];
  const section = ({ games: 'players', match: 'home', newMatch: 'home' })[state.currentScreen] || state.currentScreen;
  for (const bar of [$('#tabs'), $('#tabbar')]) {
    bar.replaceChildren();
    bar.hidden = !state.db || state.currentScreen === 'match';
    if (bar.hidden) continue;
    for (const [id, label, icon] of nav) {
      const active = section === id;
      const button = el('button', {
        class: active ? 'active' : '', 'aria-current': active ? 'page' : null,
        onclick: () => { haptic('light'); goto(id); },
      }, label);
      if (bar.id === 'tabbar') button.prepend(el('span', { class: 'ico ico-' + icon }, ui.icon(icon)));
      bar.append(button);
    }
    if (bar.id === 'tabbar') {
      const slot = nav.findIndex(([id]) => id === section);
      const pill = el('span', { class: 'pill', 'aria-hidden': 'true', style: `transform:translateX(${slot * 100}%)` });
      bar.prepend(pill);
      if (lastSlot !== slot) {
        fx.animate(pill, [{ transform: `translateX(${lastSlot * 100}%)` }, { transform: `translateX(${slot * 100}%)` }], { duration: 440 });
        bar.children[slot + 1]?.classList.add('arrived');
      }
      lastSlot = slot;
    }
  }
}

function collectionTabs(screen) {
  const bar = el('div', { class: 'collection-tabs' });
  for (const [id, label] of [['players', T('Joueurs')], ['games', T('Jeux')]]) {
    bar.append(el('button', {
      class: id === state.currentScreen ? 'primary' : '',
      onclick: () => goto(id),
    }, label));
  }
  screen.append(bar);
}

function goto(screen, opts = {}) {
  // Cleanup when leaving match screen
  if (state.currentScreen === 'match' && screen !== 'match') {
    clearLockRefresh();
    // Hors match : poll toutes les 30s (assez pour détecter une partie démarrée par quelqu'un d'autre)
    try { drive.setPollInterval(30000); } catch (e) {}
  }
  fx.stopConfetti();
  const depth = { home: 0, history: 1, stats: 2, players: 3, games: 3.5, newMatch: 4, match: 5 };
  const forward = depth[screen] >= (depth[state.currentScreen] ?? 0);
  state.currentScreen = screen;
  if (opts.matchId !== undefined) state.currentMatchId = opts.matchId;
  renderTopbar();
  fx.enterScreen($('#screen'), forward ? 'right' : 'left');
  render();
  window.scrollTo(0, 0);
}

// ---------- Render dispatcher ----------
function render() {
  try { renderScreen(); } finally { guide.update(); }
}
function renderScreen() {
  if (!state.db) return;
  const s = $('#screen');
  const previous = s.querySelector('.entering #m-entry');
  const draft = previous && new Map([...previous.querySelectorAll('input')].map(i => [i.dataset.pid, i.value]));
  const focus = previous?.contains(document.activeElement) ? document.activeElement.dataset.pid : null;
  s.innerHTML = '';
  if (!canEdit()) s.append(accessNote());
  if (['games','players'].includes(state.currentScreen)) collectionTabs(s);
  try {
    switch (state.currentScreen) {
      case 'home': return renderHome(s);
      case 'newMatch': return renderNewMatch(s);
      case 'match': {
        renderMatch(s);
        const current = s.querySelector('.entering #m-entry');
        if (draft && current && current.dataset.round === previous.dataset.round) {
          for (const input of current.querySelectorAll('input')) {
            if (draft.has(input.dataset.pid)) {
              input.value = draft.get(input.dataset.pid);
              input.oninput();
              if (input.dataset.pid === focus) input.focus({ preventScroll: true });
            }
          }
        }
        return;
      }
      case 'players': return renderPlayers(s);
      case 'games': return renderGames(s);
      case 'stats': return renderStats(s);
      case 'history': return renderHistory(s);
    }
  } catch (e) {
    console.error('[render]', e);
    s.innerHTML = '';
    s.appendChild(el('div', { class: 'card', style: 'margin:20px;' },
      el('p', { style: 'color:var(--bad); font-weight:700;' }, T('⚠️ Erreur d\'affichage')),
      el('p', { style: 'color:var(--muted); font-size:14px;' }, e.message || String(e)),
      el('button', { class: 'primary', onclick: () => goto('home') }, T('Retour à l\'accueil'))
    ));
  }
}

// ---------- Home ----------
function renderHome(screen) {
  const v = tpl('tpl-home');
  screen.appendChild(v);
  v.querySelector('#btn-new-match').onclick = () => {
    state.newMatch = { gameId: state.db.games[0]?.id || null, playerIds: [] };
    goto('newMatch');
  };

  const games = Object.fromEntries(state.db.games.map(g => [g.id, g]));
  const players = Object.fromEntries(state.db.players.map(p => [p.id, p]));

  const ongoing = state.db.matches.filter(m => m.status === 'ongoing')
    .sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
  const recent = state.db.matches.filter(m => m.status === 'finished')
    .sort((a, b) => (b.endedAt || '').localeCompare(a.endedAt || ''))
    .slice(0, 6);

  const featured = v.querySelector('#featured');
  const create = v.querySelector('#btn-new-match');
  create.prepend(ui.icon('plus'));
  const hero = el('div', { class: 'hero' }, ui.cards());
  featured.append(hero);
  const open = m => goto('match', { matchId: m.id });
  const canRoulette = state.db.games.length >= 2 && state.db.players.length >= 2;
  if (ongoing.length) {
    const m = ongoing[0], game = games[m.gameId];
    const rule = endRuleOfMatch(m, game || { end: { type: 'manual' } });
    const step = (m.rounds.at(-1)?.n || 0) + 1;
    const leading = game && m.rounds.length ? stats.winnersOfMatch(m, game) : [];
    const goal = rule.type === 'rounds' ? ' ' + T('sur {0}', rule.value) :
      rule.type === 'threshold' ? ' · ' + T('Seuil {0}', rule.value) : '';
    hero.append(
      el('span', { class: 'eyebrow' }, T('●  En cours')),
      el('h2', {}, game?.name || T('Jeu inconnu')),
      el('div', { class: 'step' }, T('Manche {0}{1}', step, goal)),
      el('div', { class: 'faces', title: m.playerIds.map(id => players[id]?.name).join(', ') },
        ...m.playerIds.map(id => portrait(players[id], { size: 34, crowned: leading.includes(id), mood: leading.includes(id) ? 'happy' : null }))),
      el('button', { onclick: () => open(m) }, canEdit() ? T('Reprendre') : T('Voir la partie'), ui.icon('go'))
    );
    if (canRoulette) {
      const actions = el('div', { class: 'home-actions' });
      create.before(actions);
      actions.append(create, el('button', {
        type: 'button', class: 'roulette-btn', title: T('À quoi on joue ?'),
        onclick: openGameRoulette,
      }, ui.icon('dice'), T('Au hasard')));
    }
  } else {
    hero.append(el('span', { class: 'eyebrow' }, T('Scores Famille')), el('h2', {}, T('On joue ?')));
    hero.append(create);
    if (!state.db.games.length || state.db.players.length < 2) {
      create.remove();
      hero.append(el('p', {}, T('Ajoute un jeu et au moins deux joueurs pour commencer.')),
        el('button', { class: 'edits', onclick: () => goto(state.db.players.length < 2 ? 'players' : 'games') },
          state.db.players.length < 2 ? T('Ajouter des joueurs') : T('Ajouter un jeu'), ui.icon('go')));
    } else if (canRoulette) {
      featured.after(el('div', { class: 'home-actions' }, el('button', {
        type: 'button', class: 'roulette-btn', style: 'flex:1;', onclick: openGameRoulette,
      }, ui.icon('dice'), T('À quoi on joue ?'))));
    }
  }
  const firstSteps = guide.checklist();
  if (firstSteps) v.querySelector('#ongoing-list').before(firstSteps);

  function summary(m) {
    const game = games[m.gameId];
    const wins = game ? stats.winnersOfMatch(m, game) : [];
    const result = wins.length ? T('{0} · {1} pts', wins.map(id => players[id]?.name).join(' & '), stats.totalsOfMatch(m)[wins[0]]) : T('Sans score');
    const detail = m.status === 'finished' ? fmtDate(m.endedAt || m.startedAt) + ' · ' + result :
      T('En cours · {0}', m.playerIds.map(id => players[id]?.name).join(', '));
    return el('button', { class: 'summary', onclick: () => open(m) },
      tileOf(game),
      el('span', {}, el('strong', {}, game?.name || T('Jeu inconnu')), el('small', {}, detail)), ui.icon('next'));
  }
  if (ongoing.length > 1) v.querySelector('#ongoing-list').append(
    el('h2', {}, T('Autres parties en cours')), el('div', { class: 'panel' }, ...ongoing.slice(1).map(summary)));
  v.querySelector('#all-history').onclick = () => goto('history');
  const list = v.querySelector('#recent-list');
  if (recent.length) list.append(el('div', { class: 'panel' }, ...recent.map(summary)));
  else list.previousElementSibling.hidden = true;
}

function matchCard(m, games, players, opts = {}) {
  const g = games[m.gameId];
  const totals = stats.totalsOfMatch(m);
  const winners = m.status === 'finished' && g ? stats.winnersOfMatch(m, g) : [];
  const c = el('div', { class: 'match-card', ...(opts.readOnly ? {} : { onclick: () => goto('match', { matchId: m.id }) }) });
  const metaSpan = m.status === 'finished'
    ? el('span', { class: 'meta' }, fmtDate(m.endedAt || m.startedAt))
    : el('span', { class: 'meta live' }, el('span', { class: 'live-dot' }), T('En cours'));
  const right = el('div', { style: 'display:flex; align-items:center; gap:8px;' }, metaSpan);
  if (m.status === 'finished' && !opts.readOnly) {
    right.appendChild(el('button', {
      class: 'edits', style: 'padding:4px 8px; min-height:32px;',
      title: T('Rejouer (même jeu, mêmes joueurs)'),
      onclick: (e) => { e.stopPropagation(); duplicateMatch(m); },
    }, ui.icon('again')));
  }
  if (opts.deletable !== false) {
    right.appendChild(el('button', {
      class: 'danger edits',
      style: 'padding:4px 8px; min-height:32px;',
      title: T('Supprimer'),
      onclick: (e) => { e.stopPropagation(); deleteMatch(m.id); },
    }, ui.icon('trash')));
  }
  const top = el('div', { class: 'top' },
    el('h3', {}, g?.name || T('(jeu inconnu)')),
    right,
  );
  c.appendChild(top);
  if (m.status === 'finished' && winners.length) {
    const winNames = winners.map(pid => players[pid]?.name || '?').join(' & ');
    c.appendChild(el('div', { class: 'match-winner-line' }, '🏆 ', el('strong', {}, winNames)));
  }
  const sc = el('div', { class: 'scores' });
  for (const pid of m.playerIds) {
    const name = players[pid]?.name || '?';
    const t = totals[pid] != null ? totals[pid] : '-';
    const sp = el('span', {}, `${name}: ${t}`);
    if (winners.includes(pid)) sp.classList.add('win');
    sc.appendChild(sp);
  }
  c.appendChild(sc);
  return c;
}

// ---------- New match ----------
function renderNewMatch(screen) {
  if (!state.db.games.length || state.db.players.length < 2) {
    goto(state.db.players.length < 2 ? 'players' : 'games');
    return;
  }
  const v = tpl('tpl-new-match');
  screen.appendChild(v);
  const picker = v.querySelector('#nm-game');
  state.db.games.forEach((g, i) => {
    const chosen = g.id === state.newMatch.gameId;
    const b = el('button', { type: 'button', class: 'game-card' + (chosen ? ' on' : ''), 'aria-pressed': String(chosen),
      onclick: () => {
        haptic('light'); fx.sfx('tap');
        state.newMatch.gameId = g.id;
        for (const other of picker.children) {
          other.classList.toggle('on', other === b);
          other.setAttribute('aria-pressed', String(other === b));
        }
        fx.animate(b.querySelector('.tile'), [{ transform: 'rotate(-200deg) scale(.7)' }, { transform: 'none' }], { duration: 520 });
        renderGameConfig();
      } }, tileOf(g), el('span', {}, g.name));
    picker.append(b);
    // Une revanche peut porter sur un jeu hors de la zone visible du carrousel.
    if (chosen && i > 2) requestAnimationFrame(() => { picker.scrollLeft = b.offsetLeft - 16; });
  });
  function renderGameConfig() {
    const g = state.db.games.find(x => x.id === state.newMatch.gameId);
    const c = v.querySelector('#nm-game-config');
    c.innerHTML = '';
    if (!g) return;
    const endTxt = gameRuleLabel(g);
    c.appendChild(el('small', {}, endTxt));
    // For Sushi-style "rounds" allow override per match
    if (g.end.type === 'rounds') {
      const wrap = el('div', { class: 'form-row' });
      const lab = el('label', {}, T('Nombre de manches (par défaut {0})', g.end.value));
      const inp = el('input', { type: 'number', min: '1', value: g.end.value, id: 'nm-rounds' });
      lab.appendChild(inp);
      wrap.appendChild(lab);
      c.appendChild(wrap);
    }
  }
  renderGameConfig();

  const pls = v.querySelector('#nm-players');
  const playerCountHint = el('div', {
    style: 'font-size:13px; margin-bottom:4px; color:var(--warn);',
  }, T('0 joueur sélectionné — minimum 2'));
  pls.parentElement.insertBefore(playerCountHint, pls);
  const updatePlayerCountHint = () => {
    const count = state.newMatch.playerIds.length;
    if (count === 0) {
      playerCountHint.textContent = T('0 joueur sélectionné — minimum 2');
      playerCountHint.style.color = 'var(--warn)';
    } else if (count === 1) {
      playerCountHint.textContent = T('1 joueur sélectionné — il en faut au moins 2');
      playerCountHint.style.color = 'var(--warn)';
    } else {
      playerCountHint.textContent = T('{0} joueurs sélectionnés ✓', count);
      playerCountHint.style.color = 'var(--good)';
    }
  };
  // Le numéro rappelle l’ordre de la table, qui sera celui de la saisie.
  function updateSeats() {
    for (const chip of pls.children) {
      const badge = chip.querySelector('.seat');
      const place = state.newMatch.playerIds.indexOf(chip.dataset.pid) + 1;
      const label = place ? String(place) : '';
      if (badge.textContent === label) continue;
      badge.textContent = label;
      if (place) fx.pop(badge);
    }
  }
  for (const p of state.db.players) {
    const c = el('button', { class: 'chip', onclick: () => {
      haptic('light');
      const i = state.newMatch.playerIds.indexOf(p.id);
      if (i >= 0) state.newMatch.playerIds.splice(i, 1);
      else state.newMatch.playerIds.push(p.id);
      c.setAttribute('aria-pressed', String(c.classList.toggle('on')));
      c.querySelector('.face').replaceWith(face(p, 32, i < 0 ? 'happy' : null));
      if (i < 0) fx.hop(c.querySelector('.face'));
      updateSeats();
      updatePlayerCountHint();
    }}, p.name);
    const picked = state.newMatch.playerIds.includes(p.id);
    if (picked) c.classList.add('on');
    c.prepend(face(p, 32, picked ? 'happy' : null));
    c.append(el('span', { class: 'seat' }));
    c.dataset.pid = p.id;
    c.setAttribute('aria-pressed', String(picked));
    pls.appendChild(c);
  }
  updateSeats();
  updatePlayerCountHint();
  v.querySelector('#nm-cancel').onclick = () => goto('home');
  v.querySelector('#nm-start').onclick = () => {
    if (!mayEdit()) return;
    if (state.newMatch.playerIds.length < 2) { haptic('error'); fx.shake(pls); return showToast(T('Sélectionne au moins 2 joueurs.'), 2600); }
    if (!state.newMatch.gameId) return showToast(T('Choisis un jeu.'), 2600);
    const game = state.db.games.find(g => g.id === state.newMatch.gameId);
    const m = {
      id: 'm_' + Math.random().toString(36).slice(2, 12),
      gameId: state.newMatch.gameId,
      playerIds: [...state.newMatch.playerIds],
      startedAt: new Date().toISOString(),
      status: 'ongoing',
      rounds: [],
    };
    // For "rounds" games, allow custom value
    const customRounds = v.querySelector('#nm-rounds');
    if (game.end.type === 'rounds' && customRounds) {
      if (!customRounds.value || !customRounds.reportValidity()) return showToast(T('Indique un nombre entier de manches supérieur à zéro.'), 2600);
      m.endOverride = { type: 'rounds', value: customRounds.valueAsNumber };
    }
    state.db.matches.push(m);
    state.currentMatchId = m.id;
    scheduleSave();
    goto('match');
  };
}

// ---------- Match screen ----------
let lockRefreshTimer = null;
let lockCountdownTimer = null;
function clearLockRefresh() {
  if (lockRefreshTimer) clearInterval(lockRefreshTimer);
  lockRefreshTimer = null;
  if (lockCountdownTimer) clearInterval(lockCountdownTimer);
  lockCountdownTimer = null;
}

// Rejouer : ouvre "Nouvelle partie" pré-remplie avec le jeu et les joueurs
// de la partie donnée (modifiables avant de démarrer). Aucun score repris.
function duplicateMatch(m) {
  haptic('light');
  state.newMatch = { gameId: m.gameId, playerIds: [...m.playerIds] };
  goto('newMatch');
}

async function deleteMatch(matchId) {
  let m = matchById(matchId);
  if (!m) return;
  const game = state.db.games.find(g => g.id === m.gameId);
  if (!await ask({
    title: T('Mettre à la corbeille ?'),
    text: T('{0} du {1}. Tu pourras la restaurer pendant 30 jours.', (game?.name || T('Partie')), fmtDate(m.endedAt || m.startedAt)),
    picture: ui.icon('trash'), action: T('À la corbeille'), danger: true,
  })) return;
  m = matchById(matchId);
  if (!m) { render(); return; }
  if (!mayEdit()) return;
  state.db.trash ||= {};
  state.db.trash[matchId] = { status: 'deleted', at: new Date().toISOString(), match: m };
  state.db.matches = state.db.matches.filter(x => x.id !== matchId);
  if (state.db.locks?.[matchId]) delete state.db.locks[matchId];
  scheduleSave();
  if (state.currentMatchId === matchId) state.currentMatchId = null;
  goto(state.currentScreen === 'match' ? 'home' : state.currentScreen);
}

// Render match metadata block with players list + editable date
function renderMatchMeta(host, m, players) {
  host.innerHTML = '';
  const namesTxt = T('{0} joueurs', m.playerIds.length);
  host.appendChild(document.createTextNode(namesTxt + ' — '));
  const dateField = m.status === 'finished' ? 'endedAt' : 'startedAt';
  const label = m.status === 'finished' ? T('terminée le') : T('démarrée le');
  host.appendChild(document.createTextNode(label + ' '));
  const isoToLocal = (iso) => {
    const d = new Date(iso);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const dateSpan = el('button', {
    class: 'editable-date',
    title: T('Cliquer pour modifier'),
    style: 'text-decoration: underline dotted; cursor: pointer;',
    onclick: () => {
      if (!mayEdit()) return;
      const input = el('input', {
        type: 'datetime-local',
        value: isoToLocal(m[dateField] || m.startedAt),
        style: 'min-height: 32px; padding: 4px 6px;',
      });
      const saveBtn = el('button', {
        style: 'padding: 4px 8px; min-height: 32px; margin-left: 6px;',
        onclick: () => {
          if (!input.value || !mayEdit()) return;
          const iso = new Date(input.value).toISOString();
          m[dateField] = iso;
          if (dateField === 'endedAt' && new Date(iso) < new Date(m.startedAt)) {
            m.startedAt = iso;
          }
          scheduleSave();
          render();
        }
      }, 'OK');
      const cancelBtn = el('button', {
        style: 'padding: 4px 8px; min-height: 32px; margin-left: 4px;',
        onclick: () => renderMatchMeta(host, m, players),
      }, T('Annuler'));
      host.innerHTML = '';
      host.appendChild(document.createTextNode(namesTxt + ' — ' + label + ' '));
      host.appendChild(input);
      host.appendChild(saveBtn);
      host.appendChild(cancelBtn);
      input.focus();
    },
  }, fmtDateTime(m[dateField] || m.startedAt));
  host.appendChild(dateSpan);
}

function endRuleOfMatch(m, game) {
  return m.endOverride || game.end;
}

function isFinished(m, game) {
  if (m.status === 'finished') return true;
  const rule = endRuleOfMatch(m, game);
  if (rule.type === 'rounds') {
    return m.rounds.length >= rule.value;
  } else if (rule.type === 'threshold') {
    const totals = stats.totalsOfMatch(m);
    // Le seuil se franchit à la hausse quel que soit le sens gagnant (ex. Skyjo 100, 6 qui prend 66).
    return Object.values(totals).some(t => t >= rule.value);
  }
  return false;
}

let shownTotals = null;

// 1. le total défile à l’ancienne place ; 2. la ligne glisse vers la nouvelle.
// Le décalage est en % de la hauteur de ligne : aucune mesure du layout.
function revealRow(row, from, to, shift, rule) {
  if (to == null) return;
  fx.count(row.querySelector('.tot'), from, to);
  if (from !== to) fx.animate(row.querySelector('.tot'), [
    { transform: 'none' }, { transform: 'scale(1.22)', offset: .4 }, { transform: 'none' },
  ], { duration: 700, easing: 'ease-out' });
  const bar = row.querySelector('.prog i');
  const clamp = v => Math.max(0, Math.min(rule.value, v));
  if (bar && clamp(to) > 0) fx.animate(bar, [
    { transform: `scaleX(${clamp(from) / clamp(to)})` }, { transform: 'none' },
  ], { duration: 700, easing: fx.GLIDE });
  if (shift) {
    if (shift > 0) row.classList.add('climbing');
    fx.animate(row, [{ transform: `translateY(${shift * 100}%)` }, { transform: 'none' }], { duration: 620, delay: 760 });
  }
  const crown = row.querySelector('.crown');
  if (crown && shift) fx.animate(crown, [
    { transform: 'translateY(-26px) rotate(-30deg)', opacity: 0 }, { transform: 'none', opacity: 1 },
  ], { duration: 520, delay: 1300 });
}

// Tirage au sort du premier joueur : un projecteur saute de ligne en ligne et ralentit.
function drawStarter(list, players, button) {
  const rows = [...list.querySelectorAll('.pl')];
  const winner = Math.floor(Math.random() * rows.length);
  const hops = fx.calm() ? 0 : rows.length * 3 + winner;
  button.disabled = true;
  rows.forEach(row => row.classList.remove('spot', 'starts'));
  const step = i => {
    if (!list.isConnected) return;
    rows.forEach((row, k) => row.classList.toggle('spot', k === i % rows.length));
    if (i < hops) { fx.sfx('tick'); haptic('light'); setTimeout(step, 55 + 240 * (i / hops) ** 3, i + 1); return; }
    const row = rows[winner];
    rows.forEach(other => other.classList.remove('spot'));
    row.classList.add('starts');
    fx.hop(row.querySelector('.portrait'), { iterations: 2 });
    fx.sfx('lead');
    haptic('success');
    showToast(T('{0} commence !', players[row.dataset.pid]?.name || '?'), 2600);
    button.disabled = false;
  };
  step(fx.calm() ? winner : 0);
}

// Une phrase après chaque manche, choisie selon ce qui vient de se passer.
function roundComment(m, game, n, leadersBefore, corrected) {
  if (corrected) return T('Manche {0} corrigée', n);
  const name = id => state.db.players.find(p => p.id === id)?.name || '?';
  const leaders = stats.winnersOfMatch(m, game);
  const rule = endRuleOfMatch(m, game);
  if (leaders.length === 1 && !leadersBefore.includes(leaders[0])) {
    return leadersBefore.length ? T('{0} prend la tête !', name(leaders[0])) : T('{0} démarre en tête !', name(leaders[0]));
  }
  if (leaders.length === 1 && leadersBefore.length > 1) return T('{0} se détache !', name(leaders[0]));
  if (rule.type === 'threshold') {
    const [id, total] = Object.entries(stats.totalsOfMatch(m)).sort((a, b) => b[1] - a[1])[0];
    if (total >= rule.value * .8) return T('{0} est à {1} pts du seuil', name(id), Number((rule.value - total).toFixed(8)));
  }
  if (rule.type === 'rounds' && rule.value - m.rounds.length === 1) return T('Dernière manche !');
  return T('Manche {0} enregistrée', n);
}

function describeAward(award, players) {
  const who = players[award.pid]?.name || '?';
  if (award.type === 'comeback') {
    return { icon: '🚀', label: T('Remontada'), who, detail: T('−{0} pts rattrapés', award.value),
      summary: `🚀 ${T('Remontada')} · ${who}` };
  }
  if (award.type === 'peak') {
    return { icon: '⚡', label: T('Coup d’éclat'), who, detail: T('{0} pts (#{1})', award.value, award.roundN),
      summary: `⚡ ${T('Coup d’éclat')} · ${who} (${award.value})` };
  }
  if (award.type === 'steady') {
    return { icon: '🎯', label: T('Métronome'), who, detail: T('écart {0} pts', award.value),
      summary: `🎯 ${T('Métronome')} · ${who}` };
  }
  return { icon: '🎢', label: T('Montagnes russes'), who, detail: T('amplitude {0} pts', award.value),
    summary: `🎢 ${T('Montagnes russes')} · ${who}` };
}

function gameRuleLabel(g) {
  let endTxt = '';
  if (g.end.type === 'threshold') endTxt = T('Fin: seuil {0} ({1})', g.end.value, g.scoreDir === 'low' ? T('bas gagne') : T('haut gagne'));
  else if (g.end.type === 'rounds') endTxt = T('Fin: {0} manches ({1})', g.end.value, g.scoreDir === 'low' ? T('bas gagne') : T('haut gagne'));
  else endTxt = T('Fin: manuelle ({0})', g.scoreDir === 'low' ? T('bas gagne') : T('haut gagne'));
  return endTxt;
}

function hasActiveEntry(id) {
  return Object.values(state.db.locks?.[id] || {}).some(lock => new Date(lock.expiresAt).getTime() > Date.now());
}

async function changeMatchGame(match) {
  const { id, gameId } = match;
  const selected = await choose({
    title: T('Changer de jeu'),
    text: T('Les joueurs et les scores sont conservés. Les règles du nouveau jeu s’appliquent.'),
    options: state.db.games.filter(g => g.id !== gameId).map(g => ({
      value: g.id, label: g.name, detail: gameRuleLabel(g),
    })),
  });
  if (!selected) return;

  // La synchronisation peut remplacer la partie pendant chaque dialogue.
  const read = () => {
    const m = state.db && matchById(id);
    const game = state.db?.games.find(g => g.id === selected);
    if (!game || m?.status !== 'ongoing' || m.gameId !== gameId || hasActiveEntry(id)) return null;
    return { m, game };
  };
  let current = read();
  if (!current) return render();
  if (isFinished({ ...current.m, endOverride: null }, current.game)) {
    if (!await ask({
      title: T('Terminer la partie ?'),
      text: T('Avec les règles de {0}, la partie est déjà terminée.', current.game.name),
      action: T('Terminer'),
    })) return;
    current = read();
    if (!current) return render();
  }
  if (!mayEdit()) return;
  current.m.gameId = selected;
  current.m.gameChangedAt = new Date().toISOString();
  delete current.m.endOverride;
  scheduleSave();
  render();
}

function renderMatch(screen) {
  drive.setPollInterval(5000); // check remote changes every 5 seconds during play
  const m = state.db.matches.find(x => x.id === state.currentMatchId);
  if (!m) { goto('home'); return; }
  const game = state.db.games.find(g => g.id === m.gameId);
  if (!game) { goto('home'); return; }
  const players = Object.fromEntries(state.db.players.map(p => [p.id, p]));

  if (m.status === 'ongoing' && isFinished(m, game)) endMatch(m, game, true);
  const v = tpl('tpl-match');
  screen.appendChild(v);
  v.querySelector('#m-title').textContent = game.name;
  // Meta with editable date
  const metaEl = v.querySelector('#m-meta');
  renderMatchMeta(metaEl, m, players);
  if (m.status === 'ongoing' && canEdit() && state.db.games.length > 1) {
    metaEl.after(el('button', {
      type: 'button', class: 'editable-date edits', disabled: hasActiveEntry(m.id),
      onclick: () => changeMatchGame(m),
    }, T('Changer de jeu')));
  }

  v.querySelector('#m-back').replaceChildren(ui.icon('back'));
  v.querySelector('#m-back').onclick = () => { clearLockRefresh(); goto('home'); };
  const actions = v.querySelector('.match-actions');
  if (m.status === 'ongoing') {
    const toolsBtn = el('button', {
      type: 'button', title: T('Dés et pile ou face'), 'aria-label': T('Dés et pile ou face'),
      onclick: openTableTools,
    }, ui.icon('dice'));
    actions.insertBefore(toolsBtn, actions.firstChild);
    const btn = v.querySelector('#m-end-manual');
    btn.hidden = false;
    btn.onclick = () => {
      if (!m.rounds.length) return showToast(T('Saisis une première manche avant de terminer.'), 2600);
      confirmEnd(m.id);
    };
  }
  // Delete button — added dynamically
  const delBtn = el('button', {
    class: 'danger edits', title: T('Supprimer la partie'),
    onclick: () => deleteMatch(m.id),
  }, ui.icon('trash'));
  actions.insertBefore(delBtn, actions.firstChild);

  // Compute entry state early — needed for totals tap-to-enter
  const nextN = (m.rounds[m.rounds.length - 1]?.n || 0) + 1;
  const editingRound = canEdit() && m.rounds.find(r => {
    const lk = state.db.locks?.[m.id]?.[r.n];
    return lk && lk.deviceId === DEVICE_ID && new Date(lk.expiresAt).getTime() > Date.now();
  });
  const entryN = editingRound ? editingRound.n : nextN;
  const prefill = editingRound ? editingRound.scores : null;

  // Totals
  const totals = stats.totalsOfMatch(m);
  const rule = endRuleOfMatch(m, game);
  const goal = rule.type === 'threshold' ? T('Seuil {0}', rule.value) :
    rule.type === 'rounds' ? T('{0} / {1} manches', m.rounds.length, rule.value) : T('Fin manuelle');
  v.querySelector('#m-rule').textContent = (game.scoreDir === 'low' ? T('Minimum gagnant') : T('Maximum gagnant')) + ' · ' + goal;
  const leader = (() => {
    const vals = m.playerIds.map(p => totals[p]).filter(v => v != null);
    if (!vals.length) return null;
    return game.scoreDir === 'low' ? Math.min(...vals) : Math.max(...vals);
  })();
  const totalsEl = v.querySelector('#m-totals');
  // Derniers totaux affichés pour cette partie : s’ils ont changé (saisie ici ou
  // sur un autre appareil), les points défilent puis les lignes changent de place.
  const entryLock = state.db.locks?.[m.id]?.[entryN];
  const entering = canEdit() && m.status === 'ongoing' && entryLock?.deviceId === DEVICE_ID && new Date(entryLock.expiresAt).getTime() > Date.now();
  const before = !entering && shownTotals?.id === m.id &&
    m.playerIds.some(id => (shownTotals.totals[id] ?? 0) !== (totals[id] ?? 0)) ? shownTotals : null;
  // Classement : meilleur score en premier selon le sens du jeu (bas ou haut gagne).
  // Avant le premier tour, tous à 0 → sort stable conserve l'ordre d'origine.
  const rankedPids = [...m.playerIds].sort((a, b) => {
    if (totals[a] == null || totals[b] == null) return Number(totals[a] == null) - Number(totals[b] == null);
    const ta = totals[a], tb = totals[b];
    return game.scoreDir === 'low' ? ta - tb : tb - ta;
  });
  if (!entering) shownTotals = { id: m.id, totals, order: rankedPids };
  const scored = m.playerIds.map(p => totals[p]).filter(t => t != null);
  const trailing = scored.length > 1 ? (game.scoreDir === 'low' ? Math.max(...scored) : Math.min(...scored)) : null;
  let prevScore = null, prevRank = 0;
  rankedPids.forEach((pid, i) => {
    const t = totals[pid] ?? (m.rounds.length ? null : 0);
    // Ex æquo : même rang que le précédent
    const rank = (t === prevScore) ? prevRank : i + 1;
    prevScore = t; prevRank = rank;
    const isLead = totals[pid] != null && totals[pid] === leader && m.rounds.length > 0;
    const near = m.status === 'ongoing' && game.scoreDir === 'low' && rule.type === 'threshold' && t >= rule.value * .8;
    const mood = isLead ? 'happy' : near ? 'worried' : t != null && t === trailing && trailing !== leader ? 'sad' : null;
    const title = el('div', { class: 'nm' }, players[pid]?.name || '?');
    const d = el('div', { class: 'pl' },
      el('small', { class: 'rank' }, m.rounds.length && t != null ? String(rank) : '–'),
      portrait(players[pid], { mood, crowned: isLead }), title, el('div', { class: 'tot' }, t == null ? '–' : String(t))
    );
    d.dataset.pid = pid;
    d.style.setProperty('--ink', inkOf(players[pid]));
    if (isLead) title.append(el('span', { class: 'leader' }, m.status === 'finished' ? T('Victoire') : T('En tête')));
    if (isLead) d.classList.add('lead');
    if (rule.type === 'threshold' && t >= rule.value) d.classList.add('threshold-reached');
    if (rule.type === 'threshold' && rule.value > 0) {
      const pct = Math.max(0, Math.min(100, (t / rule.value) * 100));
      title.appendChild(el('div', { class: 'prog' }, el('i', { style: `width:${pct}%` })));
    }
    if (canEdit() && m.status === 'ongoing' && !editingRound) {
      d.classList.add('tappable-total');
      d.title = T('Saisir la manche {0}', nextN);
      d.setAttribute('role', 'button');
      d.tabIndex = 0;
      d.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); d.click(); }
      };
      d.addEventListener('click', () => {
        const existing = state.db.locks?.[m.id]?.[nextN];
        if (existing && existing.deviceId !== DEVICE_ID && new Date(existing.expiresAt).getTime() > Date.now()) {
          render(); return;
        }
        haptic('light');
        claimLock(m.id, nextN);
      });
    }
    totalsEl.appendChild(d);
    if (before) revealRow(d, before.totals[pid] ?? 0, t, before.order.indexOf(pid) - i, rule);
  });
  if (m.status === 'ongoing' && !m.rounds.length) {
    totalsEl.after(el('button', { class: 'starter', onclick: e => drawStarter(totalsEl, players, e.currentTarget) },
      ui.icon('again'), T('Qui commence ?')));
  }

  // Rounds table
  const re = v.querySelector('#m-rounds');
  re.hidden = v.querySelector('#rounds-title').hidden = !m.rounds.length;
  const table = el('table');
  const head = el('thead');
  const trh = el('tr');
  trh.appendChild(el('th', {}, T('N°')));
  for (const pid of m.playerIds) trh.appendChild(el('th', {}, players[pid]?.name || '?'));
  if (m.status === 'ongoing') trh.appendChild(el('th', {}));
  head.appendChild(trh); table.appendChild(head);
  const tbody = el('tbody');
  const running = {};
  for (const pid of m.playerIds) running[pid] = 0;
  for (const r of m.rounds) {
    const tr = el('tr');
    tr.appendChild(el('td', {}, '#' + r.n));
    for (const pid of m.playerIds) {
      const sc = r.scores[pid];
      if (sc != null) running[pid] += Number(sc);
      tr.appendChild(el('td', {}, sc == null ? '–' : String(sc),
        sc == null ? null : el('small', { title: T('Total') }, String(running[pid]))));
    }
    if (m.status === 'ongoing') {
      tr.appendChild(el('td', {},
        el('button', { class: 'edit-round-btn edits', title: T('Corriger la manche {0}', r.n),
          onclick: () => claimLock(m.id, r.n)
        }, ui.icon('edit'))
      ));
    }
    tbody.prepend(tr);
  }
  table.appendChild(tbody);
  re.appendChild(table);
  if (m.rounds.length > 1) {
    const details = el('details', { class: 'card trend' }, el('summary', {}, T('Évolution des scores')));
    const inks = ui.distinctInks(m.playerIds.map(id => inkOf(players[id])));
    const series = m.playerIds.map((id, i) => {
      let total = 0;
      return { name: players[id]?.name || '?', color: inks[i],
        points: m.rounds.map(r => total += Number(r.scores[id] ?? 0)) };
    });
    let min = 0, max = 0;
    for (const { points } of series) {
      for (const score of points) {
        min = Math.min(min, score);
        max = Math.max(max, score);
      }
    }
    const chart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    chart.setAttribute('viewBox', '0 0 320 118');
    chart.setAttribute('aria-label', T('Scores cumulés de la première à la dernière manche'));
    const legend = el('div', { class: 'legend' });
    for (const line of series) {
      const curve = document.createElementNS(chart.namespaceURI, 'polyline');
      curve.setAttribute('points', line.points.map((value, i) =>
        (6 + i * 308 / (line.points.length - 1)) + ',' + (110 - 102 * (value - min) / (max - min || 1))).join(' '));
      curve.setAttribute('stroke', line.color);
      curve.setAttribute('pathLength', '1');
      chart.append(curve);
      legend.append(el('small', {}, el('b', { style: 'color:' + line.color }, '● '), line.name));
    }
    details.append(chart, legend);
    re.before(details);
  }

  // Winner banner if finished
  if (m.status === 'finished') {
    const wb = v.querySelector('#m-winner');
    wb.hidden = false;
    wb.innerHTML = '';
    const wins = stats.winnersOfMatch(m, game);
    const names = wins.map(p => players[p]?.name).join(' & ');
    // Vraie fin de partie, ici ou sur un autre appareil ; pas une consultation de l’historique.
    const fresh = !_celebratedMatches.has(m.id) && Date.now() - Date.parse(m.endedAt) < 120000;
    const matchRecord = stats.matchRecordBreak(state.db, m, game);
    const awards = stats.matchAwards(m, game).map(a => describeAward(a, players));
    wb.append(el('div', { class: 'eyebrow' }, T('Résultat final')),
      el('h2', {}, !wins.length ? T('Aucun score') : wins.length > 1 ? T('{0} à égalité !', names) : T('{0} gagne !', names)));
    if (wins.length) {
      const chasers = rankedPids.filter(id => totals[id] != null && !wins.includes(id));
      const gap = chasers.length ? Number(Math.abs(totals[chasers[0]] - totals[wins[0]]).toFixed(8)) : 0;
      wb.append(el('p', {}, T('{0} pts', totals[wins[0]]) + (gap ? ' · ' + T('{0} d’écart avec {1}', gap, players[chasers[0]]?.name || '?') : '')));
      if (matchRecord) {
        wb.append(el('div', { class: 'record-pill' },
          T('🏆 Nouveau record sur {0} : {1} ({2} pts)', game.name, players[matchRecord.pid]?.name || '?', matchRecord.total)));
      }
      const ranks = rankedPids.filter(id => totals[id] != null).slice(0, 3)
        .map((pid, i, list) => ({ pid, value: T('{0} pts', totals[pid]),
          rank: list.findIndex(id => totals[id] === totals[pid]) + 1 }));
      const stage = podiumStage(ranks, players);
      if (fresh) stage.classList.add('rise');
      wb.append(stage);
      const champion = stage.querySelector('.step-1 .portrait');
      champion.onclick = () => { haptic('light'); fx.sfx('win'); fx.hop(champion); fx.confetti(); };
      if (awards.length) {
        wb.append(el('div', { class: 'awards' }, ...awards.map(a =>
          el('span', { class: 'award-pill' }, a.icon + ' ', el('strong', {}, a.label), ` · ${a.who} (${a.detail})`))));
      }
    }
    const bannerActions = el('div', { style: 'display:flex; gap:8px; justify-content:center; margin-top:12px; flex-wrap:wrap;' });
    bannerActions.appendChild(el('button', {
      class: 'edits', onclick: () => duplicateMatch(m),
    }, T('Revanche')));
    const shareText = [game.name, ...rankedPids.map(id =>
      T('{0} · {1} pts', (players[id]?.name || '?'), (totals[id] ?? '–'))), ...awards.map(a => a.summary)].join('\n');
    if (wins.length) {
      bannerActions.append(el('button', { onclick: async () => {
        try {
          const blob = await renderShareCardBlob(m, game, players, rankedPids, totals, awards);
          const fileName = `scores-${game.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'partie'}.png`;
          const file = blob ? new File([blob], fileName, { type: 'image/png' }) : null;
          if (file && navigator.share && navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file], text: shareText });
            return;
          }
          if (blob) {
            const url = URL.createObjectURL(blob);
            const a = el('a', { href: url, download: fileName });
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            showToast(T('Carte souvenir enregistrée'));
            return;
          }
        } catch (e) { if (e.name === 'AbortError') return; }
        if (navigator.share) { try { await navigator.share({ text: shareText }); } catch (_) {} }
      } }, T('Carte souvenir')));
    }
    if (navigator.share || navigator.clipboard) {
      bannerActions.append(el('button', { onclick: async () => {
        try {
          if (navigator.share) await navigator.share({ text: shareText });
          else { await navigator.clipboard.writeText(shareText); showToast(T('Résultat copié')); }
        } catch (e) { if (e.name !== 'AbortError') showText({ title: T('Copier le résultat'), text: T('Sélectionne le texte pour le copier.'), label: T('Résultat'), value: shareText }); }
      } }, navigator.share ? T('Partager') : T('Copier le résultat')));
    }
    bannerActions.appendChild(el('button', {
      class: 'edits', onclick: async () => {
        if (!await ask({ title: T('Rouvrir la partie ?'), text: T('Tu pourras ajouter des manches. Pour la finir, il faudra toucher « Terminer ».'),
          picture: tileOf(game), action: T('Rouvrir') })) return;
        const current = matchById(m.id);
        if (!current) { render(); return; }
        if (!mayEdit()) return;
        current.status = 'ongoing';
        delete current.endedAt;
        delete current.winnerIds;
        _celebratedMatches.delete(current.id);
        // Passe en fin manuelle pour éviter que la condition de fin se retrigger immédiatement
        current.endOverride = { type: 'manual' };
        scheduleSave();
        render();
      }
    }, T('Rouvrir la partie')));
    wb.appendChild(bannerActions);
    v.querySelector('#m-end-manual').hidden = true;
    v.querySelector('#m-entry').innerHTML = '';
    if (fresh && wins.length) {
      _celebratedMatches.add(m.id);
      haptic('success');
      setTimeout(() => {
        if (state.currentScreen === 'match' && state.currentMatchId === m.id) { fx.sfx('win'); fx.confetti(); }
      }, 1150);
    }
    return;
  }

  // Entry area: editing a past round takes priority over next-round entry
  renderEntry(v.querySelector('#m-entry'), m, game, entryN, players, prefill);
}

function renderEntry(host, m, game, n, players, prefill = null) {
  host.innerHTML = '';
  host.dataset.round = String(n);
  const lock = state.db.locks?.[m.id]?.[n];
  const myActive = canEdit() && lock && lock.deviceId === DEVICE_ID && new Date(lock.expiresAt).getTime() > Date.now();
  const otherActive = lock && lock.deviceId !== DEVICE_ID && new Date(lock.expiresAt).getTime() > Date.now();

  if (otherActive) {
    host.closest('.match').prepend(host);
    const lockDiv = el('div', { class: 'lock-info' });
    const forceBtn = el('button', { class: 'danger edits', style: 'display:none;', onclick: () => { releaseLock(m.id, n); claimLock(m.id, n); } }, T('Forcer la libération'));
    host.appendChild(lockDiv);
    host.appendChild(el('button', { onclick: () => render() }, T('Rafraîchir')));
    host.appendChild(forceBtn);
    const expiresAt = new Date(lock.expiresAt).getTime();
    const updateCountdown = () => {
      const secs = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
      lockDiv.textContent = T('🔒 {0} saisit la manche {1} (libère dans {2}s)', lock.name || T('Un autre joueur'), n, secs);
      if (secs <= 0) {
        lockDiv.textContent = T('🔒 {0} — verrouillage expiré', lock.name || T('Un autre joueur'));
        forceBtn.style.display = '';
        clearInterval(lockCountdownTimer);
        lockCountdownTimer = null;
      }
    };
    updateCountdown();
    if (lockCountdownTimer) clearInterval(lockCountdownTimer);
    lockCountdownTimer = setInterval(updateCountdown, 1000);
    return;
  }

  if (!canEdit()) return;

  if (!myActive) {
    host.classList.add('dock');
    host.appendChild(el('button', { class: 'primary', onclick: () => claimLock(m.id, n) },
      ui.icon('plus'), T('Saisir la manche {0}', n)));
    return;
  }

  // The keyboard and player order stay independent of the current ranking.
  host.closest('.match').classList.add('entering');
  const totals = stats.totalsOfMatch(m);
  const warning = el('div', { class: 'entry-warn', hidden: true, role: 'alert' });
  const form = el('form', { class: 'card', onsubmit: e => {
    e.preventDefault();
    submitRound(m.id, n, host);
  } });
  const cancel = () => { releaseLock(m.id, n); fx.enterScreen($('#screen'), 'left'); render(); window.scrollTo(0, 0); };
  host.append(el('div', { class: 'section-title' },
    el('h2', {}, prefill ? T('Corriger la manche {0}', n) : T('Manche {0}', n)),
    el('button', { onclick: cancel }, T('Annuler'))),
    el('p', {}, T('{0} · Dans l’ordre de la table (tu peux taper 12+8)', game.name)), form);
  const inputs = [], avatars = [];
  // Les visages réagissent dès que deux scores sont comparables.
  const react = () => {
    const values = inputs.map(input => parseScore(input.value));
    const known = values.filter(Number.isFinite);
    const [low, high] = [Math.min(...known), Math.max(...known)];
    const [best, worst] = game.scoreDir === 'low' ? [low, high] : [high, low];
    values.forEach((value, i) => {
      const mood = known.length < 2 || low === high || !Number.isFinite(value) ? '' :
        value === best ? 'happy' : value === worst ? 'sad' : '';
      if (avatars[i].dataset.mood === mood) return;
      avatars[i].dataset.mood = mood;
      avatars[i].replaceChildren(face(players[m.playerIds[i]], undefined, mood || null));
      if (mood === 'happy') fx.hop(avatars[i]); else if (mood === 'sad') fx.shake(avatars[i]); else fx.pop(avatars[i]);
    });
    const submit = form.querySelector('#submit-round');
    const complete = known.length === inputs.length;
    if (submit && complete && !submit.classList.contains('ready')) fx.pop(submit, { duration: 320 });
    submit?.classList.toggle('ready', complete);
  };
  for (const [i, pid] of m.playerIds.entries()) {
    const player = players[pid];
    const label = player?.name || '?';
    const base = (totals[pid] ?? 0) - (prefill?.[pid] ?? 0);
    const preview = el('small');
    const avatarBox = portrait(player);
    avatarBox.dataset.mood = '';
    avatars.push(avatarBox);
    const input = el('input', {
      id: 'score-' + i, type: 'text', inputmode: 'decimal', autocomplete: 'off',
      enterkeyhint: i === m.playerIds.length - 1 ? 'done' : 'next',
      placeholder: '0', 'data-pid': pid, value: String(prefill?.[pid] ?? ''),
    });
    inputs.push(input);
    input.onkeydown = e => {
      if (e.key === 'Enter' && inputs[i + 1]) {
        e.preventDefault();
        inputs[i + 1].focus();
      }
    };
    input.oninput = () => {
      lastLockActivity = Date.now();
      input.classList.remove('warn-empty');
      warning.hidden = true;
      const score = parseScore(input.value);
      const isExpr = /[+-]/.test(input.value.trim().slice(1));
      const exprHint = isExpr && Number.isFinite(score) ? `= ${score} · ` : '';
      preview.textContent = exprHint + T('{0} pts', base + (Number.isFinite(score) ? ' → ' + Number((base + score).toFixed(8)) : ''));
      if (inputs.length === m.playerIds.length) react();
    };
    const zero = el('button', {
      type: 'button', class: 'zero-btn', 'aria-label': T('Mettre zéro à {0}', label), title: '0',
      onclick: () => {
        input.value = '0';
        input.oninput();
        fx.sfx('tap'); haptic('light'); fx.pop(zero, { duration: 240 });
        const nextEmpty = inputs.slice(i + 1).find(x => !x.value.trim());
        if (nextEmpty) nextEmpty.focus();
      },
    }, '0');
    const plus = el('button', {
      type: 'button', class: 'zero-btn', 'aria-label': T('Ajouter une valeur à {0}', label), title: '+',
      onclick: () => {
        if (input.value.trim() && !/[+-]\s*$/.test(input.value)) input.value += '+';
        input.oninput();
        input.focus();
        fx.sfx('tap');
      },
    }, '+');
    const sign = el('button', {
      type: 'button', class: 'sign-toggle', 'aria-label': T('Inverser le signe de {0}', label),
      onclick: () => {
        input.value = input.value.startsWith('-') ? input.value.slice(1) : '-' + input.value;
        input.oninput();
        input.focus();
        fx.sfx('tap');
        fx.animate(sign.firstElementChild, [{ transform: 'rotate(-180deg)' }, { transform: 'none' }], { duration: 360 });
      },
    }, el('span', {}, '±'));
    form.append(el('div', { class: 'entry-row' }, avatarBox,
      el('label', { for: input.id }, label, preview), el('div', { class: 'entry-tools' }, zero, plus, sign), input));
  }
  form.append(warning, el('div', { class: 'form-actions' },
    el('button', { id: 'submit-round', type: 'submit', class: 'primary' }, ui.icon('check'), T('Valider la manche'))));
  inputs.forEach(input => input.oninput());
  if (!window.navigator.standalone) setTimeout(() => {
    if (!host.contains(document.activeElement)) inputs[0]?.focus({ preventScroll: true });
  }, 50);
}

// Accepte un nombre simple ou une somme/différence rapide (ex. « 12+8+5 » ou « -2+7 »).
function parseScore(raw) {
  const value = raw.trim().replace(/,/g, '.').replace(/−/g, '-');
  if (!value) return NaN;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:\s*[+-]\s*(?:\d+\.?\d*|\.\d+))*$/.test(value)) return NaN;
  const terms = value.replace(/\s+/g, '').match(/[+-]?(?:\d+\.?\d*|\.\d+)/g);
  if (!terms) return NaN;
  const sum = terms.reduce((acc, term) => acc + Number(term), 0);
  return Number.isFinite(sum) ? Number(sum.toFixed(8)) : NaN;
}

function submitRound(matchId, n, host, allowBlanks = false) {
  if (!mayEdit()) return;
  const lock = state.db.locks?.[matchId]?.[n];
  if (!lock || lock.deviceId !== DEVICE_ID || new Date(lock.expiresAt).getTime() <= Date.now()) {
    tell({ title: T('La saisie a expiré'), text: T('Reprends la saisie de la manche {0}.', n) });
    render();
    return;
  }
  const inputs = host.querySelectorAll('input[data-pid]');
  const scores = {};
  const invalid = [];
  const blanks = [];
  for (const inp of inputs) {
    if (!inp.value.trim()) { blanks.push(inp); continue; }
    const score = parseScore(inp.value);
    if (!Number.isFinite(score)) { invalid.push(inp); inp.classList.add('warn-empty'); }
    else scores[inp.dataset.pid] = score;
  }
  if (blanks.length && !invalid.length && blanks.length < inputs.length) {
    const warning = host.querySelector('.entry-warn');
    warning.hidden = false;
    warning.replaceChildren(T('Un champ vide ne compte pas comme un zéro.') + ' ',
      el('button', { type: 'button', onclick: async () => {
        const missing = [...host.querySelectorAll('input[data-pid]')].filter(input => !input.value.trim())
          .map(input => state.db.players.find(p => p.id === input.dataset.pid)?.name || '?');
        if (!await ask({ title: T('Enregistrer quand même ?'), text: T('Il manque le score de {0}.', listNames(missing)), action: T('Enregistrer') })) return;
        // Une synchronisation a pu reconstruire le formulaire ; render() y a recopié le brouillon.
        const form = $('.entering #m-entry');
        if (form?.dataset.round === String(n) && state.currentMatchId === matchId) submitRound(matchId, n, form, true);
      } }, T('Ignorer les cases vides')));
    if (!allowBlanks) {
      blanks.forEach(input => { input.classList.add('warn-empty'); fx.shake(input); });
      fx.sfx('error'); haptic('error');
      blanks[0].focus();
      return;
    }
  } else invalid.push(...blanks);
  if (invalid.length) {
    const warning = host.querySelector('.entry-warn');
    warning.textContent = T('Indique un score pour chacun, même si c’est 0.');
    warning.hidden = false;
    invalid.forEach(fx.shake);
    fx.sfx('error'); haptic('error');
    invalid[0].focus();
    return;
  }
  const m = state.db.matches.find(x => x.id === matchId);
  if (!m || m.status !== 'ongoing') return;
  const game = state.db.games.find(g => g.id === m.gameId);
  const leadersBefore = m.rounds.length ? stats.winnersOfMatch(m, game) : [];
  // Upsert round by n
  const existing = m.rounds.find(r => r.n === n);
  const newRound = { n, scores, at: new Date().toISOString(), by: DEVICE_ID };
  if (existing) Object.assign(existing, newRound);
  else m.rounds.push(newRound);
  m.rounds.sort((a, b) => a.n - b.n);
  releaseLock(matchId, n);
  scheduleSave();
  haptic('success');
  // Ferme le clavier avant de reconstruire le DOM — évite un resize de viewport iOS en plein render
  if (document.activeElement && document.activeElement !== document.body) {
    document.activeElement.blur();
  }
  const roundRecord = !existing ? stats.roundRecordBreak(state.db, m, game, n) : null;
  const leadersAfter = stats.winnersOfMatch(m, game);
  const leadChanged = leadersAfter.length === 1 && leadersBefore.length > 0 && !leadersBefore.includes(leadersAfter[0]);
  render();
  // En fin de partie, le podium parle de lui-même.
  if (m.status === 'ongoing') {
    if (roundRecord) {
      const who = state.db.players.find(p => p.id === roundRecord.pid)?.name || '?';
      fx.sfx('record');
      fx.confetti({ count: 48 });
      showToast(T('🏆 Nouveau record ! {0} marque {1} pts', who, roundRecord.score), 3000);
    } else {
      fx.sfx(leadChanged ? 'lead' : 'round');
      showToast(roundComment(m, game, n, leadersBefore, !!existing), 2400);
    }
  }
  window.scrollTo(0, 0);
}

function claimLock(matchId, n) {
  if (!mayEdit()) return;
  const existing = state.db.locks?.[matchId]?.[n];
  if (existing && existing.deviceId !== DEVICE_ID && new Date(existing.expiresAt).getTime() > Date.now()) { render(); return; }
  lastLockActivity = Date.now();
  haptic('light');
  state.db.locks = state.db.locks || {};
  state.db.locks[matchId] = state.db.locks[matchId] || {};
  state.db.locks[matchId][n] = {
    deviceId: DEVICE_ID,
    name: drive.getUser().name || drive.getUser().email || 'moi',
    expiresAt: new Date(Date.now() + LOCK_TTL_MS).toISOString(),
  };
  scheduleSave();
  // refresh periodically
  clearLockRefresh();
  lockRefreshTimer = setInterval(() => {
    const lk = state.db.locks?.[matchId]?.[n];
    if (!lk || lk.deviceId !== DEVICE_ID || new Date(lk.expiresAt).getTime() <= Date.now()) { clearLockRefresh(); render(); return; }
    if (document.hidden || state.currentScreen !== 'match' || state.currentMatchId !== matchId || Date.now() - lastLockActivity >= LOCK_TTL_MS) return;
    lk.expiresAt = new Date(lastLockActivity + LOCK_TTL_MS).toISOString();
    scheduleSave();
  }, LOCK_REFRESH_MS);
  fx.enterScreen($('#screen'), 'up');
  render();
  window.scrollTo(0, 0);
}

function releaseLock(matchId, n) {
  clearLockRefresh();
  if (state.db.locks?.[matchId]?.[n]?.deviceId === DEVICE_ID) {
    delete state.db.locks[matchId][n];
    if (!Object.keys(state.db.locks[matchId]).length) delete state.db.locks[matchId];
    scheduleSave();
  }
}

async function confirmEnd(matchId) {
  const read = () => {
    const m = matchById(matchId);
    return { m, game: m && state.db.games.find(g => g.id === m.gameId) };
  };
  const { m, game } = read();
  const winners = stats.winnersOfMatch(m, game).map(id => state.db.players.find(p => p.id === id));
  const points = stats.totalsOfMatch(m)[winners[0]?.id];
  const names = listNames(winners.map(p => p?.name || '?'));
  if (!await ask({
    title: T('Terminer la partie ?'),
    text: !winners.length ? T('Le classement sera enregistré.') :
      winners.length > 1 ? T('{0} finissent à égalité avec {1} pts.', names, points) : T('{0} l’emporte avec {1} pts.', names, points),
    picture: winners.length ? el('span', { class: 'faces' }, ...winners.slice(0, 4).map(p => portrait(p, { size: 60, mood: 'happy', crowned: true }))) : null,
    action: T('Terminer'), cancel: T('Continuer'),
  })) return;
  const now = read();
  if (now.m?.status === 'ongoing' && now.game && now.m.rounds.length) endMatch(now.m, now.game);
  else render();
}

function endMatch(m, game, auto = false) {
  if (auto ? !canEdit() : !mayEdit()) return;
  m.status = 'finished';
  m.endedAt = new Date().toISOString();
  m.winnerIds = stats.winnersOfMatch(m, game);
  // Drop any locks for this match
  if (state.db.locks?.[m.id]) delete state.db.locks[m.id];
  scheduleSave();
  clearLockRefresh();
  if (!auto) { render(); window.scrollTo(0, 0); }
}

// ---------- Players screen ----------
function renderPlayers(screen) {
  const v = tpl('tpl-players');
  screen.appendChild(v);
  const list = v.querySelector('#players-list');
  if (!state.db.players.length) {
    list.appendChild(el('div', { class: 'card', style: 'text-align:center; padding:16px; color:var(--muted);' },
      el('p', { style: 'margin:0;' }, T('👥 Aucun joueur encore. Saisis les prénoms de la famille ci-dessous !'))
    ));
  }
  for (const p of state.db.players) {
    const row = el('div', { class: 'row' });
    const cycle = el('button', { class: 'avatar', title: T('Changer l’avatar de {0}', p.name),
      onclick: () => {
        if (!mayEdit()) return;
        p.avatar = ((p.avatar ?? state.db.players.indexOf(p)) + 1) % ui.LOOKS;
        cycle.replaceChildren(face(p));
        fx.sfx('tap'); haptic('light');
        fx.animate(cycle.firstElementChild, [{ transform: 'rotate(-140deg) scale(.5)' }, { transform: 'none' }], { duration: 480 });
        scheduleSave();
      } }, face(p));
    row.append(cycle, el('span', { class: 'nm' }, p.name));
    row.appendChild(el('button', {
      class: 'edits', onclick: async () => {
        const name = (await askText({ title: T('Renommer {0}', p.name), label: T('Nouveau nom'), value: p.name,
          picture: face(p, 60), action: T('Enregistrer') }))?.trim();
        const current = state.db.players.find(x => x.id === p.id);
        if (!name || !current || name === current.name || !mayEdit()) return;
        current.name = name;
        scheduleSave(); render();
      }
    }, T('Renommer')));
    // Allow delete only if never played
    const isUsed = () => state.db.matches.some(m => m.playerIds.includes(p.id)) || trashEntries().some(r => r.match.playerIds.includes(p.id));
    if (!isUsed()) {
      row.appendChild(el('button', {
        class: 'danger edits',
        onclick: async () => {
          if (!await ask({ title: T('Supprimer {0} ?', p.name), text: T('Ce joueur n’a encore participé à aucune partie.'),
            picture: face(p, 60, 'sad'), action: T('Supprimer'), danger: true })) return;
          if (isUsed()) { render(); return; }
          if (!mayEdit()) return;
          state.db.players = state.db.players.filter(x => x.id !== p.id);
          scheduleSave(); render();
        }
      }, T('Supprimer')));
    }
    list.appendChild(row);
  }
  v.querySelector('#add-player').onclick = () => {
    const input = v.querySelector('#new-player-name');
    const name = input.value.trim();
    if (!name || !mayEdit()) return;
    state.db.players.push({ id: 'p_' + Math.random().toString(36).slice(2, 10), name });
    scheduleSave();
    render();
  };
}

// ---------- Games screen ----------

// Build a reusable form for a game (used in add and edit). Returns DOM element.
// `initial` is a game object (or empty defaults). `onSave({name, scoreDir, end, tile})` and `onCancel()`.
function gameFormElement(initial, onSave, onCancel) {
  const defaultTile = Number.isInteger(initial?.tile) ? initial.tile : (state.db.games.length % ui.TILES);
  const defaults = {
    name: '', scoreDir: 'low', end: { type: 'threshold', value: 100 }, tile: defaultTile,
    ...initial,
  };
  const wrap = el('div', { class: 'game-form' });

  // Name
  const nameInp = el('input', { type: 'text', value: defaults.name, placeholder: T('Ex. Skyjo') });
  wrap.appendChild(el('div', { class: 'form-row' },
    el('label', {}, T('Nom du jeu'), nameInp)
  ));

  // Game tile icon picker
  let pickedTile = Number.isInteger(defaults.tile) ? defaults.tile : defaultTile;
  const tilePicker = el('div', { class: 'tile-picker', role: 'group', 'aria-label': T('Icône du jeu') });
  for (let i = 0; i < ui.TILES; i++) {
    const btn = el('button', {
      type: 'button', class: i === pickedTile ? 'on' : '', 'aria-pressed': String(i === pickedTile),
      onclick: () => {
        pickedTile = i;
        fx.sfx('tap'); haptic('light');
        [...tilePicker.children].forEach((b, idx) => {
          b.classList.toggle('on', idx === i);
          b.setAttribute('aria-pressed', String(idx === i));
        });
        fx.pop(btn.firstElementChild, { duration: 280 });
      },
    }, ui.gameTile(i));
    tilePicker.append(btn);
  }
  wrap.appendChild(el('div', { class: 'form-row' },
    el('div', { style: 'width:100%;' }, el('span', { class: 'label' }, T('Icône du jeu')), tilePicker)
  ));

  // Score direction — radio chips
  const dirGroup = el('div', { class: 'chip-grid' });
  const mkDirChip = (val, txt) => {
    const c = el('button', { class: 'chip', onclick: () => {
      [...dirGroup.children].forEach(x => x.classList.remove('on'));
      c.classList.add('on');
      dirGroup.dataset.value = val;
    }}, txt);
    if (defaults.scoreDir === val) c.classList.add('on');
    return c;
  };
  dirGroup.appendChild(mkDirChip('low', T('⬇ Bas gagne')));
  dirGroup.appendChild(mkDirChip('high', T('⬆ Haut gagne')));
  dirGroup.dataset.value = defaults.scoreDir;
  wrap.appendChild(el('div', { class: 'form-row' },
    el('label', {}, T('Sens du score'), dirGroup)
  ));

  // End-type — chips
  const endTypeGroup = el('div', { class: 'chip-grid' });
  const endLabels = { threshold: T('🎯 Seuil'), rounds: T('🔁 Nb de manches'), manual: T('✋ Manuel') };
  const mkEndChip = (val, txt) => {
    const c = el('button', { class: 'chip', onclick: () => {
      [...endTypeGroup.children].forEach(x => x.classList.remove('on'));
      c.classList.add('on');
      endTypeGroup.dataset.value = val;
      updateValueField();
    }}, txt);
    if (defaults.end.type === val) c.classList.add('on');
    return c;
  };
  for (const [k, v] of Object.entries(endLabels)) endTypeGroup.appendChild(mkEndChip(k, v));
  endTypeGroup.dataset.value = defaults.end.type;
  wrap.appendChild(el('div', { class: 'form-row' },
    el('label', {}, T('Fin de partie'), endTypeGroup)
  ));

  // Value field (depends on end type)
  const valWrap = el('div', { class: 'form-row' });
  const valInp = el('input', { type: 'number', min: '1', value: defaults.end.value || '' });
  const valLab = el('label', {});
  valWrap.appendChild(valLab);
  wrap.appendChild(valWrap);

  function updateValueField() {
    const t = endTypeGroup.dataset.value;
    valLab.innerHTML = '';
    if (t === 'manual') {
      valWrap.style.display = 'none';
    } else {
      valWrap.style.display = '';
      valLab.appendChild(document.createTextNode(t === 'threshold' ? T('Seuil (un joueur l\'atteint = fin)') : T('Nombre de manches')));
      valLab.appendChild(valInp);
    }
  }
  updateValueField();

  // Action buttons
  const errMsg = el('div', { class: 'lock-info', style: 'display:none; background:transparent; color:var(--bad);' });
  wrap.appendChild(errMsg);
  function showErr(msg) { errMsg.textContent = msg; errMsg.style.display = ''; }

  const actions = el('div', { class: 'form-actions' });
  actions.appendChild(el('button', { onclick: () => onCancel && onCancel() }, T('Annuler')));
  actions.appendChild(el('button', { class: 'primary', onclick: () => {
    errMsg.style.display = 'none';
    const name = nameInp.value.trim();
    if (!name) return showErr(T('Nom requis.'));
    const scoreDir = dirGroup.dataset.value;
    const tp = endTypeGroup.dataset.value;
    const end = { type: tp };
    if (tp !== 'manual') {
      const n = parseInt(valInp.value);
      if (!isFinite(n) || n <= 0) return showErr(T('Valeur de fin de partie invalide.'));
      end.value = n;
    }
    onSave({ name, scoreDir, end, tile: pickedTile });
  }}, T('Enregistrer')));
  wrap.appendChild(actions);

  return wrap;
}

function renderGames(screen) {
  const card = el('section', { class: 'games card' });
  screen.appendChild(card);
  card.appendChild(el('h2', {}, T('Jeux')));

  // Editing state per render (resets between full renders)
  let editingId = renderGames._editingId || null;

  for (const g of state.db.games) {
    if (editingId === g.id) {
      // Inline edit form
      const editCard = el('div', { class: 'card', style: 'background:var(--bg);' });
      editCard.appendChild(el('h3', {}, T('Modifier {0}', g.name)));
      editCard.appendChild(gameFormElement(g,
        ({ name, scoreDir, end, tile }) => {
          if (!mayEdit()) return;
          g.name = name; g.scoreDir = scoreDir; g.end = end; g.tile = tile;
          renderGames._editingId = null;
          scheduleSave(); render();
        },
        () => { renderGames._editingId = null; render(); }
      ));
      card.appendChild(editCard);
      continue;
    }
    const desc = g.end.type === 'threshold' ? T('seuil {0}', g.end.value) :
                 g.end.type === 'rounds'    ? T('{0} manches', g.end.value) : T('manuel');
    const usedCount = state.db.matches.filter(m => m.gameId === g.id).length;
    const isUsed = () => state.db.matches.some(m => m.gameId === g.id) || trashEntries().some(r => r.match.gameId === g.id);
    const row = el('div', { class: 'row' });
    const cycleTile = el('button', {
      type: 'button', class: 'tile-btn', title: T('Changer l’icône de {0}', g.name),
      onclick: () => {
        if (!mayEdit()) return;
        const currentTile = Number.isInteger(g.tile) ? g.tile : state.db.games.indexOf(g);
        g.tile = (currentTile + 1) % ui.TILES;
        cycleTile.replaceChildren(tileOf(g));
        fx.sfx('tap'); haptic('light');
        fx.animate(cycleTile.firstElementChild, [{ transform: 'rotate(-160deg) scale(.65)' }, { transform: 'none' }], { duration: 460 });
        scheduleSave();
      },
    }, tileOf(g));
    row.append(cycleTile);
    row.appendChild(el('div', { class: 'nm' },
      el('div', {}, g.name),
      el('small', {}, `${g.scoreDir === 'low' ? T('bas gagne') : T('haut gagne')} · ${desc} · ${T('{0} partie(s)', usedCount)}`)
    ));
    row.appendChild(el('button', {
      class: 'edits', onclick: () => { renderGames._editingId = g.id; render(); }
    }, T('Modifier')));
    if (!isUsed()) {
      row.appendChild(el('button', {
        class: 'danger edits', title: T('Supprimer ce jeu'),
        onclick: async () => {
          if (!await ask({ title: T('Supprimer {0} ?', g.name), text: T('Aucune partie n’utilise ce jeu.'),
            picture: tileOf(g), action: T('Supprimer'), danger: true })) return;
          if (isUsed()) { render(); return; }
          if (!mayEdit()) return;
          state.db.games = state.db.games.filter(x => x.id !== g.id);
          scheduleSave(); render();
        }
      }, ui.icon('trash')));
    }
    card.appendChild(row);
  }

  // Add new game (collapsible)
  card.appendChild(el('hr'));
  if (renderGames._adding) {
    const addCard = el('div', { class: 'card', style: 'background:var(--bg);' });
    addCard.appendChild(el('h3', {}, T('Nouveau jeu')));
    addCard.appendChild(gameFormElement(null,
      ({ name, scoreDir, end, tile }) => {
        if (!mayEdit()) return;
        state.db.games.push({
          id: 'g_' + Math.random().toString(36).slice(2, 10),
          name, scoreDir, end, tile,
        });
        renderGames._adding = false;
        scheduleSave(); render();
      },
      () => { renderGames._adding = false; render(); }
    ));
    card.appendChild(addCard);
  } else {
    card.appendChild(el('button', {
      class: 'primary big edits',
      onclick: () => { renderGames._adding = true; render(); }
    }, T('+ Ajouter un jeu')));
  }
}

// ---------- Stats ----------
function renderStats(screen) {
  const v = tpl('tpl-stats');
  screen.appendChild(v);
  const gameSel = v.querySelector('#f-game');
  for (const g of state.db.games) gameSel.appendChild(el('option', { value: g.id }, g.name));
  const periodSel = v.querySelector('#f-period');
  const recompute = () => {
    const gameId = gameSel.value || null;
    const periodDays = periodSel.value === 'all' ? null : parseInt(periodSel.value);
    drawStats(v.querySelector('#stats-content'), { gameId, periodDays });
  };
  gameSel.onchange = recompute; periodSel.onchange = recompute;
  recompute();
}

function playerRanking(rows, players, activeStreaks = {}) {
  const columns = [
    ['name', T('Joueur')], ['played', T('Parties')], ['wins', T('Victoires')],
    ['winRate', T('Taux')], ['avg', T('Moy.')], ['best', T('Meilleur')], ['worst', T('Pire')],
  ];
  const head = el('tr');
  const body = el('tbody');
  const sort = state.rankingSort;
  const name = r => players[r.pid]?.name || '?';
  const collator = new Intl.Collator(lang, { sensitivity: 'base', numeric: true });

  function refresh() {
    const { key, direction } = sort;
    columns.forEach(([column], i) => {
      const th = head.children[i];
      const active = column === key;
      if (active) th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
      th.querySelector('span').textContent = active ? (direction === 1 ? '↑' : '↓') : '↕';
    });

    // Keep the original ranking for the chart and use it to break ties.
    const ordered = [...rows].sort((a, b) => {
      if (key === 'name') return direction * collator.compare(name(a), name(b));
      if (a[key] == null || b[key] == null) return Number(a[key] == null) - Number(b[key] == null);
      return direction * (a[key] - b[key]);
    });
    body.replaceChildren(...ordered.map(r => {
      const st = activeStreaks[r.pid] || 0;
      return el('tr', {},
        el('td', {}, name(r), st >= 2 ? el('span', { class: 'streak-tag', title: T('Série en cours') }, `🔥${st}`) : null),
        el('td', {}, String(r.played)),
        el('td', {}, String(r.wins)),
        el('td', {}, (r.winRate * 100).toFixed(0) + '%'),
        el('td', {}, r.avg.toFixed(1)),
        el('td', {}, r.best == null ? '–' : String(r.best)),
        el('td', {}, r.worst == null ? '–' : String(r.worst)),
      );
    }));
  }

  for (const [key, label] of columns) {
    const button = el('button', {
      type: 'button', title: T('Trier par {0}', label),
      onclick: () => {
        sort.direction = sort.key === key ? -sort.direction : (key === 'name' ? 1 : -1);
        sort.key = key;
        refresh();
      },
    }, label, el('span', { 'aria-hidden': 'true' }));
    head.append(el('th', { scope: 'col' }, button));
  }
  refresh();
  return el('table', { class: 'stat ranking', 'aria-label': T('Classement des joueurs') }, el('thead', {}, head), body);
}

function drawStats(host, filt) {
  host.innerHTML = '';
  const kpis = stats.playerKpis(state.db, filt);
  const players = Object.fromEntries(state.db.players.map(p => [p.id, p]));
  const games = Object.fromEntries(state.db.games.map(g => [g.id, g]));
  const matches = stats.filteredMatches(state.db, filt);

  if (!matches.length) {
    host.appendChild(el('div', { class: 'card' }, T('Aucune partie sur cette période.')));
    return;
  }

  // Global KPIs
  const totalMatches = matches.length;
  const totalRounds = matches.reduce((s, m) => s + m.rounds.length, 0);
  const kpiCard = el('div', { class: 'kpis' },
    ...[[totalMatches, T('Parties')], [totalRounds, T('Manches')], [Object.keys(kpis).length, T('Joueurs actifs')]].map(([value, label]) => {
      const number = el('div', { class: 'v' }, String(value));
      // Après l’insertion : le compteur s’arrête si son élément n’est pas dans la page.
      queueMicrotask(() => fx.count(number, 0, value, { duration: 800 }));
      return el('div', { class: 'kpi' }, number, el('div', { class: 'l' }, label));
    }),
  );
  host.appendChild(kpiCard);

  // Per-player table
  const rows = Object.entries(kpis).map(([pid, s]) => ({ pid, ...s }));
  const leaders = rows.filter(r => r.wins).sort((a,b) => b.wins - a.wins || b.winRate - a.winRate);
  if (leaders.length) {
    const podium = el('div', { class: 'podium card' }, el('h3', {}, T('Victoires')));
    const same = (x, y) => x.wins === y.wins && x.winRate === y.winRate;
    const stage = podiumStage(leaders.slice(0, 3).map((r, i, list) => ({
      pid: r.pid, value: r.wins + ' ' + (r.wins > 1 ? T('victoires') : T('victoire')), rank: list.findIndex(x => same(x, r)) + 1,
    })), players);
    stage.classList.add('rise');
    podium.append(stage);
    host.append(podium);
  }

  // Séries & Rivalités
  const highlights = stats.streaksAndRivals(state.db, filt);
  const highlightRows = [];
  const hot = Object.entries(highlights.current).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
  if (hot.length) {
    const [pid, n] = hot[0];
    highlightRows.push(el('div', { class: 'highlight-row' },
      face(players[pid], 30, 'happy'),
      el('span', {}, el('strong', {}, players[pid]?.name || '?'), ' · ', T('en feu')),
      el('small', {}, T('🔥 {0} de suite', n))));
  }
  const bestStreak = Object.entries(highlights.best).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
  if (bestStreak.length && (!hot.length || bestStreak[0][0] !== hot[0][0] || bestStreak[0][1] > hot[0][1])) {
    const [pid, n] = bestStreak[0];
    highlightRows.push(el('div', { class: 'highlight-row' },
      face(players[pid], 30),
      el('span', {}, el('strong', {}, players[pid]?.name || '?'), ' · ', T('plus longue série')),
      el('small', {}, T('🏆 {0} victoires', n))));
  }
  for (const r of highlights.rivalries.slice(0, 2)) {
    const nameA = players[r.a]?.name || '?', nameB = players[r.b]?.name || '?';
    highlightRows.push(el('div', { class: 'highlight-row' },
      el('span', {}, r.tight ? '⚔️ ' : '🥊 ', el('strong', {}, `${nameA} vs ${nameB}`),
        r.tight ? ' · ' + T('duel serré') : ''),
      el('small', {}, `${r.winsA}–${r.winsB}`)));
  }
  if (highlightRows.length) {
    host.appendChild(el('div', { class: 'card' },
      el('h3', { style: 'margin-top:0;' }, T('Séries et rivalités')),
      el('div', { class: 'highlights-grid' }, ...highlightRows)));
  }

  rows.sort((a, b) => b.winRate - a.winRate || b.wins - a.wins);
  host.appendChild(el('div', { class: 'card' }, el('h3', {}, T('Classement')), playerRanking(rows, players, highlights.current)));

  if (!filt.gameId) {
    const perGame = gamePodiums(filt, matches, players);
    if (perGame) host.append(perGame);
  }
  if (rows.length >= 2) host.append(duels(stats.headToHead(state.db, filt), rows, players));

  // Cumulative win rate for the top 3 players within the selected filters.
  const top = rows.slice(0, 3);
  if (top.length) {
    const series = top.map(r => {
      let wins = 0, played = 0;
      const days = new Map();
      for (const p of r.history) {
        const d = new Date(p.date);
        if (!Number.isFinite(d.getTime())) continue;
        const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        played++;
        if (p.won) wins++;
        days.set(day, { date: day, rate: 100 * wins / played, wins, played });
      }
      return { player: players[r.pid], name: players[r.pid]?.name || '?', ink: inkOf(players[r.pid]), points: [...days.values()].sort((a,b) => a.date-b.date) };
    });
    const race = raceChart(series.filter(x => x.points.length));
    if (race) host.append(race);
  }
}

// Joue l'animation d'un bloc quand il arrive à l'écran, une seule fois.
// Sans animations, rien n'est jamais masqué : l'état final est l'état par défaut.
function reveal(node, play) {
  if (fx.calm() || !('IntersectionObserver' in window)) return node;
  node.classList.add('reveal');
  const seen = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return;
    seen.disconnect();
    node.classList.add('seen');
    play?.();
  }, { threshold: .3 });
  seen.observe(node);
  return node;
}

// Une carte par jeu, à faire défiler du doigt ; le jeu le plus joué d'abord.
function gamePodiums(filt, matches, players) {
  const played = new Map();
  for (const m of matches) played.set(m.gameId, (played.get(m.gameId) || 0) + 1);
  const cards = state.db.games
    .map(g => ({ g, top: stats.podium(state.db, g.id, filt.periodDays).filter(x => x.wins) }))
    .filter(x => x.top.length)
    .sort((a, b) => played.get(b.g.id) - played.get(a.g.id))
    .map(({ g, top }) => {
      const stage = podiumStage(top.map((x, i) => ({
        pid: x.pid, value: `🏆 ${x.wins}`,
        rank: top.findIndex(y => y.wins === x.wins && y.rate === x.rate) + 1,
      })), players, [46, 36]);
      stage.classList.add('rise');
      return reveal(el('li', { class: 'game-podium', style: `--tint:${ui.gameTint(g, state.db.games.indexOf(g))}` },
        el('div', { class: 'game-podium-head' }, tileOf(g),
          el('div', {}, el('strong', {}, g.name), el('small', {}, T('Parties : {0}', played.get(g.id))))),
        stage));
    });
  if (!cards.length) return null;
  return el('div', { class: 'game-podiums' }, el('h3', {}, T('Podiums par jeu')),
    el('ul', { class: cards.length === 1 ? 'only' : '', tabindex: '0', 'aria-label': T('Podiums par jeu') }, ...cards));
}

// On choisit un joueur ; chaque adversaire tire la barre de son côté.
function duels(h2h, rows, players) {
  const name = pid => players[pid]?.name || '?';
  const pids = rows.map(r => r.pid);
  const inks = ui.distinctInks(pids.map(pid => inkOf(players[pid])));
  const ink = pid => inks[pids.indexOf(pid)];
  const list = el('ul', { class: 'duels' });
  const show = me => {
    for (const b of picker.children) b.setAttribute('aria-pressed', String(b.dataset.pid === me));
    const foes = Object.entries(h2h[me] || {})
      .map(([pid, e]) => ({ pid, ...e, share: (e.wins + e.ties / 2) / e.played }))
      .sort((a, b) => b.share - a.share || b.played - a.played);
    const often = foes.filter(f => f.played >= 3);
    const prey = often[0]?.share > .5 ? often[0].pid : null;
    const nemesis = often.at(-1)?.share < .5 ? often.at(-1).pid : null;
    list.replaceChildren(...foes.map((f, i) => {
      const badge = f.pid === prey ? T('Proie favorite') : f.pid === nemesis ? T('Bête noire') : null;
      const mood = f.share > .5 ? 'sad' : f.share < .5 ? 'happy' : null;
      return el('li', { style: `--i:${i}; --me:${ink(me)}; --foe:${ink(f.pid)}` },
        face(players[f.pid], 42, mood),
        el('div', { class: 'duel' },
          el('div', { class: 'duel-name' }, el('strong', {}, name(f.pid)),
            badge ? el('span', { class: f.pid === prey ? 'badge good' : 'badge bad' }, badge) : null),
          el('div', { class: 'duel-line' },
            el('b', {}, String(f.wins)),
            el('span', { class: 'tug', role: 'img', 'aria-label': T('{0} {1}, {2} {3}, égalités {4}', name(me), f.wins, name(f.pid), f.losses, f.ties) },
              f.wins ? el('i', { class: 'mine', style: `flex-grow:${f.wins}` }) : null,
              f.ties ? el('i', { class: 'tie', style: `flex-grow:${f.ties}` }) : null,
              f.losses ? el('i', { class: 'theirs', style: `flex-grow:${f.losses}` }) : null),
            el('b', {}, String(f.losses)))));
    }));
    if (!foes.length) list.append(el('li', {}, T('Aucun duel sur cette période.')));
  };
  const picker = el('div', { class: 'duel-picker', role: 'group', 'aria-label': T('Joueur') }, ...pids.map(pid => {
    const b = el('button', { type: 'button', style: `--ink:${ink(pid)}`, onclick: () => {
      show(pid); fx.hop(b.querySelector('.face')); fx.sfx('tap');
    } }, face(players[pid], 44), el('span', {}, name(pid)));
    b.dataset.pid = pid;
    return b;
  }));
  show(pids[0]);
  return reveal(el('div', { class: 'card duels-card' }, el('h3', {}, T('Face-à-face')),
    el('small', {}, T('Choisis un joueur : qui finit devant l’autre, partie après partie ?')), picker, list));
}

// Taux de victoire cumulé : les visages parcourent leur courbe, puis on remonte le temps du doigt.
function raceChart(series) {
  if (!series.length) return null;
  const colors = ui.distinctInks(series.map(s => s.ink));
  const W = 340, H = 236, L = 34, R = 20, TOP = 18, B = 30, FACE = 26;
  const dates = [...new Set(series.flatMap(s => s.points.map(p => p.date)))].sort((a, b) => a - b);
  const [first, last] = [dates[0], dates.at(-1)];
  const x = t => first === last ? (L + W - R) / 2 : L + (t - first) / (last - first) * (W - L - R);
  const y = v => H - B - v / 100 * (H - TOP - B);
  const node = (tag, attrs, text) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) n.setAttribute(key, value);
    if (text != null) n.textContent = text;
    return n;
  };
  const day = t => new Date(t).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'evo race', role: 'slider', tabindex: 0,
    'aria-label': T('Évolution du taux de victoire, de 0 à 100 %'), 'aria-valuemin': 0, 'aria-valuemax': dates.length - 1 });
  for (const v of [0, 50, 100]) {
    svg.append(node('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'axis' }),
      node('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, v + '%'));
  }
  (first === last ? [first] : [first, last]).forEach((t, i, all) => svg.append(
    node('text', { x: x(t), y: H - 8, 'text-anchor': all.length === 1 ? 'middle' : i ? 'end' : 'start' }, day(t))));

  // Visages d'arrivée : on écarte ceux qui se chevaucheraient.
  const ends = series.map(s => ({ x: x(s.points.at(-1).date), y: y(s.points.at(-1).rate) }));
  const order = ends.map((_, i) => i).sort((a, b) => ends[a].y - ends[b].y);
  order.forEach((i, k) => { if (k) ends[i].y = Math.max(ends[i].y, ends[order[k - 1]].y + FACE - 2); });
  let floor = H - B + 2;
  for (const i of [...order].reverse()) { ends[i].y = Math.min(ends[i].y, floor); floor = ends[i].y - FACE + 2; }

  const runners = series.map((s, i) => {
    const pts = s.points.map(p => [x(p.date), y(p.rate)]);
    const path = node('path', { d: pts.map((p, j) => (j ? 'L' : 'M') + p.join(' ')).join(' '), stroke: colors[i], pathLength: 1 });
    const runner = node('g', { class: 'runner' });
    runner.style.transform = `translate(${ends[i].x}px, ${ends[i].y}px)`;
    const head = face(s.player, FACE, i === 0 ? 'happy' : null);
    head.setAttribute('x', -FACE / 2); head.setAttribute('y', -FACE / 2);
    runner.append(node('circle', { r: FACE / 2 + 2, fill: colors[i] }), head);
    return { path, runner, pts };
  });
  const cursor = node('line', { y1: TOP, y2: H - B, class: 'cursor' });
  const dots = colors.map(fill => node('circle', { r: 5, fill, class: 'dot' }));
  svg.append(...runners.map(r => r.path), cursor, ...[...runners].reverse().map(r => r.runner), ...dots);

  const when = el('div', { class: 'race-date', 'aria-hidden': 'true' });
  const tiles = series.map((s, i) => {
    const rate = el('b'), tally = el('small');
    return { rate, tally, box: el('li', { style: `--ink:${colors[i]}` }, face(s.player, 34), el('span', {}, s.name), rate, tally) };
  });
  let at = dates.length - 1;
  const show = index => {
    at = Math.max(0, Math.min(dates.length - 1, index));
    const t = dates[at], past = at < dates.length - 1;
    svg.classList.toggle('scrubbing', past);
    cursor.setAttribute('x1', x(t)); cursor.setAttribute('x2', x(t));
    when.textContent = day(t);
    const spoken = series.map((s, i) => {
      const p = s.points.findLast(q => q.date <= t);
      dots[i].style.display = p ? '' : 'none';
      if (p) { dots[i].setAttribute('cx', x(t)); dots[i].setAttribute('cy', y(p.rate)); }
      tiles[i].rate.textContent = p ? Math.round(p.rate) + ' %' : '–';
      tiles[i].tally.textContent = p ? `${p.wins} / ${p.played}` : '';
      return `${s.name} ${tiles[i].rate.textContent}`;
    });
    svg.setAttribute('aria-valuenow', at);
    svg.setAttribute('aria-valuetext', `${day(t)} : ${spoken.join(', ')}`);
  };
  const point = e => {
    const box = svg.getBoundingClientRect();
    const px = (e.clientX - box.left) / box.width * W;
    let best = 0;
    dates.forEach((t, i) => { if (Math.abs(x(t) - px) < Math.abs(x(dates[best]) - px)) best = i; });
    if (best !== at) show(best);
  };
  svg.addEventListener('pointerdown', point);
  svg.addEventListener('pointermove', point);
  svg.addEventListener('pointerleave', () => show(dates.length - 1));
  svg.addEventListener('keydown', e => {
    const next = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: dates.length - 1 }[e.key];
    if (next == null) return;
    e.preventDefault();
    show(next);
  });
  show(at);

  return reveal(el('div', { class: 'card race-card' }, el('h3', {}, T('La course au sommet')),
    el('small', {}, T('Taux de victoire du top 3. Glisse le doigt sur la courbe pour remonter le temps.')),
    when, svg, el('ol', { class: 'race-tiles' }, ...tiles.map(t => t.box))), () => {
    // Le visage et le trait avancent ensemble : mêmes étapes, à la même distance parcourue.
    const options = { duration: 1700, easing: 'cubic-bezier(.45, 0, .25, 1)' };
    runners.forEach(({ path, runner, pts }, i) => {
      let length = 0;
      const steps = pts.map((p, j) => length += j ? Math.hypot(p[0] - pts[j - 1][0], p[1] - pts[j - 1][1]) : 0);
      if (!length) { fx.pop(runner.lastElementChild); return; }
      fx.animate(path, [{ strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDasharray: 1, strokeDashoffset: 0 }], options);
      fx.animate(runner, [
        ...pts.map((p, j) => ({ transform: `translate(${p[0]}px, ${p[1]}px)`, offset: steps[j] / length * .97 })),
        { transform: `translate(${ends[i].x}px, ${ends[i].y}px)`, offset: 1 },
      ], options);
    });
  });
}

// ---------- History ----------
function renderHistory(screen) {
  const v = tpl('tpl-history');
  screen.appendChild(v);

  const gameSel = v.querySelector('#h-game');
  for (const g of state.db.games) gameSel.appendChild(el('option', { value: g.id }, g.name));

  const playerSel = v.querySelector('#h-player');
  for (const p of state.db.players) playerSel.appendChild(el('option', { value: p.id }, p.name));

  const players = Object.fromEntries(state.db.players.map(p => [p.id, p]));
  const games = Object.fromEntries(state.db.games.map(g => [g.id, g]));
  const content = v.querySelector('#history-content');

  const MODES = [
    { id: 'list', label: T('Parties') },
    { id: 'tour-records', label: T('Records par manche') },
    { id: 'match-records', label: T('Records de partie') },
    { id: 'extremes', label: T('Serrées / Longues') },
    { id: 'trash', label: T('Corbeille ({0})', trashEntries().length) },
  ];
  let currentMode = renderHistory._mode || 'list';
  const modeChips = {};
  const modeGrid = v.querySelector('#h-mode');
  for (const m of MODES) {
    const chip = el('span', { class: 'chip' + (m.id === currentMode ? ' on' : ''), 'data-mode': m.id, onclick: () => {
      currentMode = m.id;
      renderHistory._mode = currentMode;
      Object.values(modeChips).forEach(c => c.classList.remove('on'));
      chip.classList.add('on');
      refresh();
    }}, m.label);
    modeChips[m.id] = chip;
    modeGrid.appendChild(chip);
  }

  function getFiltered() {
    let arr = state.db.matches.filter(m => m.status === 'finished');
    if (gameSel.value) arr = arr.filter(m => m.gameId === gameSel.value);
    if (playerSel.value) arr = arr.filter(m => m.playerIds.includes(playerSel.value));
    return arr;
  }

  function refresh() {
    content.innerHTML = '';
    const arr = getFiltered();
    const filteredPlayerId = playerSel.value || null;
    if (currentMode === 'trash') renderTrash(content, games, players);
    else if (currentMode === 'list') renderHistoryList(content, arr, games, players);
    else if (currentMode === 'tour-records') renderTourRecords(content, arr, games, players, filteredPlayerId);
    else if (currentMode === 'match-records') renderMatchRecords(content, arr, games, players, filteredPlayerId);
    else if (currentMode === 'extremes') renderExtremes(content, arr, games, players);
  }

  gameSel.onchange = refresh;
  playerSel.onchange = refresh;
  refresh();
}

function trashMatchDetails(m, players) {
  const totals = stats.totalsOfMatch(m);
  const table = el('table');
  table.appendChild(el('thead', {}, el('tr', {}, el('th', {}, T('Manche')),
    ...m.playerIds.map(pid => el('th', {}, players[pid]?.name || '?')))));
  const body = el('tbody');
  const running = Object.fromEntries(m.playerIds.map(pid => [pid, 0]));
  for (const r of m.rounds) {
    body.appendChild(el('tr', {}, el('td', {}, '#' + r.n), ...m.playerIds.map(pid => {
      const sc = r.scores[pid];
      if (sc == null) return el('td', {}, '–');
      running[pid] += Number(sc);
      return el('td', {}, String(sc) + ' (' + running[pid] + ')');
    })));
  }
  body.appendChild(el('tr', {}, el('td', {}, el('strong', {}, T('Total'))),
    ...m.playerIds.map(pid => el('td', {}, el('strong', {}, String(totals[pid] ?? 0))))));
  table.appendChild(body);
  return el('div', { class: 'rounds', style: 'margin:10px 0; max-width:100%;' }, table);
}

function renderTrash(host, games, players) {
  const entries = trashEntries().sort((a,b) => b.at.localeCompare(a.at));
  host.appendChild(el('div', { class: 'card' },
    el('h3', {}, T('Corbeille')),
    el('p', {}, T('Les parties sont conservées 30 jours après leur suppression. La purge se fait automatiquement lors de la connexion.'))));
  if (!entries.length) host.appendChild(el('div', { class: 'card' }, T('La corbeille est vide.')));
  for (const r of entries) {
    const m = r.match;
    const days = Math.max(1, Math.ceil((Date.parse(r.at) + TRASH_TTL_MS - Date.now()) / 86400000));
    const card = matchCard(m, games, players, { readOnly: true, deletable: false });
    card.style.cursor = 'default';
    card.style.marginBottom = '12px';
    card.appendChild(el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;' },
      el('strong', { style: 'color:var(--accent);' }, T('{0} manche(s)', m.rounds.length)),
      el('small', {}, T('Partie du {0}', fmtDate(m.endedAt || m.startedAt))),
      el('small', {}, m.status === 'finished' ? T('Terminée') : T('En cours'))));
    card.appendChild(trashMatchDetails(m, players));
    card.appendChild(el('div', { style: 'background:var(--card-2);padding:10px;border-radius:8px;' },
      el('strong', { style: 'color:var(--warn);' }, T('{0} jour(s) avant la purge', days)),
      el('div', {}, el('small', {}, T('Supprimée le {0}', fmtDate(r.at)))),
      el('progress', { max:30, value:days, style:'width:100%;accent-color:var(--accent);' })));
    card.appendChild(el('div', { class: 'form-actions edits' }, el('button', { class: 'primary', onclick: async () => {
      if (await ask({ title: T('Restaurer cette partie ?'), text: T('Elle retrouvera sa place dans tes parties et dans le palmarès.'),
        picture: tileOf(games[m.gameId]), action: T('Restaurer') })) restoreMatch(m.id);
    } }, T('Restaurer')),
    el('button', { class: 'danger', onclick: () => purgeMatch(m.id) }, T('Supprimer définitivement'))));
    host.appendChild(card);
  }
}

function renderHistoryList(host, arr, games, players) {
  const list = el('div', { class: 'cards' });
  arr.sort((a, b) => (b.endedAt || '').localeCompare(a.endedAt || ''));
  if (!arr.length) list.appendChild(el('div', { style: 'color:var(--muted); padding:8px;' }, T('Aucune partie.')));
  for (const m of arr) list.appendChild(matchCard(m, games, players));
  host.appendChild(list);
}

function renderTourRecords(host, matches, games, players, filterPlayerId = null) {
  const entries = [];
  for (const m of matches) {
    const game = games[m.gameId]; if (!game) continue;
    for (const r of m.rounds) {
      for (const [pid, score] of Object.entries(r.scores)) {
        if (score == null) continue;
        if (filterPlayerId && pid !== filterPlayerId) continue;
        entries.push({ matchId: m.id, gameName: game.name, pid, score: Number(score), roundN: r.n, date: m.endedAt || m.startedAt });
      }
    }
  }
  if (!entries.length) {
    host.appendChild(el('div', { class: 'card' }, T('Aucun score de manche disponible.')));
    return;
  }

  const byScore = [...entries].sort((a, b) => b.score - a.score);
  const highest = byScore.slice(0, 10);
  const lowest = byScore.slice(-10).reverse();

  const multiGame = new Set(matches.map(m => m.gameId)).size > 1;
  if (multiGame) {
    host.appendChild(el('div', { class: 'card', style: 'font-size:13px; color:var(--muted);' },
      T('ℹ️ Filtrer par jeu rend la comparaison plus pertinente (scores hétérogènes entre jeux).')
    ));
  }

  const mkTable = (rows, title) => {
    const t = el('table', { class: 'stat' });
    t.appendChild(el('thead', {}, el('tr', {},
      el('th', {}, '#'), el('th', {}, T('Joueur')), el('th', {}, T('Score')),
      el('th', {}, T('Manche')), el('th', {}, T('Jeu')), el('th', {}, T('Date'))
    )));
    const tb = el('tbody');
    rows.forEach((e, i) => {
      const tr = el('tr', { class: 'record-row', onclick: () => goto('match', { matchId: e.matchId }) },
        el('td', {}, String(i + 1)),
        el('td', {}, players[e.pid]?.name || '?'),
        el('td', { style: 'font-weight:700;' }, String(e.score)),
        el('td', {}, `#${e.roundN}`),
        el('td', {}, e.gameName),
        el('td', {}, fmtDate(e.date))
      );
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    return el('div', { class: 'card' }, el('h3', {}, title), t);
  };

  host.appendChild(mkTable(highest, T('🔝 10 scores les plus élevés par manche')));
  host.appendChild(mkTable(lowest, T('🔻 10 scores les plus faibles par manche')));
}

function renderMatchRecords(host, matches, games, players, filterPlayerId = null) {
  if (!matches.length) {
    host.appendChild(el('div', { class: 'card' }, T('Aucune partie terminée.')));
    return;
  }

  const byGame = {};
  for (const m of matches) {
    const game = games[m.gameId]; if (!game) continue;
    if (!byGame[m.gameId]) byGame[m.gameId] = { game, entries: [] };
    const totals = stats.totalsOfMatch(m);
    for (const [pid, total] of Object.entries(totals)) {
      if (filterPlayerId && pid !== filterPlayerId) continue;
      byGame[m.gameId].entries.push({ matchId: m.id, pid, total, date: m.endedAt || m.startedAt });
    }
  }

  for (const { game, entries } of Object.values(byGame)) {
    const sorted = [...entries].sort((a, b) =>
      game.scoreDir === 'low' ? a.total - b.total : b.total - a.total
    );
    const best5 = sorted.slice(0, 5);
    const worst5 = sorted.slice(-5).reverse();
    const dir = game.scoreDir === 'low' ? T('(bas gagne)') : T('(haut gagne)');

    const mkRows = rows => rows.map((e, i) =>
      el('tr', { class: 'record-row', onclick: () => goto('match', { matchId: e.matchId }) },
        el('td', {}, String(i + 1)),
        el('td', {}, players[e.pid]?.name || '?'),
        el('td', { style: 'font-weight:700;' }, String(e.total)),
        el('td', {}, fmtDate(e.date))
      )
    );

    const mkTable = (rows, title) => {
      const t = el('table', { class: 'stat' });
      t.appendChild(el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', {}, T('Joueur')), el('th', {}, T('Total')), el('th', {}, T('Date')))));
      const tb = el('tbody');
      mkRows(rows).forEach(r => tb.appendChild(r));
      t.appendChild(tb);
      return el('div', { style: 'margin-top:12px;' }, el('h4', { style: 'margin:0 0 6px;' }, title), t);
    };

    host.appendChild(el('div', { class: 'card' },
      el('h3', { style: 'margin-top:0;' }, `🎯 ${game.name} ${dir}`),
      mkTable(best5, T('🏆 Meilleurs totaux')),
      mkTable(worst5, T('📉 Pires totaux'))
    ));
  }
}

function renderExtremes(host, matches, games, players) {
  if (!matches.length) {
    host.appendChild(el('div', { class: 'card' }, T('Aucune partie terminée.')));
    return;
  }

  // Longest by round count
  const withRounds = matches
    .filter(m => m.rounds.length > 0)
    .map(m => ({ m, rounds: m.rounds.length }))
    .sort((a, b) => b.rounds - a.rounds)
    .slice(0, 8);

  // Tightest: smallest gap between best and worst total
  const withGap = matches.map(m => {
    const totals = Object.values(stats.totalsOfMatch(m));
    if (totals.length < 2) return null;
    const gap = Math.max(...totals) - Math.min(...totals);
    return { m, gap };
  }).filter(Boolean).sort((a, b) => a.gap - b.gap).slice(0, 8);

  const mkCard = (title, rows) => {
    const list = el('div', { class: 'cards' });
    for (const row of rows) list.appendChild(row);
    return el('div', { class: 'card' }, el('h3', { style: 'margin-top:0;' }, title), list);
  };

  const longRows = withRounds.map(({ m, rounds }) => {
    const c = matchCard(m, games, players, { deletable: false });
    c.querySelector('.meta')?.insertAdjacentText('beforebegin', T('{0} manches', rounds) + ' · ');
    return c;
  });

  const tightRows = withGap.map(({ m, gap }) => {
    const c = matchCard(m, games, players, { deletable: false });
    c.querySelector('.meta')?.insertAdjacentText('beforebegin', T('Écart: {0} pts', gap) + ' · ');
    return c;
  });

  host.appendChild(mkCard(T('📏 Parties les plus longues (nb de manches)'), longRows.length ? longRows : [el('div', {}, T('Aucune donnée.'))]));
  host.appendChild(mkCard(T('🤏 Parties les plus serrées (écart final)'), tightRows.length ? tightRows : [el('div', {}, T('Aucune donnée.'))]));
}

// ---------- Service Worker & release detection ----------
let serviceWorkerRegistration;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(reg => { serviceWorkerRegistration = reg; return reg.update(); })
    .catch(() => {});
}

function isNewerRelease(candidate, current) {
  const a = candidate.split('.').map(Number), b = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

let releaseCheckRunning = false;
function showReleaseUpdate(version) {
  let notice = document.getElementById('release-update');
  if (notice && notice.dataset.version === version) return;
  if (notice) notice.remove();
  notice = el('div', { id: 'release-update', role: 'status',
    style: 'display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;padding:6px 0 10px;font-size:13px;' });
  notice.dataset.version = version;
  const button = el('button', { class: 'primary', style: 'min-height:32px;padding:4px 12px;font-size:13px;',
    onclick: async () => {
      if (state.currentScreen === 'match' || state.currentScreen === 'newMatch') {
        showToast(T('Reviens à la liste des parties avant de mettre à jour.'), 3000);
        return;
      }
      if (state.pendingSave || state.saving || saveTimer || state.saveQueued || document.querySelector('#syncbar')?.classList.contains('error')) {
        showToast(T('Attends la fin de la synchronisation avant de mettre à jour.'), 3000);
        return;
      }
      button.disabled = true;
      button.textContent = T('Mise à jour…');
      try { await serviceWorkerRegistration?.update(); } catch (_) {}
      if (state.pendingSave || state.saving || saveTimer || state.saveQueued || state.currentScreen === 'match' || state.currentScreen === 'newMatch' || document.querySelector('#syncbar')?.classList.contains('error')) {
        button.disabled = false; button.textContent = T('Mettre à jour'); return;
      }
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.filter(k => k.startsWith('scores-')).map(k => caches.delete(k)));
        }
      } catch (error) { console.warn('Cache applicatif', error); }
      if (state.pendingSave || state.saving || saveTimer || state.saveQueued || state.currentScreen === 'match' || state.currentScreen === 'newMatch') {
        button.disabled = false; button.textContent = T('Mettre à jour'); return;
      }
      const url = new URL('./index.html', location.href);
      url.searchParams.set('_scores_release', version + '-' + Date.now());
      location.replace(url.href);
    }
  }, T('Mettre à jour'));
  notice.append(el('span', {}, T('Nouvelle version disponible : v{0}', version)), button);
  document.getElementById('topbar')?.appendChild(notice);
}

async function checkForRelease() {
  if (releaseCheckRunning || document.hidden) return;
  releaseCheckRunning = true;
  try {
    const url = new URL('./app.js', import.meta.url);
    url.searchParams.set('_scores_version_check', String(Date.now()));
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return;
    const source = await res.text();
    const version = source.match(/^const APP_VERSION = '(\d+\.\d+\.\d+)';$/m)?.[1];
    if (version && isNewerRelease(version, APP_VERSION)) showReleaseUpdate(version);
  } catch (_) {
    // An offline or unavailable update server must not affect the scores.
  } finally { releaseCheckRunning = false; }
}

checkForRelease();
setInterval(checkForRelease, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForRelease(); });
