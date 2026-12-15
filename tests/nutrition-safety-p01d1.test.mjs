// P0.1d.1 – Ernährungs-Warnmeldungsvertrag am Server (generate-plan, kind meal und recipe).
// Vertrag: NUTRITION_SPEC_V1 (audit/), aufbauend auf SPEC_V2 §7 (U11/U12/U14). Nur synthetische Daten, nur KI-Attrappe.
// HTTP-Fälle laufen über die echte Edge Function mit dem generierten Server-Bündel; Getter/Proxy-Fälle nur auf der
// isolierten Adapterebene (über HTTP/JSON gibt es keine Getter oder Proxies).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { call, reset, anthropic, supa } from './setup/edge.mjs';
import * as A from '../js/core/server-adapter.js';
import * as G from '../supabase/functions/generate-plan/azm-safety-core.generated.js';
import { CHECK_WARNING_FIELDS, ANSWER_VALUES } from '../js/core/contracts.js';
import { REASONS } from '../js/core/reason-codes.js';
import { meal } from './fixtures.mjs';

beforeEach(reset);

const pn = (nr, text, cov) => `[P01D1-${String(nr).padStart(2, '0')}] ${text} {${cov}}`;
const counters = () => ({ ai: anthropic.calls.length, quotaReads: supa.usageReads, quotaWrites: supa.upserts.filter((u) => u.table === 'ai_usage').length });
const ZERO = { ai: 0, quotaReads: 0, quotaWrites: 0 };
const recipe = () => ({ kind: 'recipe', title: 'Omelett', prep: 'Eier verquirlen', items: [{ name: 'Eier', grams: 120 }] });
const MAKE = { meal, recipe };
const KINDS = ['meal', 'recipe'];
const NO4 = () => ({ emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' });
const ACUTE = { emergencySigns: 'EMERGENCY_REPORTED', urgentSigns: 'URGENT_REPORTED', newPainOrAcuteIllness: 'ACUTE_STOP' };
const aiOk = (kind) => { anthropic.next = kind === 'meal' ? { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"name":"E","summary":"","days":[]}' }] }
  : { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"minutes":10,"tools":[],"steps":["a"],"tips":""}' }] }; };
const boom = () => new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); },
  getOwnPropertyDescriptor() { throw new Error('boom'); }, getPrototypeOf() { throw new Error('boom'); } });
const throwing = (base, key) => { const o = { ...base }; Object.defineProperty(o, key, { enumerable: true, get() { throw new Error('boom'); } }); return o; };
const action = (kind) => (kind === 'recipe' ? 'nutrition_recipe' : 'nutrition_meal');

/** Gemeinsame Prüfung einer gesperrten HTTP-Antwort: Vertrag konsistent, nichts gezählt, keine KI. */
function assertBlocked(r, kind, status, code, safetyKind) {
  assert.equal(r.status, status, JSON.stringify(r.json));
  assert.equal(r.json.code, code);
  assert.equal(r.json.safety.kind, safetyKind);
  assert.equal(r.json.errorClass, safetyKind);
  assert.equal(r.json.safety.protocol, 'nutrition');
  assert.equal(r.json.safety.action, action(kind));
  assert.equal(r.json.safety.medicalAssessment, false);
  assert.deepEqual(G.blockViolations(r.status, r.json), []);
  assert.deepEqual(counters(), ZERO);
}

