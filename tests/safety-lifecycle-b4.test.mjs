// P0.1b.4 – gezielte Korrekturen B13–B17. Synthetische Daten, keine realen Gesundheitsdaten, keine echten KI-Aufrufe,
// kein Netz, keine Supabase. Abdeckung im Namen: {APP} App-Module in Node (DOM-Attrappe), {ADAPTER} Client-/Server-
// Adapter bzw. Anzeige, {API} echte Edge Function mit Attrappen. Oberflächenabläufe: tests/ui/app-b4.ui.mjs (Chromium).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import { call, reset, anthropic, supa } from './setup/edge.mjs';
import * as A from '../js/core/server-adapter.js';
import * as CA from '../js/core/client-adapter.js';
import * as D from '../js/core/safety-display.js';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const S = await import('../js/store.js');
const SG = await import('../js/safety-gate.js');

const pn = (nr, text, cov) => `[P01B4-${String(nr).padStart(2, '0')}] ${text} {${cov}}`;
const counters = () => ({ ai: anthropic.calls.length, quotaReads: supa.usageReads, quotaWrites: supa.upserts.filter((u) => u.table === 'ai_usage').length });
const ZERO = { ai: 0, quotaReads: 0, quotaWrites: 0 };

// ---------- synthetische Checks ----------
const chk = (o = {}) => ({ schemaVersion: 3, checkId: 'fx-check', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', ...o });
const EM = (o = {}) => chk({ checkId: 'fx-emergency', emergencySigns: 'yes', ...o });
const UR = (o = {}) => chk({ checkId: 'fx-urgent', urgentSigns: 'yes', ...o });
const ST = (o = {}) => chk({ checkId: 'fx-stop', newPainOrAcuteIllness: 'yes', ...o });
const NEG = (o = {}) => chk({ checkId: 'fx-negative', capturedAt: '2999-01-01T00:00:00Z', ...o });

const EXS = { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, cx: { id: 'cx', name: 'Crosstrainer', type: 'cardio' } };
const clean = (over = {}) => ({ version: 1, setupDone: true, profile: { name: '' }, exercises: structuredClone(EXS), days: [], sessions: [], active: null,
  bodyweight: [], measures: [], supps: [], suppLog: {}, settings: {}, ...over });
const rec = (o = {}) => ({ id: 'a1', dayId: null, dayName: 'Aufzeichnung', start: 1, entries: [], supps: {}, mode: 'neutral', ...o });
const notice = () => { const n = SG.currentNotice(S.state); return n ? n.kind : null; };
const codes = () => CA.retainedWarningCodes(S.state.safetyWarnings);
const sortCodes = (c) => [...c].sort();
function fresh(over = {}) {
  S.useAccount(null);
  S.replaceState(clean(over));
  for (const k of ['safetyCheck', 'safetyWarnings', 'quarantinedSessions']) if (!(k in over)) delete S.state[k];
}
const mk = (i, c, src = 'global') => ({ kind: 'local_unverified_warning', authoritative: false, medicalClearance: false, source: src, checkId: `p${i}`, capturedAt: null, reasonCodes: [c], retainedAt: null });
const boom = () => new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); },
  getOwnPropertyDescriptor() { throw new Error('boom'); }, getPrototypeOf() { throw new Error('boom'); } });
/** Array, dessen erster Eintrag beim Lesen wirft; der zweite ist lesbar. */
const throwingArray = (good) => { const a = [0, good]; Object.defineProperty(a, 0, { get() { throw new Error('boom'); } }); return a; };

beforeEach(() => { reset(); fresh(); });

// =================================================================================================================
// B13 Warnungen bei Zustandsübernahme
// =================================================================================================================
test(pn(1, 'B13: Ungespeicherter Notfall nur in active.safetyCheck bleibt nach adopt (Cloud-Übernahme) erhalten', 'APP'), () => {
  S.state.active = rec({ safetyCheck: EM() });
  S.adopt(clean());
  assert.equal(notice(), 'EMERGENCY_NOW'); assert.deepEqual(codes(), ['EMERGENCY_REPORTED']);
  assert.equal(S.state.safetyWarnings[0].source, 'active'); assert.equal(S.state.safetyWarnings[0].authoritative, false);
});

test(pn(2, 'B13: Ungespeicherter Notfall nur in state.safetyCheck bleibt nach replaceState (Backup-Import) erhalten', 'APP'), () => {
  S.state.safetyCheck = EM();
  S.replaceState(clean());
  assert.equal(notice(), 'EMERGENCY_NOW'); assert.deepEqual(codes(), ['EMERGENCY_REPORTED']);
});

test(pn(3, 'B13: Alter Notfall + neuer negativer Check → Notfall bleibt (kein Herabstufen durch ein späteres „nein“)', 'APP'), () => {
  S.state.safetyCheck = EM();
  S.adopt(clean({ safetyCheck: NEG() }));
  assert.equal(notice(), 'EMERGENCY_NOW');
  S.state.safetyCheck = EM(); S.replaceState(clean({ safetyCheck: NEG(), active: rec({ safetyCheck: NEG() }) }));
  assert.equal(notice(), 'EMERGENCY_NOW');
});

test(pn(4, 'B13: Alter Stop + neue Dringend-Warnung → beide Codes bleiben, Anzeige Dringend', 'APP'), () => {
  S.state.safetyCheck = ST();
  S.adopt(clean({ safetyCheck: UR() }));
  assert.deepEqual(sortCodes(codes()), ['ACUTE_STOP', 'URGENT_REPORTED']); assert.equal(notice(), 'URGENT_MEDICAL');
});

