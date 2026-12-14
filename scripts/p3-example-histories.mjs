// P3: synthetische Trainingsverläufe → Progressionsentscheidungen mit Begründung.
// Nur simulierter Katalog (sim.-IDs), alle Daten erfunden, keine Fachprüfung, keine Freigabe.
// Aufruf: node --import ./tests/setup/register.mjs scripts/p3-example-histories.mjs <Ausgabeordner>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from '../tests/fixtures/training-engine/sim-db.mjs';

const out = process.argv[2];
if (!out) { console.error('Ausgabeordner fehlt'); process.exit(2); }
mkdirSync(out, { recursive: true });
const db = simulatedDb();
const SAFE = { released: true, profileConfirmed: true, painOrWarning: false, excluded: false };
const P = { exerciseId: 'sim.bench_press_barbell', variantVersion: 1, equipmentInstance: 'studio-stange-1', loadSemantics: 'total_external', unit: 'kg', sideContext: 'bilateral',
  protocolVersion: 'proto-1', sets: 3, targetKind: 'reps', repMin: 8, repMax: 12, targetRir: 2, rirMin: 2, restSec: 120, orderSlot: 'hpush' };
const LOADS = { unit: 'kg', values: [50, 52.5, 55, 57.5, 60, 62.5, 65, 67.5, 70], confirmed: true };
let n = 0;
const ex = (date, reps, load = 60, so = {}, o = {}, proto = P) => ({ exposureId: `sim-${++n}`, performedOn: date, kind: 'regular', status: 'completed', revision: 1, protocol: { ...proto, ...(o.protocol || {}) },
  sets: reps.map((r, i) => ({ kind: 'work', reps: r, load, rir: 2, rirConfidence: 'medium', technique: 'confirmed', pain: 'none_confirmed', restSec: i === 0 ? null : proto.restSec, failure: false, ...(typeof so === 'function' ? so(i) : so) })),
  ...Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'protocol')) });
const ctx = (exposures, asOf, o = {}) => ({ safety: SAFE, protocol: P, exposures, availableLoads: LOADS, asOf, programPhase: 'regular', planVersion: 'plan-1', ...o });
const short = (r) => ({ decision: r.decision, codes: r.codes, explanation: r.explanation, proposal: r.proposal || null, lowerLoadOption: r.lowerLoadOption || null, repOption: r.repOption || null, calibration: r.calibration || null, reentry: r.reentry || null });
const fmtEx = (x) => `${x.performedOn} · ${x.kind}/${x.status} · ${x.sets.map((s) => `${s.reps}×${s.load}${x.protocol.unit === 'none' ? '' : ' ' + x.protocol.unit} @RIR ${s.rir ?? '–'}${s.rirAtLeast ? '+' : ''}${s.pain !== 'none_confirmed' ? ' Schmerz:' + s.pain : ''}${s.technique !== 'confirmed' ? ' Technik:' + s.technique : ''}${s.failure ? ' Versagen' : ''}`).join(' | ')}`;

/** Verlauf, an dem nach jeder Einheit die Empfehlung berechnet wird. */
function timeline(exposures, o = {}) {
  const steps = [];
  for (let i = 1; i <= exposures.length; i++) {
    const asOf = exposures[i - 1].performedOn;
    const r = TE.recommendProgression(ctx(exposures.slice(0, i), asOf, o), db);
    steps.push({ after: fmtEx(exposures[i - 1]), ...short(r) });
  }
  return steps;
}
const scenarios = [];
const add = (id, title, data) => scenarios.push({ id, title, ...data });

