// Release Art. 17: Kern der Edge Function delete-account (supabase/functions/delete-account/core.ts) mit Attrappen.
// Kein Netz, keine Supabase. Standardmäßig aus (AZM_ACCOUNT_DELETE_ENABLED).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleDeleteAccount, removeAllPhotos, DELETE_CONFIRM } from '../supabase/functions/delete-account/core.ts';

const UID = 'u-1';
function deps(o = {}) {
  const files = new Set((o.photos ?? ['2026-01.jpg', '2026-02.jpg']).map((n) => `${UID}/${n}`));
  const calls = [];
  const d = {
    env: { get: (k) => ({ AZM_ACCOUNT_DELETE_ENABLED: 'true', ...(o.env || {}) })[k] },
    getUserId: async (t) => { calls.push('auth'); return t === 'good' ? UID : null; },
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
const req = (o = {}) => ({ method: 'POST', token: 'good', body: { confirm: DELETE_CONFIRM }, ...o });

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
