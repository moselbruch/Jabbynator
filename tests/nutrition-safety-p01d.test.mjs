// P0.1d – Ernährungs-Safety im Browser: reine Entscheidungslogik (js/nutrition-safety.js) und Quelltext-Nachweise der
// Einstiegspunkte. Nur synthetische Daten. Die App-Anbindung (Store, Kontowechsel, Multi-Tab, Speicherfehler, Datenwege)
// prüft tests/ui/nutrition-safety.ui.mjs in echtem Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as NS from '../js/nutrition-safety.js';
import { TRAINING_TOPICS, NUTRITION_TOPICS, AGE_BANDS, ANSWER_VALUES } from '../js/core/contracts.js';
import { SAFETY_FLAGS } from '../js/nutrition-rules.js';

const t = (nr, text) => `[P01D-${String(nr).padStart(2, '0')}] ${text}`;
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const ans = (v) => ({ value: v, confirmedAt: '2026-12-12T10:00:00Z' });
/** Profil mit allen Kriterien; over: Schlüssel → Wert (undefined = fehlt). */
function profile(over = {}) {
  const p = { ageBand: ans('adult_18_64'), answers: {}, nutritionAnswers: {} };
  for (const tp of TRAINING_TOPICS) p.answers[tp] = ans('no');
  for (const k of ['breastfeeding', 'foodAllergy', 'medicalNutritionCondition']) p.nutritionAnswers[k] = ans('no');
  for (const [k, v] of Object.entries(over)) {
    if (k === 'ageBand') { if (v === undefined) delete p.ageBand; else p.ageBand = ans(v); continue; }
    const [dom, top] = k.split('.');
    if (v === undefined) delete p[dom][top]; else p[dom][top] = ans(v);
  }
  return p;
}
const ON = (over = {}) => ({ purpose: 'meal_plan', integration: true, notice: null, tech: null, profile: { state: 'present', profile: profile() }, clarificationCodes: [], priors: [], ...over });
const ev = (x) => NS.evaluateNutritionAccess(x);
const ACUTE = Object.freeze({ kind: 'EMERGENCY_NOW', priority: true, title: 'Notfall', lines: ['x'], secondary: 'Training', draftLabel: 'd' });
const AUTOMATED = ['meal_plan', 'recipe', 'targets'];
const DOCS = ['food_analysis', 'manual_log'];
const CRITERIA_KEYS = NS.NUTRITION_CRITERIA.map((c) => c.key);

test(t(1, 'Zwecke: automatisierte Empfehlungen getrennt von neutraler Dokumentation; Dokumentation nie gesperrt (auch nicht bei Akut, Technik, Fehler)'), () => {
  assert.deepEqual(Object.keys(NS.NUTRITION_PURPOSES).sort(), [...AUTOMATED, ...DOCS].sort());
  for (const p of DOCS) {
    for (const x of [ON({ purpose: p }), ON({ purpose: p, notice: ACUTE }), ON({ purpose: p, internalError: true }), ON({ purpose: p, tech: { code: 'STORE_UNREADABLE' } }), { purpose: p }]) {
      const r = ev(x);
      assert.equal(r.blocked, false, p); assert.equal(r.category, 'documentation'); assert.equal(r.code, 'NUTRITION_DOCUMENTATION'); assert.equal(r.display, null);
    }
  }
});

test(t(2, 'Flag aus: Browser prüft nicht (category off), unabhängig vom Inhalt – Server bleibt unverändert maßgeblich'), () => {
  for (const p of AUTOMATED) for (const x of [{ purpose: p }, ON({ purpose: p, integration: false, notice: ACUTE }), ON({ purpose: p, integration: 'true' })]) {
    const r = ev(x); assert.equal(r.blocked, false); assert.equal(r.category, 'off'); assert.equal(r.code, 'NUTRITION_CLIENT_CHECK_OFF');
  }
});

