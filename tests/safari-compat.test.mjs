// AZM N2 (R-03) – Safari/iOS-Rückfälle ohne Verhaltensänderung, plus statischer Scan des Kernstarts.
// WebKit ist hier nicht installiert: geprüft wird, dass die Rückfallpfade (API fehlt) dasselbe Ergebnis liefern.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import { scanAll } from '../scripts/safari-compat-scan.mjs';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const S = await import('../js/store.js');
const H = await import('../js/health-consistency.js');
const TE = await import('../js/training-engine/index.js');

/** API vorübergehend entfernen. @param {object} obj @param {string} key @param {() => any} fn */
async function without(obj, key, fn) {
  const own = Object.getOwnPropertyDescriptor(obj, key);
  Object.defineProperty(obj, key, { value: undefined, configurable: true, writable: true });
  try { return await fn(); } finally { if (own) Object.defineProperty(obj, key, own); else delete obj[key]; }
}

const rec = (o = {}) => ({ id: 'a1', dayId: null, dayName: 'Aufzeichnung', start: 1, entries: [], supps: {}, mode: 'neutral', ...o });
const base = (active) => ({ version: 1, setupDone: true, profile: { name: '' }, exercises: { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 } },
  days: [], sessions: [], active, bodyweight: [], measures: [], supps: [], suppLog: {}, settings: {} });

test('N2-SAF-01 normalizeActiveSession ohne structuredClone (Safari < 15.4) = gleiches Ergebnis wie mit', async () => {
  const mk = () => rec({ entries: [{ id: 'e', exId: 'bp', targets: [], sets: [{ w: 1, r: 1, done: false }, null, { w: 2, r: 2, done: false }] }] });
  S.useAccount(null); S.replaceState(base(mk())); S.normalizeActiveSession(S.state);
  const withApi = JSON.parse(JSON.stringify(S.state.active));
  S.replaceState(base(mk()));
  await without(globalThis, 'structuredClone', () => { assert.equal(typeof globalThis.structuredClone, 'undefined'); S.normalizeActiveSession(S.state); });
  assert.deepEqual(JSON.parse(JSON.stringify(S.state.active)), withApi);
});

test('N2-SAF-02 Altersgruppe ohne Object.hasOwn (Safari < 15.4) unverändert erkannt', async () => {
  const src = { training: { ageGroup: '18' }, nutrition: { age: 70 } }; // Widerspruch 18–29 vs. 70
  const a = H.checkHealthConsistency(src, 0);
  assert.equal(a.items.age, 'contradiction', 'Fall muss die Altersgruppe wirklich nutzen');
  const b = await without(Object, 'hasOwn', () => H.checkHealthConsistency(src, 0));
  assert.deepEqual(b, a);
  const proto = await without(Object, 'hasOwn', () => H.checkHealthConsistency({ training: { ageGroup: 'toString' }, nutrition: { age: 30 } }, 0));
  assert.deepEqual(proto, H.checkHealthConsistency({ training: { ageGroup: 'toString' }, nutrition: { age: 30 } }, 0), 'Prototyp-Schlüssel kein Treffer');
});

test('N2-SAF-03 KI-Anfrageschlüssel ohne crypto.randomUUID: gültige, eindeutige UUID v4', async () => {
  const keys = [];
  const quota = { reserve: async (k) => { keys.push(k); return { ok: false }; }, commit: async () => ({ ok: true }), release: async () => ({ ok: true }) };
  const transport = TE.createSimulatedTransport([]);
  const gate = async () => ({ enabled: true, accountId: 'acc-1', safetyRevision: 's-1', planVersion: 'plan-1', safetyBlocked: false });
  await without(globalThis.crypto, 'randomUUID', async () => {
    const ad = TE.createAiAdapter({ transport, quota, readGate: gate });
    for (let i = 0; i < 3; i++) await ad.run('exercise_selection', { candidateSpace: { ok: true, byPattern: {} } }, { accountId: 'acc-1', safetyRevision: 's-1', planVersion: 'plan-1' }).catch(() => {});
  });
  assert.ok(keys.length >= 1, 'Reservierung aufgerufen');
  for (const k of keys) assert.match(k, /^ai-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
  assert.equal(new Set(keys.map((k) => k.slice(0, 39))).size, keys.length);
});

test('N2-SAF-04 Kernstart (statisch ab index.html) ohne Syntax, die ältere Safari-Versionen beim Laden abbricht', () => {
  const rows = scanAll();
  const fatal = rows.filter((r) => r.load === 'Kernstart' && ['regex-lookbehind', 'regex-flag-v', 'class-static-block', 'top-level-await'].includes(r.feature));
  assert.deepEqual(fatal.map((r) => `${r.file}:${r.line} ${r.feature}`), []);
  const hasOwn = rows.filter((r) => r.feature === 'Object.hasOwn' && r.load === 'Kernstart');
  assert.deepEqual(hasOwn.map((r) => `${r.file}:${r.line}`), []);
});
