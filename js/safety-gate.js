// Safety-Gate der App (Phase P0.1b.2, Entwurf): verbindet die automatischen Trainingsaktionen mit dem gemeinsamen
// AZM Safety Core. Einziger Ort, der das Browser-Bündel lädt (js/azm-safety-core.browser.generated.js, abgeleitet aus
// js/core/, ohne synthetische Policy-Fabrik).
//
// Grundsätze:
//  * Jede automatische Aktion (Planübernahme, automatischer Übungstausch, geplanter Sessionstart, Laststeigerung,
//    Deload, Tagesform, e1RM-/Aufwärm-Lastvorschläge, Cardio-Vorgaben) fragt hier nach. Im Browser gibt es keine
//    Freigabe (allowed ist immer false): Es fehlen Serverautorität, freigegebene Policy, Katalog und Feature.
//  * Eingaben stammen nur aus dem lokalen Zustand. Testmodus-, Policy-, Admin- oder Autoritätsfelder im Zustand werden
//    nicht gelesen. Lokale Bestätigungen sind keine medizinische Freigabe.
//  * Neutrale Funktionen (Verlauf lesen, Ist-Werte protokollieren, korrigieren, exportieren, Aufzeichnung beenden)
//    fragen nicht nach und bleiben immer möglich.
//  * Aktuelle Warnmeldungen (state.active.safetyCheck UND state.safetyCheck, je einzeln, v3-Check-Form, sowie lokal
//    aufbewahrte ungeklärte Meldungen in state.safetyWarnings) werden ausgewertet; ab
//    Stop/Dringend/Notfall zeigt die App die Sicherheitsinformation zuerst. Eine Erfassungsoberfläche für aktuelle
//    Warnmeldungen gibt es noch nicht (P0.1c).
import * as AZM from './azm-safety-core.browser.generated.js';
import { h, openSheet } from './ui.js';

export const ENTRY_POINTS = AZM.CLIENT_ENTRY_POINTS;

/** Stabiler lokaler Zeitstempel als ISO-UTC ohne Millisekunden. */
const isoNow = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Lokales Safety-Profil als UNBESTÄTIGTER v3-Entwurf aus vorhandenen Altdaten (nie eine Freigabe):
 * KI-Fragebogen (Alter, Schwangerschaft/Geburt, Beschwerden), frühere Gesundheitshinweise, Ausschlüsse aus 👎-Bewertungen.
 * @param {any} st
 */
export function localProfile(st, nowMs = Date.now()) {
  const a = (st && st.aiPlanAnswers) || {};
  const draft = AZM.legacyV2ToV3AnswerDraft({ version: 2, profile: { ageGroup: a.age ?? null, pregnancy: a.sex === 'm' ? 'not_applicable' : (a.phase ?? null), pains: Array.isArray(a.pains) ? a.pains : null } });
  const exercises = st && st.exercises && typeof st.exercises === 'object' ? Object.values(st.exercises) : [];
  const fbList = exercises.filter((e) => e && e.feedback && e.feedback.v === 'down')
    .map((e) => ({ name: String(e.name || ''), category: feedbackKind(e.feedback) }))
    // Schmerz, „Darf ich nicht“ und ungeklärte ältere Bewertungen sind KEIN gewöhnliches Missfallen (unclassified → Art unklar).
    .filter((x) => x.category === 'pain' || x.category === 'forbidden' || x.category === 'unclassified');
  let historyRefs = [];
  try { historyRefs = AZM.legacyHistoryRefs(st || {}, isoNow(nowMs)); } catch { historyRefs = []; }
  return {
    schemaVersion: AZM.SCHEMA_VERSION, id: 'local-profile', revision: 0, ageBand: draft.ageBand, answers: draft.answers,
    historyRefs, stopLatches: [], exclusions: AZM.legacyExclusions(fbList), exclusionsConfirmed: false,
  };
}

