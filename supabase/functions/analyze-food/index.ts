// Fehlertexte nie mit Schlüsseln an die App zurückgeben.
const clean = (m: unknown) => String(m ?? "").replace(/sk-ant-[A-Za-z0-9_\-]+/g, "[Schlüssel]").replace(/x-api-key[^,}\n]*/gi, "[Header]").slice(0, 160);

// Supabase Edge Function "analyze-food":
// Schätzt Nährwerte aus einem Foto oder einer Textbeschreibung mit Claude.
// Benötigt das Secret ANTHROPIC_API_KEY. SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY stellt Supabase selbst bereit.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const DAILY_LIMIT = 30;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Mikronährstoffe (Einheiten wie in der App)
const MICROS: Record<string, string> = {
  fiber: "Ballaststoffe in g", sugar: "Zucker in g", salt: "Salz in g", vitD: "Vitamin D in µg", b12: "Vitamin B12 in µg",
  vitC: "Vitamin C in mg", magnesium: "Magnesium in mg", zinc: "Zink in mg", iron: "Eisen in mg", calcium: "Calcium in mg",
  potassium: "Kalium in mg", omega3: "Omega-3-Fettsäuren gesamt in g",
};
const microObject = (nullable: boolean) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(MICROS),
  properties: Object.fromEntries(Object.entries(MICROS).map(([k, d]) => [k, { type: nullable ? ["number", "null"] : "number", description: d }])),
});

const LABEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["is_label", "name", "serving", "nutrients", "macros"],
  properties: {
    macros: {
      type: "object",
      additionalProperties: false,
      required: ["kcal", "protein", "carbs", "fat"],
      description: "Brennwert und Makros pro Bezugsmenge; null, wenn nicht auf dem Etikett (Kapseln ohne Angabe = null)",
      properties: {
        kcal: { type: ["number", "null"], description: "kcal" },
        protein: { type: ["number", "null"], description: "Eiweiß in g" },
        carbs: { type: ["number", "null"], description: "Kohlenhydrate in g" },
        fat: { type: ["number", "null"], description: "Fett in g" },
      },
    },
    is_label: { type: "boolean", description: "false, wenn keine Nährwert-Tabelle eines Nahrungsergänzungsmittels lesbar ist" },
    name: { type: "string", description: "Produktname, falls erkennbar" },
    serving: { type: "string", description: "Bezugsmenge der Werte, z. B. '2 Kapseln' oder '1 Messlöffel (5 g)'" },
    nutrients: { ...microObject(true), description: "Gehalt pro Bezugsmenge; null, wenn nicht auf dem Etikett" },
  },
};

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["is_food", "title", "items", "note", "micros"],
  properties: {
    is_food: { type: "boolean", description: "false, wenn auf dem Bild bzw. im Text kein Essen oder Getränk ist" },
    title: { type: "string", description: "Kurzer deutscher Name der Mahlzeit, z. B. 'Hähnchen mit Reis'" },
    note: { type: "string", description: "Ein kurzer Satz zur Unsicherheit der Schätzung, auf Deutsch" },
    micros: { ...microObject(false), description: "Geschätzte Mikronährstoffe der gesamten Mahlzeit in der angegebenen Menge" },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "grams", "kcal", "protein", "carbs", "fat"],
        properties: {
          name: { type: "string" },
          grams: { type: "number", description: "geschätzte Menge in g (bei Getränken ml)" },
          kcal: { type: "number" },
          protein: { type: "number", description: "g" },
          carbs: { type: "number", description: "g" },
          fat: { type: "number", description: "g" },
        },
      },
    },
  },
};

