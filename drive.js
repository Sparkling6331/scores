// drive.js — Google OAuth (GIS) + Drive API (REST) + Picker + sync
// Public API: init, signIn, signOut, listDbFiles, readDbFile, createDbFile, useDbFile,
//             loadDb, saveDb, pickFile, startPoll, stopPoll, getUser
//
// Storage strategy:
//   - One JSON file per database, "scores-famille-db.json" or "scores-famille-db - NAME.json",
//     with appProperties.app="scores-famille". One of them is open at a time.
//   - drive.file only: the app reaches the files it created and those picked by the user, nothing else.
//   - For invited users, they must select the shared file via Google Picker once.
//   - Optimistic concurrency: track headRevisionId; on conflict (412), refetch + merge + retry.
//
// File ID is cached in localStorage per-account.

const { T, lang } = await import('./i18n.js' + new URL(import.meta.url).search);

const DRIVE_FILE_PREFIX = 'scores-famille-db';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const SCOPES = 'https://www.googleapis.com/auth/drive.file';

let CFG = { clientId: null };
let tokenClient = null;
let signInRequest = null;
let accessToken = null;
let userEmail = null;
let userName = null;
let fileId = null;
let fileName = '';
let fileOwner = '';
let lastRevisionId = null;
let access = 'edit';      // 'edit' | 'read' | 'lost', for the open database
let saveRefused = false;  // Drive refused a save although it announces the right to edit
let pollTimer = null;
let pollRun = 0;          // changes at each start/stop, so that late answers are ignored
let pollInterval = 10000;
let onChange = null;     // callback(db)
let onStatus = null;     // callback(state, message)
let onAccess = null;     // callback(access)
let pickerApiLoaded = false;

function status(state, msg) { if (onStatus) onStatus(state, msg); }

export function init({ clientId, onDbChange, onSyncStatus, onAccessChange }) {
  CFG.clientId = clientId;
  onChange = onDbChange;
  onStatus = onSyncStatus;
  onAccess = onAccessChange;

  return new Promise((resolve) => {
    const tick = () => {
      if (window.google?.accounts?.oauth2) {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPES,
          include_granted_scopes: false, // leaves out the wider access granted to versions before 2.4.0
          prompt: '',
          error_callback: () => {
            signInRequest?.reject(new Error(T('Connexion Google interrompue.')));
            signInRequest = null;
          },
          callback: async resp => {
            const request = signInRequest;
            signInRequest = null;
            if (resp.error) {
              request?.reject(new Error(resp.error));
              return;
            }
            accessToken = resp.access_token;
            // Resolve identity before looking up pending saves for this account.
            await fetchUserInfo();
            status('ok', T('Connecté'));
            request?.resolve();
          },
        });
        resolve();
      } else setTimeout(tick, 100);
    };
    tick();
  });
}

export function isSignedIn() { return !!accessToken; }
export function getUser() { return { email: userEmail, name: userName }; }

export async function signIn() {
  if (!tokenClient) throw new Error('OAuth non initialisé');
  return new Promise((resolve, reject) => {
    signInRequest = { resolve, reject };
    try { tokenClient.requestAccessToken({ prompt: '' }); }
    catch (e) { reject(e); }
  });
}

export function signOut() {
  if (accessToken && window.google?.accounts?.oauth2) {
    google.accounts.oauth2.revoke(accessToken, () => {});
  }
  accessToken = null; userEmail = null; userName = null;
  localStorage.removeItem('scores.fileId');
  fileId = null;
}

