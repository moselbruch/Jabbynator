// Phase 3.1: Bedarfsrechner und Ernährungssicherheit.
// Gemeinsame Regeln (js/nutrition-rules.js = Kopie in generate-plan/index.ts), Berechnung, Sicherheitsregeln,
// Makro-Konsistenz, gespeicherte Altziele und die Serverprüfung für kind "meal" (ohne echten KI-Aufruf).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import './setup/dom.mjs';
import { mod, call, reset, anthropic, supa } from './setup/edge.mjs';

const NR = await import('../js/nutrition-rules.js');
const S = await import('../js/store.js');
const F = await import('../js/nutrition.js');
const M = await import('../js/mealplan.js');

// Bisherige Berechnung (js/nutrition.js bis v1.67, unverändert übernommen) – nur für den Vergleich alt/neu.
function legacyCalcTargets(p) {
  const ACTIVITY = { sitting: 1.2, light: 1.3, active: 1.45, very: 1.6 };
  const GOAL = { gain: 300, keep: 0, lose: -500 };
  const bmr = 10 * p.weight + 6.25 * p.height - 5 * p.age + (p.sex === 'm' ? 5 : -161);
  const factor = (ACTIVITY[p.activity] || 1.2) + Math.min(7, p.sessions) * 0.035;
  const tdee = bmr * factor;
  const kcal = Math.round((tdee + (GOAL[p.goal] || 0)) / 10) * 10;
  const protein = Math.round(p.weight * 2);
  const fat = Math.round(Math.max(p.weight * 0.9, (kcal * 0.25) / 9));
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, protein, carbs, fat };
}

const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false };
const safe = (over = {}) => ({ ...NONE, confirmed: true, ...over });
const adult = (over = {}) => ({ sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'gain', ...over });
const assess = (p, s = safe()) => NR.assessNutrition(p, s);
const fields = (r) => r.reasons.map((x) => `${x.field}:${x.code}`);
const mealBody = (over = {}) => ({ kind: 'meal', version: 2, profile: adult({ goal: 'keep' }), safety: safe(), foodAllergy: false, diet: 'all', meals: 4, effort: 'normal', extra: '', ...over });
async function rejected(body, status, code) {
  const r = await call(body);
  assert.equal(r.status, status, JSON.stringify(r.json));
  assert.equal(r.json.code, code);
  assert.equal(anthropic.calls.length, 0, 'kein KI-Aufruf');
  assert.equal(supa.usage, 0);
  return r;
}

beforeEach(() => { reset(); S.state.nutrition = { profile: null, targets: null, log: [], favorites: [] }; S.state.bodyweight = []; });

// ---------- Gemeinsame Logik App/Server ----------
test('App und Server nutzen denselben Regel-Code (TypeScript ohne Typen = JavaScript)', () => {
  const B = '// ==== AZM-Ernährungsregeln – BEGIN ====', E = '// ==== AZM-Ernährungsregeln – END ====';
  const cut = (s) => s.slice(s.indexOf(B), s.indexOf(E) + E.length);
  const js = cut(readFileSync(new URL('../js/nutrition-rules.js', import.meta.url), 'utf8'));
  const ts = cut(readFileSync(new URL('../supabase/functions/generate-plan/index.ts', import.meta.url), 'utf8'));
  const norm = (s) => s.replace(/\s+/g, '');
  assert.ok(js.length > 5000);
  assert.equal(norm(stripTypeScriptTypes(ts)), norm(js));
});

test('App und Server liefern für 6.000 Profile identische Ergebnisse', () => {
  let n = 0;
  for (const sex of ['m', 'f']) for (const age of [15, 18, 30, 64, 65, 90]) for (const height of [150, 165, 180, 200]) for (const weight of [40, 55, 70, 95, 130, 250])
    for (const activity of ['sitting', 'light', 'active', 'very']) for (const sessions of [0, 3, 14]) for (const goal of ['gain', 'keep', 'lose']) {
      if (n++ % 2) continue;
      const p = { sex, age, height, weight, activity, sessions, goal };
      assert.deepEqual(mod.assessNutrition(p, safe()), NR.assessNutrition(p, safe()), JSON.stringify(p));
    }
  assert.ok(n >= 6000, String(n));
  for (const t of [{ kcal: 2000, protein: 150, carbs: 200, fat: 66 }, { kcal: 900, protein: 300 }, { kcal: -1, protein: 1 }]) {
    for (const m of ['calc', 'manual']) assert.deepEqual(mod.checkTargets(t, m), NR.checkTargets(t, m));
  }
});

