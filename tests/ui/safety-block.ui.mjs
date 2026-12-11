// P0.1b.1: Strukturierte Sperren des Safety-Gates im Browser. Chromium, ohne Netz und ohne KI: window.__respond liefert
// die (synthetische) Sperrantwort der Edge Function. Geprüft: kein Neuversuch, kein Rückfall auf ein älteres Protokoll,
// nichts übernommen oder gespeichert, alter Plan und Verlauf bleiben, keine Freigabe- oder Medizin-Aussage.
// P0.1b.2 (B01): Eine Notfallroute wird NICHT mehr hinter dem neutralen „nicht verfügbar“-Hinweis versteckt, sondern
// steht zuerst (statische Entwurfstexte aus js/core/safety-display.js). Geänderte Erwartung im Fall „Notfallroute“.
import assert from 'node:assert/strict';
import { scenario, finish } from './harness.mjs';

const OLD_PLAN = { days: [{ id: 'old1', name: 'Alter Plan', rest: false, items: [{ exId: 'oldEx', optional: false, targets: [10, 10] }] }], week: ['old1', null, null, null, null, null, null] };
const SESSION = { id: 'sess-synthetic-1', start: Date.UTC(2026, 11, 1, 8), end: Date.UTC(2026, 11, 1, 9), dayId: 'old1', entries: [{ exId: 'oldEx', sets: [{ w: 40, r: 10, done: true }] }] };
const block = (status, code, route, reasonCodes) => ({ status, json: { error: 'Der KI-Trainingsplan ist derzeit nicht verfügbar. Das ist keine medizinische Bewertung. Dein bisheriger Plan und dein Verlauf bleiben unverändert.', code,
  safety: { blocked: true, retryable: false, medicalAssessment: false, protocol: 'v2', action: 'generate', route, severity: 0, reasonCodes, detailCodes: [], decisionId: 'dec-0', decisionIdKind: 'fnv1a-32x2-noncrypto', evaluatedAt: '2026-12-11T10:00:00.000Z', emergency: null } } });