test(pn(5, 'B13: Widersprüchliche Quellen (aktiv Notfall, global negativ) und bereits Aufbewahrtes werden vereinigt', 'APP'), () => {
  S.state.safetyCheck = NEG(); S.state.active = rec({ safetyCheck: EM() }); S.state.safetyWarnings = [mk(1, 'ACUTE_STOP')];
  S.adopt(clean({ safetyWarnings: [mk(2, 'URGENT_REPORTED')] }));
  assert.deepEqual(sortCodes(codes()), ['ACUTE_STOP', 'EMERGENCY_REPORTED', 'URGENT_REPORTED']); assert.equal(notice(), 'EMERGENCY_NOW');
});

test(pn(6, 'B13: Mehr als RETAINED_WARNINGS_MAX Einträge nach Übernahme → Obergrenze eingehalten, kein bekannter Code entfernt', 'APP'), () => {
  const max = CA.RETAINED_WARNINGS_MAX;
  // Notfall NUR im ältesten Eintrag des bisherigen Stands, danach viele andere Einträge in beiden Ständen.
  S.state.safetyWarnings = [mk(0, 'EMERGENCY_REPORTED'), ...Array.from({ length: max }, (_, i) => mk(i + 1, 'ACUTE_STOP'))];
  S.state.active = rec({ safetyCheck: UR({ checkId: 'fx-unsaved' }) });
  S.adopt(clean({ safetyWarnings: Array.from({ length: max }, (_, i) => mk(1000 + i, 'URGENT_REPORTED')) }));
  assert.ok(S.state.safetyWarnings.length <= max, String(S.state.safetyWarnings.length));
  assert.deepEqual(sortCodes(codes()), ['ACUTE_STOP', 'EMERGENCY_REPORTED', 'URGENT_REPORTED']); assert.equal(notice(), 'EMERGENCY_NOW');
  assert.ok(S.state.safetyWarnings.some((x) => x.source === 'collapsed' && x.reasonCodes.includes('EMERGENCY_REPORTED')));
  // Direkt: mergeRetainedWarnings hält die Grenze für beliebige Größen ein.
  const m = CA.mergeRetainedWarnings(Array.from({ length: 3 * max }, (_, i) => mk(i, i === 0 ? 'EMERGENCY_REPORTED' : 'ACUTE_STOP')), [mk('x', 'URGENT_REPORTED')], 1);
  assert.ok(m.length <= max); assert.deepEqual(sortCodes(CA.retainedWarningCodes(m)), ['ACUTE_STOP', 'EMERGENCY_REPORTED', 'URGENT_REPORTED']);
});

test(pn(7, 'B13: Wiederholte Übernahme desselben Stands ist idempotent (keine wachsende Liste, nichts verloren)', 'APP'), () => {
  // P0.1b.5 (B23): Die Uhr läuft zwischen den Übernahmen sicher weiter (je +61 s). Ohne das hing das Ergebnis davon ab,
  // ob zwei Übernahmen in dieselbe Millisekunde fielen – ein Aufbewahrungszeitpunkt in der Gleichheitsprüfung wäre dann
  // nur zufällig aufgefallen.
  const realNow = Date.now; let clock = realNow.call(Date);
  Date.now = () => (clock += 61000);
  try {
    S.state.safetyCheck = EM();
    const next = clean({ safetyCheck: UR() });
    S.adopt(structuredClone(next)); const once = JSON.stringify(S.state.safetyWarnings);
    for (let i = 0; i < 4; i++) S.adopt(structuredClone(next));
    assert.equal(JSON.stringify(S.state.safetyWarnings), once);
    for (let i = 0; i < 3; i++) S.replaceState(structuredClone(next));
    assert.equal(JSON.stringify(S.state.safetyWarnings), once);
    assert.deepEqual(sortCodes(codes()), ['EMERGENCY_REPORTED', 'URGENT_REPORTED']);
  } finally { Date.now = realNow; }
});

test(pn(8, 'B13: Kontowechsel zwischen zwei synthetischen Konten – keine Vermischung, ungespeicherte Warnung bleibt beim eigenen Konto', 'APP'), () => {
  // Daten ohne Konto (vor dem Login) würden beim ersten Login übernommen – das ist gewollt und hier nicht Gegenstand.
  S.useAccount(null); S.replaceState(clean()); for (const k of ['safetyCheck', 'safetyWarnings']) delete S.state[k]; localStorage.removeItem('jabbynator.v1');
  S.useAccount('fx-b4-a'); S.replaceState(clean()); S.save({ silent: true });
  S.useAccount('fx-b4-b'); S.replaceState(clean()); S.save({ silent: true });
  S.useAccount('fx-b4-a'); S.state.active = rec({ safetyCheck: EM() }); // NICHT gespeichert
  S.useAccount('fx-b4-b');
  assert.equal(notice(), null, 'Konto B erhält keine Warnung von Konto A'); assert.equal(S.state.safetyWarnings, undefined);
  S.state.safetyCheck = ST(); // Konto B, ungespeichert
  S.useAccount('fx-b4-a');
  assert.equal(notice(), 'EMERGENCY_NOW'); assert.deepEqual(codes(), ['EMERGENCY_REPORTED'], 'kein ACUTE_STOP von Konto B');
  S.useAccount('fx-b4-b');
  assert.deepEqual(codes(), ['ACUTE_STOP']);
  for (const k of ['jabbynator.v1.fx-b4-a', 'jabbynator.v1.fx-b4-b']) localStorage.removeItem(k);
  S.useAccount(null);
});

