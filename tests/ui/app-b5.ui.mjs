// P0.1b.5 – Verhaltenstests in der echten App (B18, B19, B21, B22) inkl. positiver Kontrollen.
// Synthetische Daten, kein Netz, keine Supabase, keine KI, kein Service Worker.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const chk = (o = {}) => ({ schemaVersion: 3, checkId: 'fx-check', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', ...o });
const STOP = chk({ checkId: 'fx-stop', newPainOrAcuteIllness: 'yes' });
const T = Date.UTC(2026, 11, 11, 9);
const EX3 = { bp: { id: 'bp', name: 'Bankdrücken', type: 'weight', step: 2.5, rest: 90 }, cx: { id: 'cx', name: 'Crosstrainer', type: 'cardio' },
  rd: { id: 'rd', name: 'Rudern', type: 'weight', step: 2.5, rest: 90 }, ku: { id: 'ku', name: 'Kurzhantel-Curls', type: 'weight', step: 1, rest: 60 } };
const active = (o = {}) => ({ id: 'a1', dayId: 'd1', dayName: 'Brust', start: T, supps: {}, mode: 'neutral', entries: [], ...o });
const open = () => ({ w: null, r: null, warm: false, done: false });
const doneSet = (w = 50, r = 5) => ({ w, r, up: false, warm: false, done: true, ts: T + 5, manual: { w: true, r: true } });
const entry = (id, exId, sets, o = {}) => ({ id, exId, targets: [], neutral: true, optional: false, skipped: false, sets, ...o });
const three = (o = {}) => baseState({ exercises: structuredClone(EX3), active: active({ entries: [entry('e1', 'bp', [open()]), entry('e2', 'rd', [open()]), entry('e3', 'ku', [open()])] }), ...o });
/** Erst handeln, wenn der Start-Abgleich (Attrappe) abgeschlossen ist – sonst ersetzt adopt() den Zustand mitten im Test. */
const settle = async (page) => { await page.waitForFunction(async () => { const C = await import('/js/cloud.js'); return !C.status.syncing && (C.status.lastSync || C.status.error); }); await page.waitForTimeout(100); };
const store = async (page, fn, arg) => { await settle(page); return page.evaluate(async ([src, a]) => { const S = await import('/js/store.js'); return (0, eval)(src)(S, a); }, [fn.toString(), arg]); };
const menu = async (view, i) => { await view.locator('.entry-head').nth(i).locator('button', { hasText: '⋯' }).click(); };
const staleToast = (page) => page.locator('.toast', { hasText: 'Nicht übernommen' }).count();
const clearToasts = (page) => page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
/** Nach jedem Schritt muss genau dieser Schritt sichtbar verworfen worden sein. */
const expectStale = async (page, what) => { assert.ok(await staleToast(page), `${what}: sichtbar verworfen`); await clearToasts(page); };
const OTHER = 'jabbynator.v1.fx-other';
/** Kontowechsel bei offenem Dialog (wie nach Ab-/Anmelden): ohne Neuzeichnen, der Dialog bleibt offen. */
const switchAccount = (page) => store(page, (S) => { S.useAccount('fx-other'); });

// ---------------- B21 ----------------
await appScenario('B21 Supersatz-Dialog: entries-Array in derselben Session ersetzt (umsortiert) → keine andere Übung verknüpft, sichtbar verworfen',
  three(), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    await menu(view, 0);
    await sheet.getByRole('button', { name: /Supersatz mit/ }).click();
    await store(page, (S) => { const [a, b, c] = S.state.active.entries; S.state.active.entries = [c, a, b]; });
    await sheet.getByRole('button', { name: 'Nur heute' }).click();
    await page.waitForTimeout(100);
    const st = await app();
    assert.deepEqual(st.active.entries.map((e) => [e.id, !!e.ss]), [['e3', false], ['e1', false], ['e2', false]], 'keine Übung verknüpft');
    assert.ok(await staleToast(page), 'sichtbar verworfen');
  });

