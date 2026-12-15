// Phase 3.2: Konsistenz der Gesundheitsangaben zwischen KI-Trainingsplan, Bedarfsrechner und Ernährungsplan,
// frühere Schlauchmagen-Angaben, Lebensmittelallergien, manuelle Zielwerte, Zusammenführung der Nutzerdaten
// und Serverprüfung (ohne echten KI-Aufruf).
import { blockViolations } from '../supabase/functions/generate-plan/azm-safety-core.generated.js';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import { mod, call, reset, anthropic, supa } from './setup/edge.mjs';

const NR = await import('../js/nutrition-rules.js');
const HC = await import('../js/health-consistency.js');
const S = await import('../js/store.js');
const F = await import('../js/nutrition.js');
const M = await import('../js/mealplan.js');
const AI = await import('../js/aiplan.js');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10);
const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false };
const adult = (over = {}) => ({ sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'keep', ...over });
const nprof = (over = {}, safety = {}) => ({ ...adult(), ...over, at: NOW - DAY, safety: { ...NONE, confirmedAt: NOW - DAY, ...safety } });
const check = (st) => HC.checkHealthConsistency(HC.healthSources(st), NOW);
const codes = (r) => r.findings.map((x) => x.code).sort();
const mealBody = (over = {}) => ({ kind: 'meal', version: 2, profile: adult(), safety: { ...NONE, confirmed: true }, foodAllergy: false, diet: 'all', meals: 4, effort: 'normal', extra: '', ...over });
const ALL = { sex: true, ageGroup: true, pregnancy: true, pains: true, equipment: true };
const training = (over = {}) => ({ sex: 'f', age: '30', goal: 'tone', focus: 'balanced', phase: 'none', level: 'beginner', days: ['Montag'], minutes: 45, equipment: 'gym', cardio: 'none', pains: [], extra: '', confirmed: { ...ALL }, ...over });
async function rejected(body, status, code) {
  if (body && (body.kind === 'meal' || body.kind === 'recipe')) {
    // Ernährung/Rezept: unverändert direkt über HTTP.
    const r = await call(body);
    assert.equal(r.status, status, JSON.stringify(r.json));
    assert.equal(r.json.code, code);
    assert.equal(anthropic.calls.length, 0, 'kein KI-Aufruf');
    assert.equal(supa.usage, 0, 'nichts gezählt');
    return r;
  }
  // GEÄNDERT in P0.1b.2 (B03): HTTP-Antwort kommt zuerst vom Safety-Gate (einheitlicher safety-Vertrag, 409/422).
  // Status und Code der bisherigen v2-Prüfung werden direkt an der unveränderten Prüffunktion festgehalten.
  const v = mod.validateTrainingRequest(body);
  const old = v.ok ? mod.assessSafety(v.input) : v;
  assert.equal(old.ok, false, 'bisherige Prüfung lehnt ab');
  assert.equal(old.status, status, JSON.stringify(old));
  assert.equal(old.code, code);
  const r = await call(body);
  assert.ok([409, 422].includes(r.status), JSON.stringify(r.json));
  assert.equal(r.json.safety.blocked, true);
  assert.deepEqual(blockViolations(r.status, r.json), []);
  assert.equal(anthropic.calls.length, 0, 'kein KI-Aufruf');
  assert.equal(supa.usage, 0, 'nichts gezählt');
  r.old = old;
  return r;
}

beforeEach(() => {
  reset();
  for (const k of ['aiPlanAnswers', 'mealPlanAnswers', 'mealPlan', 'healthHistory']) delete S.state[k];
  S.state.nutrition = { profile: null, targets: null, log: [], favorites: [] };
  S.state.bodyweight = [];
});