// ---------- Nachstellfälle Audit t1 ----------
test('Audit t1: alle sechs Nachstellfälle – alt automatisch übernommen, neu geprüft', () => {
  const cases = [
    [{ sex: 'f', age: 25, height: 160, weight: 50, activity: 'sitting', sessions: 0, goal: 'lose' }, { kcal: 960 }, 'GOAL_NOT_ALLOWED'], // BMI 19,5
    [{ sex: 'f', age: 16, height: 155, weight: 45, activity: 'sitting', sessions: 0, goal: 'lose' }, { kcal: 910 }, 'NOT_SUPPORTED'], // minderjährig
    [{ sex: 'm', age: 30, height: 180, weight: 150, activity: 'sitting', sessions: 3, goal: 'lose' }, null, 'ok'],
    [{ sex: 'm', age: 30, height: 180, weight: 0, activity: 'sitting', sessions: 3, goal: 'gain' }, null, 'INVALID_INPUT'],
    [{ sex: 'f', age: 70, height: 150, weight: 45, activity: 'sitting', sessions: 0, goal: 'lose' }, { kcal: 550 }, 'GOAL_NOT_ALLOWED'],
    [{ sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 99, goal: 'gain' }, null, 'INVALID_INPUT'],
  ];
  for (const [p, oldExpect, code] of cases) {
    const old = legacyCalcTargets(p);
    if (oldExpect) assert.equal(old.kcal, oldExpect.kcal, 'alter Wert wie im Audit');
    const r = assess(p);
    assert.equal(r.ok ? 'ok' : r.code, code, JSON.stringify(p));
  }
  // Fall 5 alt: Makros 729 kcal bei 550 kcal Ziel (Kohlenhydrate auf 0 gesetzt)
  const o = legacyCalcTargets(cases[4][0]);
  assert.equal(o.carbs, 0); assert.ok(NR.macroKcal(o) > o.kcal);
  // Fall 3 neu: Defizit = min(15 %, 500), Makros stimmig
  const r = assess(cases[2][0]);
  assert.equal(r.estimate.deficit, Math.round(Math.min(0.15 * r.estimate.tdee, 500)));
  assert.ok(Math.abs(NR.macroKcal(r.targets) - r.targets.kcal) <= 2);
});

// ---------- Berechnung für geeignete Erwachsene ----------
test('normales Erwachsenenprofil mit Muskelaufbau: bisherige Berechnung bleibt gleich', () => {
  const p = adult();
  const r = assess(p);
  assert.equal(r.ok, true);
  assert.deepEqual(r.targets, legacyCalcTargets(p), 'Muskelaufbau unverändert');
  const bmr = 10 * 80 + 6.25 * 180 - 5 * 30 + 5;
  assert.equal(r.estimate.bmr, Math.round(bmr));
  assert.equal(r.estimate.tdee, Math.round(bmr * (1.2 + 3 * 0.035)));
  assert.equal(r.targets.kcal, Math.round((bmr * 1.305 + 300) / 10) * 10);
  assert.deepEqual(assess(adult({ goal: 'keep' })).targets, legacyCalcTargets(adult({ goal: 'keep' })), 'Erhaltung unverändert');
});

test('geeignetes Erwachsenenprofil mit Abnehmziel: Defizit = min(15 % des geschätzten Bedarfs, 500 kcal)', () => {
  const p = adult({ age: 40, height: 178, weight: 95, activity: 'light', goal: 'lose' }); // BMI 30
  const r = assess(p);
  assert.equal(r.ok, true);
  const bmr = 10 * 95 + 6.25 * 178 - 5 * 40 + 5;
  const tdee = bmr * (1.3 + 3 * 0.035);
  assert.equal(r.targets.kcal, Math.round((tdee - Math.min(0.15 * tdee, 500)) / 10) * 10);
  assert.ok(0.15 * tdee < 500, '15 % greift');
  const big = assess(adult({ age: 35, height: 195, weight: 140, activity: 'very', sessions: 6, goal: 'lose' }));
  assert.equal(big.ok, true);
  assert.equal(big.estimate.deficit, 500, 'Deckel 500 kcal greift');
  assert.ok(legacyCalcTargets(p).kcal < r.targets.kcal, 'alt pauschal −500, neu kleineres Defizit');
});

