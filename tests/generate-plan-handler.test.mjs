// Die echte Edge Function generate-plan mit Attrappen für Deno, Supabase und Anthropic.
// Prüft vor allem: ungültige oder unsichere Anfragen lösen KEINEN KI-Aufruf aus.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { call, reset, anthropic, supa, mod } from './setup/edge.mjs';
import { blockViolations } from '../supabase/functions/generate-plan/azm-safety-core.generated.js';
import { adult, legacyV165, meal } from './fixtures.mjs';

beforeEach(reset);

// GEÄNDERT in P0.1b.1 (Safety-Gate, Default-off). Alt: gültige v2-Anfrage → 200, genau 1 KI-Aufruf, Nutzung 1.
// Neu: 409 LEGACY_REVIEW_REQUIRED, 0 KI-Aufrufe, Nutzung 0 (v2 ist kein vollständiges v3-Profil; Serverautorität,
// Policy und Feature fehlen). Der Prompt-Aufbau (Sicherheitsprofil vollständig im Prompt) wird direkt geprüft.
test('gültige v2-Anfrage: gesperrt vor der KI (P0.1b.1); Prompt-Aufbau enthält das Sicherheitsprofil weiterhin vollständig', async () => {
  const b = adult(); b.profile = { sex: 'f', ageGroup: 'u18', pregnancy: 'pregnant', pains: ['knee'] };
  const r = await call(b);
  // GEÄNDERT in P0.1b.2 (B03): v2 mit Scope-/Stop-Gründen ab S2 → 422 mit dem dringlichsten Grund statt pauschal 409.
  assert.equal(r.status, 422);
  assert.equal(r.json.code, r.json.safety.reasonCodes[0]);
  for (const c of ['UNEXPLAINED_PAIN_OR_LIMIT', 'AGE_UNSUPPORTED', 'PREGNANCY_SCOPE', 'LEGACY_REVIEW_REQUIRED']) assert.ok(r.json.safety.reasonCodes.includes(c), c);
  assert.equal(r.json.safety.blocked, true);
  assert.equal(anthropic.calls.length, 0);
  assert.equal(supa.usage, 0);
  const v = mod.validateTrainingRequest(b); const s = mod.assessSafety(v.input);
  const content = mod.buildTrainingPrompt(v.input, s);
  assert.ok(content.startsWith('Erstelle meinen Trainingsplan.'));
  assert.ok(content.includes(mod.SAFETY_TEXT.pregnant) && content.includes(mod.SAFETY_TEXT.minor) && content.includes('Knie'));
});

/** Bisherige v2-Eingabeprüfung (validateTrainingRequest, dann assessSafety) direkt – sie bleibt für die spätere Freigabe erhalten. */
const gateViolations = (r) => blockViolations(r.status, r.json);
function legacyCheck(b) {
  const v = mod.validateTrainingRequest(b);
  if (!v.ok) return v;
  return mod.assessSafety(v.input);
}

const invalid = [
  ['ungültiger Typ', (b) => { b.training.minutes = 'sechzig'; }, 400, 'INVALID_INPUT'],
  ['fehlende Beschwerden-Angabe', (b) => { delete b.profile.pains; }, 422, 'MISSING_SAFETY_INFO'],
  ['fehlende Altersgruppe', (b) => { b.profile.ageGroup = null; }, 422, 'MISSING_SAFETY_INFO'],
  ['Frau ohne Schwangerschafts-Angabe', (b) => { b.profile.sex = 'f'; b.profile.pregnancy = null; }, 422, 'MISSING_SAFETY_INFO'],
  // Geändert in Phase 3.2: nur unbestätigt ein Widerspruch (bestätigt wird die Angabe berücksichtigt, siehe health-consistency.test)
  ['Mann + schwanger (unbestätigt)', (b) => { b.profile.pregnancy = 'pregnant'; b.confirmed.pregnancy = false; }, 422, 'CONTRADICTION'],
  ['doppelter Wochentag', (b) => { b.training.days = ['Montag', 'Montag']; }, 400, 'INVALID_INPUT'],
  ['zu langer Wunsch', (b) => { b.wishes = 'x'.repeat(601); }, 400, 'INVALID_INPUT'],
];
// GEÄNDERT in P0.1b.2 (B03): Über HTTP läuft zuerst das Safety-Gate, damit jede Trainingssperre denselben safety-Vertrag
// hat (vorher: alte Formate ohne safety-Objekt). Die bisherigen Status/Codes der v2-Prüfung werden direkt an der
// unveränderten Prüffunktion festgehalten; über HTTP gilt: gesperrt, strukturiert, 0 KI-Aufrufe, nichts gezählt.
for (const [name, mut, status, code] of invalid) {
  test(`kein KI-Aufruf bei: ${name}`, async () => {
    const b = adult(); mut(b);
    const old = legacyCheck(b);
    assert.equal(old.ok, false);
    assert.equal(old.status, status);
    assert.equal(old.code, code);
    assert.ok(typeof old.error === 'string' && old.error.length > 10, 'verständliche Meldung');
    assert.ok(Array.isArray(old.details) && old.details.length >= 1, 'strukturierte Details');
    const r = await call(b);
    assert.ok([409, 422].includes(r.status), String(r.status));
    assert.equal(r.json.safety.blocked, true);
    assert.deepEqual(gateViolations(r), []);
    assert.ok(typeof r.json.error === 'string' && r.json.error.length > 10, 'verständliche Meldung');
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.equal(anthropic.calls.length, 0);
    assert.equal(supa.usage, 0, 'nichts gezählt');
  });
}