const setup = (arg) => {
  window.S.state.exercises = { oldEx: { id: 'oldEx', name: 'Alte Übung', type: 'weight' } };
  window.S.state.days = JSON.parse(JSON.stringify(arg.old.days)); window.S.state.week = arg.old.week.slice(); window.S.state.setupDone = true;
  window.S.state.sessions = [JSON.parse(JSON.stringify(arg.session))];
  delete window.S.state.planMeta; delete window.S.state.planBackup; window.S.state.aiPlanAnswers = null;
  window.__saved = 0; const orig = window.localStorage.setItem.bind(window.localStorage);
  window.localStorage.setItem = (k, v) => { if (/plan|jabby|azm/i.test(k)) window.__saved++; return orig(k, v); };
  window.__respond = async () => ({ data: null, error: { context: { status: arg.respond.status, json: async () => arg.respond.json } } });
  window.AI.runPlanWizard();
};
async function wizardGym({ tap, tapStart }) {
  await tapStart('Mann'); await tapStart('30 bis 44');
  await tapStart('Muskelaufbau'); await tapStart('Ausgewogen'); await tapStart('Anfänger');
  await tap('Weiter'); await tapStart('45 Minuten'); await tapStart('Fitnessstudio'); await tapStart('Kein Cardio');
  await tap('Keine Beschwerden'); await tap('Weiter'); await tapStart('Plan erstellen');
}
const CASES = [
  ['v2-Anfrage: 409 LEGACY_REVIEW_REQUIRED', block(409, 'LEGACY_REVIEW_REQUIRED', 'NEEDS_CLARIFICATION', ['LEGACY_REVIEW_REQUIRED', 'SAFETY_UNCONFIRMED'])],
  ['Default-off trotz STANDARD_SCOPE: 403 FEATURE_NOT_RELEASED', block(403, 'FEATURE_NOT_RELEASED', 'STANDARD_SCOPE', ['FEATURE_NOT_RELEASED', 'SERVER_AUTHORITY_MISSING'])],
  ['Notfallroute: 422 EMERGENCY_REPORTED (Notfallanzeige zuerst)', block(422, 'EMERGENCY_REPORTED', 'EMERGENCY_NOW', ['EMERGENCY_REPORTED']), 'EMERGENCY_NOW'],
  ['Dringend: 422 URGENT_REPORTED (Warnung sichtbar)', block(422, 'URGENT_REPORTED', 'URGENT_MEDICAL', ['URGENT_REPORTED']), 'URGENT_MEDICAL'],
  ['Notfall nur in reasonCodes, Route falsch gemeldet', block(422, 'EMERGENCY_REPORTED', 'STANDARD_SCOPE', ['EMERGENCY_REPORTED']), 'EMERGENCY_NOW'],
  ['Adapterfehler: 503 CORE_INTERNAL_ERROR', block(503, 'CORE_INTERNAL_ERROR', null, ['CORE_INTERNAL_ERROR']), 'TECHNICAL'],
];
for (const [name, respond, prio] of CASES) {
  await scenario(`Sperre (${name}): neutraler Hinweis, kein Neuversuch, Plan und Verlauf unverändert, nichts gespeichert`, setup,
    { old: OLD_PLAN, session: SESSION, respond },
    async (t) => {
      await wizardGym(t);
      const { page, sheet } = t;
      await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
      const txt = await sheet.innerText();
      if (prio === 'EMERGENCY_NOW' || prio === 'URGENT_MEDICAL') {
        const box = sheet.locator('[data-code="SAFETY_DISPLAY"]').first();
        assert.equal(await box.getAttribute('data-kind'), prio, 'Warnung mit richtiger Dringlichkeit');
        const bodyTxt = txt.replace(/^.*?\n/, '');
        assert.ok(bodyTxt.indexOf(prio === 'EMERGENCY_NOW' ? 'Sofort aufhören' : 'Belastung beenden') < bodyTxt.indexOf('nicht verfügbar'), 'Warnung steht vor dem Hinweis „nicht verfügbar“');
        assert.match(txt, /niemanden verständigt/);
        assert.match(txt, /Entwurf – Text noch nicht fachlich geprüft/);
        assert.doesNotMatch(txt, /Diagnose:|du hast eine?n? /i);
      } else if (prio === 'TECHNICAL') {
        assert.match(txt, /technisch/i);
        assert.doesNotMatch(txt, /Sofort aufhören|Notruf/);
        assert.equal(await sheet.locator('[data-code="SAFETY_DISPLAY"][data-kind="EMERGENCY_NOW"]').count(), 0);
      } else {
        assert.match(txt, /keine medizinische Bewertung/);
        assert.doesNotMatch(txt, /Sofort aufhören|Notruf/);
      }
      assert.match(txt, /bisheriger Plan und dein Verlauf bleiben unverändert/);
      assert.doesNotMatch(txt, /medizinisch geprüft|ist sicher|freigegeben ✓|Technisch geprüft|STANDARD_SCOPE|EMERGENCY|LEGACY|FEATURE_|SAFETY_/);
      assert.equal(await sheet.getByRole('button', { name: '↻ Nochmal versuchen' }).count(), 0, 'kein Neuversuch angeboten');
      const before = await page.evaluate(() => window.__saved);
      await page.waitForTimeout(400);
      const reqs = await t.requests();
      assert.equal(reqs.length, 1, 'genau eine Anfrage – kein automatischer Neuversuch');
      assert.equal(reqs[0].version, 2, 'kein Rückfall auf ein anderes Protokoll');
      await t.tap('Schließen');
      assert.equal((await t.requests()).length, 1);
      const s = await page.evaluate(() => ({ days: window.S.state.days, week: window.S.state.week, meta: window.S.state.planMeta || null, backup: !!window.S.state.planBackup, sessions: window.S.state.sessions, hist: window.S.history('oldEx').length }));
      assert.deepEqual(s.days, OLD_PLAN.days); assert.deepEqual(s.week, OLD_PLAN.week);
      assert.equal(s.meta, null); assert.equal(s.backup, false);
      assert.deepEqual(s.sessions, [SESSION], 'Verlauf unverändert');
      assert.equal(s.hist, 1, 'Verlauf lesbar');
      assert.equal(await page.evaluate(() => window.__saved), before, 'nach der Sperre nichts gespeichert');
    });
}
process.exit(await finish() ? 1 : 0);
