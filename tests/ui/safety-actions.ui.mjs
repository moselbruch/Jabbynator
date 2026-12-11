// P0.1b.2: Safety-Aktionen im Browser (Chromium, ohne Netz, ohne KI, synthetische Daten).
// Veraltete Vorschau nach Warnmeldung, zentrale Safety-Anzeige (Notfall/Stop), neutrale Aufzeichnung trotz Sperre.
import assert from 'node:assert/strict';
import { scenario, finish } from './harness.mjs';

const WEEK = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const ex = (name, over = {}) => ({ name, type: 'weight', targets: ['12', '10', '8'], rest_seconds: 90, note: '', ...over });
const VALID = { name: 'Synthetischer Plan', summary: 'Test', tips: '', days: WEEK.map((weekday) => (weekday === 'Montag'
  ? { weekday, rest: false, name: 'Training', exercises: [ex('Bankdrücken (Langhantel)'), ex('Latzug, breiter Griff')] } : { weekday, rest: true, name: 'Ruhetag', exercises: [] })) };
const OLD_PLAN = { days: [{ id: 'old1', name: 'Alter Plan', rest: false, items: [{ exId: 'oldEx', optional: false, targets: [10, 10] }] }], week: ['old1', null, null, null, null, null, null] };

const setup = (arg) => {
  window.S.state.exercises = { oldEx: { id: 'oldEx', name: 'Alte Übung', type: 'weight' } };
  window.S.state.days = JSON.parse(JSON.stringify(arg.old.days)); window.S.state.week = arg.old.week.slice(); window.S.state.setupDone = true;
  delete window.S.state.planMeta; delete window.S.state.planBackup; delete window.S.state.safetyCheck; window.S.state.aiPlanAnswers = null; window.S.state.active = null;
  window.__saved = 0; const orig = window.localStorage.setItem.bind(window.localStorage);
  window.localStorage.setItem = (k, v) => { if (/plan|jabby|azm/i.test(k)) window.__saved++; return orig(k, v); };
  if (arg.preview) window.AI.previewFromData(arg.preview, {}, null);
};
const planState = (page) => page.evaluate(() => ({ days: window.S.state.days, week: window.S.state.week, meta: window.S.state.planMeta || null, backup: !!window.S.state.planBackup }));
const emergency = { schemaVersion: 3, checkId: 'fx-check-ui', emergencySigns: 'yes', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' };

await scenario('Veraltete Vorschau: nach einer Notfallmeldung zeigt „Übernehmen“ die Notfallanzeige zuerst; nichts übernommen', setup,
  { old: OLD_PLAN, preview: VALID },
  async (t) => {
    const { page, sheet } = t;
    await sheet.locator('[data-code="VALIDATION_STATUS"]').waitFor();
    await page.evaluate((c) => { window.S.state.safetyCheck = c; }, emergency);
    const before = await page.evaluate(() => window.__saved);
    await t.tapStart('Plan übernehmen');
    if (await sheet.getByRole('button', { name: 'Ersetzen', exact: true }).count()) await t.tap('Ersetzen');
    await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
    assert.equal(await sheet.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'EMERGENCY_NOW');
    const txt = await sheet.innerText();
    assert.match(txt, /Sofort aufhören/); assert.match(txt, /niemanden verständigt/); assert.match(txt, /Entwurf – Text noch nicht fachlich geprüft/);
    assert.doesNotMatch(txt, /\b11[02]\b|\b911\b/, 'keine fest eingebauten Notrufnummern (fachliche Freigabe offen)');
    const s = await planState(page);
    assert.deepEqual(s.days, OLD_PLAN.days); assert.equal(s.backup, false); assert.equal(s.meta, null);
    assert.equal(await page.evaluate(() => window.__saved), before);
  });

await scenario('Veraltete Vorschau: nach Schwangerschaftsangabe bleibt die Übernahme gesperrt; alter Plan bleibt', setup,
  { old: OLD_PLAN, preview: VALID },
  async (t) => {
    const { page, sheet } = t;
    await sheet.locator('[data-code="VALIDATION_STATUS"]').waitFor();
    await page.evaluate(() => { window.S.state.aiPlanAnswers = { sex: 'f', age: '30', phase: 'pregnant', pains: [] }; });
    await t.tapStart('Plan übernehmen');
    if (await sheet.getByRole('button', { name: 'Ersetzen', exact: true }).count()) await t.tap('Ersetzen');
    await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
    const s = await planState(page);
    assert.deepEqual(s.days, OLD_PLAN.days); assert.equal(s.backup, false);
  });

await scenario('Stop-Meldung: zentrale Anzeige STOP_AND_REVIEW, geplanter Start liefert null, „Bereits Erledigtes eintragen“ startet neutrale Aufzeichnung', setup,
  { old: OLD_PLAN },
  async (t) => {
    const { page, sheet } = t;
    const r = await page.evaluate(async (c) => {
      const SG = await import('/js/safety-gate.js');
      window.S.state.safetyCheck = { ...c, emergencySigns: 'no', newPainOrAcuteIllness: 'yes' };
      const started = window.S.startSession('old1');
      SG.showSafety(SG.currentNotice(window.S.state), null, [['Bereits Erledigtes eintragen', () => window.S.startRecording()]]);
      return { started };
    }, emergency);
    assert.equal(r.started, null);
    await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
    assert.equal(await sheet.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind'), 'STOP_AND_REVIEW');
    assert.doesNotMatch(await sheet.innerText(), /weiter trainieren|Weiter mit|steigern/i);
    await t.tap('Bereits Erledigtes eintragen');
    const a = await page.evaluate(() => ({ mode: window.S.state.active?.mode, n: window.S.state.active?.entries.length }));
    assert.deepEqual(a, { mode: 'neutral', n: 0 });
  });

await scenario('Ohne Meldung: geplanter Start ist eine neutrale Aufzeichnung ohne Gewichte/Ziele; Verlauf bleibt lesbar', setup,
  { old: OLD_PLAN },
  async (t) => {
    const r = await t.page.evaluate(() => {
      window.S.state.sessions = [{ id: 's1', start: Date.UTC(2026, 10, 30, 8), end: Date.UTC(2026, 10, 30, 9), dayId: 'old1', entries: [{ id: 'e', exId: 'oldEx', targets: [10, 10], sets: [{ w: 40, r: 10, done: true }, { w: 40, r: 10, done: true }] }] }];
      const s = window.S.startSession('old1');
      // P0.1b.3 (§11, geänderte Erwartung): leere Aufzeichnung; manuell eingetragene Übung ohne Vorgaben.
      const count = s.entries.length;
      s.entries.push(window.S.newEntry('oldEx', [10, 10]));
      return { mode: s.mode, count, ref: s.planRefDayId, entry: s.entries[0], hist: window.S.history('oldEx').length, pre: window.S.prefill('oldEx', 0, [10]) };
    });
    assert.equal(r.mode, 'neutral'); assert.equal(r.count, 0); assert.equal(r.ref, 'old1'); assert.deepEqual(r.entry.targets, []);
    assert.equal(r.entry.sets[0].w, null); assert.equal(r.entry.sets[0].r, null);
    assert.equal(r.hist, 1); assert.equal(r.pre.w, null); assert.equal(r.pre.last.w, 40);
  });

await scenario('Tagesform/Deload ohne Freigabe: afterStart fragt nicht nach der Tagesform und ändert keine Gewichte (auch formCheck an, Session nicht neutral)', setup,
  { old: OLD_PLAN },
  async (t) => {
    const { page, sheet } = t;
    const r = await page.evaluate(async () => {
      const CO = await import('/js/coach.js');
      window.S.state.settings.formCheck = true; delete window.S.state.deload;
      const s = { id: 'fx-s', dayId: 'old1', dayName: 'X', start: Date.now(), supps: {}, entries: [{ id: 'e', exId: 'oldEx', targets: [10], sets: [{ w: 60, r: 10, done: false }] }] };
      window.S.state.active = s;
      CO.afterStart(s);
      const a = { w: s.entries[0].sets[0].w, light: s.light ?? null };
      window.S.state.deload = { until: '2999-12-31' };
      CO.afterStart(s);
      return { a, b: { w: s.entries[0].sets[0].w, light: s.light ?? null } };
    });
    assert.deepEqual(r.a, { w: 60, light: null }); assert.deepEqual(r.b, { w: 60, light: null });
    assert.equal(await sheet.isVisible(), false, 'kein Sheet geöffnet');
    assert.doesNotMatch(await page.locator('body').innerText(), /Wie fühlst du dich heute/);
  });

process.exit(await finish() ? 1 : 0);
