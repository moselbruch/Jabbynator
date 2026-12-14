// P6: synthetische Beispiele KI-Coach (nur simulierte Antworten), Übungstausch mit Neuberechnung, C-147-Ableitung.
// Simulierter Katalog, erfundene Daten, keine Freigabe, keine echten KI-Aufrufe.
// Aufruf: node --import ./tests/setup/register.mjs scripts/p6-examples.mjs <Ausgabeordner>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from '../js/p6-preview/sim-catalog.js';

const out = process.argv[2];
if (!out) { console.error('Ausgabeordner fehlt'); process.exit(2); }
mkdirSync(out, { recursive: true });
const db = simulatedDb();
const REQ = { accountRef: 'sim', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60, trainingDays: [0, 2, 4], equipment: { location: 'gym', home: [] }, exclusions: { exerciseIds: [], familyIds: [], unresolved: [] }, safety: { decisionRef: 'sim', released: true } };
const WEEK = TE.buildWeekPlan(REQ, db);
const BIND = { accountId: 'sim-konto', safetyRevision: 's-1', planVersion: 'plan-1' };
const gate = { enabled: true, accountId: 'sim-konto', safetyRevision: 's-1', planVersion: 'plan-1', safetyBlocked: false };
let k = 0;
const adapter = (script, o = {}) => { const quota = TE.createSimulatedQuota({ limit: o.limit ?? 30, used: o.used ?? 0 }); let g = 0;
  return { quota, a: TE.createAiAdapter({ transport: TE.createSimulatedTransport(script), quota, readGate: async () => (o.gates ? o.gates[Math.min(g++, o.gates.length - 1)] : gate), deadlineMs: o.deadlineMs ?? 200, newKey: () => `beispiel-${++k}` }) }; };
const slim = (r, q) => ({ code: r.code, used: r.used, engineResultStands: r.engineResultStands, attemptsCounted: r.attemptsCounted, attempts: r.attempts.map((x) => ({ attempt: x.attempt, outcome: x.outcome, code: x.code ?? null, counted: x.counted })), quotaUsedAfter: q.used });
const DEC = { decision: 'PROPOSE_LOAD_INCREASE', codes: ['TWO_QUALIFIED_EXPOSURES'], numbers: [60, 62.5], engineText: ['Engine: Vorschlag 60 → 62,5 kg nach zwei qualifizierten Einheiten; erst nach deiner Bestätigung.'] };
const scenarios = [];
const add = (id, title, data) => scenarios.push({ id, title, ...data });

const runs = [['01', 'Erklärung erfolgreich formuliert', ['auto']], ['02', 'Ungültige Antwort, ein Repair erfolgreich', ['invalid', 'auto']], ['03', 'Zweimal ungültig → Engine-Text', ['numbers', 'hiit_text']],
  ['04', 'Zeitüberschreitung → Versuch verbraucht, kein Neuversuch', ['timeout'], { deadlineMs: 30 }], ['05', 'Nicht gesendet (offline) → Reservierung storniert', ['not_sent']],
  ['06', 'Kontingent erschöpft → kein Aufruf', ['auto'], { limit: 30, used: 30 }], ['07', 'Safety-Revision ändert sich während des Aufrufs → verworfen', ['auto'], { gates: [gate, { ...gate, safetyRevision: 's-2' }] }],
  ['08', 'Safety-Sperre → kein Aufruf', ['auto'], { gates: [{ ...gate, safetyBlocked: true }] }]];
for (const [id, title, script, o] of runs) {
  const { a, quota } = adapter(script, o);
  const r = await a.run('explanation', { decision: DEC.decision, codes: DEC.codes, numbers: DEC.numbers }, BIND);
  const shown = await TE.coachExplain(adapter(script, o).a, DEC, BIND);
  add(id, title, { adapter: slim(r, quota), shownToUser: { source: shown.source, text: shown.text, label: shown.label || null } });
}
const prompt = TE.buildPrompt(TE.buildAiContext('explanation', { decision: DEC.decision, codes: DEC.codes, numbers: DEC.numbers }, BIND));
add('09', 'Strukturierter, datensparsamer Prompt (Erklärung)', { prompt });