await appScenario('B21 Übungsmenü: entries-Array ersetzt (gleiche Objekte, neue Reihenfolge) → Verschieben/Entfernen verworfen, nichts verwaist geschrieben',
  three(), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    await menu(view, 0);
    await store(page, (S) => { S.state.active.entries = [...S.state.active.entries].reverse(); });
    await sheet.getByRole('button', { name: '↓ Nach unten schieben' }).click();
    let st = await app();
    assert.deepEqual(st.active.entries.map((e) => e.id), ['e3', 'e2', 'e1']);
    assert.ok(await staleToast(page));
    await page.evaluate(() => { location.hash = '#/'; }); await page.waitForTimeout(100); await page.evaluate(() => { location.hash = '#/training'; }); await page.waitForTimeout(200);
    await menu(view, 2); // e1 jetzt unten
    await store(page, (S) => { S.state.active.entries = S.state.active.entries.slice(); });
    await sheet.getByRole('button', { name: 'Aus diesem Training entfernen' }).click();
    st = await app();
    // Gleicher Inhalt und gleiche Reihenfolge im neuen Array: Aktion trifft das AKTUELLE Array (kein verwaistes Schreiben).
    assert.deepEqual(st.active.entries.map((e) => e.id), ['e3', 'e2']);
  });

await appScenario('B21 Übungsauswahl: Kontowechsel bei offenem Dialog → keine Übung im anderen Konto angelegt',
  three(), '#/training', async ({ page, view, sheet }) => {
    await settle(page);
    await view.getByRole('button', { name: '+ Übung hinzufügen' }).click();
    await switchAccount(page);
    await sheet.locator('input[type="search"]').fill('Beinpresse');
    await sheet.getByRole('button', { name: /Beinpresse/ }).first().click();
    await page.waitForTimeout(150);
    const other = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), OTHER);
    const names = Object.values((other && other.exercises) || {}).map((e) => e.name);
    assert.equal(names.some((n) => /Beinpresse/.test(n)), false, `keine Übung im fremden Konto: ${names}`);
    assert.ok(await staleToast(page));
  });

await appScenario('B21 Start-Knopf nach Kontowechsel (ohne Neuzeichnen) startet nichts im anderen Konto',
  baseState(), '#/training', async ({ page, view }) => {
    await settle(page);
    await switchAccount(page);
    await view.getByRole('button', { name: /Freies Training/ }).click();
    await page.waitForTimeout(150);
    const other = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), OTHER);
    assert.equal(other && other.active ? 'gestartet' : 'nicht gestartet', 'nicht gestartet');
    assert.ok(await staleToast(page));
  });

