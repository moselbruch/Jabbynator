// Beta E-D5 (Bilddateien im Fotoexport, js/cloud.js exportServerDataVia/attachPhotoFiles) und E-P8 (erneute Anmeldung vor der
// Kontolöschung, js/cloud.js reauthWithPasswordVia). Gefälschter Supabase-Client: kein Netz, keine echte Supabase.
import './setup/dom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const C = await import('../js/cloud.js');
const UID = '11111111-2222-3333-4444-555555555555';
const bytes = (n, fill = 7) => new Uint8Array(n).fill(fill);

/** Gefälschter Client: export_my_data liefert die Fotopfade, download liefert Blob-ähnliche Objekte (oder Fehler). */
function fakeClient(photos, o = {}) {
  const calls = { rpc: [], download: [], buckets: [] };
  const store = o.files ?? Object.fromEntries(photos.map((p) => [p.path, { data: bytes(p.realSize ?? 3), type: p.mimetype ?? 'image/jpeg' }]));
  return {
    calls,
    rpc: async (n) => { calls.rpc.push(n); return o.rpc ?? { data: { format: 'azm-export-2', photos: photos.map(({ realSize: _r, ...p }) => p) }, error: null }; },
    storage: { from: (b) => { calls.buckets.push(b); return {
      download: async (path) => {
        calls.download.push(path);
        if ((o.fail || []).includes(path)) return { data: null, error: { message: 'Object not found' } };
        if ((o.throws || []).includes(path)) throw new Error('netz');
        const f = store[path];
        return { data: { type: f.type, size: f.data.length, arrayBuffer: async () => f.data.buffer.slice(0) }, error: null };
      },
    }; } },
  };
}
const ph = (name, extra = {}) => ({ bucket: 'progress-photos', path: `${UID}/${name}`, size: 3, mimetype: 'image/jpeg', ...extra });

test('BETA-EX-01 E-D5: nach export_my_data werden die Fotos geladen und als data:-URL (base64) in photoFiles abgelegt', async () => {
  const cl = fakeClient([ph('2026-11.jpg'), ph('2026-12.png', { mimetype: 'image/png' })]);
  const r = await C.exportServerDataVia(cl);
  assert.equal(r.ok, true);
  assert.deepEqual(cl.calls.rpc, ['export_my_data']); assert.deepEqual(cl.calls.buckets, ['progress-photos']);
  assert.deepEqual(cl.calls.download, [`${UID}/2026-11.jpg`, `${UID}/2026-12.png`]);
  assert.deepEqual(r.data.photoFiles, [
    { path: `${UID}/2026-11.jpg`, mimetype: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,BwcH' },
    { path: `${UID}/2026-12.png`, mimetype: 'image/png', dataUrl: 'data:image/png;base64,BwcH' },
  ]);
  assert.deepEqual(r.data.photoFilesFailed, []); assert.equal('photoFilesNote' in r.data, false);
  assert.equal(r.data.format, 'azm-export-2', 'Serverdaten unverändert');
  // base64 stimmt auch für größere Dateien (blockweise Umwandlung)
  const big = bytes(100_000, 200);
  const cb = fakeClient([ph('gross.jpg', { size: big.length })], { files: { [`${UID}/gross.jpg`]: { data: big, type: 'image/jpeg' } } });
  const rb = await C.exportServerDataVia(cb);
  assert.equal(Buffer.from(rb.data.photoFiles[0].dataUrl.split(',')[1], 'base64').equals(Buffer.from(big)), true);
  // ohne Fotos: leere Listen, kein Download
  const c0 = fakeClient([]);
  const r0 = await C.exportServerDataVia(c0);
  assert.deepEqual([r0.data.photoFiles, r0.data.photoFilesFailed, c0.calls.download], [[], [], []]);
});

test('BETA-EX-02 Fehler je Datei in photoFilesFailed (nie stilles Scheitern), übrige Dateien trotzdem enthalten; Server-Fehler wie bisher', async () => {
  const cl = fakeClient([ph('a.jpg'), ph('b.jpg'), ph('c.jpg'), { bucket: 'progress-photos', path: null }], { fail: [`${UID}/a.jpg`], throws: [`${UID}/c.jpg`] });
  const r = await C.exportServerDataVia(cl);
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.photoFiles.map((f) => f.path), [`${UID}/b.jpg`]);
  assert.deepEqual(r.data.photoFilesFailed, [{ path: `${UID}/a.jpg`, code: 'DOWNLOAD_FAILED' }, { path: `${UID}/c.jpg`, code: 'DOWNLOAD_FAILED' }, { path: 'null', code: 'INVALID_PATH' }]);
  assert.deepEqual(await C.exportServerDataVia(fakeClient([], { rpc: { data: null, error: { code: 'PGRST202', message: 'x' } } })), { ok: false, code: 'NOT_DEPLOYED' });
  const ce = fakeClient([ph('a.jpg')], { rpc: { data: null, error: { message: 'x' } } });
  assert.deepEqual(await C.exportServerDataVia(ce), { ok: false, code: 'RPC_ERROR' }); assert.deepEqual(ce.calls.download, [], 'ohne Serverdaten kein Download');
  // Client ohne Storage: alle Fotos als Fehler gemeldet
  const r2 = await C.exportServerDataVia({ rpc: async () => ({ data: { photos: [ph('a.jpg')] }, error: null }) });
  assert.deepEqual(r2.data.photoFilesFailed, [{ path: `${UID}/a.jpg`, code: 'NO_STORAGE' }]);
});

