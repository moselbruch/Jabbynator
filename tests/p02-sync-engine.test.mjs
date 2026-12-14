// P0.2 – Synchronisierungs-Engine (Revision/CAS, Konflikt-Merge, Löschepoche, Kontowechsel) gegen einen Server-Nachbau
// mit derselben Semantik wie sync_get/sync_put (die echte SQL-Semantik prüft tests/db/p02-db.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncEngine } from '../js/sync-engine.js';

function fakeServer() {
  const srv = { row: null, lastEpoch: 0, calls: [], delay: null, fail: false };
  srv.rpc = async (name, a) => {
    srv.calls.push({ name, a: a && JSON.parse(JSON.stringify(a)) });
    if (srv.delay) await srv.delay(name);
    if (srv.fail) return { data: null, error: { message: 'down' } };
    if (name === 'sync_get') return { data: srv.row ? { exists: true, data: srv.row.data, revision: srv.row.revision, epoch: srv.row.epoch } : { exists: false, revision: 0, epoch: srv.lastEpoch }, error: null };
    if (name === 'sync_put') {
      if (JSON.stringify(a.p_data).length > 2000) return { data: { ok: false, code: 'DATA_TOO_LARGE' }, error: null };
      if (!srv.row) {
        if (a.p_epoch !== srv.lastEpoch) return { data: { ok: false, code: 'EPOCH_MISMATCH', epoch: srv.lastEpoch }, error: null };
        if (a.p_base_revision !== 0) return { data: { ok: false, code: 'CONFLICT', revision: 0, epoch: srv.lastEpoch, data: null }, error: null };
        srv.row = { data: a.p_data, revision: 1, epoch: srv.lastEpoch }; return { data: { ok: true, revision: 1, epoch: srv.lastEpoch }, error: null };
      }
      if (a.p_epoch !== srv.row.epoch) return { data: { ok: false, code: 'EPOCH_MISMATCH', epoch: srv.row.epoch }, error: null };
      if (a.p_base_revision !== srv.row.revision) return { data: { ok: false, code: 'CONFLICT', revision: srv.row.revision, epoch: srv.row.epoch, data: srv.row.data }, error: null };
      srv.row = { data: a.p_data, revision: srv.row.revision + 1, epoch: srv.row.epoch }; return { data: { ok: true, revision: srv.row.revision, epoch: srv.row.epoch }, error: null };
    }
    return { data: null, error: { message: 'unknown' } };
  };
  srv.deleteAll = () => { srv.lastEpoch = (srv.row ? srv.row.epoch : srv.lastEpoch) + 1; srv.row = null; };
  return srv;
}
// Gerät: Zustand {items:[...]} – Merge vereinigt Items (nichts Erfasstes geht verloren).
function device(srv, items = [], account = 'A') {
  const dev = { state: { items: [...items] }, account, metas: {}, adopted: 0 };
  dev.engine = createSyncEngine({
    rpc: srv.rpc, getState: () => dev.state,
    merge: (l, r) => ({ items: [...new Set([...(l?.items || []), ...(r?.items || [])])].sort() }),
    adopt: (n) => { dev.state = n; dev.adopted++; },
    context: () => ({ account: dev.account }), isCurrent: (c) => c.account === dev.account,
    loadMeta: (c) => dev.metas[c.account], saveMeta: (c, m) => { dev.metas[c.account] = m; }, device: 'test',
  });
  return dev;
}

test('P02-S01 Erstsync: liest zuerst, legt dann mit Revision 1 an', async () => {
  const srv = fakeServer(); const d = device(srv, ['a']);
  const r = await d.engine.sync();
  assert.equal(r.ok, true); assert.deepEqual(srv.calls.map((c) => c.name), ['sync_get', 'sync_put']);
  assert.equal(srv.row.revision, 1); assert.deepEqual(d.metas.A, { revision: 1, epoch: 0 });
});

test('P02-S02 zwei Geräte, gleichzeitige Änderungen: kein Verlust (statt Last-write-wins)', async () => {
  const srv = fakeServer(); const d1 = device(srv, ['a']); const d2 = device(srv, []);
  await d1.engine.sync(); await d2.engine.sync();
  assert.deepEqual(d2.state.items, ['a']);
  d1.state.items.push('b1'); d2.state.items.push('c2');
  await d1.engine.sync();
  const r = await d2.engine.sync();               // CONFLICT → merge → erneut
  assert.equal(r.ok, true);
  assert.deepEqual(srv.row.data.items, ['a', 'b1', 'c2']);
  await d1.engine.sync({ pull: true });
  assert.deepEqual(d1.state.items, ['a', 'b1', 'c2']);
  assert.ok(srv.calls.some((c) => c.name === 'sync_put' && c.a.p_base_revision === 2), 'zweiter Versuch mit Serverrevision');
});