/** Feste Gründe wie aiplan.FB_REASONS (Schlüssel → Anzeigetext), ohne Import, um Zyklen zu vermeiden. */
const FB_LABELS = { equipment: 'Gerät fehlt / nicht verfügbar', pain: 'Schmerzen / unangenehm', forbidden: 'Darf ich nicht machen', dislike: 'Mag ich nicht',
  too_hard: 'Zu schwer', too_easy: 'Zu leicht', technique: 'Technik unklar' };
/** Kategorie einer 👎-Bewertung wie aiplan.feedbackCategory: fester Schlüssel, exakter alter Anzeigetext, sonst unklar. */
export function feedbackKind(fb) {
  if (!fb || fb.v !== 'down') return null;
  if (typeof fb.reason === 'string' && Object.prototype.hasOwnProperty.call(FB_LABELS, fb.reason)) return fb.reason;
  const hit = Object.entries(FB_LABELS).find(([, l]) => l === String(fb.why || '').trim());
  return hit ? hit[0] : 'unclassified';
}

/** Aktueller lokaler Check (nur v3-Form); sonst undefined → fehlende Warnangaben = unklar. @param {any} st
 * P0.1b.3 (B08): Für die Core-Entscheidung bleibt der aktive Check der Hauptcheck; ALLE Quellen werden zusätzlich
 * einzeln ausgewertet (warningSources), sodass ein „nein“ in einer Quelle nie eine Warnung der anderen aufhebt. */
export function localCheck(st) {
  try {
    const c = (st && st.active && st.active.safetyCheck) || (st && st.safetyCheck);
    return c && typeof c === 'object' && !Array.isArray(c) ? c : undefined;
  } catch { return undefined; }
}

/** Alle lokalen Warnquellen, jede für sich (aktive Session, global). Wirft nie. @param {any} st */
export function warningSources(st) {
  return readSources(st).list;
}

/** P0.1b.5 (B20): Quellen lesen und melden, ob eine davon unlesbar war (nie stilles „keine Warnung“). @param {any} st */
function readSources(st) {
  const list = [];
  let broken = false;
  try { if (st && st.active && st.active.safetyCheck !== undefined) list.push({ source: 'active', check: st.active.safetyCheck }); } catch { broken = true; }
  try { if (st && st.safetyCheck !== undefined) list.push({ source: 'global', check: st.safetyCheck }); } catch { broken = true; }
  return { list, broken };
}

/** Lokal aufbewahrte, ungeklärte Warnmeldungen (keine Serverautorität, nicht manipulationssicher). @param {any} st */
export function retainedWarnings(st) {
  return readRetained(st).list;
}

/** @param {any} st */
function readRetained(st) {
  try { return { list: st && st.safetyWarnings !== undefined ? st.safetyWarnings : [], broken: false }; } catch { return { list: [], broken: true }; }
}

/**
 * Bekannte akute Warnmeldungen der Quellen lokal aufbewahren (B09). Nur hinzufügen, nie herabstufen oder entfernen.
 * Gibt true zurück, wenn sich die Liste geändert hat. Wirft nie.
 * @param {any} st @param {number} [nowMs]
 */
export function retainLocalWarnings(st, nowMs = Date.now()) {
  try {
    if (!st || typeof st !== 'object') return false;
    const r = AZM.retainWarnings(st.safetyWarnings, warningSources(st), nowMs);
    if (r.changed) st.safetyWarnings = r.list;
    return r.changed;
  } catch { return false; }
}

/**
 * Aufbewahrte Warnlisten zweier Zustände vereinigen (B13). Keine bekannte Meldung geht verloren,
 * auch nicht durch die Obergrenze. Wirft nie; im Fehlerfall bleibt die erste lesbare Liste erhalten.
 * @param {any} prev @param {any} cur @param {number} [nowMs]
 */
export function mergeRetainedWarnings(prev, cur, nowMs = Date.now()) {
  try { return AZM.mergeRetainedWarnings(prev, cur, nowMs); }
  catch {
    // P0.1b.5 (B20): auch im Fehlerfall nichts verwerfen – alle lesbaren Einträge beider Listen behalten.
    const out = [];
    for (const x of [prev, cur]) {
      try {
        if (Array.isArray(x)) { for (let i = 0; i < x.length; i++) { try { out.push(x[i]); } catch { /* unlesbar */ } } } else if (x !== undefined && x !== null) out.push(x);
      } catch { /* unlesbar */ }
    }
    return out;
  }
}

