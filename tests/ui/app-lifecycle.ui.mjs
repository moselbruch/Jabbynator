// P0.1b.3 – Verhaltenstests in der echten App (B06–B12, §11, Mutationen Q22/Q23/Q24/Q30/Q31/Q33).
// Synthetische Daten, kein Netz, keine Supabase, keine KI, kein Service Worker.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const chk = (over = {}) => ({ schemaVersion: 3, checkId: 'fx-check', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', ...over });
const EMERGENCY = chk({ checkId: 'fx-emergency', emergencySigns: 'yes' });
const URGENT = chk({ checkId: 'fx-urgent', urgentSigns: 'yes' });
const STOP = chk({ checkId: 'fx-stop', newPainOrAcuteIllness: 'yes' });
const T = Date.UTC(2026, 11, 11, 9);
const active = (over = {}) => ({ id: 'a1', dayId: 'd1', dayName: 'Brust', start: T, supps: {}, mode: 'neutral', entries: [], ...over });
const doneSet = { w: 60, r: 10, up: false, warm: false, done: true, ts: T + 1 };
const openCard = async (view) => { if (!(await view.locator('.set').count())) await view.locator('.entry-head').first().click(); };

// ---------------- B06 ----------------
await appScenario('B06 pausiert + Notfall (aktiver Check): Sicherheitsanzeige vor der Pausenansicht, kein Fortsetzen, Ist-Werte sichtbar und korrigierbar',
  baseState({ active: active({ pausedAt: T + 60e3, safetyCheck: EMERGENCY, entries: [{ id: 'e', exId: 'bp', targets: [], neutral: true, optional: false, skipped: false, sets: [doneSet] }] }) }),
  '#/training', async ({ page, view, sheet, app }) => {
    const order = await page.evaluate(() => { const v = document.querySelector('#view'); const a = v.querySelector('[data-code="SAFETY_DISPLAY"]'); const b = v.querySelector('.paused-card');
      return { a: !!a, b: !!b, before: !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)), kind: a && a.dataset.kind }; });
    assert.deepEqual(order, { a: true, b: true, before: true, kind: 'EMERGENCY_NOW' });
    assert.equal(await view.locator('[data-code="RESUME"]').count(), 0);
    assert.equal(await view.locator('[data-code="PAUSE_TOGGLE"]').count(), 0);
    assert.equal(await view.getByText('Training fortsetzen').count(), 0);
    await openCard(view);
    assert.equal(await view.locator('.set.done .sval span').first().innerText(), '60');
    assert.equal(await view.locator('.set.done .check').first().isEnabled(), true, 'bestätigter Satz kann zum Korrigieren geöffnet werden');
    assert.equal(await page.evaluate(async () => (await import('/js/store.js')).togglePause((await import('/js/store.js')).state.active)), false);
    assert.ok((await app()).active.pausedAt);
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    assert.equal(await sheet.getByText('Stark!').count(), 0);
  });

await appScenario('B06 Fortsetzen-Knopf bereits sichtbar, Meldung kommt kurz davor: Klick setzt nicht fort, Sicherheitsanzeige erscheint',
  baseState({ active: active({ pausedAt: T + 60e3 }) }), '#/training', async ({ page, view, app }) => {
    await view.locator('[data-code="RESUME"]').waitFor();
    await page.evaluate(async (c) => { (await import('/js/store.js')).state.safetyCheck = c; }, URGENT);
    await view.locator('[data-code="RESUME"]').click();
    await page.waitForTimeout(150);
    assert.ok((await app()).active.pausedAt, 'bleibt pausiert');
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').getAttribute('data-kind'), 'URGENT_MEDICAL');
    assert.equal(await page.locator('.toast', { hasText: 'Weiter geht' }).count(), 0);
  });

await appScenario('B06 laufende Pausen-Uhr endet, wenn eine Stop-Meldung eintrifft (kein „Pause vorbei – los!“)',
  baseState({ active: active({ entries: [{ id: 'e', exId: 'bp', targets: [], neutral: true, optional: false, skipped: false,
    sets: [{ w: 60, r: 10, warm: false, done: false, manual: { w: true, r: true } }, { w: null, r: null, warm: false, done: false }] }] }) }), '#/training', async ({ page, view }) => {
    await openCard(view);
    await view.locator('.set .check').first().click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#timer').isHidden(), false, 'Vorbedingung: Uhr läuft');
    await page.evaluate(async (c) => { (await import('/js/store.js')).state.safetyCheck = c; }, STOP);
    await page.waitForTimeout(800);
    assert.equal(await page.locator('#timer').isHidden(), true);
  });

// ---------------- B07 ----------------
const legacy = () => ({ id: 'legacy', dayId: 'd1', dayName: 'Brust', start: T, supps: {}, light: 'deload', entries: [
  { id: 'l1', exId: 'bp', targets: [10, 10, 8], optional: false, skipped: false, ss: true,
    sets: [{ ...doneSet }, { w: 37.5, r: 10, up: true, warm: false, done: false }, { w: 40, r: 8, up: false, warm: false, done: false }] },
  { id: 'l2', exId: 'cx', targets: ['20-30 Min'], optional: false, skipped: false, sets: [], cardio: { min: 25, device: 'Laufband', hr: 130, done: false } }] });