test('BETA-EX-03 Obergrenze (Standard 60 Dateien / 50 MB): weitere Fotos nicht geladen, Pfade in photoFilesSkipped, Hinweis', async () => {
  assert.deepEqual(C.PHOTO_EXPORT_LIMITS, { maxFiles: 60, maxBytes: 50 * 1024 * 1024 });
  const many = Array.from({ length: 62 }, (_, i) => ph(`f${String(i).padStart(2, '0')}.jpg`));
  const cl = fakeClient(many);
  const r = await C.exportServerDataVia(cl);
  assert.equal(r.data.photoFiles.length, 60); assert.equal(cl.calls.download.length, 60);
  assert.deepEqual(r.data.photoFilesSkipped, [`${UID}/f60.jpg`, `${UID}/f61.jpg`]);
  assert.match(r.data.photoFilesNote, /Obergrenze erreicht \(60 Dateien bzw\. 50 MB je Export\): 2 Fotos nicht als Datei enthalten/);
  // Größe: angegebene Größe überschreitet die Grenze → gar nicht erst laden; tatsächliche Größe größer als angegeben → verwerfen
  const cs = fakeClient([ph('a.jpg', { size: 6, realSize: 6 }), ph('b.jpg', { size: 6, realSize: 6 }), ph('c.jpg', { size: 1, realSize: 9 })]);
  const rs = await C.exportServerDataVia(cs, { maxFiles: 10, maxBytes: 10 });
  assert.deepEqual(rs.data.photoFiles.map((f) => f.path), [`${UID}/a.jpg`]);
  assert.deepEqual(rs.data.photoFilesSkipped, [`${UID}/b.jpg`, `${UID}/c.jpg`]);
  assert.deepEqual(cs.calls.download, [`${UID}/a.jpg`, `${UID}/c.jpg`]);
  assert.match(rs.data.photoFilesNote, /2 Fotos nicht als Datei enthalten/);
});

test('BETA-EX-04 E-P8 erneute Anmeldung: nur mit E-Mail des angemeldeten Kontos; falsches Passwort → WRONG_PASSWORD', async () => {
  const mk = (reply) => { const calls = []; return { calls, auth: { signInWithPassword: async (a) => { calls.push(a); if (reply instanceof Error) throw reply; return reply; } } }; };
  const me = { id: UID, email: 'ich@test.invalid' };
  let cl = mk({ data: { user: { id: UID }, session: { access_token: 'x' } }, error: null });
  assert.deepEqual(await C.reauthWithPasswordVia(cl, me, ' geheim '), { ok: true, code: 'OK' });
  assert.deepEqual(cl.calls, [{ email: 'ich@test.invalid', password: ' geheim ' }], 'E-Mail aus dem Konto, Passwort unverändert');
  cl = mk({ data: { user: null, session: null }, error: { message: 'Invalid login credentials', status: 400, code: 'invalid_credentials' } });
  assert.deepEqual(await C.reauthWithPasswordVia(cl, me, 'falsch'), { ok: false, code: 'WRONG_PASSWORD' });
  for (const reply of [new Error('offline'), { data: null, error: { message: 'Failed to fetch', status: 0 } }, { data: { user: { id: 'anderer' }, session: {} }, error: null }, { data: { user: { id: UID }, session: null }, error: null }]) {
    assert.deepEqual(await C.reauthWithPasswordVia(mk(reply), me, 'x'), { ok: false, code: 'REAUTH_FAILED' });
  }
  cl = mk(null);
  assert.deepEqual(await C.reauthWithPasswordVia(cl, me, ''), { ok: false, code: 'PASSWORD_MISSING' });
  assert.deepEqual(await C.reauthWithPasswordVia(cl, { id: UID }, 'x'), { ok: false, code: 'NO_EMAIL' });
  assert.deepEqual(cl.calls, [], 'ohne Passwort/E-Mail keine Anmeldung');
});