await appScenario('B21 Notiz, Pausenzeit, Gewichtsschritt, Bewertung, Scheibenrechner, + Satz: Zustandsübernahme bei offenem Dialog → kein Schreiben in verwaiste Objekte, jeweils sichtbar',
  three(), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    const adopt = () => store(page, (S) => { S.adopt(JSON.parse(JSON.stringify(S.state))); });
    // Notiz
    await menu(view, 0); await sheet.getByRole('button', { name: '📝 Notiz' }).click();
    await adopt();
    await sheet.locator('textarea').fill('fx-notiz'); await sheet.getByRole('button', { name: 'Speichern' }).click();
    await expectStale(page, 'Notiz');
    // Pausenzeit
    await menu(view, 0); await sheet.getByRole('button', { name: /Pause:/ }).click();
    await adopt();
    await sheet.locator('input').fill('17'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await expectStale(page, 'Pausenzeit');
    // Gewichtsschritt
    await menu(view, 0); await sheet.getByRole('button', { name: /Gewichtsschritt/ }).click();
    await adopt();
    await sheet.locator('input').fill('7'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await expectStale(page, 'Gewichtsschritt');
    // Bewertung
    await menu(view, 0); await sheet.getByRole('button', { name: /bewerten/ }).click();
    await adopt();
    await sheet.getByRole('button', { name: '👍 Passt, gern wieder' }).click();
    await expectStale(page, 'Bewertung');
    // Scheibenrechner (Stange)
    await menu(view, 0); await sheet.getByRole('button', { name: /Scheiben-Rechner/ }).click();
    await adopt();
    await sheet.getByRole('button', { name: /^15 kg/ }).click();
    await expectStale(page, 'Scheibenrechner');
    // + Satz an einer inzwischen ersetzten Karte
    if (!(await view.locator('.entry').first().locator('.set').count())) await view.locator('.entry-head').first().click();
    await adopt();
    await view.locator('.entry').first().getByRole('button', { name: '+ Satz' }).click();
    await expectStale(page, '+ Satz');
    const st = await app();
    const bp = st.exercises.bp;
    assert.deepEqual([bp.note || '', bp.rest, bp.step, bp.feedback, bp.bar], ['', 90, 2.5, undefined, undefined], 'aktuelle Übung unverändert');
    assert.equal(st.exercises.bp.barbell, true, 'nur der direkte Klick (vor der Übernahme) wirkte');
    assert.equal(st.active.entries[0].sets.length, 1, 'kein Satz angehängt');
  });

await appScenario('B21 Positive Kontrolle: ohne Zustandswechsel wirken Notiz, Pausenzeit, Verschieben, Supersatz und Übung hinzufügen',
  three(), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    await menu(view, 0); await sheet.getByRole('button', { name: '📝 Notiz' }).click();
    await sheet.locator('textarea').fill('fx-notiz'); await sheet.getByRole('button', { name: 'Speichern' }).click();
    await menu(view, 0); await sheet.getByRole('button', { name: /Pause:/ }).click();
    await sheet.locator('input').fill('75'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
    await menu(view, 0); await sheet.getByRole('button', { name: '↓ Nach unten schieben' }).click();
    await menu(view, 0); await sheet.getByRole('button', { name: /Supersatz mit/ }).click();
    await sheet.getByRole('button', { name: 'Nur heute' }).click();
    await view.getByRole('button', { name: '+ Übung hinzufügen' }).click();
    await sheet.locator('input[type="search"]').fill('Beinpresse');
    await sheet.getByRole('button', { name: /Beinpresse/ }).first().click();
    const st = await app();
    assert.equal(st.exercises.bp.note, 'fx-notiz'); assert.equal(st.exercises.bp.rest, 75);
    assert.deepEqual(st.active.entries.slice(0, 3).map((e) => [e.id, !!e.ss]), [['e2', true], ['e1', false], ['e3', false]]);
    assert.equal(st.active.entries.length, 4);
    assert.equal(await staleToast(page), 0);
  });

// ---------------- B22 ----------------
await appScenario('B22 Supersatz-Dialog offen, dann akute Meldung → nichts verknüpft, keine Planänderung, Sicherheitsinformation',
  three(), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    await menu(view, 0);
    await sheet.getByRole('button', { name: /Supersatz mit/ }).click();
    await store(page, (S, c) => { S.state.safetyCheck = c; }, STOP);
    await sheet.getByRole('button', { name: /Immer/ }).click();
    await page.waitForTimeout(100);
    const st = await app();
    assert.deepEqual(st.active.entries.map((e) => !!e.ss), [false, false, false]);
    assert.equal(JSON.stringify(st.days).includes('"ss"'), false, 'keine Supersatz-Vorgabe im Plan');
    assert.equal(await sheet.locator('[data-code="SAFETY_DISPLAY"]').getAttribute('data-kind'), 'STOP_AND_REVIEW');
  });

await appScenario('B22 Menü vor der Meldung geöffnet, „Supersatz mit …“ danach gewählt → keine Empfehlung, Sicherheitsinformation',
  three(), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    await menu(view, 0);
    await store(page, (S, c) => { S.state.safetyCheck = c; }, STOP);
    await sheet.getByRole('button', { name: /Supersatz mit/ }).click();
    assert.equal(await sheet.getByText('Spart Zeit').count(), 0, 'keine Supersatz-Empfehlung');
    assert.equal(await sheet.locator('[data-code="SAFETY_DISPLAY"]').getAttribute('data-kind'), 'STOP_AND_REVIEW');
    assert.deepEqual((await app()).active.entries.map((e) => !!e.ss), [false, false, false]);
  });

