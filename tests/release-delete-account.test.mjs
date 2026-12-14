// Release Art. 17: Kern der Edge Function delete-account (supabase/functions/delete-account/core.ts) mit Attrappen.
// Kein Netz, keine Supabase. Standardmäßig aus (AZM_ACCOUNT_DELETE_ENABLED).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleDeleteAccount, removeAllPhotos, DELETE_CONFIRM, freshPasswordAuth, jwtPayload, REAUTH_MAX_AGE_S } from '../supabase/functions/delete-account/core.ts';

const UID = 'u-1';
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** Test-JWT (Signatur egal: die Prüfung übernimmt getUser beim Auth-Server). E-P8: amr = Anmeldemethoden mit Zeitstempel (s). */
const jwt = (p) => `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ sub: UID, ...p })}.sig`;
const FRESH = jwt({ amr: [{ method: 'password', timestamp: NOW / 1000 - 60 }] });
function deps(o = {}) {
  const files = new Set((o.photos ?? ['2026-01.jpg', '2026-02.jpg']).map((n) => `${UID}/${n}`));
  const calls = [];
  const d = {
    env: { get: (k) => ({ AZM_ACCOUNT_DELETE_ENABLED: 'true', ...(o.env || {}) })[k] },
    getUserId: async (t) => { calls.push('auth'); return t === 'bad' ? null : UID; },
    now: () => NOW,
    isLastAdmin: async () => { calls.push('precheck'); if (o.precheckThrows) throw new Error('x'); return o.lastAdmin === true; },
    storage: {
      list: async (prefix, { limit, offset }) => { calls.push('list'); return { data: [...files].filter((p) => p.startsWith(`${prefix}/`)).sort().slice(offset, offset + limit).map((p) => ({ id: p, name: p.slice(prefix.length + 1) })), error: null }; },
      remove: async (paths) => { calls.push('remove'); if (o.removeFails) return { data: null, error: { message: 'x' } }; for (const p of paths) files.delete(p); return { data: paths.map((name) => ({ name })), error: null }; },
    },
    rpc: async (n, a) => { calls.push(`rpc:${n}:${a.p_user}`); return o.prep ?? { data: { ok: true, epoch: 1 }, error: null }; },
    deleteUser: async (u) => { calls.push(`deleteUser:${u}`); return { error: o.deleteFails ? { message: 'x' } : null }; },
  };
  return { d, calls, files };
}
const req = (o = {}) => ({ method: 'POST', token: FRESH, body: { confirm: DELETE_CONFIRM }, ...o });

test('REL-DA-01 Standard aus: ohne Schalter 503, kein Zugriff auf Auth/DB/Storage', async () => {
  for (const v of [undefined, '', 'TRUE', '1', 'false']) {
    const { d, calls } = deps({ env: { AZM_ACCOUNT_DELETE_ENABLED: v } });
    const r = await handleDeleteAccount(req(), d);
    assert.deepEqual(r, { status: 503, body: { ok: false, code: 'FEATURE_NOT_RELEASED' } }); assert.deepEqual(calls, []);
  }
  const idx = readFileSync(new URL('../supabase/functions/delete-account/index.ts', import.meta.url), 'utf8');
  assert.match(idx, /const admin = enabled \? createClient/, 'ohne Freigabe kein Client');
});

test('REL-DA-02 Ablauf: Bestätigung, Anmeldung, Admin-Vorprüfung, Fotos (Storage-API), Datenlöschung, Auth-Konto – in dieser Reihenfolge', async () => {
  const { d, calls, files } = deps();
  assert.deepEqual(await handleDeleteAccount(req(), d), { status: 200, body: { ok: true, code: 'OK' } });
  assert.deepEqual(calls, ['auth', 'precheck', 'list', 'remove', 'list', `rpc:azm_account_delete_prepare:${UID}`, `deleteUser:${UID}`]);
  assert.equal(files.size, 0);
  assert.equal((await handleDeleteAccount(req({ method: 'GET' }), deps().d)).status, 405);
  for (const body of [null, {}, { confirm: 'ja' }]) assert.equal((await handleDeleteAccount(req({ body }), deps().d)).body.code, 'CONFIRMATION_REQUIRED');
  // Identität nur aus dem Token (Body-Felder werden ignoriert)
  const x = deps(); assert.equal((await handleDeleteAccount(req({ token: 'bad', body: { confirm: DELETE_CONFIRM, userId: UID } }), x.d)).body.code, 'AUTH_REQUIRED');
  assert.deepEqual(x.calls, ['auth']);
});