// ---------- Alter ----------
test('unterschiedliche Altersangaben in Trainings- und Ernährungsprofil werden als Widerspruch gemeldet', () => {
  const r = check({ aiPlanAnswers: { age: '18' }, nutrition: { profile: nprof({ age: 45 }) } });
  assert.deepEqual(codes(r), ['AGE_MISMATCH']);
  assert.equal(r.items.age, 'contradiction');
  assert.deepEqual(r.findings[0].contexts, ['meal', 'calc', 'training']);
  // passend: kein Befund; Gruppengrenzen exakt
  for (const [g, a] of [['u18', 17], ['18', 18], ['18', 29], ['30', 30], ['45', 59], ['60', 60], ['60', 99]]) {
    assert.deepEqual(codes(check({ aiPlanAnswers: { age: g }, nutrition: { profile: nprof({ age: a }) } })), [], `${g}/${a}`);
  }
  assert.deepEqual(codes(check({ aiPlanAnswers: { age: 'u18' }, nutrition: { profile: nprof({ age: 18 }) } })), ['AGE_MISMATCH']);
  // aus einer Gruppe wird nie ein genaues Alter abgeleitet
  assert.equal(HC.ageGroupOf(null), null);
  assert.equal(HC.ageGroupOf(29.5), null);
  assert.equal(HC.ageGroupOf(29), '18');
});

test('veraltete Profilinformationen: Alter älter als ein Jahr muss neu bestätigt werden, Zeitablauf macht nichts unbedenklich', () => {
  const old = nprof({}, { pregnant: true });
  old.at = NOW - 366 * DAY; old.safety.confirmedAt = NOW - 800 * DAY;
  const r = check({ nutrition: { profile: old } });
  assert.deepEqual(codes(r), ['AGE_STALE']);
  assert.deepEqual(r.findings[0].contexts, ['meal']);
  assert.equal(r.items.age, 'stale');
  assert.equal(r.items.pregnancy, 'confirmed', 'Schwangerschaft bleibt bestehen, auch wenn sie lange zurückliegt');
  const fresh = nprof(); fresh.at = NOW - 364 * DAY;
  assert.deepEqual(codes(check({ nutrition: { profile: fresh } })), []);
  // Profil ohne Zeitstempel (vor v1.68): unklar, nicht „bestätigt“
  const noAt = nprof(); delete noAt.at;
  assert.equal(check({ nutrition: { profile: noAt } }).items.age, 'unclear');
});

// ---------- Schwangerschaft ----------
test('Schwangerschaft nur im Trainingsprofil', () => {
  const r = check({ aiPlanAnswers: { sex: 'f', phase: 'pregnant' }, nutrition: { profile: nprof({ sex: 'f' }) } });
  assert.deepEqual(codes(r), ['PREGNANCY_MISMATCH']);
  assert.equal(r.items.pregnancy, 'contradiction');
  // Bedarfsrechner noch nicht ausgefüllt: kein Widerspruch, der Rechner schlägt „Schwangerschaft“ vor (Browser-Test)
  assert.deepEqual(codes(check({ aiPlanAnswers: { sex: 'f', phase: 'pregnant' } })), []);
});

test('Schwangerschaft nur im Ernährungsprofil', () => {
  const st = { aiPlanAnswers: { sex: 'f', phase: 'none' }, nutrition: { profile: nprof({ sex: 'f' }, { pregnant: true }) } };
  assert.deepEqual(codes(check(st)), ['PREGNANCY_MISMATCH']);
  // Trainingsprofil „Mann“ ohne Schwangerschaftsfrage: nicht verwerfen, im Training gezielt nachfragen
  const m = check({ aiPlanAnswers: { sex: 'm', phase: null }, nutrition: { profile: nprof({}, { pregnant: true }) } });
  assert.deepEqual(codes(m), ['PREGNANCY_NOT_ASKED']);
  assert.deepEqual(m.findings[0].contexts, ['training']);
  // „Mann“ mit „nicht zutreffend“ (früher bestätigt) gegen bestätigte Schwangerschaft: Widerspruch
  assert.deepEqual(codes(check({ aiPlanAnswers: { sex: 'm', phase: 'not_applicable' }, nutrition: { profile: nprof({}, { pregnant: true }) } })), ['PREGNANCY_MISMATCH']);
  // Geschlecht im Bedarfsrechner („m“ für die Formel) ist kein Widerspruch zur Schwangerschaft
  assert.deepEqual(codes(check({ nutrition: { profile: nprof({ sex: 'm' }, { pregnant: true }) } })), []);
});