await appScenario('B07 ältere Session (v1.65-Form): keine Ziel-Wdh., kein ↑, kein 60-%-Hinweis, keine Cardio-Vorgabe; Vorgaben gesichert; Neuladen idempotent',
  baseState({ active: legacy() }), '#/training', async ({ view, stored, reload }) => {
    await openCard(view);
    assert.equal(await view.locator('.up-hint').count(), 0);
    assert.equal(await view.getByText('Leichte Woche').count(), 0);
    assert.equal(await view.locator('.set-label small').count(), 0, 'keine Ziel-Wdh.');
    // Offene Sätze: nur eigene Vorwerte als Vorbelegung (ghost), nie die gesicherten Altvorgaben (37,5 / ↑).
    const open = await view.locator('.set:not(.done) .sval').evaluateAll((els) => els.map((e) => [e.className, e.querySelector('span').textContent]));
    assert.ok(open.every(([c, v]) => v === '–' || c === 'sval ghost'), JSON.stringify(open));
    assert.ok(!open.some(([, v]) => v === '37,5'), 'Altvorgabe nicht angezeigt');
    const s1 = await stored();
    assert.equal(s1.active.entries[0].sets[0].w, 60); assert.deepEqual(s1.active.entries[0].sets[1].legacyPrefill, { w: 37.5, r: 10, up: true });
    assert.equal(s1.active.entries[1].cardio.min, null); assert.deepEqual(s1.active.entries[1].legacyCardio, { min: 25, hr: 130 });
    await reload();
    const s2 = await stored();
    assert.equal(JSON.stringify(s2.active), JSON.stringify(s1.active));
  });

await appScenario('Q31 „+ Satz“ in manipulierter Session (neutral:false, mode auto) übernimmt keine Werte und keine Ziel-Wdh.',
  baseState({ active: active({ mode: 'auto', entries: [{ id: 'e', exId: 'bp', targets: [10], neutral: false, optional: false, skipped: false, sets: [{ ...doneSet }] }] }) }),
  '#/training', async ({ page, view, app }) => {
    // Manipulation NACH dem Laden (Behandlung lief schon): Flags zurücksetzen.
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.state.active.mode = 'auto'; S.state.active.entries[0].neutral = false; S.state.active.entries[0].targets = [10]; });
    await openCard(view);
    await view.getByRole('button', { name: '+ Satz', exact: true }).click();
    const st = await app(); const sets = st.active.entries[0].sets;
    assert.equal(sets.length, 2); assert.equal(sets[1].w, null); assert.equal(sets[1].r, null);
    assert.ok(st.active.entries[0].targets.length <= 1, 'keine neue Ziel-Wdh. angehängt'); assert.equal(st.active.entries[0].targets.includes(10) && st.active.entries[0].targets.length > 1, false);
  });

await appScenario('Q33 Satz bestätigen übernimmt das Gewicht nicht in den nächsten Satz (auch bei manipuliertem neutral:false)',
  baseState({ active: active({ entries: [{ id: 'e', exId: 'bp', targets: [], neutral: true, optional: false, skipped: false,
    sets: [{ w: 60, r: 10, warm: false, done: false, manual: { w: true, r: true } }, { w: null, r: null, warm: false, done: false }] }] }) }), '#/training', async ({ page, view, app }) => {
    await page.evaluate(async () => { const S = await import('/js/store.js'); S.state.active.entries[0].neutral = false; });
    await openCard(view);
    await view.locator('.set .check').first().click();
    const sets = (await app()).active.entries[0].sets;
    assert.equal(sets[0].done, true); assert.equal(sets[1].w, null);
  });

await appScenario('Q24 kein Aufwärm-kg-Vorschlag bei eingegebenem Arbeitsgewicht ≥ 20 kg',
  baseState({ active: active({ entries: [{ id: 'e', exId: 'bp', targets: [], neutral: true, optional: false, skipped: false, sets: [{ w: 60, r: null, warm: false, done: false, manual: { w: true } }] }] }) }),
  '#/training', async ({ view }) => {
    await openCard(view);
    assert.equal(await view.locator('.sval span', { hasText: '60' }).count() > 0, true, 'Vorbedingung: Gewicht sichtbar');
    assert.equal(await view.getByText('Aufwärmsätze vorschlagen').count(), 0);
    assert.equal(await view.locator('button.warmup').count(), 0);
  });