// =================================================================================================================
// N1–N9 je Anfrageart (meal und recipe) über HTTP
// =================================================================================================================
let nr = 1;
for (const kind of KINDS) {
  const make = MAKE[kind];
  test(pn(nr++, `${kind} N1 / NUT-01: akute Warnung in check → 422 Safety-Route, keine KI, kein Tageslimit`, 'API'), async () => {
    for (const [f, code] of Object.entries(ACUTE)) {
      reset();
      const r = await call({ ...make(), check: { ...NO4(), [f]: 'yes' } });
      assertBlocked(r, kind, 422, code, 'safety');
      assert.ok(r.json.safety.severity >= 3);
      assert.ok(r.json.safety.detailCodes.includes('NUTRITION_REQUEST_WITH_ACUTE_WARNING'));
      assert.ok(r.json.safety.emergency && r.json.safety.emergency.route === r.json.safety.route);
    }
  });
  test(pn(nr++, `${kind} N1 / NUT-02: akute Warnung auf oberster Ebene (ohne check) → 422, WARNING_FIELD_OUTSIDE_CHECK`, 'API'), async () => {
    for (const [f, code] of Object.entries(ACUTE)) {
      reset();
      const r = await call({ ...make(), [f]: 'yes' });
      assertBlocked(r, kind, 422, code, 'safety');
      assert.ok(r.json.safety.detailCodes.includes('WARNING_FIELD_OUTSIDE_CHECK'));
    }
  });
  test(pn(nr++, `${kind} N2 / NUT-07: check fehlt → bestehender Pfad unverändert (Positivkontrolle über KI-Attrappe)`, 'API'), async () => {
    aiOk(kind);
    const r = await call(make());
    assert.equal(r.status, 200); assert.equal(anthropic.calls.length, 1);
  });
  test(pn(nr++, `${kind} N3 / NUT-06: check: null → 400 SCHEMA_INVALID (Client-Eingabefehler), nicht wie fehlend`, 'API'), async () => {
    const r = await call({ ...make(), check: null });
    assertBlocked(r, kind, 400, 'SCHEMA_INVALID', 'protocol');
    assert.ok(r.json.safety.detailCodes.includes('NUTRITION_CHECK_INVALID'));
    assert.equal(r.json.safety.route, 'NEEDS_CLARIFICATION');
    assert.equal(r.json.safety.severity, 1);
  });
  test(pn(nr++, `${kind} N4 / NUT-03 / NUT-04: check als String, Zahl, Boolean, Array → 400, kein 503, keine KI`, 'API'), async () => {
    for (const c of ['kaputt', '', 1, 0, true, false, [], [NO4()]]) {
      reset();
      const r = await call({ ...make(), check: c });
      assertBlocked(r, kind, 400, 'SCHEMA_INVALID', 'protocol');
      assert.ok(r.json.safety.detailCodes.includes('NUTRITION_CHECK_INVALID'), JSON.stringify(c));
    }
  });
  test(pn(nr++, `${kind} N5: check {} und jedes Warnfeld einzeln fehlend → 400 NUTRITION_CHECK_INCOMPLETE`, 'API'), async () => {
    const bodies = [{}, ...CHECK_WARNING_FIELDS.map((f) => { const c = NO4(); delete c[f]; return c; })];
    for (const c of bodies) {
      reset();
      const r = await call({ ...make(), check: c });
      assertBlocked(r, kind, 400, 'SCHEMA_INVALID', 'protocol');
      assert.ok(r.json.safety.detailCodes.includes('NUTRITION_CHECK_INCOMPLETE'), JSON.stringify(c));
      assert.ok(r.json.safety.reasonCodes.includes('CHECK_WARNING_UNCLEAR'));
    }
  });
  test(pn(nr++, `${kind} N6 / NUT-05: Werte außerhalb ANSWER_VALUES (Groß-/Kleinschreibung, Boolean, Zahl, Text, null) → 400, keine Umwandlung`, 'API'), async () => {
    for (const v of ['YES', 'Yes', 'NO', 'No', ' no', 'nein', 'ja', true, false, 0, 1, null, 'maybe', '']) {
      for (const f of CHECK_WARNING_FIELDS) {
        reset();
        const r = await call({ ...make(), check: { ...NO4(), [f]: v } });
        assertBlocked(r, kind, 400, 'SCHEMA_INVALID', 'protocol');
        assert.ok(r.json.safety.detailCodes.includes('NUTRITION_CHECK_INVALID'), `${f}=${JSON.stringify(v)}`);
      }
    }
  });
  test(pn(nr++, `${kind} N7 / NUT-11: unknown und declined in jedem Feld → 422 CHECK_WARNING_UNCLEAR, kein Notfall erfunden`, 'API'), async () => {
    for (const v of ['unknown', 'declined']) {
      for (const f of CHECK_WARNING_FIELDS) {
        reset();
        const r = await call({ ...make(), check: { ...NO4(), [f]: v } });
        assertBlocked(r, kind, 422, 'CHECK_WARNING_UNCLEAR', 'safety');
        assert.equal(r.json.safety.route, 'NEEDS_CLARIFICATION');
        assert.equal(r.json.safety.severity, 1);
        assert.ok(!r.json.safety.reasonCodes.some((c) => REASONS[c].severity >= 2), 'keine Akut-/Scope-Gründe');
        // Bestehender Core-Vertrag: unklare Warnangabe trägt den Hinweis WARNING_UNCLEAR, aber keine Notfallroute.
        assert.equal(r.json.safety.emergency.contractKey, 'WARNING_UNCLEAR');
        assert.equal(r.json.safety.emergency.route, 'NEEDS_CLARIFICATION');
      }
    }
  });
  test(pn(nr++, `${kind} N8: vier gültige Nein-Antworten → zusätzliche Prüfung sperrt nicht; KI nur über Attrappe`, 'API'), async () => {
    aiOk(kind);
    const r = await call({ ...make(), check: NO4() });
    assert.equal(r.status, 200); assert.equal(anthropic.calls.length, 1);
    assert.equal(A.nutritionWarningBlock({ ...make(), check: NO4() }, kind), null);
  });
  test(pn(nr++, `${kind} N9 / NUT-10a: werfender Zugriff ohne lesbare Akutmeldung → 503 CORE_INTERNAL_ERROR (Adapterebene)`, 'ADAPTER'), () => {
    for (const body of [throwing(make(), 'check'), { ...make(), check: boom() }, { ...make(), check: throwing(NO4(), 'urgentSigns') },
      throwing({ ...make(), check: NO4() }, 'emergencySigns'), boom()]) {
      const g = A.nutritionWarningBlock(body, kind);
      assert.ok(g, 'nie null');
      assert.equal(g.status, 503); assert.equal(g.response.code, 'CORE_INTERNAL_ERROR'); assert.equal(g.response.safety.kind, 'technical');
      assert.ok(g.response.safety.detailCodes.includes('WARNING_CHECK_EXCEPTION'));
      assert.ok(!g.response.safety.reasonCodes.some((c) => REASONS[c].severity >= 3), 'kein erfundener Notfall');
      assert.deepEqual(A.blockViolations(g.status, g.response), []);
    }
  });
  test(pn(nr++, `${kind} N9 / NUT-10b: werfender Zugriff mit lesbarer Akutmeldung → Akutroute + CORE_INTERNAL_ERROR sichtbar`, 'ADAPTER'), () => {
    const cases = [
      [{ ...make(), check: throwing({ ...NO4(), emergencySigns: 'yes' }, 'urgentSigns') }, 'EMERGENCY_REPORTED'],
      [throwing({ ...make(), check: { ...NO4(), urgentSigns: 'yes' } }, 'emergencySigns'), 'URGENT_REPORTED'],
      [throwing({ ...make(), newPainOrAcuteIllness: 'yes' }, 'check'), 'ACUTE_STOP'],
      [{ ...make(), urgentSigns: 'yes', check: boom() }, 'URGENT_REPORTED'],
    ];
    for (const [body, code] of cases) {
      const g = A.nutritionWarningBlock(body, kind);
      assert.equal(g.status, 422); assert.equal(g.response.code, code);
      assert.ok(g.response.safety.reasonCodes.includes('CORE_INTERNAL_ERROR'));
      assert.ok(g.response.safety.detailCodes.includes('WARNING_CHECK_EXCEPTION'));
      assert.deepEqual(A.blockViolations(g.status, g.response), []);
    }
  });
}