test('REL-DA-03 Fehler: letzter Admin, Fotos, Datenbank, Auth – nie stilles Scheitern, nichts nach einem Fotofehler', async () => {
  let h = deps({ lastAdmin: true });
  assert.deepEqual(await handleDeleteAccount(req(), h.d), { status: 409, body: { ok: false, code: 'LAST_ADMIN' } }); assert.equal(h.files.size, 2);
  h = deps({ precheckThrows: true }); assert.equal((await handleDeleteAccount(req(), h.d)).body.code, 'PRECHECK_FAILED');
  h = deps({ removeFails: true });
  assert.deepEqual(await handleDeleteAccount(req(), h.d), { status: 502, body: { ok: false, code: 'PHOTOS_FAILED', failedPhotos: 2 } });
  assert.equal(h.calls.some((c) => c.startsWith('rpc') || c.startsWith('deleteUser')), false, 'keine Daten-/Kontolöschung nach Fotofehler');
  h = deps({ prep: { data: { ok: false, code: 'LAST_ADMIN' }, error: null } }); assert.equal((await handleDeleteAccount(req(), h.d)).status, 409);
  assert.equal(h.calls.some((c) => c.startsWith('deleteUser')), false);
  h = deps({ prep: { data: null, error: { message: 'x' } } }); assert.equal((await handleDeleteAccount(req(), h.d)).body.code, 'DATA_DELETE_FAILED');
  h = deps({ deleteFails: true }); assert.deepEqual(await handleDeleteAccount(req(), h.d), { status: 502, body: { ok: false, code: 'AUTH_DELETE_FAILED' } });
  // Fotos: Unterordner werden als Fehler gezählt, fehlender Bucket = keine Fotos
  const st = { list: async (_p, { offset }) => ({ data: offset === 0 ? [{ id: null, name: 'alt' }] : [], error: null }), remove: async () => ({ data: [], error: null }) };
  assert.deepEqual(await removeAllPhotos(st, UID), { ok: false, removed: 0, failed: 1 });
  assert.deepEqual(await removeAllPhotos({ list: async () => ({ data: null, error: { message: 'Bucket not found' } }), remove: st.remove }, UID), { ok: true, removed: 0, failed: 0 });
});

test('BETA-DA-04 E-P8 erneute Anmeldung: nur frische Passwort-Anmeldung (amr, höchstens 300 s), sonst 401 REAUTH_REQUIRED ohne weiteren Zugriff', async () => {
  assert.equal(REAUTH_MAX_AGE_S, 300);
  const s = NOW / 1000;
  for (const [token, why] of [
    [jwt({ amr: [{ method: 'password', timestamp: s - 301 }] }), 'zu alt (301 s)'],
    [jwt({ amr: [{ method: 'oauth', timestamp: s - 10 }] }), 'andere Methode'],
    [jwt({ amr: [{ method: 'otp', timestamp: s - 10 }, { method: 'password', timestamp: s - 3600 }] }), 'Passwort-Anmeldung alt'],
    [jwt({ amr: [{ method: 'password', timestamp: String(s - 10) }] }), 'Zeitstempel kein Zahlwert'],
    [jwt({ amr: [{ method: 'password', timestamp: s + 120 }] }), 'Zeitstempel in der Zukunft'],
    [jwt({}), 'ohne amr'],
    [jwt({ sub: 'u-2', amr: [{ method: 'password', timestamp: s - 10 }] }), 'fremdes sub'],
    ['kein.jwt', 'kein JWT'], ['nur-text', 'kein JWT'],
  ]) {
    const h = deps();
    assert.deepEqual(await handleDeleteAccount(req({ token }), h.d), { status: 401, body: { ok: false, code: 'REAUTH_REQUIRED' } }, why);
    assert.deepEqual(h.calls, ['auth'], `${why}: nach der Anmeldung kein weiterer Zugriff`);
    assert.equal(h.files.size, 2);
  }
  // Grenze: genau 300 s alt gilt noch; mehrere amr-Einträge, einer frisch
  for (const token of [jwt({ amr: [{ method: 'password', timestamp: s - 300 }] }), jwt({ amr: [{ method: 'otp', timestamp: s - 9999 }, { method: 'password', timestamp: s - 5 }] })]) {
    assert.equal((await handleDeleteAccount(req({ token }), deps().d)).body.code, 'OK');
  }
  // ungültige Anmeldung bleibt AUTH_REQUIRED (vor der Frischeprüfung)
  assert.equal((await handleDeleteAccount(req({ token: 'bad' }), deps().d)).body.code, 'AUTH_REQUIRED');
  assert.deepEqual(jwtPayload(FRESH).sub, UID); assert.equal(jwtPayload('a.%%%.c'), null);
  assert.equal(freshPasswordAuth(FRESH, UID, NOW), true); assert.equal(freshPasswordAuth(FRESH, UID, NOW + 241_000), false);
  const idx = readFileSync(new URL('../supabase/functions/delete-account/index.ts', import.meta.url), 'utf8');
  assert.match(idx, /now: \(\) => Date\.now\(\)/);
});