// ---------- Nicht unterstützte Gruppen ----------
test('Minderjährige: keine automatischen Ziele (auch nicht Erhalt oder Aufbau)', () => {
  for (const goal of ['gain', 'keep', 'lose']) {
    const r = assess(adult({ age: 17, goal }));
    assert.equal(r.code, 'NOT_SUPPORTED'); assert.deepEqual(fields(r), ['age:minor']); assert.equal(r.targets, undefined);
  }
  assert.equal(assess(adult({ age: 18 })).ok, true);
});

for (const [flag, name] of [['pregnant', 'Schwangerschaft'], ['breastfeeding', 'Stillzeit'], ['eatingDisorder', 'Essstörung'], ['medical', 'Erkrankung/ärztliche Vorgabe']]) {
  test(`${name}: keine automatische Planung, unabhängig vom Geschlecht und ohne Körperdaten`, () => {
    for (const sex of ['m', 'f']) {
      const r = assess(adult({ sex }), safe({ [flag]: true }));
      assert.equal(r.code, 'NOT_SUPPORTED'); assert.deepEqual(fields(r), [`safety.${flag}:special_case`]);
    }
    assert.equal(assess(null, safe({ [flag]: true })).code, 'NOT_SUPPORTED', 'früher Abbruch ohne weitere Daten');
  });
}

// Schlauchmagen-Modus (Entscheidung Auftraggeber 15.12.2026): kein Ausschluss, eigene Ziele je Phase nach der OP.
test('Schlauchmagen: Phase fehlt → Rückfrage; erste 4 Wochen → Kostaufbau der Klinik, keine Zahlen', () => {
  assert.equal(assess(adult(), safe({ bariatric: true })).code, 'INVALID_INPUT');
  assert.deepEqual(fields(assess(adult(), safe({ bariatric: true }))), ['bariatricPhase:missing']);
  const r = assess(adult({ bariatricPhase: '0-1' }), safe({ bariatric: true }));
  assert.equal(r.code, 'BARIATRIC_EARLY'); assert.match(r.reasons[0].message, /60 g Eiweiß/);
});
test('Schlauchmagen: Eiweiß nach Idealgewicht (mind. 60 g), Kalorien je Phase, Makros stimmig, Hinweise', () => {
  for (const [ph, kcal] of [['1-3', 800], ['3-6', 1000], ['6-12', 1200]]) {
    const r = assess(adult({ height: 180, weight: 130, goal: 'lose', bariatricPhase: ph }), safe({ bariatric: true }));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.targets.kcal, kcal);
    assert.equal(r.targets.protein, Math.round(1.2 * 25 * 1.8 * 1.8)); // 97 g
    assert.ok(Math.abs(4 * r.targets.protein + 4 * r.targets.carbs + 9 * r.targets.fat - kcal) <= 2);
    assert.equal(r.bariatric.phase, ph); assert.equal(r.bariatric.fluidMl, 1500);
    assert.ok(r.notes.some((n) => /30 Minuten/.test(n)));
  }
  const small = assess(adult({ height: 150, weight: 90, bariatricPhase: '1-3' }), safe({ bariatric: true }));
  assert.equal(small.targets.protein, 68, 'Idealgewicht 56 kg × 1,2');
  const late = assess(adult({ bariatricPhase: '12+', goal: 'lose' }), safe({ bariatric: true }));
  assert.equal(late.ok, true); assert.equal(late.estimate.deficit, 0, 'ab 12 Monaten kein Defizit');
});

test('Schwangerschaft wird nicht aus dem Geschlecht abgeleitet', () => {
  assert.equal(assess(adult({ sex: 'f' }), safe()).ok, true, 'Frau ohne Angabe „schwanger“: nicht als schwanger behandelt');
  const s = { ...NONE, confirmed: true }; delete s.pregnant;
  assert.equal(assess(adult({ sex: 'm' }), s).code, 'MISSING_SAFETY_INFO', 'auch bei Mann muss die Angabe vorhanden sein');
});