await appScenario('B22 ab S3: Menü ohne Supersatz-Empfehlung und Ausführungsanleitung; Supersatz lösen ändert den Plan nicht; Dokumentieren bleibt',
  three({ safetyCheck: STOP, days: [{ id: 'd1', name: 'Brust', rest: false, items: [{ exId: 'bp', optional: false, targets: [10], ss: true }, { exId: 'rd', optional: false, targets: [10] }] }],
    active: active({ entries: [entry('e1', 'bp', [open()], { ss: true }), entry('e2', 'rd', [open()]), entry('e3', 'ku', [open()])] }) }),
  '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    assert.equal(await view.locator('.entry-head').first().locator('button', { hasText: '▶' }).count(), 0, 'keine Animation in der Karte');
    await menu(view, 1);
    assert.equal(await sheet.getByRole('button', { name: /Supersatz mit/ }).count(), 0);
    assert.equal(await sheet.getByRole('button', { name: /Ausführung/ }).count(), 0);
    assert.equal(await sheet.getByRole('button', { name: /Gerät besetzt/ }).count(), 0, 'keine Trainingsaufforderung');
    assert.equal(await sheet.getByRole('button', { name: 'Als übersprungen markieren' }).count(), 1, 'neutrale Markierung bleibt');
    await sheet.getByRole('button', { name: 'Schließen' }).click();
    await menu(view, 0);
    await sheet.getByRole('button', { name: '⛓ Supersatz lösen' }).click();
    let st = await app();
    assert.equal(st.active.entries[0].ss, false); assert.equal(st.days[0].items[0].ss, true, 'Plan unverändert');
    // Nach dem Lösen wäre „bp → rd“ bzw. „rd → ku“ wieder verknüpfbar: ab S3 trotzdem keine Supersatz-Empfehlung.
    for (const i of [0, 1]) {
      await menu(view, i);
      assert.equal(await sheet.getByRole('button', { name: /Supersatz mit/ }).count(), 0, `keine Supersatz-Empfehlung (Übung ${i + 1})`);
      await sheet.getByRole('button', { name: 'Schließen' }).click();
    }
    // Dokumentieren bleibt möglich
    if (!(await view.locator('.entry').first().locator('.set').count())) await view.locator('.entry-head').first().click();
    await view.locator('.entry').first().locator('.set').first().locator('.stepper').nth(1).locator('.sbtn').nth(1).click();
    st = await app();
    assert.equal(st.active.entries[0].sets[0].r, 1);
  });

await appScenario('B22 Kontrolle ohne Meldung: Supersatz-Empfehlung, Animation und „im Plan merken“ verfügbar',
  three(), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    await menu(view, 0);
    assert.equal(await sheet.getByRole('button', { name: /Ausführung/ }).count(), 1);
    await sheet.getByRole('button', { name: /Supersatz mit/ }).click();
    await sheet.getByRole('button', { name: /Immer/ }).click();
    const st = await app();
    assert.equal(st.active.entries[0].ss, true); assert.equal(st.days[0].items[0].ss, true);
  });

// ---------------- B19 ----------------
await appScenario('B19 bestätigte Sätze ohne Ist-Werte zählen nach Beenden + Neuladen nicht; gültige (auch 0 kg) bleiben',
  baseState({ exercises: structuredClone(EX3), active: active({ entries: [entry('e1', 'bp', [{ w: null, r: null, warm: false, done: true }, { w: 0, r: 12, warm: false, done: true, ts: T }]),
    entry('e2', 'cx', [], { cardio: { min: null, device: 'Rad', hr: null, done: true } }), entry('e3', 'rd', [], { cardio: { min: 15, device: 'Rad', hr: null, done: true } })] }) }),
  '#/training', async ({ page, view, sheet, stored, reload }) => {
    await settle(page);
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
    await page.waitForTimeout(150);
    await reload();
    const st = await stored();
    const last = st.sessions.at(-1);
    assert.deepEqual(last.entries.map((e) => [e.exId, e.sets.filter((x) => x.done).map((x) => [x.w, x.r]), e.cardio ? e.cardio.done : null]), [['bp', [[0, 12]], null]]);
    assert.equal(last.entries[0].quarantinedSets[0].reason, 'SET_DONE_INCOMPLETE');
    assert.ok(JSON.stringify(st).includes('"min":15'), 'Cardio an Gewichtsübung gesichert, nicht gezählt');
  });