// =================================================================================================================
// Ergänzende Pflichtfälle
// =================================================================================================================
test(pn(nr++, 'NUT-12: recipe mit ungültigem check (String) → 400, keine KI (Rezeptpfad umgeht den Vertrag nicht)', 'API'), async () => {
  const r = await call({ ...recipe(), check: 'kaputt' });
  assertBlocked(r, 'recipe', 400, 'SCHEMA_INVALID', 'protocol');
});

test(pn(nr++, 'NUT-13: unbekannte Anfrageart – bestehender Protokollvertrag (400 INVALID_INPUT), Akutmeldung hat Vorrang, nie als meal/recipe', 'API'), async () => {
  for (const c of ['kaputt', null, {}, { ...NO4(), emergencySigns: 'unknown' }, NO4()]) {
    reset();
    const r = await call({ kind: 'quatsch', check: c });
    assert.equal(r.status, 400); assert.equal(r.json.code, 'INVALID_INPUT'); assert.equal(r.json.safety, undefined); assert.deepEqual(counters(), ZERO);
  }
  reset();
  const r = await call({ kind: 'quatsch', check: 'kaputt', urgentSigns: 'yes' });
  assert.equal(r.status, 422); assert.equal(r.json.code, 'URGENT_REPORTED'); assert.equal(r.json.safety.action, 'unknown_kind'); assert.deepEqual(counters(), ZERO);
  reset();
  const r2 = await call({ kind: 'Meal', check: { ...NO4(), emergencySigns: 'yes' } });
  assert.equal(r2.status, 422); assert.equal(r2.json.safety.protocol, 'unknown'); assert.deepEqual(counters(), ZERO);
});