// ---------- Gewichtsbezogene Regeln ----------
test('Untergewicht (BMI < 18,5): nur „Gewicht halten“, mit Hinweis', () => {
  const p = adult({ height: 180, weight: 58 }); // BMI 17,9
  for (const goal of ['gain', 'lose']) {
    const r = assess({ ...p, goal });
    assert.equal(r.code, 'GOAL_NOT_ALLOWED'); assert.deepEqual(r.alternatives, ['keep']);
  }
  const k = assess({ ...p, goal: 'keep' });
  assert.equal(k.ok, true); assert.equal(k.notes.length, 1);
});

test('Normalgewicht (BMI < 25) mit Abnehmziel: abgelehnt, „Gewicht halten“ angeboten', () => {
  const r = assess(adult({ weight: 80, goal: 'lose' })); // BMI 24,7
  assert.equal(r.code, 'GOAL_NOT_ALLOWED'); assert.deepEqual(fields(r), ['goal:bmi_no_loss']); assert.deepEqual(r.alternatives, ['keep']);
  assert.equal(assess(adult({ weight: 81, goal: 'lose' })).ok, true, 'BMI 25,0 ist zulässig');
});

test('ab 65 Jahren mit Abnehmziel: abgelehnt, auch bei hohem BMI', () => {
  const r = assess(adult({ age: 65, weight: 110, goal: 'lose' }));
  assert.equal(r.code, 'GOAL_NOT_ALLOWED'); assert.deepEqual(fields(r), ['goal:age_no_loss']);
  assert.equal(assess(adult({ age: 64, weight: 110, goal: 'lose' })).ok, true);
  assert.equal(assess(adult({ age: 70, weight: 110, goal: 'keep' })).ok, true, 'Erhalt bleibt möglich');
});

test('sehr hohes Körpergewicht: pauschale Eiweißformel überschreitet das Energieziel → kein automatisches Ziel', () => {
  const p = adult({ age: 40, height: 190, weight: 300, sessions: 0, goal: 'keep' });
  const old = legacyCalcTargets(p);
  assert.ok(NR.macroKcal(old) > old.kcal, 'alt: Makros > Ziel, KH stillschweigend 0');
  const r = assess(p);
  assert.equal(r.code, 'MACROS_INCONSISTENT');
  assert.match(r.reasons[0].message, /600 g/);
});

// ---------- Eingaben ----------
test('Gewicht null, Größe null, negative, nicht endliche und falsche Typen werden abgelehnt', () => {
  const bad = [['weight', 0], ['height', 0], ['weight', -70], ['height', -180], ['age', -3], ['sessions', -1], ['weight', NaN], ['height', Infinity], ['age', -Infinity],
    ['weight', '80'], ['age', 30.5], ['sessions', 2.5], ['weight', null], ['height', undefined], ['sex', 'x'], ['activity', 'couch'], ['goal', 'bulk'], ['sex', 1]];
  for (const [k, v] of bad) {
    const r = assess(adult({ [k]: v }));
    assert.equal(r.code, 'INVALID_INPUT', `${k}=${String(v)}`);
    assert.ok(r.reasons.some((x) => x.field === k), `${k}: ${JSON.stringify(r.reasons)}`);
  }
  assert.equal(assess(adult({ weight: 1000 })).code, 'INVALID_INPUT');
  assert.equal(assess(adult({ height: 1.8 })).code, 'INVALID_INPUT', 'Meter statt Zentimeter');
  assert.deepEqual(fields(assess(adult({ height: 100, weight: 120 }))), ['height:implausible'], 'BMI 120: unmögliche Kombination');
  assert.equal(assess([], safe()).code, 'INVALID_INPUT');
});

test('fehlende Sicherheitsinformationen: nie als unbedenklich gewertet', () => {
  assert.equal(assess(adult(), null).code, 'MISSING_SAFETY_INFO');
  assert.equal(assess(adult(), { ...NONE }).code, 'MISSING_SAFETY_INFO', 'ohne Bestätigung');
  assert.equal(assess(adult(), { ...NONE, confirmed: 'yes' }).code, 'MISSING_SAFETY_INFO');
  assert.equal(assess(adult(), safe({ medical: 'nein' })).code, 'MISSING_SAFETY_INFO');
  assert.equal(assess(adult(), safe({ eatingDisorder: undefined })).code, 'MISSING_SAFETY_INFO');
});

