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
console.log(`generate-plan unter deno ${Deno.version.deno}: ${ok} ok, ${bad} fehlgeschlagen`);
if (bad) Deno.exit(1);