test(t(3, 'Ungültige Anfrage (unbekannter Zweck) ist eigene Kategorie, technisch angezeigt, kein Notfall'), () => {
  for (const p of [undefined, null, '', 'meal', 'MEAL_PLAN', '__proto__', 'toString', 42]) {
    const r = ev(ON({ purpose: p }));
    assert.equal(r.blocked, true); assert.equal(r.category, 'invalid'); assert.equal(r.code, 'NUTRITION_PURPOSE_UNKNOWN'); assert.equal(r.display.priority, false); assert.equal(r.display.kind, 'TECHNICAL');
  }
});

test(t(4, 'Akut hat Vorrang vor Technik, Einschränkung, Klärung und Profil; Core-Anzeige bleibt, nur Nebensatz für Ernährung'), () => {
  for (const p of AUTOMATED) {
    const r = ev(ON({ purpose: p, notice: ACUTE, tech: { code: 'STORE_UNREADABLE' }, profile: { state: 'present', profile: profile({ 'nutritionAnswers.foodAllergy': 'yes', ageBand: 'minor' }) }, clarificationCodes: ['SAFETY_CHANGED'], internalError: true }));
    assert.equal(r.category, 'acute'); assert.equal(r.code, 'NUTRITION_ACUTE_WARNING'); assert.equal(r.blocked, true);
    assert.equal(r.display.priority, true); assert.equal(r.display.kind, 'EMERGENCY_NOW'); assert.equal(r.display.title, 'Notfall');
    assert.equal(r.display.secondary, NS.NUTRITION_TEXTS.SECONDARY);
    assert.deepEqual(r.reasons.map((x) => x.code), ['EMERGENCY_NOW', 'NUTRITION_EVALUATION_ERROR']);
  }
  // Nicht-Vorrang-Anzeige (S1/S2) gilt nicht als akut.
  assert.equal(ev(ON({ notice: { ...ACUTE, priority: false } })).category, 'none');
});

test(t(5, 'Technische Fehler sperren ohne Entwarnung und ohne erfundenen Notfall; NOT_YET_SAVED/SAVE_FAILED sperren nicht'), () => {
  assert.deepEqual([...NS.BLOCKING_TECH_CODES].sort(), ['CONTEXT_UNAVAILABLE', 'MODULES_LOADING', 'MODULES_LOAD_FAILED', 'NO_COORDINATION', 'STORE_UNAVAILABLE', 'STORE_UNREADABLE']);
  for (const code of NS.BLOCKING_TECH_CODES) {
    const r = ev(ON({ tech: { code } }));
    assert.equal(r.category, 'technical', code); assert.equal(r.code, 'NUTRITION_SAFETY_UNAVAILABLE'); assert.equal(r.display.priority, false); assert.equal(r.display.kind, 'TECHNICAL');
    assert.deepEqual(r.reasons.map((x) => x.code), [code]);
  }
  for (const code of ['NOT_YET_SAVED', 'SAVE_FAILED', 'SOMETHING_ELSE']) assert.equal(ev(ON({ tech: { code } })).category, 'none', code);
  for (const [k, c] of [['internalError', 'NUTRITION_EVALUATION_ERROR'], ['noticeError', 'WARNING_STATE_UNREADABLE'], ['priorsError', 'LEGACY_HINTS_UNREADABLE']]) {
    const r = ev(ON({ [k]: true })); assert.equal(r.category, 'technical', k); assert.ok(r.reasons.some((x) => x.code === c));
  }
});

test(t(6, 'Profilzustand: nicht verfügbar / nicht lesbar / unbekannt → technisch; lesbares Profil ohne Objekt → technisch'), () => {
  for (const [st, c] of [['unavailable', 'PROFILE_UNAVAILABLE'], ['unreadable', 'STORE_UNREADABLE'], ['off', 'PROFILE_STATE_UNKNOWN'], [undefined, 'PROFILE_STATE_UNKNOWN']]) {
    for (const p of AUTOMATED) { const r = ev(ON({ purpose: p, profile: { state: st, profile: null } })); assert.equal(r.category, 'technical', `${st}/${p}`); assert.ok(r.reasons.some((x) => x.code === c)); }
  }
  assert.equal(ev(ON({ profile: undefined })).category, 'technical');
  assert.equal(ev(ON({ profile: { state: 'present', profile: null } })).category, 'technical');
});