test('kaputter Body (kein JSON, null, Liste, Zahl): 400 mit JSON und CORS, kein KI-Aufruf', async () => {
  for (const raw of ['{kaputt', 'null', '[]', '42', '"text"']) {
    const r = await call(raw, { raw: true });
    assert.equal(r.status, 400, raw);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.ok(r.json && r.json.error, raw);
  }
  assert.equal(anthropic.calls.length, 0);
});

test('unbekannte Art (kind) wird abgelehnt', async () => {
  const r = await call({ ...adult(), kind: 'hack' });
  assert.equal(r.status, 400);
  assert.equal(anthropic.calls.length, 0);
});

test('nicht angemeldet: 401, kein KI-Aufruf', async () => {
  const r = await call(adult(), { token: 'falsch' });
  assert.equal(r.status, 401);
  assert.equal(anthropic.calls.length, 0);
});

// GEÄNDERT in P0.1b.1: Das Safety-Gate läuft VOR dem Tageslimit. Training → 409 (kein Lesen des Zählers nötig);
// das Tageslimit selbst wird über den Ernährungspfad geprüft (unverändert 429 ohne KI-Aufruf).
test('Tageslimit: 429 ohne KI-Aufruf (Ernährung); Training wird schon vorher gesperrt', async () => {
  supa.usage = 30;
  let r = await call(meal());
  assert.equal(r.status, 429);
  r = await call(adult());
  assert.equal(r.status, 409);
  assert.equal(anthropic.calls.length, 0);
});

// Geändert in Phase 2.1.1: Alte Anfragen werden nicht mehr übersetzt. Die alte App hat die Heim-Ausstattung
// (Kurzhanteln + Bank) vorausgewählt und kann keine ausdrückliche Bestätigung nachweisen.
test('alte App v1.65: 426 CLIENT_OUTDATED mit Bitte um Neuladen, kein KI-Aufruf', async () => {
  const r = await call(legacyV165());
  assert.equal(r.status, 426);
  assert.equal(r.json.code, 'CLIENT_OUTDATED');
  assert.match(r.json.error, /neu .*beantworte die Fragen/);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal(anthropic.calls.length, 0);
  assert.equal(supa.usage, 0);
});

test('alte App ohne Beschwerden-Feld: ebenfalls CLIENT_OUTDATED, kein KI-Aufruf', async () => {
  const b = legacyV165(); delete b.pains;
  const r = await call(b);
  assert.equal(r.status, 426);
  assert.equal(r.json.code, 'CLIENT_OUTDATED');
  assert.equal(anthropic.calls.length, 0);
});

// GEÄNDERT in P0.1b.1: KI-Fehlerbehandlung über den Ernährungspfad (Training erreicht die KI nicht mehr).
test('Fehler der KI werden weiter sauber gemeldet', async () => {
  const { default: Anthropic } = await import('npm:@anthropic-ai/sdk');
  anthropic.next = new Anthropic.RateLimitError(429, 'busy');
  let r = await call(meal());
  assert.equal(r.status, 429);
  anthropic.next = { stop_reason: 'refusal', content: [] };
  r = await call(meal());
  assert.equal(r.status, 422);
  assert.equal(supa.usage, 0, 'fehlgeschlagene Anfragen werden wie bisher nicht gezählt');
});

test('Ernährungsplan (Version 2, Ziele vom Server) und Kochanleitung: je 1 KI-Aufruf', async () => {
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"name":"E","summary":"","days":[]}' }] };
  // Geändert in Phase 3.1: Ernährungsplan nur noch mit Version 2 (Angaben aus dem Bedarfsrechner, Ziele rechnet der Server).
  let r = await call({ kind: 'meal', version: 2, profile: { sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'keep' },
    safety: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true },
    foodAllergy: false, // ab Phase 3.2 Pflicht
    diet: 'veg', meals: 4, effort: 'quick', extra: 'keine Pilze', targets: { kcal: 2200, protein: 140, carbs: 250, fat: 70 } });
  assert.equal(r.status, 200);
  // AZM 2.0.4: ohne App-Tagesziel (dayTarget) schätzt der Server mit derselben Formel wie die Ernährungsengine (PAL 1,6).
  assert.match(anthropic.calls[0].messages[0].content, /^Erstelle meinen Ernährungsplan\.\nZielwerte pro Tag: 2850 kcal, 128 g Eiweiß, 407 g Kohlenhydrate, 79 g Fett\n/);
  assert.equal(anthropic.calls[0].output_config.effort, 'low');
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"minutes":10,"tools":[],"steps":["a"],"tips":""}' }] };
  r = await call({ kind: 'recipe', title: 'Omelett', items: [{ name: 'Eier', grams: 120 }, null, 'kaputt'] });
  assert.equal(r.status, 200);
  assert.match(anthropic.calls[1].messages[0].content, /^Schreibe eine genaue Kochanleitung\.\nGericht: Omelett\nZutaten \(für 1 Portion\):\n- Eier: 120 g$/);
  r = await call({ kind: 'recipe', title: 'Leer', items: 'nichts' });
  assert.equal(r.status, 400);
  assert.equal(anthropic.calls.length, 2);
});
