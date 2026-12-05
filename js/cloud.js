// Konto, Einladungen und Synchronisierung über Supabase.
import * as S from './store.js';

const URL_ = 'https://cfhonrfvwswotgcniots.supabase.co';
// Öffentlicher Schlüssel (darf im Code stehen, der Zugriff wird über die Datenbank-Regeln geschützt).
const KEY = 'sb_publishable_Cod7GwGElINqyufIyg6iHQ_flvzUw9K';

export const enabled = typeof window.supabase !== 'undefined';
export const client = enabled
  ? window.supabase.createClient(URL_, KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  : null;

export let user = null;
export let profile = null;
export const status = { syncing: false, dirty: false, lastSync: null, error: null };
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

export async function push() {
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