test(t(7, 'Kein Profil: Plan/Rezept → Klärung PROFILE_MISSING; Bedarfsrechner (eigene Abfrage je Durchgang) → keine Sperre'), () => {
  for (const p of ['meal_plan', 'recipe']) { const r = ev(ON({ purpose: p, profile: { state: 'none', profile: null } })); assert.equal(r.category, 'clarification'); assert.equal(r.code, 'MISSING_SAFETY_INFO'); assert.deepEqual(r.reasons.map((x) => [x.field, x.code]), [['profile', 'PROFILE_MISSING']]); }
  assert.equal(ev(ON({ purpose: 'targets', profile: { state: 'none', profile: null } })).blocked, false);
});

test(t(8, 'Jedes bestehende Kriterium „ja“ (Haupt- oder gleichwertiges Feld) → Einschränkung mit bestehendem Phase-3-Code, für alle automatisierten Zwecke'), () => {
  // Schlauchmagen sperrt seit 15.12.2026 nicht mehr (eigener Modus): kein Wert in restricted.
  assert.deepEqual(NS.NUTRITION_CRITERIA.find((c) => c.id === 'bariatric').restricted, []);
  assert.equal(ev(ON({ profile: { state: 'present', profile: profile({ 'answers.bariatricSurgeryEver': 'yes' }) } })).blocked, false);
  for (const c of NS.NUTRITION_CRITERIA.filter((x) => x.restricted.length)) {
    for (const key of [c.key, c.alt].filter(Boolean)) {
      const v = c.id === 'age' ? 'minor' : 'yes';
      for (const p of AUTOMATED) {
        const r = ev(ON({ purpose: p, profile: { state: 'present', profile: profile({ [key]: v }) } }));
        assert.equal(r.category, 'restricted', `${key}/${p}`); assert.equal(r.code, c.code); assert.equal(r.display.priority, false); assert.equal(r.display.kind, 'NUTRITION_RESTRICTED');
        assert.ok(r.reasons.some((x) => x.field === c.key && x.code === c.code));
      }
    }
  }
});

test(t(9, 'Altersgruppe: nur „unter 18“ sperrt (bestehende Regel adultAge); 18–64 und 65+ sperren nicht; unklar → Klärung'), () => {
  assert.equal(ev(ON({ profile: { state: 'present', profile: profile({ ageBand: 'adult_65_plus' }) } })).blocked, false);
  assert.equal(ev(ON({ profile: { state: 'present', profile: profile({ ageBand: 'minor' }) } })).code, 'NOT_SUPPORTED');
  for (const v of ['unknown', 'declined', undefined]) assert.equal(ev(ON({ profile: { state: 'present', profile: profile({ ageBand: v }) } })).category, 'clarification', String(v));
});

test(t(10, 'Fehlend / „weiß ich nicht“ / „möchte ich nicht sagen“ ist nie „nein“: Plan/Rezept → Klärung je Feld; Bedarfsrechner nicht'), () => {
  for (const key of CRITERIA_KEYS.filter((k) => k !== 'ageBand')) {
    for (const [v, code] of [[undefined, 'ANSWER_MISSING'], ['unknown', 'ANSWER_UNKNOWN'], ['declined', 'ANSWER_DECLINED']]) {
      for (const p of ['meal_plan', 'recipe']) {
        const r = ev(ON({ purpose: p, profile: { state: 'present', profile: profile({ [key]: v }) } }));
        assert.equal(r.category, 'clarification', `${key}=${v}`); assert.deepEqual(r.reasons.map((x) => [x.field, x.code]), [[key, code]]);
      }
      assert.equal(ev(ON({ purpose: 'targets', profile: { state: 'present', profile: profile({ [key]: v }) } })).blocked, false);
    }
  }
});