async function fetchUserInfo() {
  try {
    const r = await fetch(DRIVE_API + '/about?fields=user(displayName,emailAddress)', {
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    if (r.ok) {
      const j = await r.json();
      userEmail = j.user?.emailAddress;
      userName = j.user?.displayName || userEmail;
    }
  } catch (e) { /* ignore */ }
}

let originalCallback = null;
const FETCH_TIMEOUT_MS = 20000;

// AbortSignal.timeout() est natif au navigateur et n'est pas throttlé par iOS
// contrairement à setTimeout(). AbortSignal.any() combine plusieurs signaux.
async function driveFetch(url, opts = {}, externalSignal) {
  const makeSignal = () => externalSignal
    ? AbortSignal.any([AbortSignal.timeout(FETCH_TIMEOUT_MS), externalSignal])
    : AbortSignal.timeout(FETCH_TIMEOUT_MS);

  const hdrs = { ...opts.headers, Authorization: 'Bearer ' + accessToken };
  let r = await fetch(url, { ...opts, headers: hdrs, signal: makeSignal() });

  if (r.status === 401) {
    status('warn', T('Renouvellement du token…'));
    if (!originalCallback) originalCallback = tokenClient.callback;
    await new Promise((resolve, reject) => {
      const refreshTimer = setTimeout(() => {
        tokenClient.callback = originalCallback;
        originalCallback = null;
        reject(new Error('Token refresh timeout'));
      }, 15000);
      // Si le signal externe est annulé pendant le refresh OAuth, on rejette aussi
      if (externalSignal) {
        externalSignal.addEventListener('abort', () => {
          clearTimeout(refreshTimer);
          tokenClient.callback = originalCallback;
          originalCallback = null;
          reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      }
      tokenClient.callback = (resp) => {
        clearTimeout(refreshTimer);
        tokenClient.callback = originalCallback;
        originalCallback = null;
        if (resp.error) reject(resp); else { accessToken = resp.access_token; resolve(); }
      };
      tokenClient.requestAccessToken({ prompt: '' });
    });
    hdrs.Authorization = 'Bearer ' + accessToken;
    r = await fetch(url, { ...opts, headers: hdrs, signal: makeSignal() });
  }
  return r;
}

export async function listDbFiles() {
  const q = encodeURIComponent("trashed=false and appProperties has { key='app' and value='scores-famille' }");
  const r = await driveFetch(
    `${DRIVE_API}/files?q=${q}&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime,ownedByMe,owners(displayName))&pageSize=50`
  );
  if (!r.ok) throw new Error('Drive search: ' + r.status);
  const j = await r.json();
  return j.files || [];
}

// Creates the file without opening it: call useDbFile with the result.
export async function createDbFile(initialContent, name = '') {
  const metadata = {
    name: DRIVE_FILE_PREFIX + (name ? ' - ' + name : '') + '.json',
    mimeType: 'application/json',
    appProperties: { app: 'scores-famille' },
  };
  const boundary = '-------scores-' + Math.random().toString(36).slice(2);
  const body =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) + '\r\n' +
    `--${boundary}\r\n` +
    'Content-Type: application/json\r\n\r\n' +
    JSON.stringify(initialContent) + '\r\n' +
    `--${boundary}--`;

  const r = await driveFetch(
    `${UPLOAD_API}/files?uploadType=multipart&fields=id,name,headRevisionId`,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    }
  );
  if (!r.ok) throw new Error('Drive create: ' + r.status + ' ' + (await r.text()));
  const j = await r.json();
  return { id: j.id, name: j.name, revisionId: j.headRevisionId };
}

// 403 also means "too many requests" or "Drive is full": those are not a lack of rights.
async function isRefused(r) {
  if (r.status === 404) return true;
  return r.status === 403 && !/limit|quota/i.test(await r.clone().text());
}

export function useDbFile({ id, name, owner, revisionId, canEdit = true }) {
  stopPoll();
  fileId = id;
  fileName = name || '';
  fileOwner = owner || '';
  access = canEdit ? 'edit' : 'read';
  saveRefused = false;
  lastRevisionId = revisionId;
  localStorage.setItem('scores.fileId', id);
}

export function currentFile() { return { id: fileId, name: fileName, owner: fileOwner }; }

// The part of the file name chosen by the user.
export function dbLabel(name) {
  const base = (name || '').replace(/\.json$/i, '');
  if (!base || base === DRIVE_FILE_PREFIX) return T('Scores Famille');
  return base.startsWith(DRIVE_FILE_PREFIX + ' - ') ? base.slice(DRIVE_FILE_PREFIX.length + 3) : base;
}

export function cachedFileId() {
  return localStorage.getItem('scores.fileId') || null;
}

// Reads a database without opening it.
export async function readDbFile(id, externalSignal) {
  // Get content + revision in one go: download via alt=media, revision via separate metadata call.
  const [contentR, metaR] = await Promise.all([
    driveFetch(`${DRIVE_API}/files/${id}?alt=media`, {}, externalSignal),
    driveFetch(`${DRIVE_API}/files/${id}?fields=name,headRevisionId,modifiedTime,owners(displayName),capabilities(canEdit)`, {}, externalSignal),
  ]);
  if (!contentR.ok) throw new Error('Drive load content: ' + contentR.status);
  if (!metaR.ok) throw new Error('Drive load meta: ' + metaR.status);
  const text = await contentR.text();
  const meta = await metaR.json();
  let db;
  try { db = JSON.parse(text); } catch (e) { throw new Error('JSON invalide dans Drive'); }
  if (![db?.players, db?.games, db?.matches].every(Array.isArray)) throw new Error(T('Ce fichier n’est pas une base Scores.'));
  return { id, name: meta.name, owner: meta.owners?.[0]?.displayName, revisionId: meta.headRevisionId,
    canEdit: meta.capabilities?.canEdit !== false, db };
}

export async function loadDb(externalSignal) {
  if (!fileId) throw new Error('Pas de fileId');
  const file = await readDbFile(fileId, externalSignal);
  if (file.id === fileId) lastRevisionId = file.revisionId;
  return { db: file.db, revisionId: file.revisionId };
}

// Save db. If serverDb provided (from a recent load with same revision),
// we'll attempt to overwrite. Otherwise we refetch first to get current revision.
// On conflict, the caller must re-merge and retry.
export async function saveDb(db, expectedRevisionId, externalSignal) {
  if (!fileId) throw new Error('Pas de fileId');
  const body = JSON.stringify(db);
  if (expectedRevisionId) {
    const r0 = await driveFetch(`${DRIVE_API}/files/${fileId}?fields=headRevisionId`, {}, externalSignal);
    if (r0.ok) {
      const m = await r0.json();
      if (m.headRevisionId !== expectedRevisionId) {
        const err = new Error('conflict');
        err.code = 'CONFLICT';
        err.currentRevision = m.headRevisionId;
        throw err;
      }
    }
  }
  const r = await driveFetch(
    `${UPLOAD_API}/files/${fileId}?uploadType=media&fields=id,headRevisionId`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body },
    externalSignal
  );
  if (await isRefused(r)) {
    access = r.status === 404 ? 'lost' : 'read';
    saveRefused = access === 'read';
    throw Object.assign(new Error(T('Enregistrement refusé par Google Drive')), { code: 'REFUSED', access });
  }
  if (!r.ok) throw new Error('Drive save: ' + r.status + ' ' + (await r.text()));
  const j = await r.json();
  lastRevisionId = j.headRevisionId;
  return lastRevisionId;
}

export function getCachedRevision() { return lastRevisionId; }

export function startPoll(intervalMs = 10000) {
  pollInterval = intervalMs;
  stopPoll();
  const run = pollRun;
  const tick = async () => {
    if (!fileId || !accessToken) return;
    try {
      const r = await driveFetch(`${DRIVE_API}/files/${fileId}?fields=headRevisionId,capabilities(canEdit)`);
      const refused = !r.ok && await isRefused(r);
      const j = r.ok ? await r.json() : null;
      if (run === pollRun && (j || refused)) {
        const editable = j?.capabilities?.canEdit !== false;
        if (!editable) saveRefused = false;
        const now = refused ? 'lost' : editable && !saveRefused ? 'edit' : 'read';
        if (now !== access) { access = now; if (onAccess) onAccess(now); }
      }
      if (j) {
        if (run === pollRun && j.headRevisionId && j.headRevisionId !== lastRevisionId) {
          // remote changed -> reload
          const { db } = await loadDb();
          if (run === pollRun) {
            if (onChange) onChange(db);
            status('ok', T('Synchronisé'));
          }
        }
      }
    } catch (e) { if (run === pollRun) status('error', 'Poll: ' + e.message); }
    // Another database was opened, or the pace changed, while waiting for Drive.
    if (run === pollRun) pollTimer = setTimeout(tick, pollInterval);
  };
  pollTimer = setTimeout(tick, pollInterval);
}

export function stopPoll() {
  pollRun++;
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
}

export function setPollInterval(ms) {
  pollInterval = ms;
  if (pollTimer) startPoll(ms);
}

// Google Picker for invited users to grant access to shared file
export function loadPicker() {
  if (pickerApiLoaded) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (!window.gapi) return reject(new Error(T('gapi non chargé')));
    gapi.load('picker', { callback: () => { pickerApiLoaded = true; resolve(); } });
  });
}

export async function pickFile() {
  await loadPicker();
  return new Promise((resolve, reject) => {
    const view = new google.picker.DocsView(google.picker.ViewId.DOCS)
      .setMode(google.picker.DocsViewMode.LIST)
      .setQuery(DRIVE_FILE_PREFIX);
    const picker = new google.picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(accessToken)
      .setAppId(CFG.clientId.split('-')[0]) // project number: picking a file gives this app access to it
      .setLocale(lang === 'pt' ? 'pt-BR' : lang)
      .setDeveloperKey('') // not strictly required for our scope
      .setCallback((data) => {
        if (data.action === google.picker.Action.PICKED) {
          const f = data.docs[0];
          resolve({ id: f.id, name: f.name });
        } else if (data.action === google.picker.Action.CANCEL) {
          reject(new Error('Picker annulé'));
        }
      })
      .build();
    picker.setVisible(true);
  });
}
