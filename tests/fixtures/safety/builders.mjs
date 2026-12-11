// Synthetische Safety-Fixtures (Phase P0.1a, erweitert in P0.1a.1). Ausschließlich erfundene Profile, keine realen Gesundheitsdaten.
// Alle IDs beginnen mit „synthetic-“; produktive IDs werden nur in Tests verwendet, die genau diese Trennung prüfen.
import { createTrustedContext, createSyntheticApprovedPolicy, DRAFT_POLICY } from '../../../js/core/policy.js';
import { TRAINING_TOPICS, ANSWER_REVISION_KEYS, ACTIONS } from '../../../js/core/contracts.js';

export const NOW = '2026-12-11T10:00:00Z';
export const CONFIRMED_AT = '2026-12-11T09:00:00Z';

export const ans = (value, over = {}) => ({ value, confirmedAt: CONFIRMED_AT, source: 'user_confirmed', answerRevision: 7, ...over });
export const allNo = () => Object.fromEntries(TRAINING_TOPICS.map((t) => [t, ans('no')]));

/** Baseline B (M12 §9): vollständig bestätigter Erwachsener, keine Meldungen, keine Ausschlüsse. */
export const baselineProfile = (over = {}) => ({
  schemaVersion: 3,
  id: 'synthetic-profile-001',
  revision: 7,
  ageBand: ans('adult_18_64'),
  answers: allNo(),
  historyRefs: [],
  stopLatches: [],
  exclusions: [],
  exclusionsConfirmed: true,
  ...over,
});
export const withAnswer = (topic, a, over = {}) => { const p = baselineProfile(over); p.answers = { ...p.answers, [topic]: a }; return p; };

// P0.1a.1 (D5): boundAction ist Pflicht. Standard = Zweck (jeder Zweckname ist zugleich ein Aktionsname); Aktionen mit
// geteiltem Zweck (repair, restore, import, substitute, deload) setzen boundAction ausdrücklich.
export const baselineCheck = (over = {}) => ({
  schemaVersion: 3,
  checkId: 'synthetic-check-001',
  profileId: 'synthetic-profile-001',
  safetyRevision: 7,
  purpose: 'generate',
  boundAction: over.purpose ?? 'generate',
  sessionId: null,
  capturedAt: '2026-12-11T09:30:00Z',
  emergencySigns: 'no',
  urgentSigns: 'no',
  newPainOrAcuteIllness: 'no',
  newRestrictionOrHealthChange: 'no',
  confirmed: true,
  ...over,
});

export const action = (name = 'generate', over = {}) => ({ schemaVersion: 3, protocolVersion: 3, action: name, ...over });

export const syntheticPolicy = (features = ['auto_training_plan']) => createSyntheticApprovedPolicy({ features });
export const syntheticRevisions = (policy, over = {}) => ({ profile: 3, safety: 7, exclusions: 0, plan: 5, policyVersion: policy.policyVersion, catalogVersion: policy.catalogVersion, ...over });
/** Synthetischer Testnachweis (P0.1a.1, HC-10): ohne Lauf-ID erzeugt ein synthetischer Kontext keine Berechtigung. */
export const SYNTHETIC_RUN_ID = 'synthetic-run-p01a';
/**
 * Synthetischer Katalog-Resolver (HC-08) – reine Testattrappe, KEINE Exercise Database 2.0.
 * Nur im Katalog 'synthetic-catalog-1': „synthetic-exercise-…“ (Übung) bzw. „synthetic-family-…“ (Familie) gelten als
 * fachlich geprüft. Suffixe steuern die übrigen Stufen: …-unreviewed → in_catalog_revision, …-unlisted → known,
 * …-made-up → syntax_valid. Alles andere (auch der Draft-Katalog) → syntax_valid.
 */
export const syntheticResolver = ({ kind, id, catalogVersion }) => {
  if (catalogVersion !== 'synthetic-catalog-1') return 'syntax_valid';
  const prefix = kind === 'exercise' ? 'synthetic-exercise-' : 'synthetic-family-';
  if (!id.startsWith(prefix) || id.endsWith('-made-up')) return 'syntax_valid';
  if (id.endsWith('-unlisted')) return 'known';
  if (id.endsWith('-unreviewed')) return 'in_catalog_revision';
  return 'reviewed';
};
/** Gebundene Aktion des synthetischen Kontexts = angefragte Aktion, falls bekannt (P0.1b.1, INT-05). */
const boundFor = (over) => (ACTIONS.includes(over.action?.action) ? over.action.action : 'generate');
/** P0.1b.1 (INT-01): autoritativer Schnappschuss der Antwortrevisionen passend zu baselineProfile (alle 7). */
export const syntheticAnswerRevisions = (over = {}) => ({ ...Object.fromEntries(ANSWER_REVISION_KEYS.map((k) => [k, 7])), ...over });
/**
 * Vollständiger synthetischer Kontext: Lauf-ID, aktueller Revisionsvektor, Resolver und (ab P0.1b.1, INT-01/INT-05)
 * Bindung an Profil, Aktion und Antwortrevisionen. Standard-Aktion 'generate'; andere Aktionen setzen boundAction.
 */
export const syntheticCtx = (policy, over = {}) => createTrustedContext({ authority: 'synthetic_test', currentRevisions: syntheticRevisions(policy), syntheticRunId: SYNTHETIC_RUN_ID,
  exerciseResolver: syntheticResolver, subjectProfileId: 'synthetic-profile-001', boundAction: 'generate', answerRevisions: syntheticAnswerRevisions(), ...over });
export const clientCtx = () => createTrustedContext({ authority: 'unverified_client' });
export { DRAFT_POLICY, createTrustedContext };

/**
 * Vollständige Eingabe im synthetischen Testkontext mit der ECHTEN Entwurfs-Policy (alle Features aus).
 * So prüfen die Tests die Draft-Policy, ohne produktive IDs zu verwenden.
 */
export const input = (over = {}) => ({ action: action(), profile: baselineProfile(), check: baselineCheck(), trustedContext: syntheticCtx(DRAFT_POLICY, { boundAction: boundFor(over) }), policy: DRAFT_POLICY, now: NOW, ...over });

/** Fixture-IDs ohne synthetic-Präfix simulieren einen Nicht-Test-Kontext. Die Inhalte sind trotzdem erfunden. */
export function nonTestIds(inp) {
  const prof = { ...inp.profile, id: 'fx-profile-001' };
  const check = { ...inp.check, checkId: 'fx-check-001', profileId: 'fx-profile-001', ...(inp.check.sessionId ? { sessionId: 'fx-session-001' } : {}) };
  const act = inp.action.sessionId ? { ...inp.action, sessionId: 'fx-session-001' } : inp.action;
  return { ...inp, profile: prof, check, action: act };
}

/** Kurzform für die Rückverfolgbarkeit im Testnamen: [Fall] Beschreibung ‹IDs› {Abdeckung}. */
export const tn = (nr, text, ids = [], coverage = 'CORE') => `[P01A-${String(nr).padStart(2, '0')}] ${text} ‹${ids.join(', ')}› {${coverage}}`;

/** Eingabe im synthetischen Testkontext mit fiktiv freigegebener Policy (nur für positive Funktionstests). */
export function approvedInput(over = {}, features) {
  const policy = syntheticPolicy(features);
  return { action: action(), profile: baselineProfile(), check: baselineCheck(), trustedContext: syntheticCtx(policy, { boundAction: boundFor(over) }), policy, now: NOW, ...over };
}