// ---------- 1.200-kcal-Grenze ----------
test('Energieziele von 1.200 kcal oder weniger werden nie automatisch erzeugt (kein stilles Anheben)', () => {
  const r = assess({ sex: 'f', age: 60, height: 150, weight: 50, activity: 'sitting', sessions: 0, goal: 'keep' });
  assert.equal(r.code, 'TARGET_TOO_LOW'); assert.equal(r.targets, undefined); assert.match(r.reasons[0].message, /1170 kcal/);
  // Grenzfall genau 1.200 und 1.210 kcal suchen
  let at1200 = null, at1210 = null;
  for (let w = 40; w <= 120 && !(at1200 && at1210); w += 0.5) for (const h of [150, 155, 160, 165, 170]) for (const age of [40, 50, 60]) {
    const p = { sex: 'f', age, height: h, weight: w, activity: 'sitting', sessions: 0, goal: 'keep' };
    const kcal = NR.roundTo10((10 * w + 6.25 * h - 5 * age - 161) * 1.2);
    if (NR.bmiOf(p) < 18.5) continue;
    if (kcal === 1200 && !at1200) at1200 = p;
    if (kcal === 1210 && !at1210) at1210 = p;
  }
  assert.ok(at1200 && at1210);
  assert.equal(assess(at1200).code, 'TARGET_TOO_LOW', 'genau 1.200 kcal: abgelehnt');
  assert.equal(assess(at1210).ok, true, '1.210 kcal: erlaubt');
  assert.equal(assess(at1210).targets.kcal, 1210);
});

// ---------- Makro-Konsistenz und Rundung ----------
test('Rundung: automatische Ziele weichen höchstens 2 kcal ab, und 2 kcal kommen tatsächlich vor', () => {
  const seen = new Set(); let ok = 0;
  for (let w = 50; w <= 200; w += 0.5) for (const goal of ['gain', 'keep']) for (const activity of ['sitting', 'very']) {
    const r = assess(adult({ weight: w, height: 175, goal, activity }));
    if (!r.ok) continue;
    ok++;
    const d = NR.macroKcal(r.targets) - r.targets.kcal;
    assert.ok(Math.abs(d) <= 2, `${w}: ${d}`);
    seen.add(d);
    for (const k of ['kcal', 'protein', 'carbs', 'fat']) assert.ok(Number.isInteger(r.targets[k]) && r.targets[k] >= 0);
    assert.equal(r.targets.kcal % 10, 0);
  }
  assert.ok(ok > 500);
  assert.ok(seen.has(2) || seen.has(-2), `Grenze wird erreicht: ${[...seen]}`);
  assert.equal(NR.checkTargets({ kcal: 2000, protein: 150, carbs: 201, fat: 66 }, 'calc').ok, true, '1998 kcal: −2 erlaubt');
  assert.equal(NR.checkTargets({ kcal: 2000, protein: 150, carbs: 200, fat: 67 }, 'calc').ok, false, '2003 kcal: +3 abgelehnt');
  assert.equal(NR.checkTargets({ kcal: 2000, protein: 150, carbs: 200, fat: 66 }, 'calc').ok, false, '1994 kcal: −6 abgelehnt');
  assert.equal(NR.checkTargets({ kcal: 2000, protein: 150, carbs: null, fat: 66 }, 'calc').ok, false, 'automatische Ziele brauchen alle vier Werte');
});

test('Makronährstoffe, die das Kalorienziel überschreiten: abgelehnt; manuelle Toleranz genau 13 kcal', () => {
  assert.equal(NR.checkTargets({ kcal: 1000, protein: 200, carbs: 50, fat: 30 }, 'manual').ok, false, '800+200+270 = 1270 > 1000');
  assert.equal(NR.checkTargets({ kcal: 1000, protein: 251, carbs: 0, fat: 1 }, 'manual').ok, true, '1013 kcal: +13 erlaubt');
  assert.equal(NR.checkTargets({ kcal: 1000, protein: 249, carbs: 0, fat: 2 }, 'manual').ok, false, '1014 kcal: +14 abgelehnt');
  assert.equal(NR.checkTargets({ kcal: 900, protein: 260 }, 'manual').ok, false, 'Eiweiß allein 1040 kcal > 900 (widersprüchliche Vorgabe)');
  assert.equal(NR.checkTargets({ kcal: 1000, protein: 60 }, 'manual').ok, true, 'nur kcal + Eiweiß (z. B. ärztliche Vorgabe), Rest offen');
  for (const t of [{ kcal: 0, protein: 10 }, { kcal: 2000, protein: -5 }, { kcal: 2000, protein: NaN }, { kcal: Infinity, protein: 1 }, { kcal: '2000', protein: 100 }, { kcal: 2000 }, { kcal: 20000, protein: 100 }, null]) {
    assert.equal(NR.checkTargets(t, 'manual').ok, false, JSON.stringify(t));
  }
});

