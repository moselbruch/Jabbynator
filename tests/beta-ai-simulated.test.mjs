// Beta – simulierter KI-Transport (AZM_AI_TRANSPORT=simulated) für analyze-food und generate-plan.
// Nur Attrappen: kein Netz, keine KI. Belegt: nie ein Anthropic-Aufruf, kein Schlüssel nötig, alle Gates bleiben,
// Antworten sind schema- bzw. validatorkonform und als simuliert markiert, kein Kosteneintrag.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { call, reset, anthropic, supa, mod } from './setup/edge.mjs';
import { adult, meal } from './fixtures.mjs';
import { readAiTransport, simulatedTrainingPlan, simulatedMealPlan, simulatedFood, simulatedLabel, SIMULATED_LABEL } from '../supabase/functions/_shared/ai-simulated.ts';

const genHandler = globalThis.__handler;
await import('../supabase/functions/analyze-food/index.ts');
const foodHandler = globalThis.__handler;
globalThis.__handler = genHandler;
const food = async (body) => { const r = await foodHandler(new Request('http://localhost.invalid/analyze-food', { method: 'POST', headers: { Authorization: 'Bearer test-token' }, body: JSON.stringify(body) })); return { status: r.status, json: await r.json() }; };
const B = supa.budget;
const env = (o) => ({ get: (k) => o[k] });
const SIM = { AZM_AI_TRANSPORT: 'simulated', ANTHROPIC_API_KEY: undefined };
async function withEnv(over, fn) {
  const orig = globalThis.Deno.env.get;
  globalThis.Deno.env.get = (k) => (k in over ? over[k] : orig(k));
  try { return await fn(); } finally { globalThis.Deno.env.get = orig; }
}
async function quiet(fn) { const l = console.log, e = console.error, w = console.warn; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { console.log = l; console.error = e; console.warn = w; } }
beforeEach(reset);

test('BETA-SIM-01 AZM_AI_TRANSPORT: Standard anthropic, simulated, sonst Fehler', () => {
  assert.deepEqual(readAiTransport(env({})), { ok: true, mode: 'anthropic' });
  assert.deepEqual(readAiTransport(env({ AZM_AI_TRANSPORT: ' ' })), { ok: true, mode: 'anthropic' });
  assert.deepEqual(readAiTransport(env({ AZM_AI_TRANSPORT: 'anthropic' })), { ok: true, mode: 'anthropic' });
  assert.deepEqual(readAiTransport(env({ AZM_AI_TRANSPORT: 'Simulated' })), { ok: true, mode: 'simulated' });
  for (const v of ['sim', 'true', 'fake']) assert.deepEqual(readAiTransport(env({ AZM_AI_TRANSPORT: v })), { ok: false, code: 'AI_TRANSPORT_INVALID' });
});

test('BETA-SIM-02 analyze-food simuliert (Foto, Text, Etikett): ohne Schlüssel, kein Anthropic-Aufruf, Kontingent + Budget-Gate, kein Kosteneintrag', async () => {
  await quiet(() => withEnv(SIM, async () => {
    for (const body of [{ text: 'Reis mit Hähnchen' }, { image: 'AAAA', mediaType: 'image/jpeg' }]) {
      reset();
      const r = await food(body);
      assert.equal(r.status, 200);
      assert.equal(r.json.simulated, true); assert.equal(r.json.is_food, true); assert.equal(r.json.title, SIMULATED_LABEL);
      assert.equal(r.json.items.length, 2);
      for (const it of r.json.items) for (const k of ['name', 'grams', 'kcal', 'protein', 'carbs', 'fat']) assert.ok(k in it, k);
      assert.equal(Object.keys(r.json.micros).length, 12);
      assert.equal(anthropic.calls.length, 0);
      assert.equal(supa.usage, 1, 'Kontingent zählt wie bei echter Erkennung');
      assert.deepEqual(B.calls.map((c) => c.name), ['ai_budget_check']); assert.equal(B.records.length, 0, 'kein Kosteneintrag');
    }
    reset();
    const l = await food({ image: 'AAAA', mode: 'label' });
    assert.equal(l.status, 200); assert.equal(l.json.is_label, true); assert.equal(l.json.simulated, true);
    assert.equal(l.json.nutrients.vitD, 20); assert.equal(l.json.nutrients.b12, null); assert.deepEqual(l.json.macros, { kcal: null, protein: null, carbs: null, fat: null });
    // Gates bleiben: Tageslimit, Budget, Eingabe
    reset(); supa.usage = 30;
    assert.equal((await food({ text: 'x' })).status, 429);
    reset(); B.spentUsd = 20;
    const b = await food({ text: 'x' }); assert.equal(b.json.code, 'AI_BUDGET_EXHAUSTED'); assert.equal(supa.usage, 0);
    reset();
    assert.equal((await food({})).status, 400);
    assert.equal(anthropic.calls.length, 0);
  }));
  // ungültiger Wert → kein Aufruf, kein Kontingent
  await quiet(() => withEnv({ AZM_AI_TRANSPORT: 'kaputt' }, async () => {
    reset();
    const r = await food({ text: 'x' });
    assert.equal(r.status, 503); assert.equal(r.json.code, 'AI_TRANSPORT_INVALID'); assert.equal(anthropic.calls.length, 0); assert.equal(supa.usage, 0);
  }));
  assert.deepEqual(Object.keys(simulatedFood()).sort(), ['is_food', 'items', 'micros', 'note', 'title']);
  assert.deepEqual(Object.keys(simulatedLabel()).sort(), ['is_label', 'macros', 'name', 'nutrients', 'serving']);
});