test(pn(9, 'B13: Kein Herabstufen durch Backup-Import (leere Liste, negative Checks, resolved-/authoritative-Felder)', 'APP'), () => {
  S.state.safetyCheck = EM(); S.save({ silent: true });
  S.replaceState(clean({ safetyCheck: NEG(), safetyWarnings: [] }));
  assert.equal(notice(), 'EMERGENCY_NOW');
  S.replaceState(clean({ safetyWarnings: [{ ...mk(9, 'EMERGENCY_REPORTED'), resolved: true, authoritative: true, medicalClearance: true }] }));
  assert.equal(notice(), 'EMERGENCY_NOW', 'Auflösungsfelder werden ignoriert');
  S.replaceState(clean({ safetyWarnings: 'kaputt' }));
  assert.equal(notice(), 'EMERGENCY_NOW', 'beschädigte Liste entfernt nichts');
});

test(pn(10, 'B13: Speichern und Neuladen nach Übernahme behalten die vereinigte Liste (save → Neuladen)', 'APP'), () => {
  S.useAccount('fx-b4-c'); S.replaceState(clean());
  S.state.active = rec({ safetyCheck: EM() });
  S.adopt(clean({ safetyCheck: ST() }));
  S.save();
  S.useAccount('fx-b4-c');
  assert.deepEqual(sortCodes(codes()), ['ACUTE_STOP', 'EMERGENCY_REPORTED']);
  localStorage.removeItem('jabbynator.v1.fx-b4-c'); S.useAccount(null);
});

// =================================================================================================================
// B14 Herkunft je Feld
// =================================================================================================================
const setSession = (sets, extra = []) => { S.state.active = rec({ entries: [{ id: 'e', exId: 'bp', targets: [], neutral: true, sets }, ...extra] }); };
const set0 = () => S.state.active.entries[0].sets[0];

test(pn(11, 'B14: Altgewicht + manuell geänderte Wdh. → Gewicht gesichert (nicht übernommen), Wdh. bleiben', 'APP'), () => {
  setSession([{ w: 40, r: 12, up: false, done: false, manual: { r: true } }]);
  S.normalizeActiveSession(S.state);
  assert.equal(set0().w, null); assert.equal(set0().r, 12); assert.deepEqual(set0().legacyPrefill, { w: 40, r: null, up: false });
});

test(pn(12, 'B14: Alte Wdh. + manuell geändertes Gewicht → Wdh. gesichert, Gewicht bleibt', 'APP'), () => {
  setSession([{ w: 42.5, r: 10, up: true, done: false, manual: { w: true } }]);
  S.normalizeActiveSession(S.state);
  assert.equal(set0().w, 42.5); assert.equal(set0().r, null); assert.deepEqual(set0().legacyPrefill, { w: null, r: 10, up: true });
});

test(pn(13, 'B14: Pauschales userSet (P0.1b.3) gilt für kein Feld als manuell – uneindeutig, gesichert statt übernommen', 'APP'), () => {
  setSession([{ w: 40, r: 8, done: false, userSet: true }]);
  S.normalizeActiveSession(S.state);
  assert.equal(set0().w, null); assert.equal(set0().r, null); assert.deepEqual(set0().legacyPrefill, { w: 40, r: 8, up: false }); assert.equal(set0().userSet, true);
  const c = { min: 25, device: 'Fahrrad', hr: 130, done: false, userSet: true };
  S.state.active = rec({ entries: [{ id: 'c', exId: 'cx', targets: [], neutral: true, sets: [], cardio: c }] });
  S.normalizeActiveSession(S.state);
  assert.equal(c.min, null); assert.equal(c.hr, null); assert.equal(c.device, 'Fahrrad'); assert.deepEqual(S.state.active.entries[0].legacyCardio, { min: 25, hr: 130 });
});

test(pn(14, 'B14: Cardio – Geräteauswahl bestätigt weder Minuten noch Puls; manuelle Minuten + alter Puls; manueller Puls + alte Minuten', 'APP'), () => {
  const run = (cardio) => { S.state.active = rec({ entries: [{ id: 'c', exId: 'cx', targets: [], neutral: true, sets: [], cardio }] }); S.normalizeActiveSession(S.state); return S.state.active.entries[0]; };
  let e = run({ min: 25, device: 'Fahrrad', hr: 130, done: false });
  assert.deepEqual([e.cardio.min, e.cardio.hr, e.cardio.device], [null, null, 'Fahrrad']); assert.deepEqual(e.legacyCardio, { min: 25, hr: 130 });
  e = run({ min: 30, device: 'Laufband', hr: 130, done: false, manual: { min: true } });
  assert.deepEqual([e.cardio.min, e.cardio.hr], [30, null]); assert.deepEqual(e.legacyCardio, { min: null, hr: 130 });
  e = run({ min: 25, device: 'Laufband', hr: 140, done: false, manual: { hr: true } });
  assert.deepEqual([e.cardio.min, e.cardio.hr], [null, 140]); assert.deepEqual(e.legacyCardio, { min: 25, hr: null });
});

test(pn(15, 'B14: Bestätigte Sätze und bestätigtes Cardio bleiben byte-identisch (auch mit userSet/manual/Altfeldern)', 'APP'), () => {
  const done = [{ w: 60, r: 10, up: true, warm: false, done: true, ts: 5, userSet: true }, { w: 0, r: 12, done: true, ts: 6, manual: { r: true } }, { w: 55, r: 8, done: true, ts: 7, warm: true }];
  const cardio = { min: 25, device: 'Laufband', hr: 130, done: true, userSet: true };
  S.state.active = rec({ entries: [{ id: 'e', exId: 'bp', targets: [], neutral: true, sets: structuredClone(done) }, { id: 'c', exId: 'cx', targets: [], neutral: true, sets: [], cardio: structuredClone(cardio) }] });
  for (let i = 0; i < 3; i++) S.normalizeActiveSession(S.state);
  assert.equal(JSON.stringify(S.state.active.entries[0].sets), JSON.stringify(done));
  assert.equal(JSON.stringify(S.state.active.entries[1].cardio), JSON.stringify(cardio));
});