test(t(11, 'Positivkontrolle: Erwachsene, alle Kriterien ausdrücklich „nein“ → keine Sperre; trotzdem keine medizinische Freigabe'), () => {
  for (const p of AUTOMATED) {
    const r = ev(ON({ purpose: p }));
    assert.equal(r.blocked, false); assert.equal(r.allowed, true); assert.equal(r.category, 'none'); assert.equal(r.code, 'NUTRITION_NOT_BLOCKED');
    assert.equal(r.medicalClearance, false); assert.equal(r.serverAuthoritative, false); assert.equal(r.display, null);
  }
});

test(t(12, 'Einschränkung vor Klärung; NOT_SUPPORTED vor FOOD_ALLERGY; alle Gründe bleiben erhalten'), () => {
  const r = ev(ON({ profile: { state: 'present', profile: profile({ 'nutritionAnswers.foodAllergy': 'yes', 'answers.pregnancy': 'yes', 'nutritionAnswers.medicalNutritionCondition': 'unknown' }) }, clarificationCodes: ['SAFETY_CHANGED'] }));
  assert.equal(r.code, 'NOT_SUPPORTED');
  assert.deepEqual(r.reasons.map((x) => x.code).sort(), ['ANSWER_UNKNOWN', 'FOOD_ALLERGY', 'NOT_SUPPORTED', 'SAFETY_CHANGED'].sort());
  assert.equal(ev(ON({ profile: { state: 'present', profile: profile({ 'nutritionAnswers.foodAllergy': 'yes', 'nutritionAnswers.breastfeeding': 'unknown' }) } })).code, 'FOOD_ALLERGY');
});

test(t(13, 'Aufbewahrter Klärungsbedarf (SAFETY_CHANGED, ND-1) sperrt alle automatisierten Zwecke wie am Server; keine Auflösung'), () => {
  for (const p of AUTOMATED) { const r = ev(ON({ purpose: p, clarificationCodes: ['SAFETY_CHANGED'] })); assert.equal(r.category, 'clarification'); assert.equal(r.code, 'MISSING_SAFETY_INFO'); }
  assert.equal(ev(ON({ clarificationCodes: [42, null] })).blocked, false, 'nur Zeichenketten');
});

test(t(14, 'Althinweise werden nie Antworten: früheres „ja“ + jetziges „nein“ = Widerspruch; früheres „nein“/false zählt nie; fehlend bleibt fehlend'), () => {
  const yes = (key) => ({ key, prior: 'reported_yes', origin: 'x', notes: [] });
  for (const c of NS.NUTRITION_CRITERIA.filter((x) => x.id !== 'age')) {
    for (const pk of [c.key, c.alt].filter(Boolean)) {
      for (const p of AUTOMATED) {
        const r = ev(ON({ purpose: p, priors: [yes(pk)] }));
        assert.equal(r.category, 'clarification', `${pk}/${p}`); assert.deepEqual(r.reasons.map((x) => [x.field, x.code]), [[c.key, 'LEGACY_POSITIVE_CONFLICT']]);
      }
      // Profil „ja“ → bereits Einschränkung (bzw. Schlauchmagen-Modus ohne Sperre), kein zusätzlicher Widerspruch.
      assert.equal(ev(ON({ priors: [yes(pk)], profile: { state: 'present', profile: profile({ [c.key]: 'yes' }) } })).category, c.restricted.length ? 'restricted' : 'none');
      // Profil fehlt beim Bedarfsrechner: Althinweis füllt nichts aus (keine Übernahme, keine Sperre aus Althinweis allein).
      assert.equal(ev(ON({ purpose: 'targets', priors: [yes(pk)], profile: { state: 'present', profile: profile({ [c.key]: undefined }) } })).blocked, false);
      // Plan: fehlend bleibt „fehlt“ (nicht „ja“, nicht „nein“).
      assert.deepEqual(ev(ON({ priors: [yes(pk)], profile: { state: 'present', profile: profile({ [c.key]: undefined }) } })).reasons.map((x) => x.code), ['ANSWER_MISSING']);
    }
  }
  for (const prior of ['reported_no', 'legacy_false', 'age_group']) assert.equal(ev(ON({ priors: [{ key: 'nutritionAnswers.foodAllergy', prior }] })).blocked, false, prior);
  assert.equal(ev(ON({ priors: [{ key: 'ageBand', prior: 'reported_yes' }, { key: 'answers.unexplainedFallsOrBalanceLimit', prior: 'reported_yes' }] })).blocked, false, 'nur bestehende Ernährungskriterien');
});

