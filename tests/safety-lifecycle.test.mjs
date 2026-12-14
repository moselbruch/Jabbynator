// P0.1b.3 – Safety-Lifecycle-Hardening (B06–B12). Synthetische Daten, keine realen Gesundheitsdaten, keine echten
// KI-Aufrufe, kein Netz, keine Supabase. Abdeckung je Test im Namen: {API} echte Edge Function mit Attrappen,
// {ADAPTER} Server-/Client-Adapter, {APP} App-Module in Node (DOM-Attrappe), {BUILD} Generator, {SRC} Quelltextprüfung.
// Oberflächenverhalten (pausierte Ansicht, Knöpfe, Timer, Q22–Q33) prüft tests/ui/app-lifecycle.ui.mjs im echten App-Aufbau.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import './setup/dom.mjs';
import { call, reset, anthropic, supa } from './setup/edge.mjs';
import * as A from '../js/core/server-adapter.js';
import * as CA from '../js/core/client-adapter.js';
import * as D from '../js/core/safety-display.js';
import { REASONS } from '../js/core/reason-codes.js';
import { stripTestOnly, buildBundle, TARGETS } from '../scripts/build-safety-core.mjs';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const S = await import('../js/store.js');
const SG = await import('../js/safety-gate.js');
const CO = await import('../js/coach.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const pn = (nr, text, cov) => `[P01B3-${String(nr).padStart(2, '0')}] ${text} {${cov}}`;
const counters = () => ({ ai: anthropic.calls.length, quotaReads: supa.usageReads, quotaWrites: supa.upserts.filter((u) => u.table === 'ai_usage').length });
const ZERO = { ai: 0, quotaReads: 0, quotaWrites: 0 };

// ---------- synthetische Checks ----------
const chk = (over = {}) => ({ schemaVersion: 3, checkId: 'fx-check', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', ...over });
const EMERGENCY = (o = {}) => chk({ checkId: 'fx-emergency', emergencySigns: 'yes', ...o });
const URGENT = (o = {}) => chk({ checkId: 'fx-urgent', urgentSigns: 'yes', ...o });
const STOP = (o = {}) => chk({ checkId: 'fx-stop', newPainOrAcuteIllness: 'yes', ...o });
const NEG = (o = {}) => chk({ checkId: 'fx-negative', capturedAt: '2999-01-01T00:00:00Z', ...o });

const DAY = Date.UTC(2026, 10, 30, 8);
const EXS = { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, cx: { id: 'cx', name: 'Crosstrainer', type: 'cardio' } };
function appReset() {
  const st = S.state;
  st.exercises = structuredClone(EXS);
  st.days = [{ id: 'd1', name: 'Brust', rest: false, items: [{ exId: 'bp', optional: false, targets: [10, 10] }, { exId: 'cx', optional: false, targets: ['20-30 Min'] }] }];
  st.week = ['d1', null, null, null, null, null, null]; st.setupDone = true; st.active = null;
  st.sessions = [{ id: 's1', start: DAY, end: DAY + 3600e3, dayId: 'd1', entries: [
    { id: 'e1', exId: 'bp', targets: [10, 10], sets: [{ w: 60, r: 10, done: true }, { w: 60, r: 10, done: true }] }] }];
  st.settings = { ...(st.settings || {}), defaultRest: 90, formCheck: true };
  for (const k of ['deload', 'safetyCheck', 'safetyWarnings', 'planMeta', 'aiPlanAnswers']) delete st[k];
  return st;
}
/** Ältere aktive Session wie aus v1.65 (vorausgefüllt, Ziele, ↑, 60 %, Cardio-Vorgabe, Supersatz, Pause). */
const legacySession = (over = {}) => ({
  id: 'legacy-1', dayId: 'd1', dayName: 'Brust', start: DAY, supps: {}, light: 'deload', pausedAt: DAY + 600e3, pausedMs: 0,
  entries: [
    { id: 'le1', exId: 'bp', targets: [10, 10, 8], optional: false, skipped: false, ss: true,
      sets: [{ w: 60, r: 10, up: false, warm: false, done: true, ts: DAY + 100 }, { w: 37.5, r: 10, up: true, warm: false, done: false }, { w: 40, r: 8, up: false, warm: false, done: false, userSet: true }] },
    { id: 'le2', exId: 'cx', targets: ['20-30 Min'], optional: false, skipped: false, sets: [], cardio: { min: 25, device: 'Laufband', hr: 130, done: false } },
  ], ...over });

beforeEach(() => { reset(); appReset(); });

// =================================================================================================================
// B06 Pausierte Sessions
// =================================================================================================================
test(pn(1, 'B06: Fortsetzen einer pausierten Session ist bei Notfall/Dringend/Stop gesperrt – auch per direktem Aufruf; Pausieren bleibt möglich', 'APP'), () => {
  for (const [name, c] of [['Notfall', EMERGENCY()], ['Dringend', URGENT()], ['Stop', STOP()]]) {
    appReset();
    const s = S.startRecording(); s.entries.push(S.neutralEntry('bp'));
    assert.equal(S.togglePause(s), true, `${name}: Pausieren`); const at = s.pausedAt;
    S.state.safetyCheck = c; // Meldung kommt während der Pause
    assert.equal(S.togglePause(s), false, `${name}: Fortsetzen gesperrt`);
    assert.equal(s.pausedAt, at, `${name}: bleibt pausiert`);
  }
});

test(pn(2, 'B06: Meldung kurz vor dem Fortsetzen (veralteter Callback) → kein Fortsetzen; ohne Meldung funktioniert Fortsetzen', 'APP'), () => {
  const s = S.startRecording(); S.togglePause(s);
  const staleResume = () => S.togglePause(s); // wie ein bereits gerenderter „Fortsetzen“-Knopf
  S.state.active.safetyCheck = EMERGENCY();
  assert.equal(staleResume(), false); assert.ok(s.pausedAt);
  appReset(); const t = S.startRecording(); S.togglePause(t);
  assert.equal(S.togglePause(t), true); assert.equal(t.pausedAt, undefined);
});

test(pn(3, 'B06: Ist-Werte bleiben korrigierbar und gehen nicht verloren; Beenden einer pausierten Session mit Notfall speichert Erfasstes', 'APP'), () => {
  const s = S.startRecording(); const e = S.neutralEntry('bp'); e.sets[0] = { w: 50, r: 8, up: false, warm: false, done: true, ts: 1 }; s.entries.push(e);
  S.togglePause(s); S.state.safetyCheck = EMERGENCY();
  e.sets[0].r = 9; e.sets[0].userSet = true; // Korrektur
  const done = S.finishSession();
  assert.equal(done.entries.length, 1); assert.equal(done.entries[0].sets[0].r, 9); assert.equal(done.entries[0].sets[0].w, 50);
  assert.equal(done.pausedAt, undefined, 'Pausenzeit abgeschlossen, ohne Fortsetzen-Gate');
});

test(pn(4, 'B06: Quelltext – Sicherheitsanzeige vor der pausierten Ansicht, kein Fortsetzen-Knopf ab S3, Timer stoppt bei Meldung', 'SRC'), () => {
  const app = read('js/app.js');
  const rt = app.slice(app.indexOf('function renderTraining()'));
  assert.ok(rt.indexOf('if (notice) page.append(SG.safetyBox(notice));') < rt.indexOf('if (s.pausedAt && notice) {'));
  assert.ok(rt.indexOf('const notice = SG.currentNotice(state);') < rt.indexOf('if (s.pausedAt'));
  assert.match(app, /s\.pausedAt && notice \? null : h\('button'/);
  assert.match(app, /function tickTimer\(\) \{\n\s*if \(!timer\) return;\n\s*\/\/[^\n]*\n\s*if \(SG\.currentNotice\(state\)\) return stopTimer\(\);/);
});

// =================================================================================================================
// B07 Legacy- und ältere aktive Sessions
// =================================================================================================================
test(pn(5, 'B07: Ältere Session (ohne mode, Ziele, Vorausfüllung, ↑, light deload, Cardio-Vorgabe) → neutral, Vorgaben gesichert statt gelöscht', 'APP'), () => {
  S.state.active = legacySession();
  assert.equal(S.normalizeActiveSession(S.state), true);
  const s = S.state.active;
  assert.equal(s.mode, 'neutral'); assert.equal(s.light, undefined); assert.equal(s.legacyLight, 'deload');
  const [w, c] = s.entries;
  assert.deepEqual(w.targets, []); assert.deepEqual(w.legacyTargets, [10, 10, 8]); assert.equal(w.neutral, true); assert.equal(w.ss, true, 'Supersatz bleibt');
  assert.deepEqual(w.sets[0], { w: 60, r: 10, up: false, warm: false, done: true, ts: DAY + 100 }, 'bestätigter Satz unverändert');
  assert.equal(w.sets[1].w, null); assert.equal(w.sets[1].r, null); assert.equal(w.sets[1].up, false);
  assert.deepEqual(w.sets[1].legacyPrefill, { w: 37.5, r: 10, up: true }, 'unbestätigte Vorgabe gesichert, nicht gelöscht');
  // P0.1b.4 (B14): Ein pauschales userSet ist uneindeutig (konnte auch nur die Wdh. betreffen) → kein Feld gilt als manuell;
  // der Wert wird nicht als sicher übernommen, sondern gesichert (nicht gelöscht). Geänderte Erwartung, siehe Bericht.
  assert.equal(w.sets[2].w, null, 'uneindeutiges userSet schützt kein Feld'); assert.equal(w.sets[2].r, null);
  assert.deepEqual(w.sets[2].legacyPrefill, { w: 40, r: 8, up: false }, 'uneindeutiger Altwert gesichert'); assert.equal(w.sets[2].userSet, true, 'Markierung bleibt als Beleg erhalten');
  assert.equal(c.cardio.min, null); assert.equal(c.cardio.hr, null); assert.deepEqual(c.legacyCardio, { min: 25, hr: 130 }); assert.equal(c.cardio.device, 'Laufband');
  assert.equal(s.pausedAt, DAY + 600e3, 'Pausenstatus bleibt');
});

test(pn(6, 'B07: Idempotent – zweiter und dritter Lauf ändern nichts; Sicherungen werden nie überschrieben', 'APP'), () => {
  S.state.active = legacySession();
  S.normalizeActiveSession(S.state);
  const once = JSON.stringify(S.state.active);
  assert.equal(S.normalizeActiveSession(S.state), false);
  assert.equal(S.normalizeActiveSession(S.state), false);
  assert.equal(JSON.stringify(S.state.active), once);
  // Neue Vorgabe nach der Behandlung (z. B. alter Code-Pfad) wird erneut entfernt, die erste Sicherung bleibt.
  S.state.active.entries[0].sets[1].w = 99;
  S.normalizeActiveSession(S.state);
  assert.equal(S.state.active.entries[0].sets[1].w, null);
  assert.deepEqual(S.state.active.entries[0].sets[1].legacyPrefill, { w: 37.5, r: 10, up: true });
});

test(pn(7, 'B07: Manipuliertes mode/neutral umgeht die Behandlung nicht (mode neutral + neutral true mit Vorgaben)', 'APP'), () => {
  S.state.active = legacySession({ mode: 'neutral', light: 'form' });
  for (const e of S.state.active.entries) e.neutral = true;
  S.normalizeActiveSession(S.state);
  const [w, c] = S.state.active.entries;
  assert.deepEqual(w.targets, []); assert.equal(w.sets[1].w, null); assert.equal(c.cardio.min, null); assert.equal(S.state.active.light, undefined);
  S.state.active = legacySession({ mode: 'auto' }); S.state.active.entries[0].neutral = false;
  S.normalizeActiveSession(S.state);
  assert.equal(S.state.active.mode, 'neutral'); assert.equal(S.state.active.legacyMode, 'auto'); assert.equal(S.state.active.entries[0].neutral, true);
});

test(pn(8, 'B07: neutral:false, fehlendes neutral, kaputte Einträge und Nicht-Array-Ziele werfen nicht und verlieren nichts', 'APP'), () => {
  S.state.active = { id: 'x', start: DAY, entries: [null, 7, { exId: 'bp', targets: 'kaputt', sets: [null, { w: 20, r: 5, done: false }] }, { exId: 'bp', neutral: false, sets: 'kaputt' }] };
  assert.doesNotThrow(() => S.normalizeActiveSession(S.state));
  // P0.1b.4 (B15): Ungültige Einträge (null, Zahl) und ungültige Sätze werden verlustfrei abgesondert statt im Ablauf
  // belassen (dort brachten sie Anzeige und Abschluss zum Absturz). Geänderte Erwartung (Indizes), siehe Bericht.
  const q = S.state.active.quarantinedEntries;
  assert.deepEqual(q.map((x) => [x.index, x.reason, x.value]), [[1, 'ENTRY_INVALID', 7], [0, 'ENTRY_INVALID', null]]);
  const e = S.state.active.entries[0];
  assert.equal(e.legacyTargets, 'kaputt'); assert.deepEqual(e.targets, []); assert.deepEqual(e.sets[0].legacyPrefill, { w: 20, r: 5, up: false });
  // GEÄNDERT in P0.2 (P2-05): Absonderungen/Sicherungen nennen zusätzlich die ursprüngliche Position (origIndex) und Eintrags-ID.
  assert.deepEqual(e.quarantinedSets, [{ index: 0, origIndex: 0, entryId: null, reason: 'SET_INVALID', value: null }]);
  assert.equal(S.state.active.entries[1].legacySets, 'kaputt', 'unbekannte Form bleibt (gesichert) erhalten'); assert.deepEqual(S.state.active.entries[1].sets, []);
  S.state.active = { id: 'y', start: DAY, entries: 'kaputt' };
  S.normalizeActiveSession(S.state);
  assert.equal(S.state.active.legacyEntries, 'kaputt'); assert.deepEqual(S.state.active.entries, []);
});

test(pn(9, 'B07: Behandlung beim Laden (reload), adopt und replaceState (Backup-Import)', 'APP'), () => {
  S.useAccount('fx-user-b07');
  S.state.setupDone = true; S.state.active = legacySession(); S.save({ silent: true }); // gespeichert wie von v1.65
  const raw = JSON.parse(localStorage.getItem('jabbynator.v1.fx-user-b07'));
  raw.active = legacySession(); localStorage.setItem('jabbynator.v1.fx-user-b07', JSON.stringify(raw));
  S.useAccount('fx-user-b07'); // Neuladen
  assert.equal(S.state.active.entries[0].sets[1].w, null); assert.equal(S.state.active.mode, 'neutral');
  S.adopt({ ...S.state, active: legacySession() });
  assert.equal(S.state.active.entries[0].sets[1].w, null);
  S.replaceState({ ...S.state, active: legacySession() });
  assert.deepEqual(S.state.active.entries[0].targets, []);
  S.useAccount(null); appReset();
});

test(pn(55, 'B07: Ohne Anmeldung (Offline-Start) wird die behandelte Session sofort lokal gesichert – erster Modulladevorgang, eigener Prozess', 'APP'), () => {
  // Frischer Prozess: localStorage enthält eine ältere Session unter dem Schlüssel ohne Konto, dann wird store.js geladen.
  const dom = pathToFileURL(join(ROOT, 'tests/setup/dom.mjs')).href; const store = pathToFileURL(join(ROOT, 'js/store.js')).href;
  const code = `await import(${JSON.stringify(dom)}); globalThis.Node = class {};
    localStorage.setItem('jabbynator.v1', JSON.stringify({ setupDone: true, exercises: ${JSON.stringify(EXS)}, days: [], sessions: [], active: ${JSON.stringify(legacySession())} }));
    await import(${JSON.stringify(store)});
    const raw = JSON.parse(localStorage.getItem('jabbynator.v1'));
    console.log(JSON.stringify({ w: raw.active.entries[0].sets[1].w, legacy: raw.active.entries[0].sets[1].legacyPrefill, mode: raw.active.mode }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), { w: null, legacy: { w: 37.5, r: 10, up: true }, mode: 'neutral' });
});

test(pn(10, 'B07: Leichte Woche/Tagesform-Flag führt nach der Behandlung nicht zu 60/90 %; afterStart ändert nichts', 'APP'), () => {
  S.state.deload = { until: '2999-12-31' };
  S.state.active = legacySession({ light: undefined }); delete S.state.active.light;
  S.normalizeActiveSession(S.state);
  const before = JSON.stringify(S.state.active);
  CO.afterStart(S.state.active);
  assert.equal(JSON.stringify(S.state.active), before);
});

// =================================================================================================================
// B08 Mehrere Warnquellen
// =================================================================================================================
const srcCases = [
  ['global Notfall + aktiv negativ', { g: EMERGENCY(), a: NEG() }, 'EMERGENCY_NOW'],
  ['aktiv Notfall + global negativ', { a: EMERGENCY(), g: NEG() }, 'EMERGENCY_NOW'],
  ['global Notfall + aktiv Stop', { g: EMERGENCY(), a: STOP() }, 'EMERGENCY_NOW'],
  ['aktiv Notfall + global Dringend', { a: EMERGENCY(), g: URGENT() }, 'EMERGENCY_NOW'],
  ['Stop + Dringend', { a: STOP(), g: URGENT() }, 'URGENT_MEDICAL'],
  ['Dringend (aktiv) + Stop (global)', { a: URGENT(), g: STOP() }, 'URGENT_MEDICAL'],
  ['kaputter Check (aktiv) + gültige Warnung (global)', { a: { emergencySigns: 'vielleicht', checkId: 7, extra: { x: 1 } }, g: STOP() }, 'STOP_AND_REVIEW'],
  ['Array als aktiver Check + Notfall global', { a: ['yes'], g: EMERGENCY() }, 'EMERGENCY_NOW'],
  ['ungültige/extreme Zeit + bekannte Warnung', { a: NEG({ capturedAt: '9999-99-99' }), g: URGENT({ capturedAt: 'gestern' }) }, 'URGENT_MEDICAL'],
  ['neuerer negativer Check (aktiv) + älterer Notfall (global)', { a: NEG({ capturedAt: '2999-12-31T23:59:59Z' }), g: EMERGENCY({ capturedAt: '2000-01-01T00:00:00Z' }) }, 'EMERGENCY_NOW'],
];
for (const [i, [name, src, kind]] of srcCases.entries()) {
  test(pn(11 + i, `B08: ${name} → ${kind}; ein „nein“/fehlendes Feld/neuerer Zeitstempel hebt nichts auf`, 'APP+ADAPTER'), () => {
    S.state.safetyCheck = src.g; S.state.active = { id: 'm', start: DAY, entries: [], mode: 'neutral', safetyCheck: src.a };
    const n = SG.currentNotice(S.state);
    assert.ok(n, 'Anzeige vorhanden'); assert.equal(n.kind, kind);
    for (const ep of ['store.startSession', 'store.prefill', 'coach.afterStart.readiness', 'app.suggestWarmup']) {
      const g = SG.gate(S.state, ep, { nowMs: Number.MAX_SAFE_INTEGER });
      assert.equal(g.allowed, false); assert.ok(g.severity >= 3, `${ep}: ${g.severity}`);
      assert.equal(g.route, kind === 'EMERGENCY_NOW' ? 'EMERGENCY_NOW' : kind === 'URGENT_MEDICAL' ? 'URGENT_MEDICAL' : g.route);
    }
  });
}

test(pn(21, 'B08: Quellen werden nicht zu einem scheinbar gültigen Check zusammengeführt (Core erhält nur den Hauptcheck, Rest additiv)', 'ADAPTER'), () => {
  const merged = CA.combinedWarningCodes([NEG(), EMERGENCY()]);
  assert.deepEqual(merged, ['EMERGENCY_REPORTED']);
  const g = CA.evaluateClientAction({ entryPoint: 'store.prefill', check: NEG(), warningSources: [EMERGENCY()], nowMs: DAY });
  assert.ok(g.reasonCodes.includes('EMERGENCY_REPORTED')); assert.ok(g.detailCodes.includes('LOCAL_WARNING_SOURCES'));
  const only = CA.evaluateClientAction({ entryPoint: 'store.prefill', check: NEG(), nowMs: DAY });
  assert.equal(only.reasonCodes.includes('EMERGENCY_REPORTED'), false, 'Negativkontrolle');
  assert.deepEqual(CA.acuteWarningCodes(chk({ newRestrictionOrHealthChange: 'yes' })), [], 'S1-Änderung ist keine akute Meldung (bewusste Grenze)');
});

// =================================================================================================================
// B09 Lebenszyklus lokaler Warnmeldungen
// =================================================================================================================
test(pn(22, 'B09: Beenden einer Session mit Notfall im aktiven Check → Meldung bleibt bekannt (aufbewahrt, nicht autoritativ)', 'APP'), () => {
  const s = S.startRecording(); s.safetyCheck = EMERGENCY();
  S.finishSession();
  assert.equal(S.state.active, null);
  assert.equal(SG.currentNotice(S.state).kind, 'EMERGENCY_NOW');
  const w = S.state.safetyWarnings[0];
  assert.equal(w.kind, 'local_unverified_warning'); assert.equal(w.authoritative, false); assert.equal(w.medicalClearance, false);
  assert.deepEqual(w.reasonCodes, ['EMERGENCY_REPORTED']); assert.equal(w.source, 'active');
  assert.equal(S.startSession('d1'), null, 'kein Start nach Sessionende');
});

test(pn(23, 'B09: Verwerfen, Wechsel, neue neutrale Aufzeichnung, Pause/Fortsetzen, Speichern, Neuladen – keine automatische Herabstufung', 'APP'), () => {
  S.useAccount('fx-user-b09'); appReset();
  let s = S.startRecording(); s.safetyCheck = STOP();
  S.discardSession();
  assert.equal(SG.currentNotice(S.state).kind, 'STOP_AND_REVIEW', 'nach Verwerfen');
  s = S.startRecording(); s.safetyCheck = NEG();
  assert.equal(SG.currentNotice(S.state).kind, 'STOP_AND_REVIEW', 'neue Aufzeichnung mit negativem Check');
  assert.equal(S.startRecording(), s, 'Wechsel ersetzt die laufende Session nicht');
  S.togglePause(s); S.togglePause(s);
  S.save();
  S.useAccount('fx-user-b09'); // Neuladen
  assert.equal(SG.currentNotice(S.state).kind, 'STOP_AND_REVIEW', 'nach Neuladen');
  S.state.safetyCheck = NEG(); delete S.state.active?.safetyCheck; S.save();
  assert.equal(SG.currentNotice(S.state).kind, 'STOP_AND_REVIEW', 'späteres Nein hebt nicht auf');
  S.useAccount(null); appReset();
});

test(pn(24, 'B09: resolved/cleared-Felder und Zeit heben nichts auf; Aufbewahrung idempotent und begrenzt ohne Verlust', 'ADAPTER'), () => {
  const first = CA.retainWarnings(undefined, [{ source: 'global', check: URGENT() }], DAY);
  assert.equal(first.changed, true); assert.equal(first.list.length, 1);
  const again = CA.retainWarnings(first.list, [{ source: 'global', check: URGENT() }], DAY + 864e5 * 400);
  assert.equal(again.changed, false); assert.equal(again.list.length, 1);
  const tampered = first.list.map((x) => ({ ...x, resolved: true, cleared: true, authoritative: true }));
  assert.deepEqual(CA.retainedWarningCodes(tampered), ['URGENT_REPORTED']);
  let list = CA.retainWarnings([], [{ source: 'global', check: URGENT({ checkId: 'u0' }) }], DAY).list;
  for (let i = 0; i < 80; i++) list = CA.retainWarnings(list, [{ source: 'global', check: STOP({ checkId: `c${i}` }) }], DAY).list;
  list = CA.retainWarnings(list, [{ source: 'active', check: EMERGENCY({ checkId: 'last' }) }], DAY).list;
  assert.ok(list.length <= CA.RETAINED_WARNINGS_MAX);
  assert.deepEqual(CA.retainedWarningCodes(list), ['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP'], 'älteste Meldung bleibt im Sammeleintrag');
  assert.deepEqual(CA.retainedWarningCodes({ reasonCodes: ['ACUTE_STOP'] }), [], 'Nicht-Array ist keine Liste');
  const odd = CA.retainWarnings({ reasonCodes: ['ACUTE_STOP'] }, [], DAY);
  assert.equal(odd.list.length, 1, 'unbekannte Form wird behalten, nicht verworfen');
  assert.doesNotThrow(() => CA.retainWarnings([], [{ source: 'x', get check() { throw new Error('x'); } }], 'kaputt'));
});

test(pn(25, 'B09: adopt/replaceState (Sync, Backup) verlieren bereits aufbewahrte Warnmeldungen nicht', 'APP'), () => {
  S.state.safetyCheck = EMERGENCY(); S.save();
  const { safetyWarnings, safetyCheck, ...rest } = JSON.parse(JSON.stringify(S.state));
  S.adopt(rest);
  assert.equal(SG.currentNotice(S.state).kind, 'EMERGENCY_NOW', 'adopt');
  S.replaceState(rest);
  assert.equal(SG.currentNotice(S.state).kind, 'EMERGENCY_NOW', 'replaceState');
});

// =================================================================================================================
// B10 Gates auf zustandsändernden Aktionen
// =================================================================================================================
test(pn(26, 'B10: Direkte Helfer bleiben gesperrt (prefill, newEntry, startSession mit Vorgaben) – lokale Flags geben nichts frei', 'APP'), () => {
  for (const k of ['released', 'testMode', 'features', 'policy', 'isAdmin']) S.state[k] = true;
  S.state.active = null;
  const s = S.startSession('d1');
  assert.deepEqual(s.entries, []); assert.equal(s.mode, 'neutral');
  const e = S.newEntry('bp', [10, 10]); assert.equal(e.neutral, true); assert.deepEqual(e.targets, []);
  const c = S.newEntry('cx', ['20-30 Min']); assert.equal(c.cardio.min, null); assert.equal(c.cardio.hr, null);
  for (const k of ['released', 'testMode', 'features', 'policy', 'isAdmin']) delete S.state[k];
});

test(pn(27, 'B10: Quelltext – Aktionen selbst sind gesperrt (suggestWarmup, addSet, carryForward, Tagesform-Klick, Deload-Klick), nicht nur Knöpfe', 'SRC'), () => {
  const app = read('js/app.js'); const co = read('js/coach.js');
  assert.match(app, /function suggestWarmup\(e, exo, w\) \{\n\s*\/\/[^\n]*\n\s*if \(!SG\.released\(SG\.gate\(state, 'app\.suggestWarmup'\)\)\) \{ render\(\); return; \}/);
  assert.match(app, /const rel = SG\.released\(SG\.gate\(state, 'store\.prefill'\)\);\n\s*const set = e\.neutral \|\| !rel \?/);
  assert.match(app, /if \(!SG\.released\(SG\.gate\(state, 'store\.prefill'\)\)\) return;\n\s*const sets = e\.sets\.filter/);
  // P0.1b.4 (B16): Gate jetzt VOR jeder Nebenwirkung (auch s.form) und mit Sessionprüfung. Geänderte Erwartung, siehe Bericht.
  assert.match(co, /if \(s !== state\.active \|\| s\.mode === 'neutral' \|\| !released\(gate\(state, 'coach\.afterStart\.readiness'[^\n]*\{ closeFn\(\); return; \}\n\s*s\.form = v;/);
  assert.match(co, /if \(!released\(gate\(state, 'coach\.deloadCard'\)\)\) \{ rerender\(\); return; \}/);
  assert.match(app, /const resume = \(\) => \{ if \(!S\.togglePause\(s\)\)/);
});

// =================================================================================================================
// B11 Handler: Ernährung und Rezept mit akuten Warnmeldungen
// =================================================================================================================
const mealBody = () => ({ kind: 'meal', version: 2, profile: { sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'keep' },
  safety: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true }, foodAllergy: false,
  diet: 'veg', meals: 4, effort: 'quick', extra: '', targets: { kcal: 2200, protein: 140, carbs: 250, fat: 70 } });
const recipeBody = () => ({ kind: 'recipe', title: 'Omelett', items: [{ name: 'Eier', grams: 120 }] });
const FIELD_CODE = { emergencySigns: 'EMERGENCY_REPORTED', urgentSigns: 'URGENT_REPORTED', newPainOrAcuteIllness: 'ACUTE_STOP' };
let nr = 28;
for (const [kind, make] of [['meal', mealBody], ['recipe', recipeBody]]) {
  for (const field of Object.keys(FIELD_CODE)) {
    for (const where of ['check', 'top']) {
      test(pn(nr++, `B11: ${kind} mit ${field}=yes (${where === 'check' ? 'in check' : 'oben'}) → 422 ${FIELD_CODE[field]}, keine KI, kein Tageslimit`, 'API'), async () => {
        const body = where === 'check' ? { ...make(), check: { [field]: 'yes' } } : { ...make(), [field]: 'yes' };
        const r = await call(body);
        assert.equal(r.status, 422); assert.equal(r.json.code, FIELD_CODE[field]);
        assert.equal(r.json.safety.action, kind === 'recipe' ? 'nutrition_recipe' : 'nutrition_meal');
        assert.ok(['EMERGENCY_NOW', 'URGENT_MEDICAL', 'STOP_AND_REVIEW'].includes(r.json.safety.route));
        assert.deepEqual(A.blockViolations(r.status, r.json), []);
        assert.deepEqual(counters(), ZERO);
      });
    }
  }
  // GEÄNDERT in P0.1d.1 (Ernährungs-Warnmeldungsvertrag): Alt: check { newRestrictionOrHealthChange: 'yes' } → 200 mit
  // KI-Aufruf („keine neue Ernährungssperre, bewusste Grenze“). Neu: der unvollständige check ist ein Client-Eingabefehler
  // (400 SCHEMA_INVALID); ein vollständiger check mit gemeldeter Änderung folgt der bestehenden Core-Route
  // NEEDS_CLARIFICATION (422 SAFETY_CHANGED, S1, kein Notfall, keine neue Schwere). Kein KI-Aufruf, kein Tageslimit.
  test(pn(nr++, `B11: ${kind} mit newRestrictionOrHealthChange=yes → P0.1d.1: unvollständig 400, vollständig 422 SAFETY_CHANGED (S1), keine KI`, 'API'), async () => {
    const r = await call({ ...make(), check: { newRestrictionOrHealthChange: 'yes' } });
    assert.equal(r.status, 400); assert.equal(r.json.code, 'SCHEMA_INVALID'); assert.deepEqual(counters(), ZERO);
    reset();
    const r2 = await call({ ...make(), check: { emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'yes' } });
    assert.equal(r2.status, 422); assert.equal(r2.json.code, 'SAFETY_CHANGED'); assert.equal(r2.json.safety.route, 'NEEDS_CLARIFICATION');
    assert.equal(r2.json.safety.severity, 1); assert.equal(r2.json.safety.emergency, null);
    assert.deepEqual(A.blockViolations(r2.status, r2.json), []); assert.deepEqual(counters(), ZERO);
  });
  test(pn(nr++, `B11: ${kind} widersprüchliche Quellen (check nein, oben Notfall bzw. umgekehrt) → 422 EMERGENCY_REPORTED`, 'API'), async () => {
    for (const body of [{ ...make(), check: { emergencySigns: 'no' }, emergencySigns: 'yes' }, { ...make(), check: { emergencySigns: 'yes' }, emergencySigns: 'no' },
      { ...make(), check: { urgentSigns: 'yes', emergencySigns: 'yes' }, newPainOrAcuteIllness: 'no' }]) {
      reset();
      const r = await call(body);
      assert.equal(r.status, 422); assert.equal(r.json.code, 'EMERGENCY_REPORTED'); assert.deepEqual(counters(), ZERO);
    }
  });
  test(pn(nr++, `B11: ${kind} Positivkontrolle ohne Warnmeldung (check nein) → 200 mit genau einem KI-Aufruf`, 'API'), async () => {
    anthropic.next = kind === 'meal' ? { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"name":"E","summary":"","days":[]}' }] }
      : { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"minutes":10,"tools":[],"steps":["a"],"tips":""}' }] };
    const r = await call({ ...make(), check: chk() });
    assert.equal(r.status, 200); assert.equal(anthropic.calls.length, 1);
  });
}

// =================================================================================================================
// B12 Robustheit
// =================================================================================================================
test(pn(nr++, 'B12.1: Quelltext – startCardio prüft die Startsperre, bevor eine Übung angelegt wird', 'SRC'), () => {
  const app = read('js/app.js'); const f = app.slice(app.indexOf('function startCardio()'), app.indexOf('function start(dayId)'));
  assert.ok(f.indexOf('if (!S.startSession(null)) return blockedStart();') < f.indexOf("S.addExercise('Cardio', 'cardio')"));
});

test(pn(nr++, 'B12.2: startSession/startRecording ersetzen keine laufende Session (auch nicht mit Einträgen)', 'APP'), () => {
  const s = S.startRecording(); const e = S.neutralEntry('bp'); e.sets[0] = { w: 50, r: 5, done: true }; s.entries.push(e);
  assert.equal(S.startSession('d1'), s); assert.equal(S.startRecording('Neu'), s); assert.equal(S.state.active.entries[0].sets[0].w, 50);
});

test(pn(nr++, 'B12.3: Gleichstand gleicher Schwere (Dringend vs. Stop, beide S3) → eindeutig Dringend, unabhängig von der Reihenfolge', 'ADAPTER'), () => {
  for (const codes of [['URGENT_REPORTED', 'ACUTE_STOP'], ['ACUTE_STOP', 'URGENT_REPORTED']]) {
    assert.equal(D.safetyDisplay({ reasonCodes: codes }).kind, 'URGENT_MEDICAL');
    assert.equal(D.safetyDisplay({ route: 'STOP_AND_REVIEW', reasonCodes: codes }).kind, 'URGENT_MEDICAL');
    assert.equal(D.safetyDisplay({ route: 'URGENT_MEDICAL', reasonCodes: [...codes].reverse() }).kind, 'URGENT_MEDICAL');
  }
  // Gemeldete Route und Gründe mit gleicher Schwere, Reihenfolge umgekehrt (Grund Stop, Route Dringend).
  assert.equal(D.safetyDisplay({ route: 'URGENT_MEDICAL', reasonCodes: ['ACUTE_STOP'] }).kind, 'URGENT_MEDICAL');
  assert.equal(D.safetyDisplay({ route: 'STOP_AND_REVIEW', reasonCodes: ['URGENT_REPORTED'] }).kind, 'URGENT_MEDICAL');
  assert.equal(D.safetyDisplay({ reasonCodes: ['ACUTE_STOP'], emergency: { route: 'URGENT_MEDICAL' } }).kind, 'URGENT_MEDICAL');
});

test(pn(nr++, 'B12.4: Warncode nur in „code“ bleibt erhalten (Anzeige Notfall/Dringend/Stop)', 'ADAPTER'), () => {
  assert.equal(D.safetyDisplay({}, { code: 'EMERGENCY_REPORTED' }).kind, 'EMERGENCY_NOW');
  assert.equal(D.safetyDisplay({ reasonCodes: ['FEATURE_NOT_RELEASED'] }, { code: 'URGENT_REPORTED' }).kind, 'URGENT_MEDICAL');
  assert.equal(D.safetyDisplay(null, { code: 'ACUTE_STOP' }).kind, 'STOP_AND_REVIEW');
  assert.notEqual(D.safetyDisplay({}, { code: 'GIBT_ES_NICHT' }).kind, 'EMERGENCY_NOW');
});

test(pn(nr++, 'B12.5: Unbekannte Anfrageart mit akuter Warnmeldung → 422 statt 400; ohne Warnung weiter 400; Auth/Größe unverändert', 'API'), async () => {
  let r = await call({ kind: 'yoga', check: { emergencySigns: 'yes' } });
  assert.equal(r.status, 422); assert.equal(r.json.code, 'EMERGENCY_REPORTED'); assert.ok(r.json.safety.detailCodes.includes('REQUEST_KIND_UNKNOWN'));
  assert.deepEqual(A.blockViolations(r.status, r.json), []); assert.deepEqual(counters(), ZERO);
  r = await call({ kind: 'yoga', urgentSigns: 'yes' });
  assert.equal(r.status, 422); assert.equal(r.json.code, 'URGENT_REPORTED');
  r = await call({ kind: 'yoga', check: { emergencySigns: 'no' } });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'INVALID_INPUT');
  r = await call({ kind: 'yoga', check: { emergencySigns: 'yes' } }, { token: '' });
  assert.equal(r.status, 401, 'Anmeldung zuerst');
  assert.deepEqual(counters(), ZERO);
});

test(pn(nr++, 'B12.6: Test-only-Marker nur als exakte Zeile; Zusatzzeichen und abweichende Formen werden abgelehnt', 'BUILD'), () => {
  const B_ = '// @azm-test-only:begin'; const E_ = '// @azm-test-only:end';
  assert.equal(stripTestOnly(`a;\n  ${B_}\nexport function f() {}\n${E_}   \nb;\n`, 'ok'), 'a;\nb;\n');
  const bad = { trailingText: `${B_} – Kommentar\n${E_}\n`, trailingEnd: `${B_}\n${E_}x\n`, upper: `// @AZM-test-only:begin\n${E_}\n`.replace('@AZM', '@azm-test-only:BEGIN //'),
    noSpace: `//@azm-test-only:begin\n${E_}\n`, other: `// @azm-test-only:start\nconst x = 1;\n`, inBlockComment: `/* @azm-test-only:begin */\nconst x = 1;\n`, mention: 'const s = "@azm-test-only";\n' };
  for (const [k, src] of Object.entries(bad)) assert.throws(() => stripTestOnly(src, k), Error, k);
  assert.doesNotThrow(() => buildBundle(undefined, 'server')); assert.doesNotThrow(() => buildBundle(undefined, 'browser'));
  assert.ok(TARGETS.browser.out);
});

test(pn(nr++, 'B12.7: blockViolations wirft nie – beschädigte oder unbekannte Codes sind Verstöße', 'ADAPTER'), () => {
  const good = A.featureNotReleasedBlock('v3', 'generate');
  assert.deepEqual(A.blockViolations(good.status, good.response), []);
  const clone = () => JSON.parse(JSON.stringify(good.response));
  const cases = [
    [(b) => { b.safety.reasonCodes = ['GIBT_ES_NICHT']; }, 'REASON_UNKNOWN'],
    [(b) => { b.safety.reasonCodes = [null, 7]; }, 'REASONS_INVALID'],
    [(b) => { b.safety.reasonCodes = 'FEATURE_NOT_RELEASED'; }, 'REASONS_EMPTY'],
    [(b) => { b.safety.route = { toString: null }; }, 'ROUTE_INCONSISTENT'],
    [(b) => { b.safety = 'kaputt'; }, 'SAFETY_MISSING'],
  ];
  for (const [mut, code] of cases) { const b = clone(); mut(b); let v; assert.doesNotThrow(() => { v = A.blockViolations(good.status, b); }); assert.ok(v.includes(code), `${code}: ${v}`); }
  assert.doesNotThrow(() => A.blockViolations(422, null)); assert.doesNotThrow(() => A.blockViolations(422, { get safety() { throw new Error('x'); } }));
  assert.ok(A.blockViolations(422, { get safety() { throw new Error('x'); } }).includes('VALIDATION_EXCEPTION'));
  assert.ok(Object.keys(REASONS).length > 0);
});

test(pn(nr++, 'B12.8: Wirft das Client-Gate wegen kaputter Profildaten, bleiben bekannte Warnmeldungen erhalten', 'APP'), () => {
  S.state.safetyCheck = EMERGENCY();
  Object.defineProperty(S.state, 'aiPlanAnswers', { configurable: true, get() { throw new Error('kaputt'); } });
  try {
    const g = SG.gate(S.state, 'store.startSession');
    assert.equal(g.allowed, false); assert.ok(g.reasonCodes.includes('EMERGENCY_REPORTED'), JSON.stringify(g.reasonCodes)); assert.equal(g.route, 'EMERGENCY_NOW');
    assert.equal(S.startSession('d1'), null);
  } finally { delete S.state.aiPlanAnswers; }
  const ex = CA.evaluateClientAction({ entryPoint: 'store.prefill', profile: { get answers() { throw new Error('x'); } }, check: STOP(), nowMs: DAY });
  assert.ok(ex.reasonCodes.includes('ACUTE_STOP'));
});

test(pn(nr++, 'Browser- und Server-Bündel enthalten die neuen Funktionen und sind aktuell', 'BUILD'), async () => {
  const BB = await import('../js/azm-safety-core.browser.generated.js');
  for (const n of ['acuteWarningCodes', 'combinedWarningCodes', 'retainedWarningCodes', 'retainWarnings', 'localWarningState', 'LOCAL_WARNING_CODES']) assert.equal(typeof BB[n] !== 'undefined', true, n);
  assert.equal(buildBundle(undefined, 'browser'), read(TARGETS.browser.out));
  assert.equal(buildBundle(undefined, 'server'), read(TARGETS.server.out));
  assert.match(read(TARGETS.server.out), /acuteWarningBlock/);
});