test(pn(16, 'B14: Wiederholtes Speichern, Laden und Normalisieren – manuelle Werte bleiben dauerhaft, Altwerte kehren nie zurück', 'APP'), () => {
  S.useAccount('fx-b4-d'); S.replaceState(clean());
  setSession([{ w: 40, r: 12, done: false, manual: { r: true } }, { w: 50, r: 6, done: false, manual: { w: true, r: true } }]);
  S.save();
  let first = null;
  for (let i = 0; i < 4; i++) {
    S.useAccount('fx-b4-d'); S.normalizeActiveSession(S.state); S.save({ silent: true });
    const j = JSON.stringify(S.state.active); if (first === null) first = j; else assert.equal(j, first);
  }
  const [a, b] = S.state.active.entries[0].sets;
  assert.deepEqual([a.w, a.r, b.w, b.r], [null, 12, 50, 6]); assert.deepEqual(a.legacyPrefill, { w: 40, r: null, up: false }); assert.equal(a.legacyPrefillMore, undefined);
  localStorage.removeItem('jabbynator.v1.fx-b4-d'); S.useAccount(null);
});

test(pn(17, 'B14: Keine stille Übernahme von Vorgaben – manual mit falschem Typ/Wert zählt nicht; lokale Markierungen sind keine Freigabe', 'APP'), () => {
  setSession([{ w: 40, r: 10, done: false, manual: { w: 'true', r: 1 } }, { w: 40, r: 10, done: false, manual: [true, true] }, { w: 40, r: 10, done: false, manual: true }]);
  S.normalizeActiveSession(S.state);
  for (const x of S.state.active.entries[0].sets) { assert.equal(x.w, null); assert.equal(x.r, null); }
  // Auch vollständig „manuell“ markierte Daten geben keine automatische Funktion frei (keine Serverautorität).
  setSession([{ w: 40, r: 10, done: false, manual: { w: true, r: true } }]);
  S.normalizeActiveSession(S.state);
  for (const ep of ['store.prefill', 'store.startSession', 'app.progressionBadge', 'coach.afterStart.readiness']) assert.equal(SG.released(SG.gate(S.state, ep)), false, ep);
  assert.equal(S.prefill('bp', 0, [10]).w, null);
});

// =================================================================================================================
// B15 Beschädigte aktive Sessions
// =================================================================================================================
test(pn(18, 'B15: entries kein Array (String, Zahl, Objekt) → gesichert, leere Liste, Beenden wirft nicht', 'APP'), () => {
  for (const bad of ['kaputt', 7, { a: 1 }]) {
    fresh(); S.state.active = rec({ entries: bad });
    assert.doesNotThrow(() => S.normalizeActiveSession(S.state));
    assert.deepEqual(S.state.active.entries, []); assert.deepEqual(S.state.active.legacyEntries, bad);
    let done; assert.doesNotThrow(() => { done = S.finishSession(); });
    assert.equal(S.state.sessions.length, 0, 'nichts als Training gezählt'); assert.equal(S.state.quarantinedSessions.length, 1); assert.deepEqual(done.legacyEntries, bad);
  }
});

test(pn(19, 'B15: null-, Zahl- und String-Einträge sowie unbekannte Übungen werden verlustfrei abgesondert und nie als Training gezählt', 'APP'), () => {
  const unknown = { id: 'u', exId: 'zz', sets: [{ w: 99, r: 9, done: true, ts: 1 }] };
  S.state.active = rec({ entries: [null, 3, 'x', unknown, { id: 'ok', exId: 'bp', sets: [{ w: 50, r: 5, done: true, ts: 2 }] }] });
  S.normalizeActiveSession(S.state);
  const q = S.state.active.quarantinedEntries;
  assert.deepEqual(q.map((x) => [x.index, x.reason]), [[3, 'EXERCISE_UNKNOWN'], [2, 'ENTRY_INVALID'], [1, 'ENTRY_INVALID'], [0, 'ENTRY_INVALID']]);
  assert.deepEqual(q.map((x) => x.value), [unknown, 'x', 3, null]);
  assert.deepEqual(S.state.active.entries.map((e) => e.id), ['ok']);
  const done = S.finishSession();
  assert.deepEqual(S.state.sessions.at(-1).entries.map((e) => e.exId), ['bp']);
  assert.ok(JSON.stringify(done.quarantinedEntries).includes('"zz"'), 'unbekannte Übung bleibt gesichert');
  assert.equal(S.history('zz').length, 0, 'unbekannte Daten nie als absolviertes Training');
});

test(pn(20, 'B15: sets kein Array, null-/beschädigte Sätze, beschädigte Ziele → gesichert; gültige bestätigte Werte bleiben anzeig-, korrigier- und speicherbar', 'APP'), () => {
  const good = { w: 50, r: 5, up: false, warm: false, done: true, ts: 3 };
  S.state.active = rec({ entries: [
    { id: 'a', exId: 'bp', targets: 'kaputt', sets: 'kaputt' },
    { id: 'b', exId: 'bp', targets: [10, 'x'], sets: [null, { w: 'a', r: 1 }, { w: -1, r: 2 }, { w: 1, r: Infinity }, { w: 1, r: 1, done: 'ja' }, 7, structuredClone(good)] }] });
  S.normalizeActiveSession(S.state);
  const [a, b] = S.state.active.entries;
  assert.equal(a.legacySets, 'kaputt'); assert.deepEqual(a.sets, []); assert.equal(a.legacyTargets, 'kaputt'); assert.deepEqual(a.targets, []);
  assert.deepEqual(b.legacyTargets, [10, 'x']); assert.equal(b.quarantinedSets.length, 6); assert.ok(b.quarantinedSets.every((x) => x.reason === 'SET_INVALID'));
  assert.equal(JSON.stringify(b.sets), JSON.stringify([good]), 'bestätigter Satz byte-identisch');
  // korrigierbar und speicherbar
  b.sets[0].r = 6; b.sets[0].manual = { r: true };
  S.normalizeActiveSession(S.state);
  const done = S.finishSession();
  assert.equal(S.state.sessions.at(-1).entries[0].sets[0].r, 6); assert.equal(done.entries.length, 1);
  assert.equal(done.parkedEntries.length, 1, 'leerer Eintrag mit Sicherungen geht nicht verloren');
});