test(t(15, 'Gleichwertige Felder uneinig (Training „nein“, Ernährung „unklar“) → Klärung; Ernährung „ja“ → Einschränkung'), () => {
  assert.deepEqual(ev(ON({ profile: { state: 'present', profile: profile({ 'nutritionAnswers.pregnancy': 'unknown' }) } })).reasons.map((x) => [x.field, x.code]), [['nutritionAnswers.pregnancy', 'ANSWER_INCONSISTENT']]);
  assert.equal(ev(ON({ profile: { state: 'present', profile: profile({ 'nutritionAnswers.breastfeeding': 'yes' }) } })).category, 'restricted');
  assert.equal(ev(ON({ profile: { state: 'present', profile: profile({ 'nutritionAnswers.eatingDisorderConcern': 'no' }) } })).blocked, false);
});

test(t(16, 'Werfende Getter / Proxies in Eingabe oder Profil → technische Sperre, nie Freigabe, nie Notfall; wirft nie'), () => {
  const boom = new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, getOwnPropertyDescriptor() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); } });
  const pThrow = profile(); Object.defineProperty(pThrow.nutritionAnswers, 'foodAllergy', { enumerable: true, get() { throw new Error('boom'); } });
  for (const x of [boom, ON({ profile: boom }), ON({ profile: { state: 'present', profile: boom } }), ON({ profile: { state: 'present', profile: pThrow } }), ON({ priors: [boom] })]) {
    let r; assert.doesNotThrow(() => { r = ev(x); });
    assert.equal(r.blocked, true); assert.equal(r.category, 'technical'); assert.equal(r.display.priority, false);
  }
  const outsideThrow = ON(); Object.defineProperty(outsideThrow, 'purpose', { get() { throw new Error('boom'); } });
  assert.equal(ev(outsideThrow).blocked, true);
});

test(t(17, 'Vollständige Kombinationen (5 Altersgruppen × 4^6 Antworten): Plan nur bei Erwachsenen mit ausschließlich „nein“; Bedarfsrechner nur ohne „ja“/minor'), () => {
  const keys = CRITERIA_KEYS.filter((k) => k !== 'ageBand');
  let n = 0;
  for (const age of AGE_BANDS) {
    for (let i = 0; i < 4 ** keys.length; i++) {
      const over = { ageBand: age }; let x = i;
      for (const k of keys) { over[k] = ANSWER_VALUES[x % 4]; x = Math.floor(x / 4); }
      const pr = { state: 'present', profile: profile(over) };
      const vals = keys.map((k) => over[k]);
      // Schlauchmagen „ja“ sperrt nicht (15.12.2026), zählt aber wie „nein“ als ausdrückliche Antwort.
      const block = keys.filter((k) => !/bariatric/.test(k)).map((k) => over[k]);
      const adult = age === 'adult_18_64' || age === 'adult_65_plus';
      const meal = ev(ON({ profile: pr })); const tg = ev(ON({ purpose: 'targets', profile: pr }));
      assert.equal(meal.blocked, !(adult && block.every((v) => v === 'no') && keys.filter((k) => /bariatric/.test(k)).every((k) => over[k] === 'no' || over[k] === 'yes')));
      assert.equal(tg.blocked, age === 'minor' || block.includes('yes'));
      if (age === 'minor' || block.includes('yes')) assert.equal(meal.category, 'restricted');
      n++;
    }
  }
  assert.equal(n, 5 * 4 ** 6);
});

