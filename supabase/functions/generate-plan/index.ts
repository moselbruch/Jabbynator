// Fehlertexte nie mit Schlüsseln an die App zurückgeben.
const clean = (m: unknown) => String(m ?? "").replace(/sk-ant-[A-Za-z0-9_\-]+/g, "[Schlüssel]").replace(/x-api-key[^,}\n]*/gi, "[Header]").slice(0, 160);

// Supabase Edge Function "generate-plan":
// Erstellt mit Claude einen Wochen-Trainingsplan aus den Antworten des Fragebogens.
// Nutzt dasselbe Secret ANTHROPIC_API_KEY und dasselbe Tageslimit (Tabelle ai_usage) wie "analyze-food".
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

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "summary", "days", "tips"],
  properties: {
    name: { type: "string", description: "Kurzer Name des Plans, z. B. 'Oberkörper/Unterkörper 4 Tage'" },
    summary: { type: "string", description: "2 bis 3 Sätze: Aufbau des Plans und warum er zum Ziel passt" },
    tips: { type: "string", description: "2 bis 3 kurze Tipps zur Steigerung und Regeneration" },
    days: {
      type: "array",
      description: "Genau 7 Einträge in der Reihenfolge Montag bis Sonntag",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["weekday", "rest", "name", "exercises"],
        properties: {
          weekday: { type: "string", enum: ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"] },
          rest: { type: "boolean", description: "true an Ruhetagen (dann exercises leer)" },
          name: { type: "string", description: "Name der Einheit, z. B. 'Brust & Trizeps', an Ruhetagen 'Ruhetag'" },
          exercises: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "type", "targets", "rest_seconds", "note"],
              properties: {
                name: { type: "string", description: "Übungsname auf Deutsch, wie im Studio üblich" },
                type: { type: "string", enum: ["weight", "reps", "cardio"], description: "weight = mit Gewicht, reps = nur Wiederholungen (z. B. Bauch, Körpergewicht), cardio = Ausdauer" },
                targets: {
                  type: "array",
                  description: "Ein Eintrag pro Arbeitssatz mit Ziel-Wiederholungen, z. B. ['12','10','8','6'] oder ['15-20','15-20','15-20']. Bei Cardio ein Eintrag wie '20-30 Min'.",
                  items: { type: "string" },
                },
                rest_seconds: { type: "integer", description: "Satzpause in Sekunden" },
                note: { type: "string", description: "Optionaler kurzer Ausführungshinweis, sonst leer" },
              },
            },
          },
        },
      },
    },
  },
};

const SYSTEM = `Du bist ein erfahrener Personal Trainer in einer deutschen Fitness-App.
Du erstellst einen Wochenplan (Montag bis Sonntag) passend zu Ziel, Erfahrung, Trainingstagen, Dauer und Ausstattung.
Regeln:
- Trainiere genau an den genannten Wochentagen, alle anderen Tage sind Ruhetage.
- Wähle einen sinnvollen Split für die Anzahl der Tage und verteile Muskelgruppen so, dass genug Erholung bleibt.
- Pro Einheit so viele Übungen, wie in die angegebene Dauer passen (ca. 8 bis 10 Minuten pro Übung inkl. Pausen).
- Nutze nur Übungen, die mit der genannten Ausstattung möglich sind.
- Nutze gängige deutsche Studio-Namen. Wenn eine Übung aus der Liste bekannter Übungen passt, übernimm den Namen exakt.
- Beachte Verletzungen und Wünsche aus den Besonderheiten.
- Keine medizinischen Aussagen. Antworte nur mit dem verlangten JSON, alles auf Deutsch.`;