await appScenario('B19 Prüfung vor dem Abschluss scheitert → nichts gezählt, Aufzeichnung bleibt offen, Hinweis sichtbar',
  baseState({ active: active({ entries: [entry('e1', 'bp', [doneSet()])] }) }), '#/training', async ({ page, view, sheet, app }) => {
    await settle(page);
    await page.evaluate(async () => { const S = await import('/js/store.js'); const e = S.state.active.entries[0]; Object.defineProperty(e, 'neutral', { configurable: true, get() { return false; }, set() { throw new Error('fx'); } });
      // GEÄNDERT in P0.2 (P2-07): Normalisierung setzt bei Fehler auf ein Abbild zurück (dabei würde der künstliche
      // Accessor durch den gelesenen Wert ersetzt). Damit die Prüfung dauerhaft scheitert, ist der Eintrag zusätzlich
      // nicht abbildbar (structuredClone → SESSION_UNREADABLE).
      Object.defineProperty(e, 'unclonable', { configurable: true, enumerable: true, value: () => 0 }); });
    const before = (await app()).sessions.length;
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await sheet.getByRole('button', { name: 'Speichern und beenden' }).click();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.toast', { hasText: 'bleibt unverändert offen' }).count(), 1);
    const st = await page.evaluate(async () => { const S = await import('/js/store.js'); return { n: S.state.sessions.length, active: !!S.state.active }; });
    assert.deepEqual(st, { n: before, active: true });
    // Ansicht: keine ungeprüften Werte, nur neutraler technischer Hinweis + Verwerfen
    assert.equal(await view.locator('[data-code="SESSION_CHECK_FAILED"]').count(), 1);
    assert.equal(await view.locator('[data-code="SAFETY_DISPLAY"]').getAttribute('data-kind'), 'TECHNICAL');
    assert.equal(await view.locator('.entry').count(), 0);
    await view.getByRole('button', { name: 'Training verwerfen' }).click();
    await sheet.getByRole('button', { name: 'Verwerfen' }).click();
    assert.equal(await page.evaluate(async () => { const S = await import('/js/store.js'); return S.state.active; }), null);
  });

// ---------------- B18 ----------------
await appScenario('B18 Verwerfen per Oberfläche: Sicherungen mit Satzindex und …More-Werten bleiben nach Neuladen, verworfene Ist-Werte nicht',
  baseState({ active: active({ mode: 'auto', entries: [entry('e1', 'bp', [doneSet(71, 3), { w: 40, r: 8, warm: false, done: false }], { targets: [8, 8] })] }) }),
  '#/training', async ({ page, view, sheet, stored, reload }) => {
    await settle(page);
    await store(page, (S) => { const e = S.state.active.entries[0]; e.sets[1].w = 44; e.targets = [9]; S.save({ silent: true }); });
    await reload();
    await view.getByRole('button', { name: 'Beenden', exact: true }).click();
    await sheet.getByRole('button', { name: 'Training verwerfen' }).click();
    await sheet.getByRole('button', { name: 'Verwerfen' }).click();
    await page.waitForTimeout(150);
    await reload();
    const st = await stored();
    const q = st.quarantinedSessions.at(-1);
    assert.equal(q.reason, 'DISCARDED');
    const e = q.session.entries[0];
    assert.deepEqual(e.sets.map((x) => x.index), [1]);
    assert.deepEqual([e.sets[0].legacyPrefill.w, e.sets[0].legacyPrefillMore[0].w], [40, 44]);
    assert.deepEqual([e.legacyTargets, e.legacyTargetsMore], [[8, 8], [[9]]]);
    assert.equal(JSON.stringify(q).includes('"w":71'), false, 'verworfene Ist-Werte nicht übernommen');
  });

process.exitCode = await finish();