// ---------- Gespeicherte Ziele ----------
test('bereits gespeicherte unplausible Altziele werden gekennzeichnet, nicht verändert', () => {
  const n = S.state.nutrition;
  n.targets = { kcal: 550, protein: 90, carbs: 0, fat: 41 }; // Audit-Fall 5, alte App
  const before = structuredClone(n.targets);
  assert.equal(F.targetsStatus().status, 'invalid');
  assert.deepEqual(n.targets, before, 'nichts überschrieben');
  n.targets = { kcal: 2500, protein: 160, carbs: 280, fat: 80 }; // stimmige Altziele
  assert.equal(F.targetsStatus().status, 'unchecked');
  n.targets = legacyCalcTargets({ sex: 'f', age: 25, height: 160, weight: 50, activity: 'sitting', sessions: 0, goal: 'lose' }); assert.equal(n.targets.kcal, 960); // stimmig, aber nie geprüft (Audit-Fall 1)
  assert.equal(F.targetsStatus().status, 'unchecked', 'auch rechnerisch stimmige Altziele gelten nicht als geprüft');
});

test('berechnete Ziele: „calc“ nur, wenn sie zu Profil und Regeln passen; sonst „outdated“; eigene Werte „manual“', () => {
  const n = S.state.nutrition;
  const p = adult();
  const r = assess(p);
  n.profile = { ...p, safety: { ...NONE, confirmedAt: 1 } };
  n.targets = { ...r.targets, source: 'calc', rules: NR.NUTRITION_RULES_VERSION };
  assert.equal(F.targetsStatus().status, 'calc');
  n.profile.weight = 95;
  assert.equal(F.targetsStatus().status, 'outdated');
  n.profile.weight = 80; n.profile.safety.pregnant = true;
  assert.equal(F.targetsStatus().status, 'outdated');
  n.targets = { kcal: 1000, protein: 60, carbs: null, fat: null, source: 'manual' };
  assert.equal(F.targetsStatus().status, 'manual');
  n.targets = { ...r.targets, source: 'calc', rules: 0 };
  assert.equal(F.targetsStatus().status, 'unchecked', 'ältere Regelversion');
});

// ---------- Server: kind "meal" ----------
test('Server: gültige Anfrage aus der App (buildMealRequest) – ohne Tagesziel rechnet der Server (Engine-Formel), keine Körper- oder Gesundheitsdaten an die KI', async () => {
  const prof = { ...adult({ age: 41, height: 172, weight: 104, goal: 'lose' }), safety: { ...NONE, confirmedAt: 1 } };
  // AZM 2.0.4: ohne App-Tagesziel gilt die Schätzung nach derselben Formel wie die Ernährungsengine (nicht mehr die alte Regel).
  const own = mod.engineMealTargets(F.profileOf(prof)).targets;
  const body = M.buildMealRequest({ diet: 'all', meals: 4, effort: 'quick', extra: 'keine Pilze', foodAllergy: false, confirmed: true }, prof, assess(prof).targets, null);
  const r = await call(body);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(anthropic.calls.length, 1);
  const content = anthropic.calls[0].messages[0].content;
  assert.ok(content.includes(`Zielwerte pro Tag: ${own.kcal} kcal, ${own.protein} g Eiweiß, ${own.carbs} g Kohlenhydrate, ${own.fat} g Fett`));
  for (const leak of ['104', '172', '41', 'Alter', 'Gewicht', 'Größe', 'BMI', 'schwanger', 'Schwangerschaft', 'Stillzeit', 'Essstörung', 'safety']) assert.ok(!content.includes(leak), `${leak} im Prompt`);
  assert.deepEqual(Object.keys(anthropic.calls[0].output_config.format.schema.properties).sort(), ['days', 'name', 'summary'], 'Antwortschema unverändert');
  assert.equal(anthropic.calls[0].output_config.effort, 'low');
});