test('widersprüchliche Schwangerschaftsangaben: nichts wird geändert, beide Werte bleiben', () => {
  const st = { aiPlanAnswers: { sex: 'f', phase: 'pregnant' }, nutrition: { profile: nprof({ sex: 'f' }) } };
  const before = JSON.stringify(st);
  check(st); HC.healthSources(st);
  assert.equal(JSON.stringify(st), before, 'Prüfung ändert keine Daten');
  // Geburt (Training) ist keine Stillzeit (Bedarfsrechner) und kein Widerspruch
  assert.deepEqual(codes(check({ aiPlanAnswers: { sex: 'f', phase: 'postpartum' }, nutrition: { profile: nprof({ sex: 'f' }) } })), []);
});

test('Server (Training): bestätigte Schwangerschaft bei „Mann“ wird berücksichtigt, unbestätigte abgelehnt – vor dem KI-Aufruf', async () => {
  let b = AI.buildRequest(training({ sex: 'm', goal: 'muscle', phase: 'pregnant', confirmed: { ...ALL, pregnancy: false } }));
  await rejected(b, 422, 'CONTRADICTION');
  b = AI.buildRequest(training({ sex: 'm', goal: 'muscle', phase: 'pregnant' }));
  const v = mod.validateTrainingRequest(b);
  assert.equal(v.ok, true, JSON.stringify(v.details));
  const s = mod.assessSafety(v.input);
  assert.equal(s.flags.pregnant, true);
  assert.ok(s.lines.some((x) => x.startsWith('SCHWANGER')));
  assert.ok(!s.lines.some((x) => x.includes('nicht zutreffend')));
  // „nicht zutreffend“ bei Mann bleibt wie bisher
  const ok = mod.assessSafety(mod.validateTrainingRequest(AI.buildRequest(training({ sex: 'm', goal: 'muscle', phase: 'not_applicable' }))).input);
  assert.ok(ok.lines.includes('Schwangerschaft/Geburt: nicht zutreffend'));
});

// ---------- Schlauchmagen ----------
test('frühere Schlauchmagen-Angabe ohne neues Sicherheitsprofil: historisch, muss bestätigt werden', () => {
  const st = { mealPlanAnswers: { diet: 'all', sleeve: true, portion: 150, kcal: 900, protein: 70 } };
  const r = check(st);
  assert.deepEqual(codes(r), ['BARIATRIC_HISTORY']);
  assert.equal(r.items.bariatric, 'historic');
  assert.deepEqual(r.findings[0].contexts, ['meal', 'calc']);
  // bestätigt „hatte keine“ ohne Prüfvermerk → Widerspruch; mit Prüfvermerk → erledigt; mit OP → bestätigt
  st.nutrition = { profile: nprof() };
  assert.deepEqual(codes(check(st)), ['BARIATRIC_MISMATCH']);
  st.nutrition.profile.safety.reviewed = { bariatric: NOW };
  assert.deepEqual(codes(check(st)), []);
  assert.equal(check({ ...st, nutrition: { profile: nprof({}, { bariatric: true }) } }).items.bariatric, 'confirmed');
  // fehlende Angabe ohne Hinweise: missing, nie „unbedenklich“
  assert.equal(check({}).items.bariatric, 'missing');
});

test('gespeicherter Schlauchmagen-Plan wird erkannt und dauerhaft protokolliert (auch wenn der Plan ersetzt wird)', () => {
  const st = { mealPlan: { name: 'Alt', sleeve: { portion: 150 }, createdAt: NOW - 30 * DAY, days: [] } };
  assert.deepEqual(codes(check(st)), ['BARIATRIC_HISTORY']);
  assert.equal(HC.rememberHistory(st, NOW), true);
  assert.equal(HC.rememberHistory(st, NOW), false, 'nur einmal');
  assert.deepEqual(st.healthHistory, [{ topic: 'bariatric', source: 'mealPlan.sleeve', at: NOW - 30 * DAY, seenAt: NOW }]);
  st.mealPlan = { name: 'Neu', days: [] }; // Plan ersetzt
  assert.deepEqual(codes(check(st)), ['BARIATRIC_HISTORY'], 'Hinweis geht nicht verloren');
  assert.ok(st.mealPlan && !st.mealPlan.sleeve);
});

