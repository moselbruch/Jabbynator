// AZM 2.0 N2 – echter Anthropic-Transport für die Edge Function ai-coach (VORBEREITET, NIE AKTIV in dieser Phase).
//
// Dreifach gesperrt – ein echter Aufruf erfordert ALLE drei Bedingungen:
//   1. AI_CALLS_ENABLED === true im Kern (js/training-engine/ai-interface.js; heute false → der Kern weist jeden
//      nicht simulierten Transport mit REAL_CALLS_DISABLED ab, bevor überhaupt reserviert wird),
//   2. Umgebungsvariable AI_COACH_REAL_TRANSPORT === "true" (Standard: nicht gesetzt),
//   3. Umgebungsvariable ANTHROPIC_API_KEY gesetzt (nur aus der Umgebung, nie aus dem Request).
// Bedingungen 1–3 werden beim Erzeugen UND bei jedem send() erneut geprüft (ein Umschalten zur Laufzeit greift sofort; ist
// eine Sperre aktiv, wird nichts gesendet und der Fehler NOT_SENT gemeldet). Standard bleibt der simulierte Transport.
//
// Anfrage (Messages API, rohes fetch, minimal): model claude-opus-5-5, max_tokens, system = Systemtext aus buildCoachPrompt,
// eine user-Nachricht = übriger Prompt als JSON (Aufgabe, Regeln, Ausgabevertrag, Nutzlast, ggf. Repair-Hinweis),
// output_config.effort = "low" (Denken ist bei diesem Modell immer adaptiv aktiv und nicht abschaltbar; „low“ hält Laufzeit
// und Kosten innerhalb der 20-s-Gesamtdeadline klein). Keine Sampling-Parameter (API-Version 2026-10-21 lehnt sie ab).
// Antwort: Textblöcke zusammengefügt (Markdown-Codezaun entfernt) → als String an den Kern, der Größe, JSON und Vertrag mit
// validateAiResponse prüft (Antwort = untrusted data). stop_reason "refusal" → Fehler REFUSAL (kein automatischer Neuversuch).
// AbortSignal des Kerns (Gesamtdeadline) wird an fetch durchgereicht.
// Datenschutz: keinerlei Protokollierung von Prompt, Antwort oder Schlüssel; Fehler tragen nur Codes (z. B. HTTP_429).

export const ANTHROPIC_MODEL = "claude-opus-5-5";
export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2026-10-21";
export const ANTHROPIC_TRANSPORT_LIMITS = Object.freeze({ maxTokens: 2048, maxResponseBytes: 262_144, effort: "low" });

export type EnvLike = { get(key: string): string | undefined };
export type FetchLike = (input: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<Response>;
export type CoachPrompt = { system: string; task: string; locale?: string; immutableRules?: unknown; outputContract?: unknown; payload?: unknown; repair?: unknown; version?: string };
export type CoachTransport = { kind: string; send: (r: { requestKey: string; prompt: CoachPrompt; signal: AbortSignal }) => Promise<unknown> };
export type GateResult = { ok: true; key: string } | { ok: false; code: "AI_CALLS_DISABLED" | "REAL_TRANSPORT_NOT_ENABLED" | "API_KEY_MISSING" };

/** Fehler mit Code (der Kern ordnet TIMEOUT/NOT_SENT zu, alles andere gilt als unsicher gesendet). */
function transportError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

/** Doppelte Sperre (plus Schlüssel). Liest die Umgebung bei jedem Aufruf neu. */
export function realTransportGate(env: EnvLike, aiCallsEnabled: boolean): GateResult {
  if (aiCallsEnabled !== true) return { ok: false, code: "AI_CALLS_DISABLED" };
  if (env.get("AI_COACH_REAL_TRANSPORT") !== "true") return { ok: false, code: "REAL_TRANSPORT_NOT_ENABLED" };
  const key = env.get("ANTHROPIC_API_KEY");
  if (typeof key !== "string" || key.trim() === "") return { ok: false, code: "API_KEY_MISSING" };
  return { ok: true, key };
}

/** Request-Body (ohne Schlüssel) aus dem Coach-Prompt. Exportiert für Tests. */
export function buildAnthropicRequest(prompt: CoachPrompt, maxTokens: number = ANTHROPIC_TRANSPORT_LIMITS.maxTokens) {
  const { system, version: _v, ...rest } = prompt;
  return {
    model: ANTHROPIC_MODEL,
    max_tokens: maxTokens,
    system: String(system ?? ""),
    messages: [{ role: "user", content: JSON.stringify(rest) }],
    output_config: { effort: ANTHROPIC_TRANSPORT_LIMITS.effort },
  };
}

/** Text der Antwort extrahieren. Nicht-Text-Blöcke (z. B. thinking) werden ignoriert. */
export function extractAnthropicText(msg: unknown): string {
  // deno-lint-ignore no-explicit-any
  const m = msg as any;
  if (!m || typeof m !== "object" || !Array.isArray(m.content)) throw transportError("RESPONSE_SHAPE");
  if (m.stop_reason === "refusal") throw transportError("REFUSAL");
  const text = m.content.filter((b: unknown) => !!b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b: { text: string }) => b.text).join("").trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(text);
  return fenced ? fenced[1].trim() : text;
}