// 01 Erfolgreiche Steigerungen: Wiederholungen aufbauen, zweimal oben → Vorschlag, bestätigt, neue Last, erneut aufbauen.
{
  const h1 = [ex('2026-11-02', [10, 9, 8]), ex('2026-11-05', [11, 10, 9], 60, { rir: 3 }), ex('2026-11-09', [12, 11, 10], 60, { rir: 3 }), ex('2026-11-12', [12, 12, 12]), ex('2026-11-16', [12, 12, 12])];
  const c = ctx(h1, '2026-11-16'); const prop = TE.recommendProgression(c, db); const acc = TE.applyProposal(prop, c, 'accept', db);
  const h2 = [...h1, ex('2026-11-19', [9, 9, 8], 62.5), ex('2026-11-23', [11, 10, 9], 62.5, { rir: 3 }), ex('2026-11-26', [12, 12, 12], 62.5), ex('2026-11-30', [12, 12, 12], 62.5)];
  add('01_erfolgreiche_steigerung', 'Erfolgreiche Steigerung (Double Progression, zwei Zyklen)', { steps: timeline(h2), acceptance: acc });
}
// 02 Stagnation
{
  const d = ['2026-11-15', '2026-11-19', '2026-11-23', '2026-11-27', '2026-12-01', '2026-12-09'];
  const h = d.map((x) => ex(x, [10, 10, 10]));
  add('02_stagnation', 'Stagnierende Leistung: 6 gleiche Einheiten über 24 Tage', { steps: timeline(h).slice(-1), trend: TE.trendAssessment(h, P, '2026-12-13'), signal: TE.adaptiveSignal(TE.recommendProgression(ctx(h, '2026-12-13'), db), TE.trendAssessment(h, P, '2026-12-13')) });
  const up = d.map((x, i) => ex(x, [[9, 9, 9], [9, 9, 9], [10, 9, 9], [10, 10, 10], [11, 10, 10], [11, 11, 10]][i]));
  add('02b_verbesserung', 'Beobachtete Verbesserung (zum Vergleich)', { trend: TE.trendAssessment(up, P, '2026-12-13') });
}
// 03 Unterbrechung und Wiedereinstieg
{
  const h = [ex('2026-10-20', [12, 12, 12]), ex('2026-10-24', [12, 12, 11])];
  const r = TE.recommendProgression(ctx(h, '2026-12-13'), db);
  add('03_unterbrechung_wiedereinstieg', 'Trainingsunterbrechung 50 Tage → Kalibrierung, Wiedereinstieg nur als bestätigungspflichtige Option', { steps: [{ after: 'Abfrage am 2026-12-13 (letzte Einheit 2026-10-24)', ...short(r) }],
    phase: [TE.transitionPhase('paused', 'regular'), TE.transitionPhase('reentry_proposed', 'reentry'), TE.transitionPhase('reentry_proposed', 'reentry', { userConfirmed: true })],
    preview: TE.reducedSessionPreview('reentry', [{ exerciseId: P.exerciseId, sets: 3, rirRange: [2, 3], restSec: 120 }]) });
}
// 04–07 Begründete Sperren
add('04_sperre_schmerz', 'Sperre: Schmerz im letzten Satz', { steps: timeline([ex('2026-12-08', [12, 12, 12]), ex('2026-12-11', [12, 12, 12], 60, (i) => (i === 2 ? { pain: 'present' } : {}))]).slice(-1) });
add('05_sperre_schmerz_unbekannt', 'Schmerzangabe fehlt plus weitere Fehler: nichts wird verdeckt', { steps: timeline([ex('2026-12-11', [12, 12], 60, { pain: 'unknown', technique: 'not_ok', failure: true, rir: 0 })]) });
add('06_technik_problem', 'Technik nicht sauber → Last überprüfen, niedrigere Stufe nur nach Bestätigung', { steps: timeline([ex('2026-12-11', [12, 12, 12], 60, { technique: 'not_ok' })]) });
add('07_ungeklaerte_sicherheit', 'Sicherheitsprofil nicht bestätigt → keine automatische Steigerung', { steps: [{ after: 'zwei Top-Einheiten', ...short(TE.recommendProgression(ctx([ex('2026-12-08', [12, 12, 12]), ex('2026-12-11', [12, 12, 12])], '2026-12-13', { safety: { ...SAFE, profileConfirmed: false } }), db)) }] });
// 08/09 Gewichtsstufen
{
  const DB = { ...P, exerciseId: 'sim.bench_press_dumbbell', loadSemantics: 'per_hand' };
  const h = [ex('2026-12-08', [12, 12, 12], 10, {}, {}, DB), ex('2026-12-11', [12, 12, 12], 10, {}, {}, DB)];
  add('08_stufe_zu_gross', 'Kurzhanteln 10 → 12 kg je Hand (+20 %) → keine Steigerung, Wiederholungen/Variante', { steps: [{ after: 'zwei Top-Einheiten', ...short(TE.recommendProgression({ ...ctx(h, '2026-12-13'), protocol: DB, availableLoads: { unit: 'kg', values: [8, 10, 12], confirmed: true } }, db)) }] });
  add('09_geraetelimit', 'Höchste verfügbare Stufe erreicht', { steps: [{ after: 'zwei Top-Einheiten', ...short(TE.recommendProgression(ctx([ex('2026-12-08', [12, 12, 12], 70), ex('2026-12-11', [12, 12, 12], 70)], '2026-12-13'), db)) }] });
}
add('10_unterleistung', 'Untere Grenze verfehlt → Last überprüfen, nächste niedrigere Stufe als Option', { steps: timeline([ex('2026-12-11', [7, 7, 6])]) });
add('11_jüngere_einheit_unvollstaendig', 'Jüngere unvollständige Einheit wird nicht übersprungen', { steps: timeline([ex('2026-12-05', [12, 12, 12]), ex('2026-12-08', [12, 12, 12]), ex('2026-12-11', [12, 12])]).slice(-1) });
{
  const BW = { ...P, exerciseId: 'sim.pushup', loadSemantics: 'bodyweight', unit: 'none' };
  add('12_koerpergewicht', 'Körpergewicht: obere Grenze erreicht → Variante prüfen, nie kg-Prozent', { steps: [{ after: 'zwei Top-Einheiten', ...short(TE.recommendProgression({ ...ctx([ex('2026-12-08', [12, 12, 12], 0, {}, {}, BW), ex('2026-12-11', [12, 12, 12], 0, {}, {}, BW)], '2026-12-13'), protocol: BW }, db)) }] });
}
// 13 Bestätigung
{
  const h = [ex('2026-12-08', [12, 12, 12]), ex('2026-12-11', [12, 12, 12])]; const c = ctx(h, '2026-12-13');
  const p = TE.recommendProgression(c, db);
  const corrected = [h[0], { ...h[1], revision: 2, sets: h[1].sets.map((s, i) => (i === 2 ? { ...s, reps: 11 } : s)) }];
  add('13_bestaetigung', 'Nutzerbestätigung: annehmen, ablehnen, veralteter Vorschlag', { steps: [{ after: 'zwei Top-Einheiten', ...short(p) }],
    choices: { accept: TE.applyProposal(p, c, 'accept', db), reject: TE.applyProposal(p, c, 'reject', db), staleAfterCorrection: TE.applyProposal(p, { ...c, exposures: corrected }, 'accept', db), staleAfterSafetyChange: TE.applyProposal(p, { ...c, safety: { ...SAFE, excluded: true } }, 'accept', db) } });
}
// 14 Bestleistungen
{
  const h = [ex('2026-11-20', [10, 9, 8]), ex('2026-11-24', [12, 11, 10]), ex('2026-11-28', [8, 8, 8], 62.5), ex('2026-12-02', [12, 12, 12], 80, {}, { kind: 'deload' }), ex('2026-12-06', [10, 10, 9], 62.5)];
  add('14_bestleistungen', 'Persönliche Bestleistungen (nur reguläre, saubere Sätze; kein 1RM)', { personalBests: TE.personalBests(h, P), series: TE.comparableSeries(h, P, '2026-12-13'), e1rm: TE.estimateE1rm(h[0].sets[0], {}) });
}
// 15 Deload-Kandidat (P4-Schnittstelle)
{
  const s = (id, d) => ({ sessionId: id, performedOn: d, mode: 'regular', status: 'completed', performanceDrop: true, alternativeExplanation: 'none', painOrSafetyEvent: false });
  const c = (id) => ({ sessionId: id, phase: 'post', recordedAt: '2026-12-10T20:00:00Z', unusualFatigueWithFunctionImpact: true });
  add('15_entlastung_kandidat', 'Entlastungskandidat (nur Option, Vorschau, keine automatische Änderung)', { candidate: TE.deloadCandidate([s('a', '2026-12-05'), s('b', '2026-12-10')], [c('a'), c('b')], '2026-12-13'),
    preview: TE.reducedSessionPreview('deload', [{ exerciseId: P.exerciseId, sets: 3, rirRange: [2, 3], restSec: 120 }]), load: TE.trainingLoadSummary([ex('2026-12-05', [12, 12, 12]), ex('2026-12-10', [10, 9, 8])], '2026-12-01', '2026-12-13') });
}

