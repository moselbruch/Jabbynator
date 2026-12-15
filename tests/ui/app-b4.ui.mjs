// P0.1b.4 – Verhaltenstests in der echten App (B14–B16, Produktentscheidungen, Manipulation nach dem Laden).
// Synthetische Daten, kein Netz, keine Supabase, keine KI, kein Service Worker.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const chk = (o = {}) => ({ schemaVersion: 3, checkId: 'fx-check', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', ...o });
const EMERGENCY = chk({ checkId: 'fx-emergency', emergencySigns: 'yes' });
const STOP = chk({ checkId: 'fx-stop', newPainOrAcuteIllness: 'yes' });
const T = Date.UTC(2026, 11, 11, 9);
const active = (o = {}) => ({ id: 'a1', dayId: 'd1', dayName: 'Brust', start: T, supps: {}, mode: 'neutral', entries: [], ...o });
const doneSet = (w = 50, r = 5) => ({ w, r, up: false, warm: false, done: true, ts: T + 5, manual: { w: true, r: true } });
const entry = (id, sets, o = {}) => ({ id, exId: 'bp', targets: [], neutral: true, optional: false, skipped: false, sets, ...o });
const openCard = async (view, i = 0) => { await settle(view.page()); if (!(await view.locator('.entry').nth(i).locator('.set').count())) await view.locator('.entry-head').nth(i).click(); };
/** Erst handeln, wenn der Start-Abgleich (Attrappe) abgeschlossen ist – sonst ersetzt adopt() den Zustand mitten im Test. */
const settle = async (page) => { await page.waitForFunction(async () => { const C = await import('/js/cloud.js'); return !C.status.syncing && (C.status.lastSync || C.status.error); }); await page.waitForTimeout(100); };
const store = async (page, fn, arg) => { await settle(page); return page.evaluate(async ([src, a]) => { const S = await import('/js/store.js'); return (0, eval)(src)(S, a); }, [fn.toString(), arg]); };
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** Alle Zahlenwerte w/r/min/hr der Sätze bzw. Cardio-Einträge (statt Textsuche, die auch Zeitstempel träfe). */
const vals = (sessions) => JSON.parse(JSON.stringify(sessions || [])).flatMap((s) => [...(s.entries || []), ...(s.parkedEntries || [])]).flatMap((e) => [...(e.sets || []).flatMap((x) => [x && x.w, x && x.r]), e.cardio && e.cardio.min, e.cardio && e.cardio.hr]);
const safetyKind = (scope) => scope.locator('[data-code="SAFETY_DISPLAY"]').first().getAttribute('data-kind');

// ---------------- B15 ----------------
await appScenario('B15 beschädigte Session + Stop: laden → Training öffnen → ansehen → korrigieren → beenden → neu laden → Sicherheitsinfo sichtbar',
  baseState({ safetyCheck: STOP, active: active({ entries: [null, 7, 'x', { id: 'u', exId: 'zz', sets: [doneSet(99, 9)] },
    entry('ok', [null, { w: 'a', r: 1 }, doneSet(50, 5)], { targets: 'kaputt' }), { id: 'c', exId: 'cx', sets: [], cardio: 'kaputt' }] }) }),
  '#/training', async ({ page, view, stored, reload }) => {
    await settle(page);
    assert.equal(await safetyKind(view), 'STOP_AND_REVIEW');
    assert.equal(await view.locator('.entry').count(), 2, 'nur gültige Einträge angezeigt');
    assert.equal(await view.getByText('zz').count(), 0);
    await openCard(view);
    assert.equal(await view.locator('.entry').first().locator('.set.done .sval span').first().innerText(), '50');
    // korrigieren: Bestätigung lösen, Wdh. +1, erneut bestätigen
    await view.locator('.entry').first().locator('.set.done .check').first().click();
    await view.locator('.entry').first().locator('.set').first().locator('.stepper').nth(1).locator('.sbtn').nth(1).click();
    await view.locator('.entry').first().locator('.set .check').first().click();
    const st = await stored();
    assert.deepEqual([st.active.entries[0].sets[0].r, st.active.entries[0].sets[0].done], [6, true]);
    assert.equal(st.active.quarantinedEntries.length, 4); assert.equal(st.active.entries[0].quarantinedSets.length, 2);
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await page.locator('#sheet').getByRole('button', { name: 'Speichern und beenden' }).click();
    await page.waitForTimeout(200);
    await reload();
    const after = await stored();
    const last = after.sessions.at(-1);
    assert.deepEqual(last.entries.map((e) => e.exId), ['bp'], 'unbekannte/beschädigte Daten nicht als Training'); assert.equal(last.entries[0].sets[0].r, 6);
    assert.ok(JSON.stringify(last.quarantinedEntries).includes('"zz"'), 'abgesonderte Daten bleiben erhalten');
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(200);
    assert.equal(await page.locator('#view').getByText('Sicherheitshinweis').count() > 0, true, 'Sicherheitsinfo nach Neuladen auf der Startseite');
    await page.locator('#view').getByRole('button', { name: 'Hinweis ansehen' }).click();
    assert.equal(await safetyKind(page.locator('#sheet')), 'STOP_AND_REVIEW');
  });