test(t(18, 'Ergebnis eingefroren, ohne Gesundheitsangaben im Klartext (nur Feldschlüssel und Codes)'), () => {
  const r = ev(ON({ profile: { state: 'present', profile: profile({ 'nutritionAnswers.foodAllergy': 'yes' }) } }));
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.reasons) && Object.isFrozen(r.reasons[0]) && Object.isFrozen(r.display));
  const json = JSON.stringify(r.reasons);
  for (const v of ['"yes"', '"no"', 'confirmedAt', '2026-']) assert.equal(json.includes(v), false, v);
});

test(t(19, 'Texte: Phase-3-Codes wörtlich wie MEAL_ERRORS am Server (einheitliche Anzeige Client/Server)'), () => {
  const ts = read('supabase/functions/generate-plan/index.ts');
  for (const c of ['MISSING_SAFETY_INFO', 'NOT_SUPPORTED', 'FOOD_ALLERGY']) {
    const m = ts.match(new RegExp(`\\n  ${c}: "([^"]+)"`));
    assert.ok(m, c); assert.equal(NS.NUTRITION_TEXTS[c], m[1], c);
  }
  for (const v of Object.values(NS.NUTRITION_TEXTS)) for (const bad of ['Notruf', '112', 'sofort', 'Arzt aufsuchen', 'freigegeben']) assert.equal(v.includes(bad), false, bad);
});

test(t(20, 'Nur bestehende Kriterien: alle Felder sind vorhandene Schemafelder; jede SAFETY_FLAG-Regel ist abgebildet; keine Zahlen/Fristen'), () => {
  const schema = new Set(['ageBand', ...TRAINING_TOPICS.map((x) => `answers.${x}`), ...NUTRITION_TOPICS.map((x) => `nutritionAnswers.${x}`)]);
  for (const c of NS.NUTRITION_CRITERIA) { assert.ok(schema.has(c.key), c.key); if (c.alt) assert.ok(schema.has(c.alt), c.alt); }
  for (const f of SAFETY_FLAGS) assert.ok(NS.NUTRITION_CRITERIA.some((c) => c.rule === `SAFETY_FLAGS.${f}`), f);
  assert.ok(NS.NUTRITION_CRITERIA.some((c) => c.code === 'FOOD_ALLERGY'));
  const src = read('js/nutrition-safety.js').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual([...new Set(src.match(/\b\d+(\.\d+)?\b/g) || [])].sort(), ['0', '1', '3.2'].sort(), 'nur Index-Arithmetik und Regelverweis „Phase 3.2“');
});

