// Konto, Einladungen und Synchronisierung über Supabase.
import * as S from './store.js';
import { SERVER_SYNC_V2, SAFETY_SERVER_SYNC } from './p02-dev-config.js';
import { createSyncEngine } from './sync-engine.js';
import * as SS from './safety-server-sync.js';

const URL_ = 'https://cfhonrfvwswotgcniots.supabase.co';
// Öffentlicher Schlüssel (darf im Code stehen, der Zugriff wird über die Datenbank-Regeln geschützt).
const KEY = 'sb_publishable_Cod7GwGElINqyufIyg6iHQ_flvzUw9K';

export const enabled = typeof window.supabase !== 'undefined';
export const client = enabled
  ? window.supabase.createClient(URL_, KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  : null;

/** @type {any} */
export let user = null;
export let profile = null;
/** @type {{syncing: boolean, dirty: boolean, lastSync: number|null, error: string|null, deletedElsewhere: number|null, safetyServerError: string|null}} */
export const status = { syncing: false, dirty: false, lastSync: null, error: null, deletedElsewhere: null, safetyServerError: null };
/** @type {(what: string) => void} */
let onChange = () => {};
export const setOnChange = (fn) => (onChange = fn);

export function siteUrl() {
  return location.origin + location.pathname;
}

export async function init() {
  if (!enabled) return null;
  const { data } = await client.auth.getSession();
  user = data.session ? data.session.user : null;
  client.auth.onAuthStateChange((event, session) => {
    const prev = user && user.id;
    user = session ? session.user : null;
    if (event === 'PASSWORD_RECOVERY') onChange('recovery');
    else if ((user && user.id) !== prev) onChange('auth');
  });
  if (user) await afterLogin();
  return user;
}

async function afterLogin() {
  S.useAccount(user.id);
  loadProfile();
  pull();
}

async function loadProfile() {
  const { data } = await client.from('profiles').select('*').eq('id', user.id).maybeSingle();
  profile = data;
  onChange('profile');
}

const germanError = (e) => {
  const m = (e && (e.message || e.error_description || String(e))) || '';
  if (/Invalid login credentials/i.test(m)) return 'E-Mail oder Passwort falsch.';
  if (/Email not confirmed/i.test(m)) return 'Bitte bestätige zuerst deine E-Mail (Link im Postfach).';
  if (/Database error saving new user|Einladung/i.test(m)) return 'Die Einladung ist ungültig oder wurde schon benutzt.';
  if (/already registered/i.test(m)) return 'Für diese E-Mail gibt es schon ein Konto.';
  if (/Password should be at least/i.test(m)) return 'Das Passwort muss mindestens 6 Zeichen haben.';
  if (/rate limit/i.test(m)) return 'Zu viele Versuche. Bitte warte ein paar Minuten.';
  if (/fetch|network/i.test(m)) return 'Keine Verbindung. Bitte prüfe deinen Empfang.';
  return m || 'Unbekannter Fehler.';
};

export async function signIn(email, password) {
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(germanError(error));
  user = data.user;
  await afterLogin();
}

export async function signUp(name, email, password, invite) {
  const { data, error } = await client.auth.signUp({
    email, password,
    options: { data: { name, invite: invite || null }, emailRedirectTo: siteUrl() },
  });
  if (error) throw new Error(germanError(error));
  if (!data.session) return { confirm: true };
  user = data.user;
  await afterLogin();
  return { confirm: false };
}

export async function resetPassword(email) {
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: siteUrl() });
  if (error) throw new Error(germanError(error));
}

export async function setPassword(password) {
  const { error } = await client.auth.updateUser({ password });
  if (error) throw new Error(germanError(error));
}

export async function signOut() {
  if (status.dirty) await push();
  await client.auth.signOut();
  user = null;
  profile = null;
  S.useAccount(null);
}

// ---------- Synchronisierung ----------
let pushTimer = null;

S.onSave(() => {
  if (!user) return;
  status.dirty = true;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, 1500);
});