test(pn(21, 'B15: Ungültiges Cardio → abgesondert; Cardio-Übung erhält neutrales Cardio, andere Übungen keines', 'APP'), () => {
  S.state.active = rec({ entries: [{ id: 'c', exId: 'cx', sets: [], cardio: 'kaputt' }, { id: 'c2', exId: 'cx', sets: [], cardio: { min: -5, hr: 'x', done: false } }, { id: 'w', exId: 'bp', sets: [], cardio: { min: 1 } }] });
  S.normalizeActiveSession(S.state);
  const [c, c2, w] = S.state.active.entries;
  assert.deepEqual(c.quarantinedCardio, ['kaputt']); assert.deepEqual(c.cardio, { min: null, device: 'Laufband', hr: null, done: false });
  assert.deepEqual(c2.quarantinedCardio, [{ min: -5, hr: 'x', done: false }]);
  // P0.1b.5 (B19, geänderte Erwartung): Cardio-Daten an einer Nicht-Cardio-Übung werden vollständig abgesondert (zählen
  // nie als Training); vorher blieben sie mit gesicherten Minuten am Eintrag.
  assert.equal(w.cardio, undefined); assert.deepEqual(w.quarantinedCardio, [{ min: 1 }]); assert.equal(w.legacyCardio, undefined);
});

test(pn(22, 'B15: Wiederholte Normalisierung verliert nichts (zweiter Lauf ändert nichts, alle Teile erhalten)', 'APP'), () => {
  S.state.active = rec({ entries: [null, { id: 'b', exId: 'bp', targets: [1], sets: [null, { w: 40, r: 10, done: false }, { w: 50, r: 5, done: true, ts: 1 }] }, { id: 'c', exId: 'cx', sets: [], cardio: 'x' }], light: 'deload', mode: 'auto' });
  S.normalizeActiveSession(S.state);
  const once = JSON.stringify(S.state.active);
  assert.equal(S.normalizeActiveSession(S.state), false); assert.equal(S.normalizeActiveSession(S.state), false);
  assert.equal(JSON.stringify(S.state.active), once);
  for (const marker of ['"deload"', '"auto"', '"x"', '"legacyPrefill":{"w":40,"r":10,"up":false}', '"ts":1']) assert.ok(once.includes(marker), marker);
});

test(pn(23, 'B15: Vorhandene Sicherung wird nie überschrieben – auch nicht bei später neu auftauchenden uneindeutigen Werten', 'APP'), () => {
  S.state.active = rec({ light: 'form', mode: 'auto', entries: [{ id: 'b', exId: 'bp', targets: [10], sets: [{ w: 37.5, r: 10, up: true, done: false }] }, { id: 'c', exId: 'cx', sets: [], cardio: { min: 25, hr: 130, device: 'Laufband', done: false } }] });
  S.normalizeActiveSession(S.state);
  const a = S.state.active; const [b, c] = a.entries;
  b.sets[0].w = 99; b.targets = [8]; c.cardio.min = 33; a.light = 'deload'; a.mode = 'plan';
  S.normalizeActiveSession(S.state);
  assert.deepEqual(b.sets[0].legacyPrefill, { w: 37.5, r: 10, up: true }); assert.deepEqual(b.sets[0].legacyPrefillMore, [{ w: 99, r: null, up: false }]);
  assert.deepEqual(b.legacyTargets, [10]); assert.deepEqual(b.legacyTargetsMore, [[8]]);
  assert.deepEqual(c.legacyCardio, { min: 25, hr: 130 }); assert.deepEqual(c.legacyCardioMore, [{ min: 33, hr: null }]);
  assert.equal(a.legacyLight, 'form'); assert.deepEqual(a.legacyLightMore, ['deload']); assert.equal(a.legacyMode, 'auto'); assert.deepEqual(a.legacyModeMore, ['plan']);
  // derselbe Wert ein drittes Mal → keine Dopplung
  b.sets[0].w = 99; S.normalizeActiveSession(S.state); assert.equal(b.sets[0].legacyPrefillMore.length, 1);
});