test(pn(nr++, 'NUT-08: check fehlt + bestehende Schwangerschaftsregel → bisherige 422 NOT_SUPPORTED bleibt; mit vier Nein ebenso', 'API'), async () => {
  for (const extra of [{}, { check: NO4() }]) {
    reset();
    const b = { ...meal(), ...extra }; b.safety = { ...b.safety, pregnant: true };
    const r = await call(b);
    assert.equal(r.status, 422); assert.equal(r.json.code, 'NOT_SUPPORTED'); assert.deepEqual(counters(), ZERO);
  }
});

test(pn(nr++, 'NUT-09: vier Nein-Antworten umgehen keine bestehende Allergie- oder Ernährungsprüfung', 'API'), async () => {
  const cases = [
    [(b) => { delete b.foodAllergy; }, 422, 'MISSING_SAFETY_INFO'],
    [(b) => { b.foodAllergy = true; }, 422, 'FOOD_ALLERGY'],
    [(b) => { b.extra = 'Nussallergie'; }, 422, 'ALLERGY_IN_TEXT'],
    [(b) => { b.safety = { ...b.safety, eatingDisorder: true }; }, 422, 'NOT_SUPPORTED'],
    [(b) => { b.safety = { ...b.safety, bariatric: true }; }, 400, 'INVALID_INPUT'], // Schlauchmagen-Modus ohne Phase (15.12.)
    [(b) => { b.safety = { ...b.safety, bariatric: true }; b.profile = { ...b.profile, bariatricPhase: '0-1' }; }, 422, 'BARIATRIC_EARLY'],
    [(b) => { b.safety = { ...b.safety, medical: true }; }, 422, 'NOT_SUPPORTED'],
    [(b) => { b.safety = { ...b.safety, breastfeeding: true }; }, 422, 'NOT_SUPPORTED'],
    [(b) => { b.profile = { ...b.profile, age: 16 }; }, 422, 'NOT_SUPPORTED'],
    [(b) => { b.safety = { ...b.safety, confirmed: false }; }, 422, 'MISSING_SAFETY_INFO'],
    [(b) => { b.profile = { ...b.profile, goal: 'lose' }; }, 422, 'GOAL_NOT_ALLOWED'],
    [(b) => { delete b.version; }, 426, 'CLIENT_OUTDATED'],
  ];
  for (const [mut, status, code] of cases) {
    reset();
    const b = { ...meal(), check: NO4() }; mut(b);
    const r = await call(b);
    assert.equal(r.status, status, code); assert.equal(r.json.code, code); assert.deepEqual(counters(), ZERO);
  }
  reset();
  const r = await call({ ...recipe(), check: NO4(), items: [] });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'INVALID_INPUT'); assert.deepEqual(counters(), ZERO);
});

