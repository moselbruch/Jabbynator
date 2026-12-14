// Release C-191: Fortschrittsfotos beim Löschen „all“ über die Storage-API entfernen (js/cloud.js removeAllProgressPhotos).
// Gefälschter Supabase-Client: kein Netz, keine echte Supabase.
import './setup/dom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const C = await import('../js/cloud.js');
const UID = '11111111-2222-3333-4444-555555555555';

/** Gefälschter Storage: Dateien je Bucket; remove kann einzelne Pfade verweigern oder ganz fehlschlagen. */
function fakeClient(names, o = {}) {
  const files = new Set(names.map((n) => `${UID}/${n}`));
  const calls = { list: [], remove: [] };
  const bucketApi = {
    async list(prefix, { limit, offset }) {
      calls.list.push({ prefix, limit, offset });
      if (o.listError) return { data: null, error: { message: o.listError } };
      const own = [...files].filter((p) => p.startsWith(`${prefix}/`)).map((p) => p.slice(prefix.length + 1)).sort();
      const entries = [...own.map((name) => ({ id: `id-${name}`, name })), ...(o.folders || []).map((name) => ({ id: null, name }))];
      return { data: entries.slice(offset, offset + limit), error: null };
    },
    async remove(paths) {
      calls.remove.push(paths);
      if (o.removeError) return { data: null, error: { message: 'boom' } };
      const done = [];
      for (const p of paths) if (!(o.refuse || []).includes(p) && files.delete(p)) done.push({ name: p, bucket_id: 'progress-photos' });
      return { data: done, error: null };
    },
  };
  return { storage: { from: (b) => { assert.equal(b, 'progress-photos'); return bucketApi; } }, files, calls };
}

test('REL-PH-01 alle Fotos seitenweise entfernt (nur eigener Ordner, nur Foto-Bucket)', async () => {
  const names = Array.from({ length: 23 }, (_, i) => `20${String(i).padStart(2, '0')}-01.jpg`);
  const cl = fakeClient(names);
  const r = await C.removeAllProgressPhotos(cl, UID, { pageSize: 10 });
  assert.deepEqual(r, { ok: true, removed: 23, failed: [] });
  assert.equal(cl.files.size, 0);
  assert.ok(cl.calls.list.every((c) => c.prefix === UID && c.limit === 10));
  assert.deepEqual(cl.calls.remove.map((p) => p.length), [10, 10, 3]);
  assert.ok(cl.calls.remove.flat().every((p) => p.startsWith(`${UID}/`)));
});

test('REL-PH-02 Teilfehler werden gemeldet, nicht verschwiegen; übrige trotzdem entfernt', async () => {
  const cl = fakeClient(['2026-01.jpg', '2026-02.jpg', '2026-03.jpg'], { refuse: [`${UID}/2026-02.jpg`], folders: ['alt'] });
  const r = await C.removeAllProgressPhotos(cl, UID, { pageSize: 2 });
  assert.equal(r.ok, false); assert.equal(r.code, 'PARTIAL'); assert.equal(r.removed, 2);
  assert.deepEqual(r.failed.sort(), [`${UID}/2026-02.jpg`, `${UID}/alt/`].sort());
  const e = await C.removeAllProgressPhotos(fakeClient(['a.jpg'], { removeError: true }), UID);
  assert.deepEqual(e, { ok: false, code: 'PARTIAL', removed: 0, failed: [`${UID}/a.jpg`] });
  assert.deepEqual(await C.removeAllProgressPhotos(fakeClient([], { listError: 'network down' }), UID), { ok: false, code: 'LIST_FAILED', removed: 0, failed: [] });
});

test('REL-PH-03 Randfälle: keine Fotos, fehlender Bucket, kein Client/keine ID, Endlosschutz', async () => {
  assert.deepEqual(await C.removeAllProgressPhotos(fakeClient([]), UID), { ok: true, removed: 0, failed: [] });
  assert.deepEqual(await C.removeAllProgressPhotos(fakeClient([], { listError: 'Bucket not found' }), UID), { ok: true, removed: 0, failed: [] });
  assert.equal((await C.removeAllProgressPhotos(null, UID)).code, 'DISABLED');
  assert.equal((await C.removeAllProgressPhotos(fakeClient([]), '')).code, 'DISABLED');
  const r = await C.removeAllProgressPhotos(fakeClient(['a.jpg', 'b.jpg', 'c.jpg']), UID, { pageSize: 1, maxPages: 2 });
  assert.deepEqual([r.ok, r.code, r.removed], [false, 'TOO_MANY', 2]);
  // ohne Synchronisierung V2 (Standard) bleibt die Serverlöschung aus
  assert.deepEqual(await C.deleteServerData('all'), { ok: false, code: 'DISABLED' });
  assert.deepEqual(await C.deleteAccount(), { ok: false, code: 'DISABLED' });
});

test('REL-PH-04 Löschen „all“: erst Fotos über die Storage-API, dann delete_my_data; Fotofehler → nichts weiter gelöscht', async () => {
  const withRpc = (cl, reply) => { cl.rpcs = []; cl.rpc = async (n, a) => { cl.rpcs.push([n, a]); return reply; }; return cl; };
  const ok = withRpc(fakeClient(['2026-01.jpg']), { data: { ok: true, epoch: 4, photos: { pending: [] } }, error: null });
  assert.deepEqual(await C.deleteServerDataVia(ok, UID, 'all'), { ok: true, epoch: 4, photos: { ok: true, removed: 1, failed: [] } });
  assert.deepEqual(ok.rpcs, [['delete_my_data', { p_scope: 'all' }]]);
  const bad = withRpc(fakeClient(['2026-01.jpg'], { removeError: true }), { data: { ok: true, epoch: 1 }, error: null });
  const r = await C.deleteServerDataVia(bad, UID, 'all');
  assert.equal(r.ok, false); assert.equal(r.code, 'PHOTOS_FAILED'); assert.deepEqual(bad.rpcs, [], 'keine Teil-Löschung');
  const pend = withRpc(fakeClient([]), { data: { ok: true, epoch: 2, photos: { pending: [`${UID}/x.jpg`] } }, error: null });
  const p = await C.deleteServerDataVia(pend, UID, 'all');
  assert.deepEqual([p.ok, p.incomplete, p.code, p.pending], [true, true, 'PHOTOS_PENDING', [`${UID}/x.jpg`]]);
  const tr = withRpc(fakeClient(['2026-01.jpg']), { data: { ok: true, epoch: 3 }, error: null });
  assert.deepEqual(await C.deleteServerDataVia(tr, UID, 'training'), { ok: true, epoch: 3 });
  assert.equal(tr.files.size, 1, "Umfang 'training' lässt Fotos unberührt");
  const err = withRpc(fakeClient([]), { data: null, error: { message: 'x' } });
  assert.equal((await C.deleteServerDataVia(err, UID, 'all')).code, 'RPC_ERROR');
});