test('Server: Schlauchmagen-Modus (15.12.): Phase nötig, erste 4 Wochen ohne Plan, danach kleine Portionen ohne Diagnose an die KI; Kochanleitung ohne Hinweis', async () => {
  await rejected(mealBody({ safety: { ...NONE, bariatric: true, confirmed: true } }), 400, 'INVALID_INPUT');
  await rejected(mealBody({ profile: { ...adult(), bariatricPhase: '0-1' }, safety: { ...NONE, bariatric: true, confirmed: true } }), 422, 'BARIATRIC_EARLY');
  const { validateMealRequest, buildMealPrompt } = await import('../supabase/functions/generate-plan/index.ts');
  const v = validateMealRequest(mealBody({ profile: { ...adult(), bariatricPhase: '3-6' }, safety: { ...NONE, bariatric: true, confirmed: true } }));
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.input.targets.kcal, 1000); assert.equal(v.input.smallPortions, true);
  const prompt = buildMealPrompt(v.input);
  assert.match(prompt, /sehr klein/); assert.ok(!/schlauch|bariatr|operation|OP\b/i.test(prompt), 'keine Diagnose an die KI');
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"minutes":10,"tools":[],"steps":["a"],"tips":""}' }] };
  const r = await call({ kind: 'recipe', title: 'Rührei', items: [{ name: 'Ei', grams: 60 }], sleeve: true });
  assert.equal(r.status, 200);
  assert.ok(!/schlauch/i.test(anthropic.calls[0].messages[0].content));
});

// ---------- Fehlende Bestätigungen ----------
test('fehlende Sicherheitsbestätigungen: Ernährungsplan wird vor dem KI-Aufruf abgelehnt', async () => {
  await rejected(mealBody({ safety: { ...NONE, confirmed: false } }), 422, 'MISSING_SAFETY_INFO');
  await rejected(mealBody({ foodAllergy: undefined }), 422, 'MISSING_SAFETY_INFO');
  await rejected(mealBody({ foodAllergy: 'nein' }), 422, 'MISSING_SAFETY_INFO');
  await rejected(mealBody({ foodAllergy: null }), 422, 'MISSING_SAFETY_INFO');
  // App: ohne beantwortete Allergiefrage geht null mit
  const prof = { ...adult(), safety: { ...NONE, confirmedAt: 1 } };
  assert.equal(M.buildMealRequest({ diet: 'all', meals: 4, effort: 'normal', confirmed: true }, prof).foodAllergy, null);
  // Prüfung meldet fehlende Angaben als missing
  const r = check({});
  for (const k of ['pregnancy', 'breastfeeding', 'eatingDisorder', 'medical', 'bariatric', 'allergy']) assert.equal(r.items[k], 'missing', k);
});

// ---------- Allergien ----------
test('angegebene Lebensmittelallergie: kein KI-Ernährungsplan, nicht als Präferenz an die KI', async () => {
  const r = check({ mealPlanAnswers: { foodAllergy: true, foodAllergyAt: NOW } });
  assert.deepEqual(codes(r), ['FOOD_ALLERGY']);
  assert.equal(r.items.allergy, 'confirmed');
  await rejected(mealBody({ foodAllergy: true }), 422, 'FOOD_ALLERGY');
  const rr = await rejected(mealBody({ extra: 'Erdnussallergie, sonst alles' }), 422, 'ALLERGY_IN_TEXT');
  assert.ok(!JSON.stringify(rr.json).includes('Erdnuss'), 'Freitext wird nicht zurückgespiegelt');
  await rejected(mealBody({ extra: 'bin allergisch gegen Nüsse' }), 422, 'ALLERGY_IN_TEXT');
  await rejected(mealBody({ extra: 'Anaphylaxie bei Sesam' }), 422, 'ALLERGY_IN_TEXT');
  // Unverträglichkeiten und Abneigungen bleiben gewöhnliche Wünsche
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"name":"E","summary":"","days":[]}' }] };
  const ok = await call(mealBody({ extra: 'Laktoseintoleranz, mag keine Pilze' }));
  assert.equal(ok.status, 200);
  const content = anthropic.calls[0].messages[0].content;
  assert.ok(content.includes('Abneigungen/Unverträglichkeiten/Wünsche: Laktoseintoleranz, mag keine Pilze'));
  assert.ok(!/allergi/i.test(content), 'keine Allergie-Zusage im Prompt');
  assert.match(anthropic.calls[0].system, /Behaupte nie, dass ein Gericht oder der Plan allergenfrei ist/);
});