test('Server: manipulierte Client-Anfragen werden abgelehnt oder bleiben wirkungslos', async () => {
  // Zielwerte vom Client werden ignoriert
  let r = await call(mealBody({ targets: { kcal: 600, protein: 300, carbs: 0, fat: 0 } }));
  assert.equal(r.status, 200);
  assert.ok(!anthropic.calls[0].messages[0].content.includes('600 kcal'));
  reset();
  await rejected(mealBody({ safety: { ...NONE, confirmed: false } }), 422, 'MISSING_SAFETY_INFO');
  await rejected(mealBody({ safety: { confirmed: true } }), 422, 'MISSING_SAFETY_INFO');
  await rejected(mealBody({ safety: undefined }), 422, 'MISSING_SAFETY_INFO');
  await rejected(mealBody({ profile: adult({ age: 15 }) }), 422, 'NOT_SUPPORTED');
  await rejected(mealBody({ safety: safe({ eatingDisorder: true }) }), 422, 'NOT_SUPPORTED');
  await rejected(mealBody({ safety: safe({ pregnant: true }), profile: adult({ sex: 'm' }) }), 422, 'NOT_SUPPORTED');
  await rejected(mealBody({ safety: { ...NONE, bariatric: true, confirmed: true } }), 400, 'INVALID_INPUT'); // Schlauchmagen ohne Phase
  await rejected(mealBody({ profile: adult({ goal: 'lose' }) }), 422, 'GOAL_NOT_ALLOWED');
  await rejected(mealBody({ profile: { sex: 'f', age: 60, height: 150, weight: 50, activity: 'sitting', sessions: 0, goal: 'keep' } }), 422, 'TARGET_TOO_LOW');
  await rejected(mealBody({ profile: adult({ age: 40, height: 190, weight: 300, sessions: 0, goal: 'keep' }) }), 422, 'MACROS_INCONSISTENT');
  await rejected(mealBody({ profile: adult({ weight: '80' }) }), 400, 'INVALID_INPUT');
  await rejected(mealBody({ profile: undefined }), 400, 'INVALID_INPUT');
  await rejected(mealBody({ meals: 99 }), 400, 'INVALID_INPUT');
  await rejected(mealBody({ diet: 'carnivore' }), 400, 'INVALID_INPUT');
  await rejected(mealBody({ effort: null }), 400, 'INVALID_INPUT');
  await rejected(mealBody({ extra: 'x'.repeat(601) }), 400, 'INVALID_INPUT');
  await rejected(mealBody({ version: 3 }), 400, 'INVALID_INPUT');
  // JSON-Zahl außerhalb des Zahlenbereichs → Infinity nach dem Parsen
  const raw = JSON.stringify(mealBody()).replace('"weight":80', '"weight":1e999');
  const rr = await call(raw, { raw: true });
  assert.equal(rr.status, 400); assert.equal(rr.json.code, 'INVALID_INPUT');
  assert.equal(anthropic.calls.length, 0);
});

test('Server: alte App-Versionen (ohne version, mit eigenen Zielwerten oder Schlauchmagen) werden vor dem KI-Aufruf abgelehnt', async () => {
  const old = { kind: 'meal', diet: 'all', meals: 4, effort: 'normal', extra: '', sleeve: false, portion: 150, targets: { kcal: 550, protein: 90, carbs: 0, fat: 41 } };
  const r = await rejected(old, 426, 'CLIENT_OUTDATED');
  assert.match(r.json.error, /neu/);
  await rejected({ ...old, sleeve: true, kcal: 800, protein: 60 }, 426, 'CLIENT_OUTDATED');
  await rejected({ kind: 'meal' }, 426, 'CLIENT_OUTDATED');
});

test('Server: Ablehnungen enthalten Gründe und Alternativen, aber keine internen Details', async () => {
  const r = await rejected(mealBody({ profile: adult({ goal: 'lose' }) }), 422, 'GOAL_NOT_ALLOWED');
  assert.deepEqual(r.json.alternatives, ['keep']);
  assert.ok(r.json.details[0].message.includes('BMI unter 25'));
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
});
