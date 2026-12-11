// Die echte Edge Function generate-plan mit Attrappen für Deno, Supabase und Anthropic.
// Prüft vor allem: ungültige oder unsichere Anfragen lösen KEINEN KI-Aufruf aus.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { call, reset, anthropic, supa, mod } from './setup/edge.mjs';
import { adult, legacyV165 } from './fixtures.mjs';

beforeEach(reset);

test('gültige Anfrage: genau ein KI-Aufruf, Sicherheitsprofil im Prompt, Nutzung gezählt', async () => {
  const b = adult(); b.profile = { sex: 'f', ageGroup: 'u18', pregnancy: 'pregnant', pains: ['knee'] };
  const r = await call(b);
  assert.equal(r.status, 200);
  assert.equal(r.json.name, 'Testplan');
  assert.equal(anthropic.calls.length, 1);
  const p = anthropic.calls[0];
  assert.equal(p.system, mod.SYSTEM);
  assert.equal(p.output_config.effort, 'medium');
  assert.deepEqual(Object.keys(p.output_config.format.schema.properties).sort(), ['days', 'name', 'summary', 'tips'], 'Antwortschema unverändert');
  const content = p.messages[0].content;
  assert.ok(content.startsWith('Erstelle meinen Trainingsplan.'));
  assert.ok(content.includes(mod.SAFETY_TEXT.pregnant) && content.includes(mod.SAFETY_TEXT.minor) && content.includes('Knie'));
  assert.equal(supa.usage, 1);
});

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
for (const [name, mut, status, code] of invalid) {
  test(`kein KI-Aufruf bei: ${name}`, async () => {
    const b = adult(); mut(b);
    const r = await call(b);
    assert.equal(r.status, status);
    assert.equal(r.json.code, code);
    assert.ok(typeof r.json.error === 'string' && r.json.error.length > 10, 'verständliche Meldung');
    assert.ok(Array.isArray(r.json.details) && r.json.details.length >= 1, 'strukturierte Details');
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

test('Tageslimit: 429 ohne KI-Aufruf', async () => {
  supa.usage = 30;
  const r = await call(adult());
  assert.equal(r.status, 429);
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

test('Fehler der KI werden weiter sauber gemeldet', async () => {
  const { default: Anthropic } = await import('npm:@anthropic-ai/sdk');
  anthropic.next = new Anthropic.RateLimitError(429, 'busy');
  let r = await call(adult());
  assert.equal(r.status, 429);
  anthropic.next = { stop_reason: 'refusal', content: [] };
  r = await call(adult());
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
  assert.match(anthropic.calls[0].messages[0].content, /^Erstelle meinen Ernährungsplan\.\nZielwerte pro Tag: 2320 kcal, 160 g Eiweiß, 258 g Kohlenhydrate, 72 g Fett\n/);
  assert.equal(anthropic.calls[0].output_config.effort, 'low');
  anthropic.next = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"minutes":10,"tools":[],"steps":["a"],"tips":""}' }] };
  r = await call({ kind: 'recipe', title: 'Omelett', items: [{ name: 'Eier', grams: 120 }, null, 'kaputt'] });
  assert.equal(r.status, 200);
  assert.match(anthropic.calls[1].messages[0].content, /^Schreibe eine genaue Kochanleitung\.\nGericht: Omelett\nZutaten \(für 1 Portion\):\n- Eier: 120 g$/);
  r = await call({ kind: 'recipe', title: 'Leer', items: 'nichts' });
  assert.equal(r.status, 400);
  assert.equal(anthropic.calls.length, 2);
});