test('nicht eindeutig klassifizierbare Altangaben: Allergie im alten Wunschtext muss gezielt nachgefragt werden', () => {
  const r = check({ mealPlanAnswers: { extra: 'Nussallergie, keine Pilze' } });
  assert.deepEqual(codes(r), ['ALLERGY_UNCLEAR']);
  assert.equal(r.items.allergy, 'unclear');
  assert.equal(check({ mealPlanAnswers: { extra: 'Nussallergie', foodAllergy: false } }).items.allergy, 'contradiction');
  assert.deepEqual(codes(check({ mealPlanAnswers: { extra: 'Laktoseintoleranz' } })), [], 'Unverträglichkeit ist kein Allergie-Befund');
  assert.equal(NR.mentionsAllergy('ALLERGIE'), true);
  assert.equal(NR.mentionsAllergy(42), false);
  // Datensparsam: aus dem Freitext wird nur „erwähnt Allergie ja/nein“ übernommen
  assert.deepEqual(HC.healthSources({ mealPlanAnswers: { extra: 'Nussallergie' } }).meal, { foodAllergy: null, foodAllergyAt: null, extraMentionsAllergy: true });
});

// ---------- Manuelle Zielwerte ----------
test('negative Dezimalwerte vor Rundung: −0,4 wird nicht zu einem gültigen 0-Wert', () => {
  assert.equal(Math.round(-0.4), -0);
  const c = NR.checkTargets({ kcal: 1800, protein: 120, carbs: Math.round(-0.4), fat: null }, 'manual');
  assert.equal(c.ok, false);
  assert.deepEqual(c.issues.map((x) => `${x.field}:${x.code}`), ['carbs:negative']);
  assert.equal(NR.checkTargets({ kcal: 1800, protein: 120, carbs: 0, fat: null }, 'manual').ok, true, 'echte 0 bleibt erlaubt');
  // Server-Kopie verhält sich gleich
  assert.equal(mod.checkTargets({ kcal: 1800, protein: -0, carbs: null, fat: null }, 'manual').ok, false);
});

test('fehlende optionale Makronährstoffziele bleiben „nicht festgelegt“ (null), nicht 0 g', () => {
  S.state.nutrition.targets = { kcal: 1800, protein: 120, carbs: null, fat: null, source: 'manual', at: 1 };
  assert.equal(F.targetsStatus().status, 'manual');
  // Anzeige („kein Ziel festgelegt“ statt „/ 0 g“) prüft der Browser-Test tests/ui/health.ui.mjs.
  assert.equal(NR.checkTargets(S.state.nutrition.targets, 'manual').ok, true);
  assert.equal(NR.macroKcal(S.state.nutrition.targets), 480, 'nur Eiweiß zählt, Rest offen');
  assert.equal(S.state.nutrition.targets.carbs, null, 'nichts wird auf 0 gesetzt');
});