test(pn(24, 'B15: Beenden ohne gültige Einträge parkt Sicherungen getrennt; Verwerfen behält nur Sicherungen, nicht die verworfenen Einträge', 'APP'), () => {
  S.state.active = rec({ entries: [{ id: 'b', exId: 'bp', targets: [], sets: [{ w: 40, r: 10, done: false }] }] });
  S.normalizeActiveSession(S.state);
  S.finishSession();
  assert.equal(S.state.sessions.length, 0); assert.equal(S.state.quarantinedSessions[0].reason, 'FINISHED_WITHOUT_ENTRIES');
  assert.ok(JSON.stringify(S.state.quarantinedSessions).includes('"legacyPrefill":{"w":40,"r":10,"up":false}'));
  S.state.active = rec({ id: 'a2', entries: [{ id: 'k', exId: 'bp', targets: [], sets: [{ w: 70, r: 3, done: true, ts: 1, manual: { w: true, r: true } }, { w: 41, r: 9, done: false }] }] });
  S.normalizeActiveSession(S.state);
  assert.equal(S.discardSession(), true);
  const parked = S.state.quarantinedSessions[1];
  assert.equal(parked.reason, 'DISCARDED'); assert.equal(JSON.stringify(parked).includes('"w":70'), false, 'verworfene Ist-Werte nicht aufbewahrt');
  // P0.1b.5 (B18, geänderte Erwartung): Satzsicherungen mit ursprünglichem Satzindex statt flacher Liste.
  // GEÄNDERT in P0.2 (P2-05): Absonderungen/Sicherungen nennen zusätzlich die ursprüngliche Position (origIndex) und Eintrags-ID.
  assert.deepEqual(parked.session.entries[0].sets, [{ index: 1, origIndex: 1, warm: false, legacyPrefill: { w: 41, r: 9, up: false } }]);
  assert.equal(parked.session.entries[0].index, 0);
});

// =================================================================================================================
// B16 Veraltete Aktionen (Store-Ebene; App-Ebene in tests/ui/app-b4.ui.mjs)
// =================================================================================================================
test(pn(25, 'B16: Alter Fortsetzen-/Pausieren-Callback nach Sessionwechsel ändert nichts (togglePause)', 'APP'), () => {
  const s1 = S.startRecording(); S.togglePause(s1); S.discardSession();
  const s2 = S.startRecording();
  assert.equal(S.togglePause(s1), false); assert.equal(s2.pausedAt, undefined, 'neue Session nicht pausiert'); assert.ok(s1.pausedAt, 'alte Session unverändert');
  S.togglePause(s2); const at = s2.pausedAt;
  assert.equal(S.togglePause(s1), false); assert.equal(s2.pausedAt, at);
  assert.equal(S.togglePause({ ...s2 }), false, 'Kopie ist nicht die aktive Session');
});

test(pn(26, 'B16: Veralteter Beenden-/Verwerfen-Dialog beendet nie eine neue Session', 'APP'), () => {
  const s1 = S.startRecording(); S.discardSession(s1);
  const s2 = S.startRecording(); s2.entries.push({ id: 'n', exId: 'bp', targets: [], neutral: true, sets: [{ w: 70, r: 3, done: true, ts: 1, manual: { w: true, r: true } }] });
  assert.equal(S.finishSession(s1), null); assert.equal(S.state.active, s2);
  assert.equal(S.discardSession(s1), false); assert.equal(S.state.active, s2);
  assert.equal(S.finishSession(s2), s2); assert.equal(S.state.sessions.at(-1), s2);
});

test(pn(27, 'B16: Neutrale Erfassung bleibt erlaubt (positive Kontrolle): Aufzeichnung, Pausieren, Beenden auch bei Notfall', 'APP'), () => {
  S.state.safetyCheck = EM();
  const s = S.startRecording(); assert.ok(s); s.entries.push(S.neutralEntry('bp'));
  assert.equal(S.togglePause(s), true, 'Pausieren immer möglich'); assert.equal(S.togglePause(s), false, 'Fortsetzen ab S3 gesperrt');
  Object.assign(s.entries[0].sets[0], { w: 30, r: 8, done: true, ts: 1, manual: { w: true, r: true } });
  assert.equal(S.finishSession(s), s); assert.equal(S.state.sessions.at(-1).entries[0].sets[0].w, 30);
  assert.equal(S.startSession('d1'), null, 'automatischer Start bleibt gesperrt');
});

// =================================================================================================================
// B17 Warnanzeige und Fehlerbehandlung
// =================================================================================================================
test(pn(28, 'B17: Notfall in s.code + technischer Code in opts.code und umgekehrt → immer Notfallanzeige', 'ADAPTER'), () => {
  assert.equal(D.safetyDisplay({ code: 'EMERGENCY_REPORTED' }, { code: 'CORE_INTERNAL_ERROR' }).kind, 'EMERGENCY_NOW');
  assert.equal(D.safetyDisplay({ code: 'CORE_INTERNAL_ERROR' }, { code: 'EMERGENCY_REPORTED' }).kind, 'EMERGENCY_NOW');
  assert.equal(SG.display({ code: 'EMERGENCY_REPORTED' }, 'CLIENT_OUTDATED').kind, 'EMERGENCY_NOW');
  assert.equal(D.safetyDisplay({ code: 'CORE_INTERNAL_ERROR' }, { code: 'FEATURE_NOT_RELEASED' }).kind, 'TECHNICAL');
});