test('P02-S03 Löschung auf anderem Gerät: altes Gerät lädt nichts hoch (keine Wiederbelebung)', async () => {
  const srv = fakeServer(); const d1 = device(srv, ['geheim']);
  await d1.engine.sync();
  srv.deleteAll();
  d1.state.items.push('neu');
  const r = await d1.engine.sync();
  assert.equal(r.code, 'DELETED_ELSEWHERE'); assert.equal(r.epoch, 1); assert.equal(srv.row, null);
  const r2 = await d1.engine.sync({ pull: true });
  assert.equal(r2.code, 'DELETED_ELSEWHERE'); assert.equal(srv.row, null);
  // Entscheidung: Löschung übernehmen
  const acc = d1.engine.acceptDeletion(() => { d1.state = { items: [] }; return { ok: true }; }, 1);
  assert.equal(acc.ok, true); assert.deepEqual(d1.metas.A, { revision: 0, epoch: 1 });
  d1.state.items.push('frisch'); assert.equal((await d1.engine.sync()).ok, true);
  assert.deepEqual(srv.row.data.items, ['frisch']);
  // gescheitertes Zurücksetzen → Metadaten unverändert
  srv.deleteAll(); const d2 = device(srv, ['x']); d2.metas.A = { revision: 5, epoch: 1 };
  assert.equal(d2.engine.acceptDeletion(() => ({ ok: false }), 2).ok, false); assert.deepEqual(d2.metas.A, { revision: 5, epoch: 1 });
});

test('P02-S04 bewusster Neuanfang mit lokalem Stand (keepLocalAsNew)', async () => {
  const srv = fakeServer(); const d = device(srv, ['a']); await d.engine.sync(); srv.deleteAll();
  assert.equal((await d.engine.sync()).code, 'DELETED_ELSEWHERE');
  assert.equal((await d.engine.keepLocalAsNew(1)).ok, true);
  assert.deepEqual(srv.row, { data: { items: ['a'] }, revision: 1, epoch: 1 });
});

test('P02-S05 Kontowechsel während der Anfrage: Ergebnis verworfen, neues Konto unberührt', async () => {
  const srv = fakeServer(); srv.row = { data: { items: ['fremd-A'] }, revision: 3, epoch: 0 };
  const d = device(srv, ['b-lokal'], 'A');
  srv.delay = async (n) => { if (n === 'sync_get') d.account = 'B'; };
  const r = await d.engine.sync();
  assert.equal(r.code, 'CONTEXT_CHANGED'); assert.equal(d.adopted, 0); assert.deepEqual(d.state.items, ['b-lokal']);
  assert.equal(d.metas.B, undefined); assert.equal(d.metas.A, undefined);
  // Wechsel während sync_put: Meta des neuen Kontos bleibt unberührt
  const srv2 = fakeServer(); const e = device(srv2, ['x'], 'A'); e.metas.A = { revision: 0, epoch: 0 };
  srv2.delay = async (n) => { if (n === 'sync_put') e.account = 'B'; };
  assert.equal((await e.engine.sync()).code, 'CONTEXT_CHANGED'); assert.equal(e.metas.B, undefined);
});

test('P02-S06 Serienbetrieb: parallele Aufrufe → ein Lauf + ein Folgelauf; Änderung während Anfrage wird nachgeschoben', async () => {
  const srv = fakeServer(); const d = device(srv, ['a']); await d.engine.sync();
  srv.calls.length = 0;
  let first = true;
  srv.delay = async (n) => { if (n === 'sync_put' && first) { first = false; d.state = { items: ['a', 'spät'] }; } };
  d.state = { items: ['a', 'b'] };
  const [r1, r2, r3] = await Promise.all([d.engine.sync(), d.engine.sync(), d.engine.sync()]);
  assert.equal(r1, r2); assert.equal(r2, r3); assert.equal(r1.ok, true);
  assert.deepEqual(srv.row.data.items, ['a', 'spät']);
  assert.ok(srv.calls.filter((c) => c.name === 'sync_put').length <= 3);
});

test('P02-S07 Fehlerfälle: zu groß, Server weg, endlose Konflikte begrenzt', async () => {
  const srv = fakeServer(); const d = device(srv, ['x'.repeat(3000)]);
  assert.equal((await d.engine.sync()).code, 'DATA_TOO_LARGE');
  srv.fail = true; assert.equal((await device(srv, ['a']).engine.sync()).code, 'RPC_ERROR');
  const s2 = fakeServer(); const d2 = device(s2, ['a']); await d2.engine.sync();
  s2.delay = async (n) => { if (n === 'sync_put') s2.row = { ...s2.row, revision: s2.row.revision + 1 }; };
  assert.equal((await d2.engine.sync()).code, 'CONFLICT_RETRY_EXHAUSTED');
  const off = createSyncEngine({ rpc: s2.rpc, getState: () => ({}), merge: (a) => a, adopt() {}, context: () => 1, isCurrent: () => true, loadMeta: () => null, saveMeta() {}, online: () => false });
  assert.equal((await off.sync()).code, 'OFFLINE');
});