const index = ['# P3 – synthetische Trainingsverläufe', '', 'Simulierter Katalog (`sim.`-IDs), erfundene Daten, keine Fachprüfung, `PROGRESSION_RELEASED=false`. Jede Laständerung braucht eine Nutzerbestätigung.', ''];
for (const sc of scenarios) {
  writeFileSync(join(out, sc.id + '.json'), JSON.stringify(sc, null, 2) + '\n');
  const md = [`# ${sc.title}`, ''];
  for (const st of sc.steps || []) {
    md.push(`- Nach ${st.after}`, `  - **${st.decision}**${st.codes.length ? ' (' + st.codes.join(', ') + ')' : ''}`, ...st.explanation.map((t) => `  - ${t}`));
    if (st.proposal) md.push(`  - Vorschlag: ${st.proposal.currentLoad} → ${st.proposal.nextLoad} ${st.proposal.unit} (+${st.proposal.deltaPct.toFixed(2)} %), Bestätigung nötig`);
    if (st.lowerLoadOption) md.push(`  - Option niedrigere Last: ${st.lowerLoadOption.load ?? 'keine Stufe'} (nur nach Bestätigung)`);
    if (st.repOption) md.push(`  - Wiederholungsziel nächste Einheit: ${st.repOption.sets.map((s) => s.targetReps).join('/')}`);
  }
  if (sc.trend) md.push('', `Trend: **${sc.trend.code}**, automatische Änderung: ${sc.trend.automaticChange}`);
  if (sc.acceptance) md.push('', `Bestätigung nach Zyklus 1: ${sc.acceptance.code} → nächste geplante Last ${sc.acceptance.nextPlannedLoad} kg`);
  if (sc.choices) md.push('', ...Object.entries(sc.choices).map(([k, v]) => `- ${k}: ${v.code}${v.nextPlannedLoad !== undefined ? ', nächste Last ' + v.nextPlannedLoad : ''}`));
  if (sc.phase) md.push('', 'Phasenwechsel: ' + sc.phase.map((p) => p.code || (p.ok ? 'OK' : '')).join('; '));
  if (sc.preview) md.push('', 'Vorschau (nicht angewendet): ' + sc.preview.items.map((i) => `${i.sets} Sätze, RIR ${i.rirRange.join('–')}, Pause ${i.restSec} s, Last automatisch: ${i.load.automatic}`).join('; '));
  if (sc.personalBests) md.push('', 'Last je Wiederholungszahl: ' + Object.entries(sc.personalBests.loadByReps).map(([r, v]) => `${r} Wdh. ${v.load} kg`).join(', '), `Bestes Volumen: ${sc.personalBests.bestVolumeLoad.value} kg·Wdh.`, `Hinweis: ${sc.personalBests.label}`, `e1RM: ${sc.e1rm.code}`);
  if (sc.candidate) md.push('', `Entlastungskandidat: ${sc.candidate.candidate} (${sc.candidate.code}, Bestätigung nötig: ${sc.candidate.requiresUserConfirmation}), Belastungs-Score: ${sc.load.score}`);
  writeFileSync(join(out, sc.id + '.md'), md.join('\n') + '\n');
  index.push(`- [${sc.title}](${sc.id}.md)`);
}
writeFileSync(join(out, 'README.md'), index.join('\n') + '\n');
console.log(index.slice(4).join('\n'));