const e = WEEK.sessions[0].exercises[0];
const alt = await TE.coachAlternative(adapter(['auto']).a, WEEK, REQ, db, { sessionIndex: 0, exerciseId: e.exerciseId }, BIND);
const cur = { ...BIND, safetyBlocked: false, plan: WEEK, req: REQ, db };
add('10', 'Übungsalternative: KI wählt aus Engine-Raum, Engine rechnet neu, Übernahme nach Bestätigung', {
  source: alt.source, ai: alt.ai, preview: alt.preview, otherOptions: alt.otherOptions,
  apply: (({ applied, code, change, newPlanVersionRequired }) => ({ applied, code, change, newPlanVersionRequired }))(TE.applyCoachSwap(alt.proposal, cur, 'accept')),
  applyStale: TE.applyCoachSwap(alt.proposal, { ...cur, safetyRevision: 's-2' }, 'accept').code,
});
const tight = { ...WEEK, sessions: WEEK.sessions.map((s) => ({ ...s, budget: { ...s.budget, budgetSec: 600 } })) };
add('11', 'Tausch passt nicht ins Zeitbudget → abgelehnt, keine stille Kürzung', { result: (({ code, minutes, note }) => ({ code, minutes, note }))(TE.swapExercise(tight, REQ, { sessionIndex: 0, exerciseId: e.exerciseId, toId: e.alternatives[0] }, db)) });

const PR = { exerciseId: 'sim.bench_press_barbell', variantVersion: 1, equipmentInstance: 'studio-stange-1', loadSemantics: 'total_external', unit: 'kg', sideContext: 'bilateral',
  protocolVersion: 'proto-1', sets: 3, targetKind: 'reps', repMin: 8, repMax: 12, targetRir: 2, rirMin: 2, restSec: 120, orderSlot: 'hpush' };
let n = 0;
const ex = (sid, date, reps, load = 60, rir = 2) => ({ exposureId: `x-${++n}`, sessionId: sid, performedOn: date, kind: 'regular', status: 'completed', revision: 1, protocol: PR,
  sets: reps.map((r, i) => ({ kind: 'work', reps: r, load, rir, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: i === 0 ? null : 120, failure: false })) });
const H = [ex('z', '2026-12-01', [10, 10, 9]), ex('a', '2026-12-05', [9, 9, 8]), ex('b', '2026-12-10', [9, 9, 8], 60, 3)];
add('12', 'C-147: Leistungssignal je Einheit aus Expositionen', {
  history: H.map((x) => `${x.sessionId} ${x.performedOn}: ${x.sets.map((s) => `${s.reps}×${s.load} kg @RIR ${s.rir}`).join(' | ')}`),
  signals: ['a', 'b'].map((sid) => { const s = TE.sessionPerformanceSignal(sid, H, '2026-12-13'); return { sessionId: sid, signal: s.signal, tracks: s.tracks.map((t) => ({ signal: t.signal, reps: t.reps ?? null, prevReps: t.prevReps ?? null })) }; }),
  note: 'a: weniger Wdh. bei gleicher Last ohne höhere Reserve → Abfall. b: Vergleich nur mit der unmittelbar vorherigen Einheit a (gleich viele Wdh.) → kein Abfall.',
});

for (const s of scenarios) writeFileSync(join(out, `${s.id}.json`), JSON.stringify(s, null, 2) + '\n');
writeFileSync(join(out, 'README.md'), ['# P6 synthetische Beispiele', '', 'Simulierter Katalog, simulierte KI-Antworten, erfundene Daten, keine Freigabe. Erzeugt mit scripts/p6-examples.mjs (deterministisch).', '', ...scenarios.map((s) => `- ${s.id}.json: ${s.title}`), ''].join('\n'));
console.log(`${scenarios.length} Beispiele → ${out}`);