test('BETA-SIM-03 generate-plan simuliert: Ernährungsplan trifft die geprüften Ziele, Rezept, Safety-Gate/Validierung bleiben', async () => {
  await quiet(() => withEnv(SIM, async () => {
    const r = await call(meal());
    assert.equal(r.status, 200); assert.equal(r.json.simulated, true); assert.match(r.json.name, /simuliert/);
    assert.equal(r.json.days.length, 7);
    const v = mod.validateMealRequest(meal()); assert.ok(v.ok);
    for (const d of r.json.days) {
      assert.equal(d.meals.length, 4);
      const sum = (k) => d.meals.flatMap((m) => m.items).reduce((a, x) => a + x[k], 0);
      assert.ok(Math.abs(sum('kcal') - v.input.targets.kcal) <= 8, `kcal ${sum('kcal')}`);
      assert.ok(Math.abs(sum('protein') - v.input.targets.protein) <= 1);
    }
    assert.equal(anthropic.calls.length, 0); assert.equal(supa.usage, 1); assert.equal(B.records.length, 0);
    reset();
    const rc = await call({ kind: 'recipe', title: 'Omelett', items: [{ name: 'Eier', grams: 120 }] });
    assert.equal(rc.status, 200); assert.equal(rc.json.simulated, true); assert.ok(rc.json.steps.length >= 4);
    assert.equal(anthropic.calls.length, 0);
    // Safety-/Eingabe-Gates unverändert: akute Warnung, Schwangerschaft, leeres Rezept, Training (gesperrt)
    reset();
    const w = await call({ ...meal(), check: { emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' } });
    assert.equal(w.status, 422); assert.equal(w.json.code, 'EMERGENCY_REPORTED');
    const p = await call({ ...meal(), safety: { ...meal().safety, pregnant: true } }); assert.equal(p.status, 422);
    assert.equal((await call({ kind: 'recipe', items: [] })).status, 400);
    const t = await call(adult()); assert.notEqual(t.status, 200); assert.equal(t.json.safety.blocked, true);
    assert.equal(anthropic.calls.length, 0); assert.equal(supa.usage, 0);
    reset(); B.spentUsd = 20;
    assert.equal((await call(meal())).json.code, 'AI_BUDGET_EXHAUSTED'); assert.equal(supa.usage, 0);
  }));
  // Standard (ohne Variable): unverändert echter Transport (Attrappe), Kosteneintrag
  await quiet(async () => { reset(); const r = await call(meal()); assert.equal(r.status, 200); assert.equal(r.json.simulated, undefined); assert.equal(anthropic.calls.length, 1); assert.equal(B.records.length, 1); });
});

test('BETA-SIM-04 simulierter Trainingsplan besteht den Server-Validator (Studio, Zuhause, Körpergewicht, Ausschlüsse, Cardio)', () => {
  const variants = [
    (b) => b,
    (b) => { b.training.days = ['Montag', 'Dienstag', 'Donnerstag', 'Freitag', 'Samstag']; b.training.cardio = 'none'; },
    (b) => { b.equipment = { location: 'home', home: ['db', 'bench', 'band'] }; },
    (b) => { b.equipment = { location: 'bodyweight', home: [] }; b.training.cardio = 'days'; b.exclusions = [{ name: 'Liegestütze', category: 'pain' }]; },
    (b) => { b.exclusions = [{ name: 'Bankdrücken (Langhantel)', category: 'forbidden' }]; b.preferences.disliked = [{ name: 'Kniebeugen (Langhantel)', reason: 'dislike' }]; },
  ];
  for (const f of variants) {
    const b = adult(); f(b);
    const v = mod.validateTrainingRequest(b); assert.ok(v.ok, JSON.stringify(v.details));
    const ctx = mod.trainingContext(v.input);
    const plan = simulatedTrainingPlan(ctx);
    const check = mod.validateTrainingPlan(plan, ctx);
    assert.equal(check.ok, true, JSON.stringify(check.errors));
    assert.equal(check.metrics.trainingDays, b.training.days.length);
    assert.match(plan.name, /simuliert/);
    assert.deepEqual(simulatedTrainingPlan(ctx), plan, 'deterministisch');
  }
  const m = simulatedMealPlan({ targets: { kcal: 2000, protein: 150, carbs: 200, fat: 67 }, meals: 3 });
  assert.equal(m.days.length, 7); assert.ok(m.days.every((d) => d.meals.length === 3));
});