/**
 * Echten Transport erzeugen. Liefert {ok:false, code}, solange eine Sperre aktiv ist (dann bleibt der Aufrufer beim simulierten
 * Transport). fetchImpl nur für Tests injizierbar.
 */
export function createAnthropicCoachTransport(o: { env: EnvLike; aiCallsEnabled: boolean; fetchImpl?: FetchLike; maxTokens?: number }):
  { ok: true; transport: CoachTransport } | { ok: false; code: string } {
  const g0 = realTransportGate(o.env, o.aiCallsEnabled);
  if (!g0.ok) return { ok: false, code: g0.code };
  const doFetch: FetchLike = o.fetchImpl ?? ((input, init) => fetch(input, init));
  const maxTokens = Number.isSafeInteger(o.maxTokens) && (o.maxTokens as number) > 0 ? (o.maxTokens as number) : ANTHROPIC_TRANSPORT_LIMITS.maxTokens;
  const transport: CoachTransport = {
    kind: "anthropic",
    async send(r) {
      // Sperre bei JEDEM Versand erneut prüfen; gesperrt → sicher nichts gesendet.
      const g = realTransportGate(o.env, o.aiCallsEnabled);
      if (!g.ok) throw transportError("NOT_SENT");
      if (!r || !r.prompt || typeof r.prompt !== "object" || !(r.signal instanceof AbortSignal)) throw transportError("NOT_SENT");
      if (r.signal.aborted) throw transportError("NOT_SENT");
      const body = JSON.stringify(buildAnthropicRequest(r.prompt, maxTokens));
      let res: Response;
      try {
        res = await doFetch(ANTHROPIC_URL, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": g.key, "anthropic-version": ANTHROPIC_VERSION },
          body,
          signal: r.signal,
        });
      } catch {
        throw transportError(r.signal.aborted ? "TIMEOUT" : "NETWORK");
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw transportError(`HTTP_${res.status}`);
      }
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > ANTHROPIC_TRANSPORT_LIMITS.maxResponseBytes) {
        await res.body?.cancel().catch(() => {});
        throw transportError("RESPONSE_TOO_LARGE");
      }
      let text: string;
      try {
        text = await res.text();
      } catch {
        throw transportError(r.signal.aborted ? "TIMEOUT" : "NETWORK");
      }
      if (new TextEncoder().encode(text).length > ANTHROPIC_TRANSPORT_LIMITS.maxResponseBytes) throw transportError("RESPONSE_TOO_LARGE");
      let msg: unknown;
      try {
        msg = JSON.parse(text);
      } catch {
        throw transportError("RESPONSE_SHAPE");
      }
      return extractAnthropicText(msg);
    },
  };
  return { ok: true, transport };
}

/** Auswahl für index.ts: echter Transport nur bei offener Sperre, sonst (Standard) der simulierte. */
export function selectCoachTransport(o: { env: EnvLike; aiCallsEnabled: boolean; simulated: () => CoachTransport; fetchImpl?: FetchLike }): CoachTransport {
  const real = createAnthropicCoachTransport({ env: o.env, aiCallsEnabled: o.aiCallsEnabled, fetchImpl: o.fetchImpl });
  return real.ok ? real.transport : o.simulated();
}