test(pn(nr++, 'Widersprüchliche Quellen: negativer Wert hebt positive Akutmeldung der anderen Quelle nie auf', 'API'), async () => {
  for (const kind of KINDS) {
    for (const body of [{ ...MAKE[kind](), check: NO4(), emergencySigns: 'yes' }, { ...MAKE[kind](), check: { ...NO4(), emergencySigns: 'yes' }, emergencySigns: 'no' },
      { ...MAKE[kind](), check: { ...NO4(), urgentSigns: 'yes' }, urgentSigns: 'no', emergencySigns: 'no' }]) {
      reset();
      const r = await call(body);
      assert.equal(r.status, 422); assert.ok(r.json.safety.severity >= 3); assert.deepEqual(counters(), ZERO);
    }
  }
});

test(pn(nr++, 'Mehrere akute Gründe bleiben alle erhalten; code = dringlichster Grund', 'API'), async () => {
  const r = await call({ ...meal(), check: { emergencySigns: 'yes', urgentSigns: 'yes', newPainOrAcuteIllness: 'yes', newRestrictionOrHealthChange: 'no' } });
  assert.equal(r.status, 422); assert.equal(r.json.code, 'EMERGENCY_REPORTED');
  for (const c of ['EMERGENCY_REPORTED', 'URGENT_REPORTED', 'ACUTE_STOP']) assert.ok(r.json.safety.reasonCodes.includes(c), c);
  reset();
  const r2 = await call({ ...recipe(), check: { ...NO4(), newPainOrAcuteIllness: 'yes' }, urgentSigns: 'yes' });
  assert.equal(r2.json.code, 'URGENT_REPORTED'); assert.ok(r2.json.safety.reasonCodes.includes('ACUTE_STOP'));
});

test(pn(nr++, 'Akute Warnung zusammen mit ungültiger, unvollständiger oder unklarer Eingabe → Akutroute hat Vorrang, Detail bleibt sichtbar', 'API'), async () => {
  const cases = [
    [{ emergencySigns: 'yes' }, 'NUTRITION_CHECK_INCOMPLETE'],
    [{ ...NO4(), urgentSigns: 'yes', emergencySigns: 'YES' }, 'NUTRITION_CHECK_INVALID'],
    [{ ...NO4(), newPainOrAcuteIllness: 'yes', urgentSigns: 'unknown' }, null],
  ];
  for (const kind of KINDS) {
    for (const [c, detail] of cases) {
      reset();
      const r = await call({ ...MAKE[kind](), check: c });
      assert.equal(r.status, 422); assert.ok(r.json.safety.severity >= 3); assert.equal(r.json.safety.kind, 'safety');
      if (detail) assert.ok(r.json.safety.detailCodes.includes(detail), detail);
      assert.deepEqual(G.blockViolations(r.status, r.json), []); assert.deepEqual(counters(), ZERO);
    }
    for (const c of [null, 'kaputt', [], {}]) {
      reset();
      const r = await call({ ...MAKE[kind](), check: c, emergencySigns: 'yes' });
      assert.equal(r.status, 422); assert.equal(r.json.code, 'EMERGENCY_REPORTED'); assert.ok(r.json.safety.detailCodes.some((d) => d.startsWith('NUTRITION_CHECK_')));
      assert.deepEqual(counters(), ZERO);
    }
  }
});