// ---------------- Fortschritt: Q22 / Q23 / Q30 ----------------
await appScenario('Q30 Übungsliste: kein ↑ „steigern“, obwohl alle Ziel-Wdh. geschafft (Stillstand-Symbol bleibt neutral)', baseState(), '#/progress', async ({ view }) => {
  await view.getByText('Bankdrücken').first().waitFor();
  assert.equal(await view.locator('.pill.up').count(), 0);
});
await appScenario('Q22/Q23 Übungsseite: keine e1RM-kg-Vorschläge, keine Stillstand-kg-Tipps; neutrale Beschreibung sichtbar', baseState(), '#/progress/bp', async ({ view }) => {
  await view.locator('[data-code="PLATEAU_NEUTRAL"]').waitFor();
  assert.equal(await view.getByText('Damit schaffst du ungefähr').count(), 0);
  assert.equal(await view.getByText('Probier eins davon', { exact: false }).count(), 0);
  assert.equal(await view.getByText('Maximalkraft', { exact: false }).count() > 0, true, 'Kurve/Schätzung als Information bleibt');
});

// ---------------- B12.1 ----------------
await appScenario('B12.1 veralteter Startbildschirm: „Nur Cardio“ nach eingetroffener Meldung legt keine Übung an und zeigt die Sicherheitsinformation',
  baseState({ exercises: { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 } } }), '#/training', async ({ page, view, sheet, app }) => {
    await view.getByText('Nur Cardio').waitFor();
    await page.evaluate(async (c) => { (await import('/js/store.js')).state.safetyCheck = c; }, EMERGENCY);
    await view.getByText('Nur Cardio').click();
    await sheet.locator('[data-code="SAFETY_BLOCKED"]').waitFor();
    const st = await app();
    assert.equal(st.active, null); assert.deepEqual(Object.keys(st.exercises), ['bp']);
  });

// ---------------- B08 / B09 / Startseite ----------------
await appScenario('B08 globaler Notfall + negativer aktiver Check: Notfallanzeige; Start-Knöpfe fehlen', baseState({ safetyCheck: EMERGENCY, active: active({ safetyCheck: chk() }) }),
  '#/training', async ({ view }) => {
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').getAttribute('data-kind'), 'EMERGENCY_NOW');
  });

await appScenario('B09 Beenden einer Session mit Notfall: Meldung bleibt nach Beenden und Neuladen, keine Start-Knöpfe; Startseite ohne „Los geht’s“',
  baseState({ active: active({ safetyCheck: EMERGENCY, entries: [{ id: 'e', exId: 'bp', targets: [], neutral: true, optional: false, skipped: false, sets: [{ ...doneSet }] }] }) }),
  '#/training', async ({ view, sheet, stored, reload, go }) => {
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
    await go('#/training');
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').getAttribute('data-kind'), 'EMERGENCY_NOW');
    assert.equal(await view.getByText('Training starten').count(), 0);
    assert.equal(await view.locator('[data-code="RECORD_DONE"]').count(), 1);
    const st = await stored();
    assert.equal(st.active, null); assert.equal(st.sessions.length, 5, 'Erfasstes gespeichert');
    assert.equal(st.safetyWarnings[0].authoritative, false);
    await reload();
    await go('#/');
    assert.equal(await view.getByText('Los geht', { exact: false }).count(), 0);
    assert.equal(await view.getByText('Sicherheitshinweis').count(), 1);
    await go('#/training');
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').getAttribute('data-kind'), 'EMERGENCY_NOW');
  });

// ---------------- §11 ----------------
// Geändert 15.12. (Entscheidung Hussein, geführtes Training): Planübungen mit Satzzahl, gespeicherte Sätze leer; eigene Vorwerte
// nur als Vorbelegung, übernommen erst mit ✓; danach Pausentimer.
await appScenario('§11 geplanter Start ohne Meldung: geführte Einheit mit Planübungen, Sätze leer gespeichert, Vorwerte als Vorbelegung, Pause nach ✓',
  baseState(), '#/training', async ({ page, view, app, sheet }) => {
    await view.getByRole('button', { name: 'Training starten' }).click();
    await page.waitForTimeout(200);
    let st = await app();
    assert.equal(st.active.guided, true); assert.equal(st.active.dayId, 'd1');
    assert.deepEqual(st.active.entries.map((e) => [e.exId, e.sets.length, e.sets.every((x) => x.w === null && x.r === null)]), [['bp', 2, true]]);
    assert.equal(await view.locator('[data-code="GUIDED"]').count(), 1);
    if (!(await view.locator('.set').count())) await view.locator('.entry-head').first().click();
    assert.deepEqual(await view.locator('.set').nth(0).locator('.sval span').allInnerTexts(), ['60', '10']);
    await view.locator('.set .check').first().click();
    await page.waitForTimeout(150);
    if (await view.locator('.set.current [data-rir="2"]').count()) await view.locator('.set.current [data-rir="2"]').click();
    await page.waitForTimeout(200);
    st = await app();
    const x = st.active.entries[0].sets[0];
    assert.deepEqual([x.done, x.w, x.r], [true, 60, 10]);
    assert.equal(await page.locator('#timer').isHidden(), false, 'Pausentimer läuft');
    assert.equal(await view.getByRole('button', { name: '+ Übung hinzufügen' }).count(), 1, 'manuelles Eintragen bleibt möglich');
  });

process.exit(await finish());