test(pn(29, 'B17: Stop in einer Quelle, Dringend in einer anderen → Dringend, unabhängig von Quelle und Reihenfolge; Schwächeres verdrängt nie', 'ADAPTER'), () => {
  const places = [(c) => [{ code: c }, {}], (c) => [{}, { code: c }], (c) => [{ reasonCodes: [c] }, {}],
    (c) => [{ route: { ACUTE_STOP: 'STOP_AND_REVIEW', URGENT_REPORTED: 'URGENT_MEDICAL', EMERGENCY_REPORTED: 'EMERGENCY_NOW' }[c] }, {}],
    (c) => [{ emergency: { route: { ACUTE_STOP: 'STOP_AND_REVIEW', URGENT_REPORTED: 'URGENT_MEDICAL', EMERGENCY_REPORTED: 'EMERGENCY_NOW' }[c] } }, {}]];
  const merge = ([s1, o1], [s2, o2]) => [{ ...s1, ...s2, ...(s1.reasonCodes || s2.reasonCodes ? { reasonCodes: [...(s1.reasonCodes || []), ...(s2.reasonCodes || [])] } : {}) }, { ...o1, ...o2 }];
  const want = { 'ACUTE_STOP|URGENT_REPORTED': 'URGENT_MEDICAL', 'ACUTE_STOP|EMERGENCY_REPORTED': 'EMERGENCY_NOW', 'EMERGENCY_REPORTED|URGENT_REPORTED': 'EMERGENCY_NOW' };
  for (const [pair, kind] of Object.entries(want)) {
    const [a, b] = pair.split('|');
    for (let i = 0; i < places.length; i++) for (let j = 0; j < places.length; j++) {
      if (i === j && i !== 2) continue; // gleiches Einzelfeld kann nur einen Wert tragen
      for (const [x, y] of [[a, b], [b, a]]) {
        const [s, o] = merge(places[i](x), places[j](y));
        assert.equal(D.safetyDisplay(s, o).kind, kind, `${x}@${i} + ${y}@${j}`);
      }
    }
  }
  assert.equal(D.safetyDisplay({ route: 'STANDARD_SCOPE', reasonCodes: ['FEATURE_NOT_RELEASED'] }, { code: 'ACUTE_STOP' }).kind, 'STOP_AND_REVIEW');
});

test(pn(30, 'B17: Beschädigte Quelle + lesbare Notfallquelle → Notfall bleibt (Anzeige, Quellen, Aufbewahrung, Client-Gate)', 'ADAPTER'), () => {
  const s = { emergency: { route: 'EMERGENCY_NOW' } }; Object.defineProperty(s, 'reasonCodes', { get() { throw new Error('boom'); }, enumerable: true });
  assert.equal(D.safetyDisplay(s).kind, 'EMERGENCY_NOW');
  const s2 = { reasonCodes: ['EMERGENCY_REPORTED'] }; Object.defineProperty(s2, 'route', { get() { throw new Error('boom'); } });
  assert.equal(D.safetyDisplay(s2).kind, 'EMERGENCY_NOW');
  assert.equal(D.safetyDisplay({ reasonCodes: throwingArray('EMERGENCY_REPORTED') }).kind, 'EMERGENCY_NOW');
  assert.equal(CA.localWarningState(throwingArray(EM()), []).route, 'EMERGENCY_NOW');
  assert.equal(CA.localWarningState([boom(), EM()], [boom()]).route, 'EMERGENCY_NOW');
  assert.deepEqual(CA.combinedWarningCodes([boom(), null, 'x', EM()]), ['EMERGENCY_REPORTED']);
  const g = CA.evaluateClientAction({ entryPoint: 'store.prefill', nowMs: 1, check: boom(), warningSources: throwingArray(EM()), retainedWarnings: throwingArray(mk(1, 'URGENT_REPORTED')) });
  assert.equal(g.allowed, false); assert.equal(g.route, 'EMERGENCY_NOW'); assert.ok(g.reasonCodes.includes('URGENT_REPORTED'));
});

test(pn(31, 'B17: Fehlerhafte Aufbewahrungseinträge entfernen nie lesbare Codes; retainWarnings/merge behalten übrige Einträge', 'ADAPTER'), () => {
  const bad = [null, 7, 'x', [], { reasonCodes: 'EMERGENCY_REPORTED' }, { reasonCodes: [null, 'UNBEKANNT', 5] }, boom()];
  assert.deepEqual(CA.retainedWarningCodes([...bad, mk(1, 'ACUTE_STOP')]), ['ACUTE_STOP']);
  assert.deepEqual(CA.retainedWarningCodes(throwingArray(mk(1, 'EMERGENCY_REPORTED'))), ['EMERGENCY_REPORTED']);
  const rcThrow = { reasonCodes: throwingArray('URGENT_REPORTED') };
  assert.deepEqual(CA.retainedWarningCodes([rcThrow]), ['URGENT_REPORTED']);
  const r = CA.retainWarnings(throwingArray(mk(2, 'EMERGENCY_REPORTED')), throwingArray({ source: 'global', check: ST() }), 1);
  assert.deepEqual(sortCodes(CA.retainedWarningCodes(r.list)), ['ACUTE_STOP', 'EMERGENCY_REPORTED']);
  assert.deepEqual(sortCodes(CA.retainedWarningCodes(CA.mergeRetainedWarnings(throwingArray(mk(3, 'URGENT_REPORTED')), [mk(4, 'ACUTE_STOP')], 1))), ['ACUTE_STOP', 'URGENT_REPORTED']);
  // App: beschädigte Aufbewahrung im Zustand → Anzeige bleibt
  S.state.safetyWarnings = [...bad.slice(0, 6), mk(5, 'EMERGENCY_REPORTED')];
  assert.equal(notice(), 'EMERGENCY_NOW');
});

test(pn(32, 'B17: Technische Ausnahme OHNE Warnung → technische Anzeige, kein erfundener Notfall, keine Freigabe', 'ADAPTER'), () => {
  const d = D.safetyDisplay(boom(), boom());
  assert.equal(d.kind, 'TECHNICAL'); assert.equal(d.priority, false); assert.equal(d.medicalAssessment, false);
  const g = CA.evaluateClientAction(boom());
  assert.equal(g.allowed, false); assert.equal(g.display.kind, 'TECHNICAL'); assert.ok(g.reasonCodes.includes('CORE_INTERNAL_ERROR')); assert.equal(g.emergency, null);
  const sg = SG.gate(boom(), 'store.prefill');
  assert.equal(SG.released(sg), false); assert.notEqual(sg.route, 'EMERGENCY_NOW');
  const r = A.nutritionWarningBlock(boom(), 'meal');
  assert.ok(r, 'Ausnahme ist keine „fehlende Warnung“'); assert.equal(r.allowed, false); assert.equal(r.status, 503); assert.equal(r.response.code, 'CORE_INTERNAL_ERROR');
  assert.equal(r.response.safety.displayKind, 'TECHNICAL'); assert.equal(r.response.safety.emergency, null);
  // Abgrenzung: lesbare Anfrage ohne Warnung → null (keine neue Ernährungssperre)
  assert.equal(A.nutritionWarningBlock({ kind: 'meal', check: chk() }, 'meal'), null);
});