/**
 * Automatische Aktion prüfen. Ergebnis ist eingefroren; allowed ist im Browser immer false.
 * @param {any} st @param {string} entryPoint @param {{sessionId?: string, exclusionId?: string, nowMs?: number}} [opts]
 */
export function gate(st, entryPoint, opts = {}) {
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
  const src = readSources(st);
  const ret = readRetained(st);
  const sources = src.list.map((x) => x.check);
  const retained = ret.list;
  // P0.1b.5 (B20): Eine unlesbare Quelle wird gemeldet (technischer Fehler), statt still als „keine Warnung“ zu gelten.
  const sourceReadError = src.broken || ret.broken;
  try {
    return AZM.evaluateClientAction({ entryPoint, profile: localProfile(st, nowMs), check: localCheck(st), nowMs, warningSources: sources, retainedWarnings: retained, sourceReadError,
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}), ...(opts.exclusionId ? { exclusionId: opts.exclusionId } : {}) });
  } catch {
    // P0.1b.3 (B12.8): Ein Fehler in den Profildaten darf bekannte Warnmeldungen nicht verlieren → ohne Profil erneut.
    try {
      return AZM.evaluateClientAction({ entryPoint, check: localCheck(st), nowMs, warningSources: sources, retainedWarnings: retained, sourceReadError: true });
    } catch {
      return AZM.evaluateClientAction({ entryPoint: '__gate_error__', warningSources: sources, retainedWarnings: retained, sourceReadError: true });
    }
  }
}

/** Darf die automatische Aktion laufen? Nur bei allowed === true UND gültigem Freigabevertrag (im Browser nie). */
export const released = (g) => !!g && g.allowed === true && AZM.isClientRelease(g);

/** Aktuelle Warnlage ohne Aktion (für Banner): Anzeige mit Vorrang ab Stop/Dringend/Notfall. @param {any} st
 * P0.1b.3: alle Quellen einzeln + lokale Aufbewahrung; höchste Schwere entscheidet. null = keine akute Meldung. */
export function currentNotice(st) {
  const w = AZM.localWarningState(warningSources(st).map((x) => x.check), retainedWarnings(st));
  if (!w || w.severity < 3) return null;
  return AZM.safetyDisplay({ route: w.route, reasonCodes: w.reasonCodes, emergency: w.emergency });
}

/** Anzeige für eine Server-Sperrantwort (safety-Objekt) oder eine lokale Entscheidung. */
export const display = (safety, code) => AZM.safetyDisplay(safety, { code });

/** Zentrale Darstellung einer Safety-Anzeige (statisch, lokal, ohne Netz/Anmeldung/KI). */
export function safetyBox(d) {
  return h('div', { class: `card inner stack safety-box ${d.priority ? 'warn' : ''}`, 'data-code': 'SAFETY_DISPLAY', 'data-kind': d.kind, role: d.priority ? 'alert' : 'status' },
    h('strong', {}, d.title),
    d.lines.map((l) => h('p', { class: 'small' }, l)),
    d.priority ? h('p', { class: 'small muted', 'data-code': 'SAFETY_SECONDARY' }, d.secondary) : null,
    h('p', { class: 'small muted', 'data-code': 'SAFETY_DRAFT' }, d.draftLabel));
}

/** Sheet mit Safety-Anzeige; extra = zusätzliche (neutrale) Knöpfe. */
export function showSafety(d, title = null, extra = []) {
  openSheet(title || d.title, (close) => h('div', { class: 'stack', 'data-code': 'SAFETY_BLOCKED', 'data-kind': d.kind },
    safetyBox(d),
    ...extra.map(([label, fn]) => h('button', { class: 'btn block', onclick: () => { close(); fn(); } }, label)),
    h('button', { class: 'btn block', onclick: () => close() }, 'Schließen')));
}
