// Deno-Laufzeitprüfung (P0.1d.1, ins Repo übernommen in N2): echte Edge Function generate-plan unter Deno, npm-Importe per
// Import-Map auf die Test-Attrappen umgeleitet (keine echte KI, kein Supabase, kein Netz: ohne --allow-net gestartet).
// Aufruf (Hauptordner):
//   ANTHROPIC_API_KEY=test-key-not-real AZM_AI_MODEL=claude-opus-5-5 SUPABASE_URL=http://localhost.invalid SUPABASE_SERVICE_ROLE_KEY=test \
//   deno run --no-config --allow-read --allow-env --import-map=tests/deno/import_map.json tests/deno/generate-plan.run.ts
// deno-lint-ignore-file no-explicit-any
(Deno as any).serve = (fn: any) => { (globalThis as any).__handler = fn; };
await import("../../supabase/functions/generate-plan/index.ts");
const A = (globalThis as any).__anthropic, S = (globalThis as any).__supabase;
const call = async (body: unknown) => { const res = await (globalThis as any).__handler(new Request("http://x/generate-plan", { method: "POST", headers: { Authorization: "Bearer test-token" }, body: JSON.stringify(body) })); return { status: res.status, json: await res.json() }; };
const reset = () => { A.calls.length = 0; A.next = null; A.queue.length = 0; S.usage = 0; S.upserts.length = 0; S.usageReads = 0; };
const meal = () => ({ kind: "meal", version: 2, profile: { sex: "m", age: 30, height: 180, weight: 80, activity: "sitting", sessions: 3, goal: "keep" },
  safety: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true }, foodAllergy: false, diet: "veg", meals: 4, effort: "quick", extra: "" });