test(pn(nr++, 'SAFETY_CHANGED (vollständiger check, Änderung gemeldet) → bestehende Core-Route NEEDS_CLARIFICATION, S1, kein Notfall', 'API'), async () => {
  for (const kind of KINDS) {
    reset();
    const r = await call({ ...MAKE[kind](), check: { ...NO4(), newRestrictionOrHealthChange: 'yes' } });
    assertBlocked(r, kind, 422, 'SAFETY_CHANGED', 'safety');
    assert.deepEqual(r.json.safety.reasonCodes, ['SAFETY_CHANGED']);
    assert.equal(r.json.safety.route, 'NEEDS_CLARIFICATION'); assert.equal(r.json.safety.severity, 1); assert.equal(r.json.safety.emergency, null);
    // Oberste Ebene: nur akute Meldungen zählen dort (bestehender Vertrag); eine Änderungsmeldung oben sperrt nicht.
    reset(); aiOk(kind);
    const ok = await call({ ...MAKE[kind](), newRestrictionOrHealthChange: 'yes' });
    assert.equal(ok.status, 200);
  }
});

test(pn(nr++, 'Keine Umwandlung nicht akuter Meldungen in einen Notfall (alle Nicht-Akut-Kombinationen höchstens S1)', 'ADAPTER'), () => {
  const vals = ['no', 'unknown', 'declined'];
  for (const a of vals) for (const b of vals) for (const c of vals) for (const d of [...vals, 'yes']) {
    const g = A.nutritionWarningBlock({ kind: 'meal', check: { emergencySigns: a, urgentSigns: b, newPainOrAcuteIllness: c, newRestrictionOrHealthChange: d } }, 'meal');
    if (g === null) { assert.ok(a === 'no' && b === 'no' && c === 'no' && d === 'no'); continue; }
    assert.ok(g.response.safety.severity <= 1, JSON.stringify([a, b, c, d]));
    assert.notEqual(g.status, 503);
  }
});

test(pn(nr++, 'Adapter: explizites undefined (check und Warnfeld) ist nicht „fehlend“ und nie Freigabe', 'ADAPTER'), () => {
  const g = A.nutritionWarningBlock({ kind: 'meal', check: undefined }, 'meal');
  assert.equal(g.status, 400); assert.ok(g.response.safety.detailCodes.includes('NUTRITION_CHECK_INVALID'));
  const g2 = A.nutritionWarningBlock({ kind: 'meal', check: { ...NO4(), urgentSigns: undefined } }, 'meal');
  assert.equal(g2.status, 400); assert.ok(g2.response.safety.detailCodes.includes('NUTRITION_CHECK_INVALID'));
  assert.equal(A.nutritionWarningBlock({ kind: 'meal' }, 'meal'), null);
  assert.equal(A.classifyNutritionCheck({ kind: 'meal' }).state, 'absent');
  assert.equal(A.classifyNutritionCheck({ kind: 'meal', check: undefined }).state, 'invalid');
});

test(pn(nr++, 'Adapter: classifyNutritionCheck – Zustände, Quellen getrennt, Werte nie umgewandelt, nie Ausnahme', 'ADAPTER'), () => {
  const C = A.classifyNutritionCheck;
  assert.equal(C({ check: NO4() }).state, 'complete');
  assert.deepEqual(C({ check: NO4() }).clarificationCodes, []);
  assert.equal(C({ check: {} }).state, 'incomplete');
  assert.equal(C({ check: { ...NO4(), emergencySigns: 'YES' } }).state, 'invalid');
  assert.deepEqual(C({ check: { ...NO4(), emergencySigns: 'YES' } }).acuteCodes, []);
  assert.deepEqual(C({ check: { ...NO4(), emergencySigns: 'unknown' } }).clarificationCodes, ['CHECK_WARNING_UNCLEAR']);
  assert.deepEqual(C({ emergencySigns: 'yes', check: NO4() }).acuteCodes, ['EMERGENCY_REPORTED']);
  assert.equal(C({ emergencySigns: 'yes', check: NO4() }).outsideCheck, true);
  // Oberste Ebene: unklare Werte erzeugen dort keinen Grund (bestehender Vertrag, nur 'yes' zählt).
  assert.deepEqual(C({ emergencySigns: 'unknown' }).clarificationCodes, []);
  for (const x of [undefined, null, 'x', 1, [], boom(), throwing({}, 'check')]) assert.doesNotThrow(() => C(x));
  assert.equal(C(boom()).broken, true);
  // Fremde Felder (purpose, boundAction, sessionId …) werden für Ernährung weder verlangt noch ausgewertet.
  assert.equal(C({ check: { ...NO4(), purpose: 'generate', boundAction: 'apply', sessionId: 'x', profileId: 'y' } }).state, 'complete');
});