test(pn(33, 'B17: Technische Ausnahme MIT lesbarer Warnung → Warnung hat Vorrang (Anzeige und Server)', 'ADAPTER'), () => {
  const b = { kind: 'meal', check: { schemaVersion: 3, emergencySigns: 'yes' } };
  Object.defineProperty(b, 'urgentSigns', { get() { throw new Error('boom'); }, enumerable: true });
  const r = A.nutritionWarningBlock(b, 'meal');
  assert.ok(r); assert.equal(r.allowed, false); assert.equal(r.response.safety.route, 'EMERGENCY_NOW'); assert.equal(r.response.safety.displayKind, 'EMERGENCY_NOW');
  const s = { code: 'EMERGENCY_REPORTED' }; Object.defineProperty(s, 'reasonCodes', { get() { throw new Error('boom'); } });
  assert.equal(D.safetyDisplay(s, { code: 'CORE_INTERNAL_ERROR' }).kind, 'EMERGENCY_NOW');
  S.state.safetyCheck = EM(); S.state.safetyWarnings = throwingArray(mk(1, 'ACUTE_STOP'));
  assert.equal(notice(), 'EMERGENCY_NOW');
});

test(pn(34, 'B17: „Wirft nie“-Verträge mit beliebigen Eingaben; jedes Ergebnis ohne Freigabe', 'ADAPTER'), () => {
  const inputs = [undefined, null, 0, NaN, '', 'x', [], [null], {}, boom(), throwingArray(EM()), { reasonCodes: boom() }, { route: boom(), emergency: boom() }, Object.create(null), new Date(0), () => 1];
  for (const x of inputs) for (const y of inputs) {
    assert.doesNotThrow(() => D.safetyDisplay(x, /** @type {any} */ (y)));
    assert.doesNotThrow(() => CA.localWarningState(x, y));
    assert.doesNotThrow(() => CA.mergeRetainedWarnings(x, y, 1));
    assert.doesNotThrow(() => CA.retainWarnings(x, y, 1));
  }
  for (const x of inputs) {
    assert.doesNotThrow(() => CA.retainedWarningCodes(x)); assert.doesNotThrow(() => CA.combinedWarningCodes(x));
    let g; assert.doesNotThrow(() => { g = CA.evaluateClientAction(x); }); assert.equal(g.allowed, false);
    assert.doesNotThrow(() => { g = CA.evaluateClientAction({ entryPoint: 'store.prefill', nowMs: 1, check: x, warningSources: x, retainedWarnings: x }); }); assert.equal(g.allowed, false);
    let r; assert.doesNotThrow(() => { r = A.acuteWarningBlock(x, 'nutrition', 'nutrition_meal', []); }); if (r) assert.equal(r.allowed, false);
    assert.doesNotThrow(() => SG.gate(x, 'store.prefill')); assert.doesNotThrow(() => SG.currentNotice(x)); assert.doesNotThrow(() => SG.retainLocalWarnings(x));
  }
});

test(pn(35, 'B17: Keine KI und kein Tageslimit bei akuter Warnung (Ernährung, Rezept, unbekannte Art); interner Prüfungsfehler sperrt vor Tageslimit', 'API'), async () => {
  const meal = () => ({ kind: 'meal', version: 2, profile: { sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'keep' },
    safety: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true }, foodAllergy: false, answers: { mealsPerDay: 3 } });
  for (const body of [{ ...meal(), check: EM() }, { ...meal(), check: UR() }, { ...meal(), newPainOrAcuteIllness: 'yes' },
    { kind: 'recipe', check: EM(), items: [{ name: 'Reis', grams: 100 }] }, { kind: 'quatsch', check: ST() }]) {
    reset();
    const r = await call(body);
    assert.ok(r.status === 422 || r.status === 409, `${body.kind}: ${r.status}`); assert.equal(r.json.safety.blocked, true); assert.deepEqual(counters(), ZERO, body.kind);
  }
  // Interner Fehler der Warnprüfung (Adapter): nie null → der Handler bricht vor Tageslimit und KI ab (Rückgabe 503).
  for (const kind of ['meal', 'recipe']) { const g = A.nutritionWarningBlock(boom(), kind); assert.equal(g.status, 503); assert.equal(g.allowed, false); }
  const u = A.acuteWarningBlock(boom(), 'unknown', 'unknown_kind', []); assert.equal(u.status, 503);
});

test(pn(36, 'B15: Direktes Beenden einer beschädigten Session ohne vorherige Anzeige (z. B. alter Callback) wirft nicht und zählt nichts Ungültiges', 'APP'), () => {
  S.state.active = rec({ entries: [null, 'x', { id: 'u', exId: 'zz', sets: [{ w: 99, r: 9, done: true, ts: 1 }] }, { id: 'b', exId: 'bp', sets: [null, { w: 50, r: 5, done: true, ts: 2 }] }] });
  let done; assert.doesNotThrow(() => { done = S.finishSession(); });
  assert.deepEqual(S.state.sessions.at(-1).entries.map((e) => e.exId), ['bp']); assert.equal(S.history('zz').length, 0);
  assert.equal(done.quarantinedEntries.length, 3); assert.equal(done.entries[0].quarantinedSets.length, 1);
});
