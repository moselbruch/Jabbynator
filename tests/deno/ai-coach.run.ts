// Deno-Laufzeitprüfung (N2): echte Edge Function ai-coach unter Deno mit Attrappen (Import-Map), ohne --allow-net.
// Prüft Verdrahtung und Sperren: Feature-Flag, Methoden, Anmeldung, gesperrtes Konto, Server-Gate (Policy derzeit immer
// gesperrt) – und dass selbst mit AI_COACH_REAL_TRANSPORT=true und gesetztem Schlüssel nie fetch aufgerufen wird
// (AI_CALLS_ENABLED=false im Kern). Aufruf (Hauptordner):
//   SUPABASE_URL=http://localhost.invalid SUPABASE_SERVICE_ROLE_KEY=test \
//   deno run --no-config --allow-read --allow-env --import-map=tests/deno/import_map.json tests/deno/ai-coach.run.ts
// deno-lint-ignore-file no-explicit-any
(Deno as any).serve = (fn: any) => { (globalThis as any).__handler = fn; };
let fetchCalls = 0;
globalThis.fetch = (() => { fetchCalls++; return Promise.reject(new Error("fetch im Harness verboten")); }) as typeof fetch;
await import("../../supabase/functions/ai-coach/index.ts");
const S = (globalThis as any).__supabase;
const call = async (body: unknown, o: { method?: string; token?: string } = {}) => {
  const method = o.method ?? "POST";
  const res = await (globalThis as any).__handler(new Request("http://x/ai-coach", { method, headers: { Authorization: `Bearer ${o.token ?? "test-token"}` },
    body: method === "POST" ? JSON.stringify(body) : undefined }));
  const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* kein JSON */ }
  return { status: res.status, json };
};
const body = { task: "explanation", requestKey: "req-0001-abcdef", binding: { safetyRevision: 3, planVersion: 2 },
  input: { decision: "LOAD_INCREASE", codes: ["TOP_OF_RANGE_HIT"], numbers: [] } };
let ok = 0, bad = 0;
const expect = (name: string, cond: boolean, info: unknown) => { if (cond) ok++; else { bad++; console.log("FAIL", name, JSON.stringify(info)); } };

Deno.env.delete("AI_COACH_SERVER_ENABLED");
let r = await call(body); expect("Flag aus → 503", r.status === 503 && r.json?.code === "FEATURE_NOT_RELEASED", r);
Deno.env.set("AI_COACH_SERVER_ENABLED", "true");
Deno.env.set("AI_COACH_REAL_TRANSPORT", "true");
Deno.env.set("ANTHROPIC_API_KEY", "test-key-not-real");
r = await call(null, { method: "GET" }); expect("GET → 405", r.status === 405, r);
r = await call(body, { token: "falsch" }); expect("ohne Anmeldung → 401", r.status === 401 && r.json?.code === "AUTH_REQUIRED", r);
S.blocked = true; r = await call(body); expect("gesperrt → 403", r.status === 403 && r.json?.code === "ACCOUNT_INACTIVE", r); S.blocked = false;
r = await call({ ...body, task: "alles" }); expect("unbekannte Aufgabe → 400", r.status === 400 && r.json?.code === "AI_TASK_UNKNOWN", r);
// AI_CALLS_ENABLED=false → selectCoachTransport wählt trotz Umgebungs-Schalter und Schlüssel den simulierten Transport.
r = await call(body); expect("Umgebungs-Schalter allein öffnet nichts (simuliert, Policy sperrt)", r.status === 403 && r.json?.code === "AI_POLICY_BLOCKED", r);
Deno.env.delete("AI_COACH_REAL_TRANSPORT");
r = await call(body); expect("simuliert: Policy-Gate sperrt → 403 AI_POLICY_BLOCKED", r.status === 403 && r.json?.code === "AI_POLICY_BLOCKED" && r.json?.engineResultStands === true, r);
expect("kein Kontingent-Ledger berührt", !S.coach.rpcs.some((n: string) => n.startsWith("ai_quota")), S.coach.rpcs);
expect("nie fetch", fetchCalls === 0, fetchCalls);
console.log(`ai-coach unter deno ${Deno.version.deno}: ${ok} ok, ${bad} fehlgeschlagen`);
if (bad) Deno.exit(1);