const recipe = () => ({ kind: "recipe", title: "Omelett", items: [{ name: "Eier", grams: 120 }] });
const NO4 = { emergencySigns: "no", urgentSigns: "no", newPainOrAcuteIllness: "no", newRestrictionOrHealthChange: "no" };
const cases: [string, any, any, number, string | null][] = [];
for (const [k, mk] of [["meal", meal], ["recipe", recipe]] as const) {
  cases.push([`${k} N1`, mk(), { check: { ...NO4, emergencySigns: "yes" } }, 422, "EMERGENCY_REPORTED"]);
  cases.push([`${k} N1 oben`, mk(), { urgentSigns: "yes" }, 422, "URGENT_REPORTED"]);
  cases.push([`${k} N3`, mk(), { check: null }, 400, "SCHEMA_INVALID"]);
  cases.push([`${k} N4`, mk(), { check: "kaputt" }, 400, "SCHEMA_INVALID"]);
  cases.push([`${k} N5`, mk(), { check: {} }, 400, "SCHEMA_INVALID"]);
  cases.push([`${k} N6`, mk(), { check: { ...NO4, urgentSigns: "YES" } }, 400, "SCHEMA_INVALID"]);
  cases.push([`${k} N7 unknown`, mk(), { check: { ...NO4, urgentSigns: "unknown" } }, 422, "CHECK_WARNING_UNCLEAR"]);
  cases.push([`${k} N7 declined`, mk(), { check: { ...NO4, emergencySigns: "declined" } }, 422, "CHECK_WARNING_UNCLEAR"]);
  cases.push([`${k} SAFETY_CHANGED`, mk(), { check: { ...NO4, newRestrictionOrHealthChange: "yes" } }, 422, "SAFETY_CHANGED"]);
  cases.push([`${k} N8`, mk(), { check: NO4 }, 200, null]);
  cases.push([`${k} N2`, mk(), {}, 200, null]);
}
cases.push(["meal N8 + Schwangerschaft", { ...meal(), safety: { ...meal().safety, pregnant: true } }, { check: NO4 }, 422, "NOT_SUPPORTED"]);
cases.push(["unbekannte Art", { kind: "quatsch" }, { check: "kaputt" }, 400, "INVALID_INPUT"]);
let ok = 0, bad = 0;
for (const [name, base, extra, status, code] of cases) {
  reset();
  if (status === 200) A.next = base.kind === "meal" ? { stop_reason: "end_turn", content: [{ type: "text", text: '{"name":"E","summary":"","days":[]}' }] } : { stop_reason: "end_turn", content: [{ type: "text", text: '{"minutes":1,"tools":[],"steps":["a"],"tips":""}' }] };
  const r = await call({ ...base, ...extra });
  const aiExpected = status === 200 ? 1 : 0;
  const good = r.status === status && (code === null || r.json.code === code) && A.calls.length === aiExpected && (status === 200 || S.usageReads === 0);
  if (status === 200 && good) { const sent = JSON.stringify(A.calls[0]); if (/emergencySigns|urgentSigns|newPainOrAcuteIllness|newRestrictionOrHealthChange/.test(sent)) { bad++; console.log("FAIL Datenweitergabe", name); continue; } }
  if (good) ok++; else { bad++; console.log("FAIL", name, r.status, r.json && r.json.code, A.calls.length); }
}
// Beta (E-K3): Monatsbudget erschöpft bzw. nicht lesbar → kein KI-Aufruf, Kontingent zurückgegeben; frei → Kosteneintrag.
for (const [name, setup, status, code] of [["Budget erschöpft", () => { S.budget.spentUsd = 20; }, 503, "AI_BUDGET_EXHAUSTED"],
  ["Budget nicht lesbar", () => { S.budget.fail = "error"; }, 503, "AI_BUDGET_UNAVAILABLE"], ["Budget frei", () => {}, 200, null]] as const) {
  reset(); Object.assign(S.budget, { spentUsd: 0, warned: false, fail: null }); S.budget.records.length = 0; setup();
  A.next = { stop_reason: "end_turn", content: [{ type: "text", text: '{"name":"E","summary":"","days":[]}' }], usage: { input_tokens: 10, output_tokens: 5 } };
  const r = await call({ ...meal(), check: NO4 });
  const good = r.status === status && (code === null || r.json.code === code) && A.calls.length === (status === 200 ? 1 : 0) && S.usage === (status === 200 ? 1 : 0)
    && S.budget.records.length === (status === 200 ? 1 : 0);
  if (good) ok++; else { bad++; console.log("FAIL", name, r.status, r.json && r.json.code, A.calls.length, S.usage); }
}
// Beta: AZM_AI_TRANSPORT=simulated → nie Anthropic, ohne Schlüssel, Gates bleiben, kein Kosteneintrag (auch analyze-food).
{
  const genHandler = (globalThis as any).__handler;
  await import("../../supabase/functions/analyze-food/index.ts");
  const foodHandler = (globalThis as any).__handler;
  (globalThis as any).__handler = genHandler;
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  Deno.env.delete("ANTHROPIC_API_KEY"); Deno.env.set("AZM_AI_TRANSPORT", "simulated");
  const food = async (body: unknown) => { const res = await foodHandler(new Request("http://x/analyze-food", { method: "POST", headers: { Authorization: "Bearer test-token" }, body: JSON.stringify(body) })); return { status: res.status, json: await res.json() }; };
  const simCases: [string, () => Promise<{ status: number; json: any }>, number, (j: any) => boolean][] = [
    ["sim Ernährungsplan", () => call({ ...meal(), check: NO4 }), 200, (j) => j.simulated === true && j.days.length === 7],
    ["sim Rezept", () => call(recipe()), 200, (j) => j.simulated === true && j.steps.length >= 4],
    ["sim Notfall gesperrt", () => call({ ...meal(), check: { ...NO4, emergencySigns: "yes" } }), 422, (j) => j.code === "EMERGENCY_REPORTED"],
    ["sim Foto", () => food({ image: "AAAA" }), 200, (j) => j.simulated === true && j.is_food === true],
    ["sim Text", () => food({ text: "Reis" }), 200, (j) => j.simulated === true && j.items.length === 2],
    ["sim Etikett", () => food({ image: "AAAA", mode: "label" }), 200, (j) => j.simulated === true && j.is_label === true],
  ];
  for (const [name, run, status, check] of simCases) {
    reset(); Object.assign(S.budget, { spentUsd: 0, warned: false, fail: null }); S.budget.records.length = 0;
    const r = await run();
    const good = r.status === status && check(r.json) && A.calls.length === 0 && S.budget.records.length === 0 && S.usage === (status === 200 ? 1 : 0);
    if (good) ok++; else { bad++; console.log("FAIL", name, r.status, JSON.stringify(r.json).slice(0, 200), A.calls.length); }
  }
  Deno.env.set("AZM_AI_TRANSPORT", "kaputt");
  reset();
  { const r = await call({ ...meal(), check: NO4 }); if (r.status === 503 && r.json.code === "AI_TRANSPORT_INVALID" && A.calls.length === 0 && S.usage === 0) ok++; else { bad++; console.log("FAIL sim ungültig", r.status, r.json?.code); } }
  Deno.env.delete("AZM_AI_TRANSPORT"); if (key) Deno.env.set("ANTHROPIC_API_KEY", key);
}
console.log(`generate-plan unter deno ${Deno.version.deno}: ${ok} ok, ${bad} fehlgeschlagen`);
if (bad) Deno.exit(1);