// ---------- P0.2: Revisionssynchronisierung (nur mit SERVER_SYNC_V2; Standard: bisheriger Weg unverändert) ----------
const META_PREFIX = 'azm.sync.v2.';
/** Metadaten (Revision, Löschepoche) je Konto, nur lokal. @param {any} ctx */
const loadMeta = (ctx) => { try { return ctx && ctx.userId ? JSON.parse(localStorage.getItem(META_PREFIX + ctx.userId) || 'null') : null; } catch { return null; } };
/** @param {any} ctx @param {{revision: number, epoch: number}} m */
const saveMeta = (ctx, m) => { if (ctx && ctx.userId) localStorage.setItem(META_PREFIX + ctx.userId, JSON.stringify(m)); };
const engine = SERVER_SYNC_V2 && client ? createSyncEngine({
  rpc: (name, args) => client.rpc(name, args),
  getState: () => S.state, merge: (l, r) => S.merge(l, r), adopt: (n) => { S.adopt(n); onChange('data'); },
  context: () => S.contextToken(), isCurrent: (c) => S.contextIsCurrent(c) && !!user && /** @type {any} */ (c).userId === user.id,
  loadMeta, saveMeta, device: 'web', online: () => navigator.onLine,
}) : null;
/** @type {Record<string, string>} */
const SYNC_TEXT = {
  DELETED_ELSEWHERE: 'Deine Serverdaten wurden auf einem anderen Gerät gelöscht. Bitte entscheide, ob du die Löschung übernimmst oder diesen Stand neu hochlädst.',
  DATA_TOO_LARGE: 'Deine Daten sind zu groß für die Synchronisierung.',
  CONFLICT_RETRY_EXHAUSTED: 'Synchronisierung gerade nicht möglich (viele gleichzeitige Änderungen). Bitte später erneut versuchen.',
};
/** @param {boolean} pullFirst */
async function syncV2(pullFirst) {
  if (!user || !engine) return;
  status.syncing = true;
  try {
    const r = await engine.sync({ pull: pullFirst });
    if (r.ok) { status.dirty = false; status.lastSync = Date.now(); status.error = null; status.deletedElsewhere = null; }
    else if (r.code === 'DELETED_ELSEWHERE') { status.deletedElsewhere = r.epoch; status.error = SYNC_TEXT.DELETED_ELSEWHERE; }
    else if (r.code !== 'CONTEXT_CHANGED' && r.code !== 'OFFLINE') status.error = SYNC_TEXT[r.code] || 'Synchronisierung fehlgeschlagen.';
    if (SAFETY_SERVER_SYNC) await safetySync();
  } finally {
    status.syncing = false;
    onChange('sync');
  }
}
/** Warnungen melden (nur Codes/Quelle/Zeit) und Serverwarnungen anderer Geräte lokal hinzufügen. */
async function safetySync() {
  const ctx = S.contextToken();
  const uid = user && user.id;
  if (!uid) return;
  const isCur = () => S.contextIsCurrent(ctx) && !!user && user.id === uid;
  await SS.reportWarnings({ rpc: (/** @type {string} */ n, /** @type {any} */ a) => client.rpc(n, a), accountId: uid, list: S.state.safetyWarnings, nowMs: Date.now(), isCurrent: isCur });
  const { data, error } = await client.rpc('safety_my_state');
  if (!isCur()) return;
  const conv = error ? { ok: false } : SS.serverWarningEntries(data);
  if (conv.ok) S.addServerWarnings(/** @type {any} */ (conv).entries);
  else status.safetyServerError = 'Warnungen vom Server konnten nicht gelesen werden.';
}
/** Nach DELETED_ELSEWHERE: Löschung übernehmen (lokale Trainingsdaten weg, Warnungen bleiben). */
export function acceptRemoteDeletion() {
  if (!engine || !user || status.deletedElsewhere == null) return { ok: false };
  const r = engine.acceptDeletion(() => S.resetAppDataFor(user.id), status.deletedElsewhere);
  if (r.ok) { status.deletedElsewhere = null; status.error = null; onChange('data'); }
  return r;
}
/** Nach DELETED_ELSEWHERE: diesen Stand bewusst als Neuanfang hochladen. */
export async function keepLocalAsNew() {
  if (!engine || !user || status.deletedElsewhere == null) return { ok: false };
  const r = await engine.keepLocalAsNew(status.deletedElsewhere);
  if (r.ok) { status.deletedElsewhere = null; status.error = null; }
  return r;
}
/** Serverdaten löschen (scope 'training' | 'all'); Fotos/Buddy-Daten sind nicht enthalten (Register C-108). */
/** @param {'training'|'all'} scope */
export async function deleteServerData(scope) {
  if (!engine || !user) return { ok: false, code: 'DISABLED' };
  const ctx = S.contextToken();
  const { data, error } = await client.rpc('delete_my_data', { p_scope: scope });
  if (error || !data || data.ok !== true) return { ok: false, code: (data && data.code) || 'RPC_ERROR' };
  saveMeta(ctx, { revision: 0, epoch: data.epoch });
  return { ok: true, epoch: data.epoch };
}
/** Eigene Serverdaten als JSON (Auskunft/Export). */
export async function exportServerData() {
  if (!engine || !user) return { ok: false, code: 'DISABLED' };
  const { data, error } = await client.rpc('export_my_data');
  return error || !data ? { ok: false, code: 'RPC_ERROR' } : { ok: true, data };
}

export async function push() {
  if (engine) return syncV2(false);
  if (!user || !navigator.onLine) return;
  status.syncing = true;
  try {
    const { error } = await client.from('user_data').upsert({ user_id: user.id, data: S.state, updated_at: new Date().toISOString() });
    if (error) throw error;
    status.dirty = false;
    status.lastSync = Date.now();
    status.error = null;
  } catch (e) {
    status.error = germanError(e);
  } finally {
    status.syncing = false;
    onChange('sync');
  }
}

export async function pull() {
  if (engine) return syncV2(true);
  if (!user || !navigator.onLine) return;
  status.syncing = true;
  try {
    const { data, error } = await client.from('user_data').select('data, updated_at').eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    const remote = data && data.data;
    const merged = S.merge(S.state, remote);
    const changed = JSON.stringify(merged) !== JSON.stringify(S.state);
    if (changed) S.adopt(merged);
    status.lastSync = Date.now();
    status.error = null;
    if (!remote || JSON.stringify(remote) !== JSON.stringify(merged)) await push();
    if (changed) onChange('data');
  } catch (e) {
    status.error = germanError(e);
  } finally {
    status.syncing = false;
    onChange('sync');
  }
}

window.addEventListener('online', () => (status.dirty ? push() : pull()));
document.addEventListener('visibilitychange', () => {
  if (!user) return;
  if (document.hidden) { if (status.dirty) push(); } else pull();
});

// ---------- Admin ----------
export async function createInvite() {
  const { data, error } = await client.rpc('create_invite');
  if (error) throw new Error(germanError(error));
  return `${siteUrl()}?invite=${data}`;
}

export async function listUsers() {
  const { data, error } = await client.rpc('list_users');
  if (error) throw new Error(germanError(error));
  return data;
}

export async function setBlocked(id, value) {
  const { error } = await client.rpc('set_blocked', { target: id, value });
  if (error) throw new Error(germanError(error));
}
