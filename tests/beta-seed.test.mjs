// Beta – synthetische Testdaten (js/beta-seed.js) und Flag-Profil (release/beta-flags.json). Rein lokal, keine KI, kein Netz.
import { test } from 'node:test';
import { repoFlag } from './setup/release-profile.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as TE from '../js/training-engine/index.js';
import { simulatedDb } from '../js/p6-preview/sim-catalog.js';
import { buildBetaState, buildCleanState, seedEnginePlan, SEED_WEEKS } from '../js/beta-seed.js';

const NOW = Date.UTC(2026, 11, 14, 10);

test('BETA-SEED-01 Testdaten: 8 Wochen Training zum Standardplan, Gewicht, Ernährung, Supplemente; keine Sicherheitsangaben; deterministisch', () => {
  const s = buildBetaState({ now: NOW, current: { profile: { gender: 'female' } } });
  assert.deepEqual(buildBetaState({ now: NOW, current: { profile: { gender: 'female' } } }), s);
  assert.equal(s.betaSeed.synthetic, true); assert.equal(s.profile.gender, 'female');
  assert.equal(s.week.filter(Boolean).length, 5);
  assert.ok(s.sessions.length >= 5 * SEED_WEEKS && s.sessions.length <= 5 * (SEED_WEEKS + 1));
  assert.ok(s.sessions.every((x) => x.end < NOW && x.entries.length && x.entries.every((e) => s.exercises[e.exId])));
  assert.ok(s.sessions.every((x) => x.entries.every((e) => (s.exercises[e.exId].type === 'cardio' ? e.cardio.done && e.cardio.min > 0 : e.sets.every((z) => z.done && z.r > 0)))));
  assert.ok(s.bodyweight.length >= 15 && s.nutrition.log.length === 42 && s.supps.length && Object.keys(s.suppLog).length === 14);
  for (const k of ['safety', 'confirmedAt']) assert.equal(s.nutrition.profile[k], undefined, k);
  for (const k of ['safetyCheck', 'healthHistory', 'safetyWarnings']) assert.equal(s[k], undefined, k);
  assert.equal(s.nutrition.targets.source, 'manual');
  const c = buildCleanState({ now: NOW });
  assert.equal(c.sessions.length, 0); assert.equal(c.setupDone, true); assert.equal(c.betaSeed, undefined); assert.equal(c.days.length, 5);
});

test('BETA-SEED-02 Engine: Plan aus dem simulierten Katalog, gültige Expositionen, Progression zeigt Steigerung und Halten', () => {
  const s = buildBetaState({ now: NOW });
  const db = simulatedDb();
  assert.equal(s.azmEngine.plan.ok, true); assert.equal(s.azmEngine.plan.simulated, true);
  assert.deepEqual(JSON.parse(JSON.stringify(seedEnginePlan(db))), s.azmEngine.plan);
  for (const x of s.azmEngine.exposures) assert.deepEqual(TE.validateExposure(x), [], x.exposureId);
  const decisions = new Set();
  for (const ss of s.azmEngine.plan.sessions) for (const e of ss.exercises) {
    const xs = s.azmEngine.exposures.filter((x) => x.protocol.exerciseId === e.exerciseId);
    assert.ok(xs.length >= SEED_WEEKS - 1, e.exerciseId);
    const step = db.byId(e.exerciseId).load.legacyUiStep || 2.5;
    const values = []; for (let v = step; v <= 300; v += step) values.push(Math.round(v * 1000) / 1000);
    decisions.add(TE.recommendProgression({ safety: { released: true, profileConfirmed: true, painOrWarning: false, excluded: false }, protocol: xs[0].protocol, exposures: xs,
      availableLoads: { unit: 'kg', values, confirmed: true }, asOf: '2026-12-14', programPhase: 'regular', planVersion: '1' }, db).decision);
  }
  assert.ok(decisions.has('PROPOSE_LOAD_INCREASE') && decisions.has('HOLD'), [...decisions].join());
});

test('BETA-SEED-03 Flag-Profil: nur bekannte Konstanten, je Wert eine Begründung, Repo-Dateien bleiben false, Freigabe-Schalter aus', () => {
  const prof = JSON.parse(readFileSync(new URL('../release/beta-flags.json', import.meta.url), 'utf8'));
  for (const [file, vals] of Object.entries(prof)) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const consts = [...src.matchAll(/^export const (\w+) = (true|false);/gm)];
    assert.ok(consts.length, file);
    for (const [, k, v] of consts) assert.equal(v, String(repoFlag(file, k)), `${file}: ${k} muss im Repo dem aktiven Stand entsprechen`);
    const keys = Object.keys(vals).filter((k) => !k.startsWith('_'));
    assert.deepEqual(keys.sort(), consts.map((m) => m[1]).sort(), `${file}: alle Konstanten genau einmal`);
    for (const k of keys) { assert.equal(typeof vals[k], 'boolean'); assert.ok(typeof vals._why[k] === 'string' && vals._why[k].length > 20, `${file}: _why.${k}`); }
  }
  assert.equal(prof['js/beta-config.js'].BETA_TOOLS, true);
  assert.equal(prof['js/p02-dev-config.js'].SERVER_SYNC_V2, true);
  for (const k of ['SAFETY_SERVER_SYNC', 'NUTRITION_CHECK_TRANSMIT', 'PROFILE_DIGEST_TRANSMIT']) assert.equal(prof['js/p02-dev-config.js'][k], false, k);
  assert.equal(prof['js/safety-dev-config.js'].SAFETY_STORE_INTEGRATION, true);
  // Freigaben, die das Profil nie berührt: echte KI im Kern bleibt aus.
  assert.match(readFileSync(new URL('../js/training-engine/ai-interface.js', import.meta.url), 'utf8'), /AI_CALLS_ENABLED = false/);
});