test(t(21, 'Einstiegspunkte (Quelltext): jeder generate-plan-Aufruf für Ernährung ist vorher gesperrt; Bedarfsrechner zweifach; Dokumentation ungesperrt'), () => {
  const mp = read('js/mealplan.js'); const nu = read('js/nutrition.js');
  // KI-Ernährungsplan: Einstieg runWizard UND unmittelbar vor dem Aufruf in generate().
  const wiz = mp.slice(mp.indexOf('export function runWizard()'), mp.indexOf('export function runWizard()') + 200);
  assert.match(wiz, /nutritionBlocked\('meal_plan'\)/);
  const gen = mp.slice(mp.indexOf('async function generate('));
  assert.ok(gen.indexOf("nutritionBlocked('meal_plan')") > 0 && gen.indexOf("nutritionBlocked('meal_plan')") < gen.indexOf("invoke('generate-plan'"));
  // Rezept: vor dem Aufruf (nach Übernahme einer vorhandenen Anleitung = keine neue Empfehlung).
  const rc = mp.slice(mp.indexOf('async function loadRecipe('));
  assert.ok(rc.indexOf("nutritionBlocked('recipe')") > 0 && rc.indexOf("nutritionBlocked('recipe')") < rc.indexOf("invoke('generate-plan'"));
  assert.equal((mp.match(/invoke\('generate-plan'/g) || []).length, 2, 'keine weiteren Ernährungsaufrufe');
  // Bedarfsrechner: beim Start und vor dem Berechnen.
  assert.equal((nu.match(/targetsBlocked\(\)/g) || []).length, 3, 'Definition + 2 Aufrufe');
  const res = nu.slice(nu.indexOf('  function result() {'));
  assert.ok(res.indexOf('targetsBlocked()') < res.indexOf('NR.assessNutrition('));
  // Lebensmittelanalyse (Foto/Text/Etikett) = Dokumentation: kein Gate vor analyze-food.
  for (const src of [mp, nu]) for (const m of src.matchAll(/invoke\('analyze-food'/g)) assert.equal(/nutritionBlocked|targetsBlocked|nutritionAccess/.test(src.slice(Math.max(0, m.index - 700), m.index)), false);
  // Server-Sperrantworten werden einheitlich angezeigt (beide generate-plan-Pfade).
  assert.equal((mp.match(/SG\.showServerNutritionBlock\(/g) || []).length, 2);
});

test(t(22, 'Kein Datenweg: Anfragekörper enthalten keine Profil-, Store- oder Warndaten; kein neues Feld in S.state; analyze-food unverändert'), () => {
  const mp = read('js/mealplan.js'); const nu = read('js/nutrition.js'); const ns = read('js/nutrition-safety.js');
  for (const src of [mp, nu]) {
    // GEÄNDERT in P0.2: mealplan.js enthält den eigenen Ernährungs-Warncheck (nur vier Felder, nur mit Schalter, siehe
    // tests/p02-async-guard.test.mjs); die übrigen Verbote gelten unverändert.
    for (const bad of [...(src === mp ? [] : [/check:\s/]), /emergencySigns/, /safety-local-store/, /nutritionAnswers/, /profileState\(/, /snapshot\(/]) assert.equal(bad.test(src), false, String(bad));
    assert.equal(/state\.(safety|nutritionSafety|safetyProfile)\w*\s*=/.test(src), false, 'kein neues Safety-Feld in S.state');
  }
  // Ergebnis von nutritionAccess wird nur angezeigt, nie gesendet.
  assert.equal(/body:[^\n]*nutritionAccess|body:[^\n]*\br\.reasons/.test(mp + nu), false);
  for (const bad of [/localStorage/, /fetch\(/, /\bstate\./, /invoke\(/, /console\./]) assert.equal(bad.test(ns), false, String(bad));
  const af = read('supabase/functions/analyze-food/index.ts');
  for (const bad of [/nutritionWarningBlock/, /azm-safety-core/, /nutritionAnswers/]) assert.equal(bad.test(af), false);
});

test(t(23, 'Profil-Erfassung: Ernährungsfragen sind vorhandene, nur-Ernährungs-Schemafelder, optional für die Trainingsbestätigung, ohne Vorauswahl'), () => {
  const g = read('js/safety-gate.js'); const ui = read('js/safety-profile-ui.js'); const cap = read('js/safety-capture.js');
  assert.match(g, /NUTRITION_PROFILE_KEYS = Object\.freeze\(\['nutritionAnswers\.breastfeeding', 'nutritionAnswers\.foodAllergy', 'nutritionAnswers\.medicalNutritionCondition'\]\)/);
  for (const k of ['breastfeeding', 'foodAllergy', 'medicalNutritionCondition']) assert.ok(NUTRITION_TOPICS.includes(k));
  // Pflichtfragen der Bestätigung unverändert (nur Training), Ernährung als eigener Hinweis.
  assert.match(g, /export function profileMissingKeys\(pd\) \{\n  try \{ return PROFILE_KEYS\.filter/);
  assert.match(cap, /REQUIRED_PROFILE_KEYS = Object\.freeze\(\['ageBand', \.\.\.TRAINING\.map/);
  assert.match(ui, /SG\.NUTRITION_PROFILE_KEYS\.entries\(\)/);
  assert.equal(/selections\[k\]\s*=\s*['"]/.test(ui), false, 'keine Vorauswahl');
});
