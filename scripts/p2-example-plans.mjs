// P2: erzeugt synthetische Beispielpläne mit dem SIMULIERTEN Testkatalog (keine Fachprüfung, nicht freigegeben).
// Aufruf: node scripts/p2-example-plans.mjs <Ausgabeordner>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from '../tests/fixtures/training-engine/sim-db.mjs';

const out = process.argv[2];
if (!out) { console.error('Ausgabeordner fehlt'); process.exit(2); }
mkdirSync(out, { recursive: true });
const db = simulatedDb();
const noEx = { exerciseIds: [], familyIds: [], unresolved: [] };
const base = (o) => ({ accountRef: 'synthetic', goal: 'hypertrophy', experience: 'intermediate', daysPerWeek: 3, sessionMinutes: 60,
  equipment: { location: 'gym', home: [] }, exclusions: noEx, safety: { decisionRef: 'synthetic', released: true }, ...o });
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

// Synthetische bestätigte Historie für das Erfahrenen-Szenario (nur zur Demonstration der Lastübernahme).
const LOAD_BY_SEM = { total_external: 60, per_hand: 20, machine_displayed: 50 };
function historyFor(plan) {
  const exposures = [];
  for (const e of plan.sessions.flatMap((s) => s.exercises)) {
    const ex = db.byId(e.exerciseId);
    if (!e.compound || !['total_external', 'per_hand', 'machine_displayed'].includes(ex.load.semantics)) continue;
    const protocol = { exerciseId: ex.exerciseId, variantVersion: 1, equipmentInstance: 'default', loadSemantics: ex.load.semantics, unit: ex.load.unit, sideContext: ex.movement.sideMode,
      protocolVersion: TE.POLICY_VERSION, sets: e.sets, targetKind: 'reps', repMin: e.repRange[0], repMax: e.repRange[1], targetRir: e.targetRir, restSec: e.restSec, orderSlot: e.slotId };
    exposures.push({ exposureId: 'sim-' + ex.exerciseId + '-2026-12-08', performedOn: '2026-12-08', kind: 'regular', status: 'completed', protocol,
      sets: Array.from({ length: e.sets }, (_, i) => ({ kind: 'work', reps: e.repRange[0], load: LOAD_BY_SEM[ex.load.semantics], rir: 3, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: i === 0 ? null : e.restSec, failure: false })) });
  }
  return { asOf: '2026-12-13', exposures };
}

const scenarios = [
  ['01_anfaenger_studio_3_tage', 'Anfänger, Studio, 3 Tage à 60 min, allgemeine Fitness', base({ experience: 'beginner', goal: 'general_fitness', trainingDays: [0, 2, 4] })],
  ['02_erfahren_kraft_4_tage', 'Erfahren, Maximalkraft, 4 Tage à 90 min, mit synthetischer Historie', null],
  ['03_hypertrophie_5_tage', 'Fortgeschritten, Hypertrophie, 5 Tage à 60 min', base({ daysPerWeek: 5, trainingDays: [0, 1, 2, 4, 5] })],
  ['04_hypertrophie_2_tage', 'Fortgeschritten, Hypertrophie, 2 Tage à 75 min', base({ daysPerWeek: 2, sessionMinutes: 75, trainingDays: [1, 4] })],
  ['05_fitness_4_tage_schwerpunkt', 'Allgemeine Fitness, 4 Tage à 60 min, Schwerpunkt Schultern', base({ goal: 'general_fitness', daysPerWeek: 4, sessionMinutes: 60, preferences: { priorityGroups: ['shoulders'] } })],
  ['05b_schwerpunkt_konflikt', 'Allgemeine Fitness, 4 Tage à 50 min, Schwerpunkt Rücken und Schultern (Schwerpunkt-Übungen werden nicht gekürzt)', base({ goal: 'general_fitness', daysPerWeek: 4, sessionMinutes: 50, preferences: { priorityGroups: ['back', 'shoulders'] } })],
  ['06_heim_kurzhantel_bank_band', 'Zuhause mit Kurzhanteln, Bank, Band, 4 Tage à 60 min', base({ daysPerWeek: 4, equipment: { location: 'home', home: ['db', 'bench', 'band'] } })],
  ['07_eingeschraenkt_band_stange', 'Zuhause nur Band und Klimmzugstange, 3 Tage à 60 min', base({ equipment: { location: 'home', home: ['band', 'bar'] } })],
  ['08_kurzes_budget_40', 'Kurzes Zeitbudget: 3 Tage à 40 min', base({ sessionMinutes: 40 })],
  ['09_hartes_limit_45', 'Hartes Zeitlimit 45 min (langes Szenario muss passen), 3 Tage', base({ sessionMinutes: 45, hardLimitMinutes: 45 })],
  ['10_konflikt_30_min', 'Zeitkonflikt: 3 Tage à 30 min', base({ sessionMinutes: 30 })],
  ['11_nur_koerpergewicht', 'Nur Körpergewicht, 3 Tage (fehlendes Zugmuster)', base({ equipment: { location: 'bodyweight', home: [] } })],
  ['12_kraftausdauer_ausschluss', 'Lokale Kraftausdauer, 3 Tage à 60 min, Ausschluss Familie Kniebeuge und Bankdrücken (IDs)', base({ goal: 'local_endurance', exclusions: { exerciseIds: ['sim.bench_press_barbell'], familyIds: ['sim.back_squat'], unresolved: [] } })],
];
const strReq = base({ goal: 'max_strength', experience: 'experienced', daysPerWeek: 4, sessionMinutes: 90, trainingDays: [0, 1, 3, 4] });
scenarios[1][2] = { ...strReq, history: historyFor(TE.buildWeekPlan(strReq, db)) };