// ---------------- B14 ----------------
await appScenario('B14 Stepper: Altgewicht + manuell geänderte Wdh. → Gewicht gesichert, Wdh. dauerhaft; Zahlendialog markiert nur Gewicht',
  baseState({ active: active({ entries: [entry('e', [{ w: null, r: null, warm: false, done: false }, { w: null, r: null, warm: false, done: false }])] }) }),
  '#/training', async ({ page, view, sheet, stored, reload }) => {
    // Unbestätigte Vorgaben treffen im Speicher ein (z. B. Daten eines älteren Geräts); beim nächsten Zeichnen gesichert.
    await store(page, (S) => { const [a, b] = S.state.active.entries[0].sets; Object.assign(a, { w: 40, r: 10, userSet: true }); Object.assign(b, { w: 30, r: 12 }); });
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(100); await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(200);
    await openCard(view);
    // Geführtes Training (Entscheidung Hussein 15.12.): eigene Werte vom letzten Mal als Vorbelegung (ghost), nie die gesicherten Altwerte.
    assert.deepEqual(await view.locator('.set').nth(0).locator('.sval span').allInnerTexts(), ['60', '10'], 'Vorwerte vom letzten Mal');
    assert.equal(await view.locator('.set').nth(0).locator('.sval.ghost').count(), 2, 'nur als Vorbelegung markiert');
    await view.locator('.set').nth(0).locator('.stepper').nth(1).locator('.sbtn').nth(1).click(); // Wdh. +1 (Stepper)
    await view.locator('.set').nth(1).locator('.stepper').nth(0).locator('.sval').click(); // Gewicht per Zahlendialog
    await sheet.locator('input').fill('45'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    let st = await stored();
    assert.deepEqual(st.active.entries[0].sets[0].manual, { r: true }); assert.deepEqual(st.active.entries[0].sets[1].manual, { w: true });
    for (let i = 0; i < 2; i++) await reload();
    st = await stored();
    const [a, b] = st.active.entries[0].sets;
    assert.deepEqual([a.w, a.r, b.w, b.r], [null, 11, 45, null], 'nur die eingegebenen Felder (Wdh. +1 ab eigenem Vorwert 10), keine Altvorgabe übernommen');
    assert.deepEqual(a.legacyPrefill, { w: 40, r: 10, up: false }); assert.deepEqual(b.legacyPrefill, { w: 30, r: 12, up: false });
    assert.equal(await view.locator('.set').nth(0).locator('.sval').first().getAttribute('class'), 'sval ghost', 'Altgewicht nicht übernommen, nur eigener Vorwert angezeigt');
    assert.equal(await view.locator('.set').nth(0).locator('.sval span').first().innerText(), '60');
  });

await appScenario('B14 Cardio: Geräteauswahl bestätigt nichts; manuelle Minuten + alter Puls; manueller Puls bleibt',
  baseState({ active: active({ entries: [{ id: 'c', exId: 'cx', targets: [], neutral: true, optional: false, skipped: false, sets: [], cardio: { min: null, device: 'Laufband', hr: null, done: false } }] }) }),
  '#/training', async ({ page, view, sheet, stored, reload }) => {
    await store(page, (S) => { const c = S.state.active.entries[0].cardio; c.min = 25; c.hr = 130; c.userSet = true; });
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(100); await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(200);
    if (!(await view.getByRole('button', { name: 'Fahrrad', exact: true }).count())) await view.locator('.entry-head').first().click();
    await view.getByRole('button', { name: 'Fahrrad', exact: true }).click();
    let c = (await stored()).active.entries[0].cardio;
    assert.equal(c.manual, undefined, 'Gerät setzt keine Feld-Herkunft');
    await view.locator('.sval').first().click(); await sheet.locator('input').fill('31'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await reload();
    const e = (await stored()).active.entries[0];
    assert.deepEqual([e.cardio.device, e.cardio.min, e.cardio.hr], ['Fahrrad', 31, null]); assert.deepEqual(e.legacyCardio, { min: 25, hr: 130 }, 'alte Werte gesichert, nicht übernommen');
    await view.locator('.sval.solo').click(); await sheet.locator('input').fill('128'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await reload();
    c = (await stored()).active.entries[0].cardio;
    assert.deepEqual([c.min, c.hr, c.manual], [31, 128, { min: true, hr: true }]);
  });

await appScenario('B14 ✓-Gewichtsabfrage markiert nur das Gewicht (nicht die noch leeren Wdh.)',
  baseState({ sessions: [], active: active({ entries: [entry('e', [{ w: null, r: null, warm: false, done: false }])] }) }), '#/training', async ({ view, sheet, app }) => {
    await openCard(view);
    await view.locator('.set .check').first().click();
    await sheet.locator('input').fill('40'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    const x = (await app()).active.entries[0].sets[0];
    assert.equal(x.w, 40); assert.deepEqual(x.manual, { w: true });
  });

// ---------------- B16 ----------------
await appScenario('B16 veralteter Zahlendialog nach Sessionende ändert weder Verlauf noch neue Session',
  baseState({ sessions: [], active: active({ entries: [entry('e', [{ w: null, r: null, warm: false, done: false }, doneSet()])] }) }),
  '#/training', async ({ page, view, sheet, stored, app }) => {
    await openCard(view);
    await view.locator('.set .check').first().click();
    await store(page, (S) => { S.finishSession(); S.startRecording(); });
    await sheet.locator('input').fill('99'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await store(page, (S) => S.save({ silent: true }));
    assert.equal(vals((await app()).sessions).includes(99), false); assert.equal(vals([(await stored()).active]).includes(99), false);
  });

await appScenario('B16 veralteter Wdh.-Dialog (Stepper-Zahlenfeld) nach Sessionende ändert den gespeicherten Verlauf nicht',
  baseState({ active: active({ entries: [entry('e', [doneSet(), { w: null, r: null, warm: false, done: false }])] }) }),
  '#/training', async ({ page, view, sheet, app }) => {
    await openCard(view);
    await view.locator('.set').nth(1).locator('.stepper').nth(1).locator('.sval').click();
    await store(page, (S) => { S.finishSession(); S.startRecording(); }); // offener Satz bleibt im gespeicherten Eintrag
    await sheet.locator('input').fill('77'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await store(page, (S) => S.save({ silent: true }));
    const st = await app();
    assert.equal(vals(st.sessions).includes(77), false, 'Verlauf unverändert'); assert.equal(st.sessions.at(-1).entries[0].sets[1].manual, undefined);
  });

await appScenario('B16 veralteter Cardio-Dialog nach Sessionende ändert den gespeicherten Verlauf nicht',
  baseState({ active: active({ entries: [entry('e', [doneSet()]), { id: 'c', exId: 'cx', targets: [], neutral: true, optional: false, skipped: false, sets: [], cardio: { min: null, device: 'Laufband', hr: null, done: false }, legacyCardio: { min: 25, hr: null } }] }) }),
  '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    if (!(await view.locator('.sval.solo').count())) await view.locator('.entry-head').nth(1).click();
    await view.locator('.sval.solo').click(); // Puls-Dialog
    await store(page, (S) => { S.finishSession(); S.startRecording(); }); // Cardio-Eintrag mit Sicherung wird mitgesichert (parkedEntries)
    await sheet.locator('input').fill('171'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await store(page, (S) => S.save({ silent: true }));
    const st = await app();
    assert.ok(JSON.stringify(st.sessions).includes('parkedEntries'), 'Vorbedingung: Cardio-Eintrag gesichert');
    assert.equal(vals(st.sessions).includes(171), false, 'Verlauf unverändert');
  });

await appScenario('B16 veralteter Tausch-Dialog nach Umsortierung tauscht nicht die falsche Übung',
  baseState({ active: active({ entries: [entry('e1', [{ w: null, r: null, warm: false, done: false }]), entry('e2', [doneSet()])] }) }),
  '#/training', async ({ page, view, sheet, stored }) => {
    await settle(page);
    await view.locator('.entry').first().getByRole('button', { name: 'Übung tauschen' }).click();
    await store(page, (S) => { S.state.active.entries.reverse(); });
    await sheet.locator('input[type="search"]').fill('Cross');
    await sheet.getByRole('button', { name: /Crosstrainer/ }).first().click();
    await page.waitForTimeout(150);
    const ids = (await stored()).active.entries.map((e) => e.id);
    assert.deepEqual(ids.sort(), ['e1', 'e2'], 'kein Eintrag ersetzt');
  });

await appScenario('B16 veralteter Callback nach Entfernen des Satzes ändert nichts',
  baseState({ active: active({ entries: [entry('e', [doneSet(), { w: null, r: null, warm: false, done: false }])] }) }),
  '#/training', async ({ page, view, sheet, stored }) => {
    await openCard(view);
    await view.locator('.set').nth(1).locator('.stepper').nth(1).locator('.sval').click(); // Wdh.-Dialog des 2. Satzes
    const removed = await store(page, (S) => S.state.active.entries[0].sets.splice(1, 1)[0]);
    await sheet.locator('input').fill('77'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await store(page, (S) => S.save({ silent: true }));
    const st = await stored();
    assert.equal(st.active.entries[0].sets.length, 1); assert.equal(vals([st.active]).includes(77), false); assert.equal(removed.r, null);
    // gleicher Fall über den ✓-Knopf (Gewichtsabfrage)
  });

await appScenario('B16 Extra mit inzwischen eingetroffener Warnung: kein Start, Extra bleibt eingeplant, Sicherheitsinformation',
  baseState({ extras: { [todayKey()]: [{ id: 'x1', t: 'cardio' }, { id: 'x2', t: 'day', dayId: 'd1' }] } }), '#/training', async ({ page, view, stored }) => {
    await store(page, (S, c) => { S.state.safetyCheck = c; }, STOP); // kein Neuzeichnen: Knöpfe noch sichtbar
    await view.getByRole('button', { name: /Cardio/ }).first().click();
    await page.waitForTimeout(200);
    let st = await stored();
    assert.equal(st.active, null); assert.ok(JSON.stringify(st.extras).includes('x1'), 'Extra bleibt');
    assert.equal(await safetyKind(page.locator('#sheet')), 'STOP_AND_REVIEW');
    await page.locator('#sheet').evaluate((el) => { el.hidden = true; });
    await view.getByRole('button', { name: /Brust/ }).first().click(); // geplante Einheit als Extra, ebenfalls gesperrt
    await page.waitForTimeout(200);
    st = await stored();
    assert.equal(st.active, null); assert.ok(JSON.stringify(st.extras).includes('x2'), 'Einheits-Extra bleibt');
    // Positive Kontrolle ohne Warnung: Start entfernt das Extra
    await store(page, (S) => { delete S.state.safetyCheck; delete S.state.safetyWarnings; S.save(); });
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(100); await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(200);
    await page.locator('#sheet').evaluate((el) => { el.hidden = true; });
    await view.getByRole('button', { name: /Brust/ }).first().click();
    await page.waitForTimeout(200);
    st = await stored();
    assert.ok(st.active, 'Session gestartet'); assert.equal(JSON.stringify(st.extras || {}).includes('x2'), false, 'gestartetes Extra entfernt');
  });

await appScenario('B16 veraltetes Übungsmenü nach Umsortierung entfernt nichts',
  baseState({ active: active({ entries: [entry('e1', [doneSet()]), { id: 'e2', exId: 'cx', targets: [], neutral: true, optional: false, skipped: false, sets: [], cardio: { min: 20, device: 'Fahrrad', hr: null, done: true, manual: { min: true } } }] }) }),
  '#/training', async ({ page, view, sheet, stored }) => {
    await view.locator('.entry-head').first().locator('button', { hasText: '⋯' }).click();
    await store(page, (S) => { S.state.active.entries.reverse(); });
    await sheet.getByRole('button', { name: 'Aus diesem Training entfernen' }).click();
    assert.deepEqual((await stored()).active.entries.map((e) => e.id).sort(), ['e1', 'e2']);
  });

await appScenario('B16 veralteter Beenden-Dialog mit neuer Session: neue Session bleibt aktiv; Verwerfen ebenso',
  baseState({ active: active({ entries: [entry('e', [doneSet()])] }) }), '#/training', async ({ page, view, sheet, stored }) => {
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await store(page, (S) => { S.discardSession(); const s = S.startRecording('Neu'); s.entries.push({ id: 'n1', exId: 'bp', targets: [], neutral: true, optional: false, skipped: false, sets: [{ w: 70, r: 3, warm: false, done: true, ts: 1, manual: { w: true, r: true } }] }); S.save(); });
    await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
    let st = await stored();
    assert.equal(st.active && st.active.dayName, 'Neu'); assert.equal(st.sessions.some((s) => s.dayName === 'Neu'), false);
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(100); await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(200);
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await sheet.getByRole('button', { name: 'Training verwerfen' }).click();
    await store(page, (S) => { S.finishSession(); const s = S.startRecording('Neu2'); S.save(); return s.id; });
    await sheet.getByRole('button', { name: 'Verwerfen' }).click();
    st = await stored();
    assert.equal(st.active && st.active.dayName, 'Neu2', 'Verwerfen-Bestätigung trifft nicht die neue Session');
  });

await appScenario('B16 Tagesform ohne Freigabe: afterStart öffnet keinen Dialog, setzt kein s.form (auch nicht-neutrale Session)',
  baseState({ active: active({ mode: 'auto', entries: [entry('e', [{ w: null, r: null, warm: false, done: false }])] }) }), '#/training', async ({ page, app }) => {
    await page.evaluate(async () => { const S = await import('/js/store.js'); const CO = await import('/js/coach.js'); S.state.active.mode = 'auto'; CO.afterStart(S.state.active); });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#sheet').isHidden(), true); assert.equal((await app()).active.form, undefined);
  });

await appScenario('B16 Positive Kontrolle: neutrale Eingaben (Gewicht per Dialog, Wdh. per Stepper, Bestätigen, Beenden) funktionieren auch bei Notfall',
  baseState({ safetyCheck: EMERGENCY, active: active({ entries: [entry('e', [{ w: null, r: null, warm: false, done: false }])] }) }), '#/training', async ({ page, view, sheet, stored }) => {
    await openCard(view);
    for (let i = 0; i < 3; i++) await view.locator('.set').first().locator('.stepper').nth(1).locator('.sbtn').nth(1).click(); // Wdh. 3
    await view.locator('.set .check').first().click(); // fragt das Gewicht ab
    await sheet.locator('input').fill('32,5'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    let st = await stored();
    assert.deepEqual([st.active.entries[0].sets[0].w, st.active.entries[0].sets[0].r, st.active.entries[0].sets[0].done], [32.5, 3, true]);
    assert.deepEqual(st.active.entries[0].sets[0].manual, { r: true, w: true });
    assert.equal(await page.locator('#timer').isHidden(), true, 'keine Pausen-Uhr ab S3');
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
    st = await stored();
    assert.equal(st.active, null); assert.equal(st.sessions.at(-1).entries[0].sets[0].w, 32.5);
  });

// ---------------- Produktentscheidungen ----------------
await appScenario('Produkt: Planreferenz ab S3 ausgeblendet; Supplement-Hinweise in der Aufzeichnung ab S3 aus, ohne Meldung sichtbar',
  baseState({ safetyCheck: STOP, supps: [{ id: 'sp1', name: 'Kreatin', amount: '5 g', time: 'intra', days: 'all' }, { id: 'sp2', name: 'Shake', amount: '30 g', time: 'post', days: 'all' }],
    active: active({ planRefDayId: 'd1', entries: [entry('e', [doneSet()])] }) }), '#/training', async ({ page, view, sheet }) => {
    assert.equal(await view.locator('[data-code="PLAN_REFERENCE"]').count(), 0);
    assert.equal(await view.locator('[data-code="SUPP_CHIPS"]').count(), 0);
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await sheet.getByRole('button', { name: 'Speichern und beenden' }).waitFor();
    assert.equal(await sheet.getByText('Nach dem Training').count(), 0, 'kein „Nach dem Training“-Supplement ab S3');
    await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
    await page.waitForTimeout(250);
    assert.equal(await page.locator('[data-code="SUMMARY_SAFETY"]').count(), 1);
    assert.equal(await page.getByText('Stark').count(), 0); assert.equal(await page.getByText('Mit Buddy teilen').count(), 0); assert.equal(await page.locator('#sheet').getByText('Serie').count(), 0);
  });

await appScenario('Produkt (Kontrolle ohne Meldung): Supplement-Hinweise und Planreferenz (nur lesend) sichtbar',
  baseState({ supps: [{ id: 'sp1', name: 'Kreatin', amount: '5 g', time: 'intra', days: 'all' }, { id: 'sp2', name: 'Shake', amount: '30 g', time: 'post', days: 'all' }], active: active({ planRefDayId: 'd1', entries: [] }) }), '#/training', async ({ page, view }) => {
    assert.equal(await view.locator('[data-code="SUPP_CHIPS"]').count(), 1);
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await page.locator('#sheet').getByRole('button', { name: 'Speichern und beenden' }).waitFor();
    // Hinweis: die Supplement-Zeile selbst wird vorbestehend als „[object HTMLButtonElement]“ ausgegeben (nicht Teil dieses Auftrags).
    assert.equal(await page.locator('#sheet').getByText('Nach dem Training').count(), 1, 'ohne Meldung sichtbar');
    await page.locator('#sheet').evaluate((el) => { el.hidden = true; });
    const ref = view.locator('[data-code="PLAN_REFERENCE"]');
    await ref.locator('summary').click();
    assert.equal(await ref.getByRole('button').count(), 0); assert.match(await ref.innerText(), /Bankdrücken/);
  });

// ---------------- Manipulation im Speicher nach dem Laden (Abwehr in der Tiefe) ----------------
// Hinweis: R40/R41 (Gate an Ziel-Wdh./↑-Hinweis entfernt) bleiben hiermit maskiert – renderTraining behandelt die Session
// vor jeder Anzeige neutral (vorgelagerter Schutz). Der Test prüft das Gesamtverhalten, nicht die einzelne Gate-Zeile.
await appScenario('Im Speicher nach dem Laden manipulierte Session (Ziele, ↑, mode auto): keine Ziel-Wdh. und kein ↑-Hinweis ohne Freigabe',
  baseState({ active: active({ entries: [entry('e', [{ w: null, r: null, warm: false, done: false }])] }) }), '#/training', async ({ page, view }) => {
    await page.evaluate(async () => { const S = await import('/js/store.js'); const e = S.state.active.entries[0]; e.targets = [10, 8]; e.neutral = false; S.state.active.mode = 'auto'; Object.assign(e.sets[0], { w: 40, r: 10, up: true }); S.save(); });
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(100); await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(200);
    await openCard(view);
    assert.equal(await view.locator('.set-label small').count(), 0, 'keine Ziel-Wdh.'); assert.equal(await view.locator('.up-hint').count(), 0, 'kein ↑-Hinweis');
  });

process.exit(await finish());