// ---------- Erhalt alter Nutzerdaten ----------
test('Erhalt alter Nutzerdaten: Zusammenführung verliert weder Profil, Ziele, alte Antworten noch Hinweise', () => {
  const base = { setupDone: true, exercises: {}, sessions: [], bodyweight: [], measures: [], badges: [], suppLog: {} };
  const older = { ...base, updatedAt: 100,
    nutrition: { profile: nprof({ age: 40 }), targets: { kcal: 2000, protein: 150, carbs: null, fat: null, source: 'manual', at: 5 }, log: [], favorites: [] },
    mealPlanAnswers: { diet: 'veg', sleeve: true, portion: 150 }, aiPlanAnswers: { sex: 'f', phase: 'pregnant', age: '30' },
    healthHistory: [{ topic: 'bariatric', source: 'mealPlan.sleeve', at: 1, seenAt: 2 }] };
  // neueres Gerät hat Essen nur geöffnet (profile/targets = null) und einen neuen Plan ohne Schlauchmagen erstellt
  const newer = { ...base, updatedAt: 200, nutrition: { profile: null, targets: null, log: [], favorites: [] },
    mealPlanAnswers: { diet: 'all', meals: 4, foodAllergy: false }, aiPlanAnswers: { sex: 'f', goal: 'tone' } };
  const m = S.merge(newer, older);
  assert.equal(m.nutrition.profile.age, 40, 'Profil bleibt');
  assert.equal(m.nutrition.targets.kcal, 2000, 'Ziele bleiben');
  assert.equal(m.nutrition.targets.carbs, null);
  assert.equal(m.mealPlanAnswers.sleeve, true, 'alte Schlauchmagen-Angabe bleibt');
  assert.equal(m.mealPlanAnswers.diet, 'all', 'neuere Antwort gewinnt je Feld');
  assert.equal(m.aiPlanAnswers.phase, 'pregnant', 'Schwangerschaft geht beim Zusammenführen nicht verloren');
  assert.equal(m.healthHistory.length, 1);
  // beide Profile vorhanden: zuletzt bestätigtes gewinnt
  const a2 = { ...older, nutrition: { ...older.nutrition, profile: { ...nprof({ age: 41 }), at: 900 } } };
  assert.equal(S.merge(newer, a2).nutrition.profile.age, 41);
  // ausdrücklich geänderte Antwort (null) wird nicht durch die ältere ersetzt
  const n2 = { ...newer, aiPlanAnswers: { sex: 'f', phase: null } };
  assert.equal(S.merge(n2, older).aiPlanAnswers.phase, null);
});

test('Erhalt alter Nutzerdaten: neuer KI-Ernährungsplan überschreibt die alte Schlauchmagen-Antwort nicht', () => {
  S.state.mealPlanAnswers = { diet: 'all', meals: 5, effort: 'normal', extra: '', sleeve: true, portion: 150, kcal: 900, protein: 70 };
  F.healthCheck();
  assert.deepEqual(S.state.healthHistory.map((x) => x.source), ['mealPlanAnswers.sleeve']);
  // gleiche Zuweisung wie in mealplan.js generate()
  const keep = { diet: 'veg', meals: 4, effort: 'quick', extra: 'x', foodAllergy: false };
  S.state.mealPlanAnswers = { ...(S.state.mealPlanAnswers || {}), ...keep, foodAllergyAt: 1 };
  assert.equal(S.state.mealPlanAnswers.sleeve, true);
  assert.equal(S.state.mealPlanAnswers.portion, 150);
});

test('setSafetyFlag ändert nur nach ausdrücklicher Wahl eine einzelne Angabe und protokolliert sie', () => {
  assert.equal(F.setSafetyFlag('pregnant', true), false, 'ohne Sicherheitsprofil wird nichts angelegt');
  assert.equal(S.state.nutrition.profile, null);
  S.state.nutrition.profile = nprof({ sex: 'f' });
  assert.equal(F.setSafetyFlag('pregnant', true), true);
  const sf = S.state.nutrition.profile.safety;
  assert.equal(sf.pregnant, true);
  assert.equal(typeof sf.reviewed.pregnant, 'number');
  assert.equal(sf.bariatric, false, 'andere Angaben unverändert');
  assert.equal(sf.confirmedAt, NOW - DAY, 'Bestätigungszeit des Rechners bleibt');
  assert.equal(F.setSafetyFlag('unbekannt', true), false);
});

// ---------- Sammelprüfung ----------
test('Ablehnung vor einem Anthropic-Aufruf: alle neuen Sperren ohne KI-Aufruf und ohne Zählung', async () => {
  const bodies = [
    mealBody({ foodAllergy: true }), mealBody({ foodAllergy: undefined }), mealBody({ extra: 'Allergie: Soja' }),
    mealBody({ profile: { ...adult(), bariatricPhase: '0-1' }, safety: { ...NONE, bariatric: true, confirmed: true } }), mealBody({ safety: { ...NONE, pregnant: true, confirmed: true } }),
    AI.buildRequest(training({ sex: 'm', goal: 'muscle', phase: 'postpartum', confirmed: { ...ALL, pregnancy: false } })),
  ];
  for (const b of bodies) {
    const r = await call(b);
    assert.ok(r.status >= 400 && r.status < 500, `${r.status} ${JSON.stringify(r.json)}`);
  }
  assert.equal(anthropic.calls.length, 0);
  assert.equal(supa.usage, 0);
});