const SYSTEM = `Du bist ein Ernährungsassistent in einer deutschen Fitness-App.
Du schätzt aus einem Foto oder einer kurzen Beschreibung, was gegessen wurde, und gibst für jede erkennbare Komponente Menge und Nährwerte an.
Schätze Portionsgrößen anhand von Teller, Besteck und Verpackungen realistisch. Berücksichtige sichtbares Öl, Soßen und Toppings.
Wenn der Nutzer Mengen nennt, übernimm sie genau. Nutze übliche Nährwerttabellen (z. B. BLS, USDA).
Antworte nur mit dem verlangten JSON. Namen auf Deutsch.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Nur POST" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
  const { data: userData, error: authError } = await admin.auth.getUser(token);
  if (authError || !userData.user) return json({ error: "Bitte melde dich an." }, 401);
  const userId = userData.user.id;

  const { data: profile } = await admin.from("profiles").select("is_admin, blocked").eq("id", userId).maybeSingle();
  if (!profile || profile.blocked) return json({ error: "Kein Zugriff." }, 403);

  let body: { image?: string; mediaType?: string; text?: string; mode?: string };
  try { body = await req.json(); } catch { return json({ error: "Ungültige Anfrage." }, 400); }
  if (!body.image && !body.text) return json({ error: "Foto oder Text fehlt." }, 400);
  if (body.image && body.image.length > 7_000_000) return json({ error: "Foto ist zu groß." }, 413);

  // deno-lint-ignore no-explicit-any
  const content: any[] = [];
  if (body.image) {
    content.push({
      type: "image",
      source: { type: "base64", media_type: body.mediaType || "image/jpeg", data: body.image },
    });
  }
  const isLabel = body.mode === "label";
  content.push({
    type: "text",
    text: isLabel
      ? "Lies die Nährwert-Tabelle dieses Nahrungsergänzungsmittels ab. Gib die Werte pro Tagesportion/Bezugsmenge an, rechne in die verlangten Einheiten um (z. B. IE Vitamin D: 40 IE = 1 µg; EPA+DHA+ALA zusammen als Omega-3 in g). Lies auch Brennwert (kcal), Eiweiß, Kohlenhydrate und Fett pro Bezugsmenge ab. Nicht vorhandene Werte = null."
      : body.text
      ? `Beschreibung des Nutzers: ${body.text.slice(0, 1000)}`
      : "Was ist auf diesem Foto zu essen oder zu trinken? Schätze Mengen und Nährwerte.",
  });

  // Nur den eigentlichen Schlüssel verwenden, auch wenn versehentlich mehr Text im Secret steht.
  const rawKey = Deno.env.get("ANTHROPIC_API_KEY") || "";
  const apiKey = (rawKey.match(/sk-ant-[A-Za-z0-9_\-]+/) || [rawKey.trim()])[0];
  if (!apiKey) return json({ error: "KI-Schlüssel fehlt (Secret ANTHROPIC_API_KEY)." }, 500);

  // Tageslimit (Admins ohne Limit). P0.2: erst nach gültiger Anfrage, atomar reserviert (ai_quota_reserve);
  // eine fehlgeschlagene Erkennung gibt ihre Reservierung wieder frei.
  const today = new Date().toISOString().slice(0, 10);
  let slot: "ok" | "limit" | "error" = "error";
  try {
    const { data, error } = await admin.rpc("ai_quota_reserve", { p_user: userId, p_day: today, p_limit: DAILY_LIMIT, p_admin: profile.is_admin === true });
    slot = error || !data || typeof data !== "object" ? "error" : data.ok === true ? "ok" : "limit";
  } catch { slot = "error"; }
  if (slot === "limit") return json({ error: `Tageslimit von ${DAILY_LIMIT} KI-Erkennungen erreicht. Morgen geht es weiter.` }, 429);
  if (slot === "error") return json({ error: "Das Tageslimit kann gerade nicht geprüft werden. Bitte später nochmal versuchen." }, 503);
  let committed = false;
  const client = new Anthropic({ apiKey });
  try {
    // deno-lint-ignore no-explicit-any
    const response: any = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: isLabel ? "Du liest Etiketten von Nahrungsergänzungsmitteln in einer deutschen Fitness-App genau ab. Erfinde keine Werte. Antworte nur mit dem verlangten JSON." : SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema: isLabel ? LABEL_SCHEMA : SCHEMA } },
      messages: [{ role: "user", content }],
    } as any);

    if (response.stop_reason === "refusal") return json({ error: "Die KI konnte dieses Bild nicht auswerten." }, 422);
    if (response.stop_reason === "max_tokens") return json({ error: "Die Antwort der KI war zu lang. Bitte nochmal versuchen." }, 502);
    const textBlock = response.content.find((b: { type: string }) => b.type === "text");
    if (!textBlock || textBlock.type !== "text") return json({ error: "Keine Antwort von der KI." }, 502);
    const result = JSON.parse(textBlock.text);

    committed = true;
    return json(result);
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Die KI ist gerade ausgelastet. Bitte gleich nochmal versuchen." }, 429);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "KI-Schlüssel fehlt oder ist ungültig." }, 500);
    if (e instanceof Anthropic.APIError) return json({ error: `KI-Fehler (${e.status ?? "?"}): ${clean(e.message)}` }, 502);
    console.error(e);
    return json({ error: `Unbekannter Fehler bei der KI: ${clean((e as Error)?.message ?? e)}` }, 500);
  } finally {
    if (!committed) {
      try { await admin.rpc("ai_quota_release", { p_user: userId, p_day: today }); } catch { console.error("analyze-food: Kontingent-Freigabe fehlgeschlagen"); }
    }
  }
});