test(pn(nr++, 'Adapter: Proxy-/Getter-Fehler im check verdeckt die lesbare Akutmeldung einer anderen Quelle nicht', 'ADAPTER'), () => {
  for (const f of CHECK_WARNING_FIELDS) {
    const body = { kind: 'meal', check: throwing({ ...NO4(), urgentSigns: f === 'urgentSigns' ? 'no' : 'yes' }, f) };
    const g = A.nutritionWarningBlock(body, 'meal');
    if (f === 'urgentSigns') { assert.equal(g.status, 503); continue; }
    assert.equal(g.status, 422); assert.equal(g.response.code, 'URGENT_REPORTED'); assert.ok(g.response.safety.reasonCodes.includes('CORE_INTERNAL_ERROR'));
  }
});

test(pn(nr++, 'Adapter: nutritionWarningBlock wirft nie und liefert nie allowed:true', 'ADAPTER'), () => {
  const weird = [undefined, null, 1, 'x', [], boom(), Object.create(null), { check: boom() }, { check: Object.create({ emergencySigns: 'yes' }) },
    { check: new Proxy({}, { getPrototypeOf() { throw new Error('boom'); } }) }];
  for (const w of weird) for (const kind of [...KINDS, 'other']) {
    let g; assert.doesNotThrow(() => { g = A.nutritionWarningBlock(w, kind); });
    if (g) assert.equal(g.allowed, false);
  }
});

test(pn(nr++, 'Server-Bündel stimmt im Verhalten mit dem Core-Quelltext überein (Stichprobe)', 'BUNDLE'), () => {
  const samples = [{ check: null }, { check: {} }, { check: NO4() }, { check: { ...NO4(), urgentSigns: 'declined' } }, { check: { ...NO4(), emergencySigns: 'yes' } },
    { emergencySigns: 'yes' }, { check: { ...NO4(), newRestrictionOrHealthChange: 'yes' } }, { check: 'x' }];
  for (const s of samples) for (const kind of KINDS) {
    const a = A.nutritionWarningBlock({ kind, ...s }, kind); const b = G.nutritionWarningBlock({ kind, ...s }, kind);
    assert.deepEqual(a && { st: a.status, r: a.response }, b && { st: b.status, r: b.response });
  }
});

test(pn(nr++, 'Trainingspfad unverändert: Trainingsanfrage mit Ernährungs-ähnlichem check geht nie in den Ernährungsvertrag', 'API'), async () => {
  for (const c of [null, {}, NO4(), { ...NO4(), urgentSigns: 'unknown' }]) {
    reset();
    const r = await call({ kind: 'training', schemaVersion: 3, protocolVersion: 3, check: c });
    assert.notEqual(r.json.safety.protocol, 'nutrition'); assert.ok(r.status >= 400); assert.deepEqual(counters(), ZERO);
  }
  reset();
  const r = await call({ kind: 'training', schemaVersion: 3, protocolVersion: 3, check: { ...NO4(), emergencySigns: 'yes' } });
  assert.equal(r.status, 422); assert.equal(r.json.code, 'EMERGENCY_REPORTED'); assert.equal(r.json.safety.protocol, 'v3');
});

test(pn(nr++, 'Datenpfad: Warncheck geht nie an die KI (Prompt und Parameter ohne Warnfelder), auch bei vier Nein', 'DATA'), async () => {
  for (const kind of KINDS) {
    reset(); aiOk(kind);
    const r = await call({ ...MAKE[kind](), check: { ...NO4(), purpose: 'generate' } });
    assert.equal(r.status, 200);
    const sent = JSON.stringify(anthropic.calls[0]);
    for (const f of [...CHECK_WARNING_FIELDS, 'check', 'purpose']) assert.ok(!sent.includes(f), `${kind}: ${f} an KI`);
  }
});