const fmtLoad = (l) => l.mode === 'absolute' ? `${l.value} ${l.unit} (Historie ${l.referenceDate})` : l.mode === 'calibrate' ? 'kalibrieren (keine kg-Vorgabe)' : l.mode;
const fmtWarm = (w) => w.class + (w.sets.length ? ': ' + w.sets.map((s) => (s.loadRange ? `${s.loadRange[0]}–${s.loadRange[1]} ${s.unit}` : 'ohne kg') + ` × ${s.reps}`).join(', ') : '');
const index = ['# P2 – synthetische Beispielpläne', '', 'Erzeugt mit dem **simulierten** Testkatalog (`sim.`-IDs, provenance.simulated). Keine fachliche Prüfung, keine Empfehlung, nicht freigegeben (`releasable:false`).', ''];
for (const [file, title, req] of scenarios) {
  const p = TE.buildWeekPlan(req, db);
  writeFileSync(join(out, file + '.json'), JSON.stringify({ title, request: req, result: p }, null, 2) + '\n');
  const md = [`# ${title}`, '', `Ergebnis: **${p.code}**${p.split ? `, Split **${p.split.id}**` : ''}. Kandidaten: ${(p.splitRanking || []).map((r) => `${r.splitId} (${r.feasible ? 'zulässig' : 'unzulässig'}, Reparaturen ${r.rankKey.repairs})`).join('; ')}`, ''];
  if (p.options) md.push('Optionen: ' + p.options.map((o) => o.option + (o.minutesNeededTypical ? ` (typisch ${o.minutesNeededTypical} min, lang ${o.minutesNeededLong} min)` : '') + (o.patterns ? ` (${o.patterns.join(', ')})` : '')).join('; '), '');
  for (const s of p.sessions || []) {
    md.push(`## ${s.weekday !== null ? WD[s.weekday] + ' – ' : `Einheit ${s.index + 1} – `}${s.type}`, '', `Dauer kurz/typisch/lang: ${s.timeline.minutes.short}/${s.timeline.minutes.typical}/${s.timeline.minutes.long} min · Budget: ${s.budget.status}${s.repairs.length ? ' · Reparaturen: ' + s.repairs.map((r) => r.action).join(', ') : ''}${s.missingSlots.length ? ' · nicht besetzt: ' + s.missingSlots.map((m) => m.slotId).join(', ') : ''}`, '',
      '| # | Übung | Rolle | Sätze × Wdh. | Ziel-RIR | Pause | Last | Aufwärmen |', '|---|---|---|---|---|---|---|---|');
    for (const e of s.exercises) md.push(`| ${e.order + 1} | ${e.name} (\`${e.exerciseId}\`) | ${e.role} | ${e.sets} × ${e.repRange[0]}–${e.repRange[1]} | ${e.targetRir} | ${e.restSec} s | ${fmtLoad(e.load)} | ${fmtWarm(e.warmup)} |`);
    md.push('');
  }
  if (p.volume) md.push('Wochenvolumen (direkt/indirekt, Rohsätze): ' + Object.entries(p.volume.byGroup).map(([k, v]) => `${k} ${v.direct}/${v.indirect}`).join(', ') + ` · Status ${p.volume.status}`, '');
  writeFileSync(join(out, file + '.md'), md.join('\n') + '\n');
  index.push(`- [${title}](${file}.md): ${p.code}${p.split ? ', ' + p.split.id : ''}`);
}
writeFileSync(join(out, 'README.md'), index.join('\n') + '\n');
console.log(index.slice(4).join('\n'));