// ---------- Ernährungsplan ----------
const MEAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "summary", "days"],
  properties: {
    name: { type: "string", description: "Kurzer Name, z. B. 'Muskelaufbau 2.800 kcal'" },
    summary: { type: "string", description: "1 bis 2 Sätze zum Plan" },
    days: {
      type: "array",
      description: "Genau 7 Einträge, Montag bis Sonntag",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["weekday", "meals"],
        properties: {
          weekday: { type: "string", enum: ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"] },
          meals: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["meal", "title", "prep", "items"],
              properties: {
                meal: { type: "string", enum: ["breakfast", "lunch", "dinner", "snack"] },
                title: { type: "string", description: "Name des Gerichts auf Deutsch" },
                prep: { type: "string", description: "Zubereitung in höchstens 1 kurzen Satz" },
                items: {
                  type: "array",
                  description: "2 bis 5 Zutaten mit Menge und Nährwerten für diese Menge",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["name", "grams", "kcal", "protein", "carbs", "fat"],
                    properties: {
                      name: { type: "string", description: "Zutat, im Supermarkt übliche Bezeichnung" },
                      grams: { type: "number", description: "g bzw. ml (roh/ungekocht)" },
                      kcal: { type: "number" }, protein: { type: "number" }, carbs: { type: "number" }, fat: { type: "number" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};
const RECIPE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["minutes", "tools", "steps", "tips"],
  properties: {
    minutes: { type: "number", description: "Gesamtzeit in Minuten" },
    tools: { type: "array", items: { type: "string" }, description: "Benötigte Küchengeräte, z. B. 'Pfanne', 'kleiner Topf'" },
    steps: { type: "array", items: { type: "string" }, description: "4 bis 10 genaue Arbeitsschritte, je 1 bis 2 Sätze, mit Mengen, Hitzestufe/Temperatur und Zeit" },
    tips: { type: "string", description: "1 bis 2 Sätze: Würzen, Aufbewahren, Meal-Prep oder Variante" },
  },
};
const RECIPE_SYSTEM = `Du bist Koch in einer deutschen Fitness-App und schreibst genaue, anfängertaugliche Rezepte.
Regeln:
- Verwende genau die angegebenen Zutaten und Mengen (Gramm roh). Salz, Pfeffer, Gewürze, Kräuter und etwas Wasser darfst du ergänzen, aber kein zusätzliches Öl/Fett, Zucker oder andere Zutaten mit nennenswerten Kalorien.
- Jeder Schritt nennt konkret Mengen, Hitzestufe (z. B. mittlere Hitze, Stufe 6 von 9) oder Backofentemperatur (Ober-/Unterhitze bzw. Umluft) und Zeiten, und woran man erkennt, dass es fertig ist (z. B. Kerntemperatur, Farbe).
- Reihenfolge so, dass alles gleichzeitig fertig wird. Sicher garen (Geflügel durch).
- Keine medizinischen Aussagen. Antworte nur mit dem verlangten JSON, alles auf Deutsch.`;
const MEAL_SYSTEM = `Du bist Ernährungscoach in einer deutschen Fitness-App und erstellst einen 7-Tage-Ernährungsplan.
Regeln:
- Jeder Tag trifft die Zielwerte möglichst genau (Kalorien ±5 %, Eiweiß mindestens das Ziel).
- Alltagstaugliche Gerichte mit Zutaten aus deutschen Supermärkten, Zutaten über die Woche wiederverwenden (kurze Einkaufsliste).
- Abwechslung über die Woche, Mengen in Gramm roh/ungekocht, Nährwerte nach üblichen Tabellen (BLS, USDA).
- Ernährungsform, Abneigungen und Allergien strikt beachten. Kochaufwand beachten.
- Keine medizinischen Aussagen. Antworte nur mit dem verlangten JSON, alles auf Deutsch.`;
const DIET: Record<string, string> = {
  all: "isst alles", nopork: "isst alles außer Schweinefleisch (halal-freundlich)", pesc: "pescetarisch",
  veg: "vegetarisch", vegan: "vegan",
};
const EFFORT: Record<string, string> = { quick: "schnell, max. 15 Minuten pro Mahlzeit, gern Meal-Prep", normal: "normal, bis 30 Minuten", cook: "kocht gern, auch aufwendiger" };

const LABELS: Record<string, Record<string, string>> = {
  goal: { muscle: "Muskelaufbau", strength: "Maximalkraft", fatloss: "Fett verlieren, Muskeln erhalten", fitness: "Allgemeine Fitness und Gesundheit" },
  level: { beginner: "Anfänger (unter 1 Jahr Training)", intermediate: "Fortgeschritten (1 bis 3 Jahre)", advanced: "Erfahren (über 3 Jahre)" },
  equipment: { gym: "Voll ausgestattetes Fitnessstudio", dumbbells: "Zuhause mit Kurzhanteln und Bank", bodyweight: "Nur Körpergewicht, keinerlei Geräte (keine Klimmzugstange)" },
};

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

  const today = new Date().toISOString().slice(0, 10);
  const { data: usage } = await admin.from("ai_usage").select("count").eq("user_id", userId).eq("day", today).maybeSingle();
  const used = usage?.count ?? 0;
  if (!profile.is_admin && used >= DAILY_LIMIT) {
    return json({ error: `Tageslimit von ${DAILY_LIMIT} KI-Anfragen erreicht. Morgen geht es weiter.` }, 429);
  }

  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "Ungültige Anfrage." }, 400); }
  const isMeal = b.kind === "meal";
  const isRecipe = b.kind === "recipe";
  const days = (b.days || []).filter((d: unknown) => typeof d === "string").slice(0, 7);
  if (!isMeal && !isRecipe && !days.length) return json({ error: "Bitte mindestens einen Trainingstag wählen." }, 400);

  const t = b.targets || {};
  const mealPrompt = [
    `Zielwerte pro Tag: ${Math.round(Number(t.kcal) || 2500)} kcal, ${Math.round(Number(t.protein) || 150)} g Eiweiß, ${Math.round(Number(t.carbs) || 280)} g Kohlenhydrate, ${Math.round(Number(t.fat) || 80)} g Fett`,
    `Ernährungsform: ${DIET[b.diet] || DIET.all}`,
    `Mahlzeiten pro Tag: ${Math.min(Math.max(Number(b.meals) || 4, 2), 6)} (Frühstück, Mittag, Abend, Rest als Snacks)`,
    `Kochaufwand: ${EFFORT[b.effort] || EFFORT.normal}`,
    `Abneigungen/Allergien/Wünsche: ${String(b.extra || "keine").slice(0, 600)}`,
  ].join("\n");

  const sleeve = isMeal && b.sleeve === true;
  const portion = Math.min(Math.max(Number(b.portion) || 150, 60), 400);
  const sleevePrompt = sleeve ? [
    "",
    "WICHTIG: Der Nutzer hat einen Schlauchmagen (Sleeve-Gastrektomie) und ist in der Phase mit fester Kost.",
    `- Jede Mahlzeit insgesamt höchstens ${portion} g (Summe aller Zutaten, verzehrfertig), lieber etwas weniger.`,
    "- 5 bis 6 kleine Mahlzeiten, Eiweiß zuerst: jede Mahlzeit eiweißreich (mageres Fleisch, Fisch, Eier, Magerquark, Skyr, Hüttenkäse, Tofu, Hülsenfrüchte).",
    "- Weiche, gut kaubare Zubereitung (dünsten, schmoren, pürieren möglich). Kein Reis/Brot in großen Mengen, nichts Trockenes, Zähes oder Faseriges.",
    "- Kein Zucker, keine Süßgetränke, keine Kohlensäure, kein Alkohol, nichts Frittiertes oder sehr Fettes.",
    "- Getränke nicht zu den Mahlzeiten einplanen (Trinken getrennt, 30 Minuten Abstand).",
    "- Halte die vorgegebenen Kalorien und das Eiweißziel ein; schreibe in 'prep' kurze Hinweise wie 'langsam essen, gut kauen' wo sinnvoll.",
  ].join("\n") : "";

  // deno-lint-ignore no-explicit-any
  const recipeItems = isRecipe ? (Array.isArray(b.items) ? b.items : []).slice(0, 15).map((x: any) => `- ${String(x.name || "").slice(0, 80)}: ${Math.round(Number(x.grams) || 0)} g`).join("\n") : "";
  if (isRecipe && !recipeItems) return json({ error: "Keine Zutaten angegeben." }, 400);
  const recipePrompt = isRecipe ? [
    `Gericht: ${String(b.title || "Mahlzeit").slice(0, 100)}`,
    `Zutaten (für 1 Portion):\n${recipeItems}`,
    b.prep ? `Bisherige Kurzanleitung: ${String(b.prep).slice(0, 300)}` : "",
    b.sleeve ? "Hinweis: für Schlauchmagen – weich garen, gut kaubar, nichts Frittiertes." : "",
  ].filter(Boolean).join("\n") : "";

  const prompt = isRecipe ? recipePrompt : isMeal ? mealPrompt + sleevePrompt : [
    `Ziel: ${LABELS.goal[b.goal || ""] || "Muskelaufbau"}`,
    `Erfahrung: ${LABELS.level[b.level || ""] || "Fortgeschritten"}`,
    `Trainingstage: ${days.join(", ")} (${days.length} pro Woche)`,
    `Dauer pro Einheit: ca. ${Math.min(Math.max(Number(b.minutes) || 60, 20), 180)} Minuten`,
    `Ausstattung: ${LABELS.equipment[b.equipment || ""] || LABELS.equipment.gym}`,
    `Besonderheiten: ${(b.extra || "keine").slice(0, 600)}`,
    `Bekannte bzw. erlaubte Übungen: ${(b.known || []).slice(0, 80).map((n) => String(n).slice(0, 60)).join("; ") || "keine"}`,
  ].join("\n");

  // Nur den eigentlichen Schlüssel verwenden, auch wenn versehentlich mehr Text im Secret steht.
  const rawKey = Deno.env.get("ANTHROPIC_API_KEY") || "";
  const apiKey = (rawKey.match(/sk-ant-[A-Za-z0-9_\-]+/) || [rawKey.trim()])[0];
  if (!apiKey) return json({ error: "KI-Schlüssel fehlt (Secret ANTHROPIC_API_KEY)." }, 500);
  const client = new Anthropic({ apiKey });
  try {
    // deno-lint-ignore no-explicit-any
    const response: any = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 21000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: isRecipe ? RECIPE_SYSTEM : isMeal ? MEAL_SYSTEM : SYSTEM,
      output_config: { effort: isRecipe || isMeal ? "low" : "medium", format: { type: "json_schema", schema: isRecipe ? RECIPE_SCHEMA : isMeal ? MEAL_SCHEMA : SCHEMA } },
      messages: [{ role: "user", content: `${isRecipe ? "Schreibe eine genaue Kochanleitung." : isMeal ? "Erstelle meinen Ernährungsplan." : "Erstelle meinen Trainingsplan."}\n${prompt}` }],
    } as any);

    if (response.stop_reason === "refusal") return json({ error: "Die KI konnte keinen Plan erstellen." }, 422);
    if (response.stop_reason === "max_tokens") return json({ error: "Der Plan wurde zu lang. Bitte nochmal versuchen." }, 502);
    const textBlock = response.content.find((x: { type: string }) => x.type === "text");
    if (!textBlock) return json({ error: "Keine Antwort von der KI." }, 502);
    const result = JSON.parse(textBlock.text);

    await admin.from("ai_usage").upsert({ user_id: userId, day: today, count: used + 1 });
    return json(result);
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Die KI ist gerade ausgelastet. Bitte gleich nochmal versuchen." }, 429);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "KI-Schlüssel fehlt oder ist ungültig." }, 500);
    if (e instanceof Anthropic.APIError) return json({ error: `KI-Fehler (${e.status ?? "?"}): ${clean(e.message)}` }, 502);
    console.error(e);
    return json({ error: `Unbekannter Fehler bei der KI: ${clean((e as Error)?.message ?? e)}` }, 500);
  }
});