test(pn(nr++, 'Datenpfad: gesperrte Anfragen schreiben nichts (kein Upsert, keine Nutzung) und protokollieren keine Gesundheitsangaben', 'DATA'), async () => {
  const lines = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  try {
    for (const kind of KINDS) {
      for (const c of [null, 'x', {}, { ...NO4(), urgentSigns: 'declined' }, { ...NO4(), emergencySigns: 'yes' }, { ...NO4(), newRestrictionOrHealthChange: 'yes' }]) {
        reset();
        const r = await call({ ...MAKE[kind](), check: c });
        assert.ok(r.status >= 400); assert.equal(supa.upserts.length, 0); assert.deepEqual(counters(), ZERO);
      }
    }
  } finally { Object.assign(console, orig); }
  for (const l of lines) for (const f of CHECK_WARNING_FIELDS) assert.ok(!l.includes(f), l);
  assert.deepEqual(lines, []);
});

test(pn(nr++, 'Antworttexte: neutral, keine Diagnose; Fehlertext nennt keine übermittelten Werte', 'API'), async () => {
  const r = await call({ ...meal(), check: { ...NO4(), urgentSigns: 'NEIN-xyz' } });
  assert.equal(r.status, 400);
  assert.ok(!JSON.stringify(r.json).includes('NEIN-xyz'));
  assert.equal(r.json.safety.medicalAssessment, false);
});

test(pn(nr++, 'Statuscodes: Client-Eingabefehler nie 503; interner Fehler nie 4xx-Eingabefehler; blockierend nie 200', 'ADAPTER'), () => {
  for (const c of [null, 'x', 1, true, [], {}, { ...NO4(), emergencySigns: 'Yes' }]) {
    const g = A.nutritionWarningBlock({ kind: 'meal', check: c }, 'meal');
    assert.equal(g.status, 400); assert.equal(g.response.safety.kind, 'protocol');
  }
  const t = A.nutritionWarningBlock({ kind: 'meal', check: boom() }, 'meal');
  assert.equal(t.status, 503); assert.equal(t.response.safety.kind, 'technical');
  assert.ok(ANSWER_VALUES.length === 4);
});

test(pn(nr++, 'NUT-14 / NUT-15: nur Analyse – analyze-food und Client-Ernährungspfad unverändert (Quelltext-Nachweis)', 'SRC'), async () => {
  const { readFileSync } = await import('node:fs');
  const af = readFileSync(new URL('../supabase/functions/analyze-food/index.ts', import.meta.url), 'utf8');
  assert.ok(!/check|emergencySigns|nutritionWarningBlock|azm-safety-core/.test(af), 'analyze-food ohne Warnvertrag (U10, P0.1d.2)');
  const mp = readFileSync(new URL('../js/mealplan.js', import.meta.url), 'utf8');
  // GEÄNDERT in P0.2 (C-99/C-100): Der Client kann einen eigenen Ernährungs-Warncheck senden – ausschließlich über
  // NC.attachCheck hinter NUTRITION_CHECK_TRANSMIT (Standard aus); currentNotice nur zur Akutanzeige nach einem „Ja“.
  assert.ok(!/emergencySigns|safety-local-store/.test(mp), 'keine Warnfelder/Store direkt im Client-Ernährungspfad');
  assert.equal((mp.match(/NC\.attachCheck\(/g) || []).length, 2); assert.equal((mp.match(/NC\.attachCheck\([^\n]*NUTRITION_CHECK_TRANSMIT\)/g) || []).length, 2);
  assert.match(readFileSync(new URL('../js/p02-dev-config.js', import.meta.url), 'utf8'), /export const NUTRITION_CHECK_TRANSMIT = false;/);
});
