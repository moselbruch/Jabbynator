// Phase 3.2: Browser-Tests zur Konsistenz der Gesundheitsangaben (Bedarfsrechner, KI-Ernährungsplan, KI-Trainingsplan),
// Allergiefrage und Zielanzeige – in Chromium, ohne Netz und ohne KI. Start: npm run test:ui
import assert from 'node:assert/strict';
import { scenario, finish } from './harness.mjs';

const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmedAt: 1 };
const PROF = { sex: 'f', age: 34, height: 170, weight: 70, activity: 'light', sessions: 3, goal: 'keep' };
const st = (page) => page.evaluate(() => JSON.parse(JSON.stringify({ n: window.S.state.nutrition, ai: window.S.state.aiPlanAnswers, mp: window.S.state.mealPlanAnswers, hh: window.S.state.healthHistory })));
const text = (sheet) => sheet.innerText();
const wait = () => new Promise((r) => setTimeout(r, 300));
// Zustand setzen und einen Ablauf öffnen: { nutrition, aiPlanAnswers, mealPlanAnswers, mealPlan, open: 'calc'|'meal'|'training' }
const open = (o) => {
  window.fresh(o.nutrition);
  for (const k of ['aiPlanAnswers', 'mealPlanAnswers', 'mealPlan']) if (o[k] !== undefined) window.S.state[k] = o[k];
  window.S.state.exercises = {};
  if (o.open === 'calc') window.F.runQuestionnaire();
  if (o.open === 'meal') window.M.runWizard();
  if (o.open === 'training') window.AI.runPlanWizard();
};

await scenario('Bedarfsrechner: Schwangerschaft nur im Trainingsprofil → vorgeschlagen, Abwahl nur mit gezielter Rückfrage', open,
  { open: 'calc', aiPlanAnswers: { sex: 'f', age: '30', phase: 'pregnant' } }, async ({ page, sheet, tap, tapStart, title, selected }) => {
    assert.deepEqual(await selected(), ['Schwangerschaft✓'], 'Hinweis aus dem Training vorausgewählt');
    assert.match(await text(sheet), /Im Trainingsfragebogen hast du eine Schwangerschaft angegeben/);
    await tap('Nichts davon'); await tap('Weiter');
    assert.match(await text(sheet), /hier nicht\. Was stimmt aktuell/, 'gezielte Rückfrage statt stiller Übernahme');
    await tapStart('Ich bin nicht (mehr) schwanger');
    assert.match(await title(), /Geschlecht für die Formel/);
    const s = await st(page);
    assert.equal(s.ai.phase, null, 'Trainingsangabe wird geleert (dort neu gefragt), nicht auf „nein“ erfunden');
    assert.equal(s.ai.age, '30', 'andere Trainingsangaben unverändert');
  });

await scenario('Bedarfsrechner: Schwangerschaft im Rechner, Training sagt „nein“ → Rückfrage, Training wird nur auf Wunsch angepasst', open,
  { open: 'calc', aiPlanAnswers: { sex: 'f', phase: 'none' } }, async ({ page, sheet, tap, tapStart }) => {
    await tap('Schwangerschaft'); await tap('Weiter');
    assert.match(await text(sheet), /keine Schwangerschaft angegeben, hier schon/);
    await tapStart('Ich bin schwanger');
    assert.equal(await sheet.locator('[data-code]').getAttribute('data-code'), 'NOT_SUPPORTED');
    const s = await st(page);
    assert.equal(s.ai.phase, 'pregnant');
    assert.equal(s.n.profile.safety.pregnant, true);
    assert.equal(s.n.targets, null);
  });

await scenario('Bedarfsrechner: frühere Schlauchmagen-Angabe ohne neues Sicherheitsprofil → vorgeschlagen, „keine OP“ nur gezielt bestätigt', open,
  { open: 'calc', mealPlanAnswers: { diet: 'all', sleeve: true, portion: 150, kcal: 900, protein: 70 } }, async ({ page, sheet, tap, tapStart, title, selected }) => {
    assert.deepEqual(await selected(), ['Schlauchmagen oder andere Adipositas-OP✓']);
    assert.match(await text(sheet), /Früher hast du beim Ernährungsplan eine Schlauchmagen-OP angegeben/);
    await tap('Nichts davon'); await tap('Weiter');
    assert.match(await text(sheet), /Jetzt hast du sie nicht ausgewählt/);
    await tapStart('Ich hatte keine Schlauchmagen');
    assert.match(await title(), /Geschlecht/);
    await tapStart('Weiblich');
    const s = await st(page);
    assert.equal(s.mp.sleeve, true, 'alte Angabe bleibt gespeichert');
    assert.deepEqual(s.hh.map((x) => x.source), ['mealPlanAnswers.sleeve'], 'Hinweis dauerhaft protokolliert');
  });

await scenario('Bedarfsrechner: Alter passt nicht zur Trainings-Altersgruppe → Rückfrage, Korrektur oder ausdrückliche Anpassung', open,
  { open: 'calc', aiPlanAnswers: { sex: 'f', age: '18', phase: 'none' } }, async ({ page, sheet, tap, tapStart, title, fill }) => {
    await tap('Nichts davon'); await tap('Weiter'); await tapStart('Weiblich');
    await fill(45);
    assert.match(await text(sheet), /„18 bis 29“, hier hast du 45 eingegeben/);
    await tapStart('Alter korrigieren');
    assert.match(await title(), /Alter/);
    await fill(46);
    await tapStart('46 stimmt');
    assert.match(await title(), /Größe/);
    assert.equal((await st(page)).ai.age, '45', 'Gruppe aus dem genauen Alter, nach ausdrücklicher Wahl');
  });

await scenario('KI-Ernährungsplan: widersprüchliche Altersangaben → erst bestätigen, keine Anfrage', open,
  { open: 'meal', nutrition: { profile: { ...PROF, at: Date.now(), safety: NONE } }, aiPlanAnswers: { sex: 'f', age: '60', phase: 'none' } }, async ({ page, sheet, tap }) => {
    assert.equal(await sheet.locator('[data-code]').getAttribute('data-code'), 'HEALTH_RECONFIRM');
    assert.deepEqual(await sheet.locator('[data-finding]').evaluateAll((els) => els.map((e) => e.dataset.finding)), ['AGE_MISMATCH']);
    await tap('Angaben aktualisieren');
    assert.match(await sheet.locator('h2').innerText(), /Trifft etwas davon/, 'öffnet den Bedarfsrechner');
    assert.equal((await page.evaluate(() => window.__requests)).length, 0);
  });

await scenario('KI-Ernährungsplan: veraltetes Alter (über ein Jahr) und früherer Schlauchmagen-Plan → keine Anfrage', open,
  { open: 'meal', nutrition: { profile: { ...PROF, at: Date.now() - 400 * 86400000, safety: NONE } }, mealPlan: { name: 'Alt', sleeve: { portion: 150 }, days: [], createdAt: 1 } }, async ({ page, sheet }) => {
    const found = await sheet.locator('[data-finding]').evaluateAll((els) => els.map((e) => e.dataset.finding).sort());
    assert.deepEqual(found, ['AGE_STALE', 'BARIATRIC_MISMATCH']);
    assert.equal((await page.evaluate(() => window.__requests)).length, 0);
    assert.deepEqual((await st(page)).hh.map((x) => x.source), ['mealPlan.sleeve']);
  });

await scenario('KI-Ernährungsplan: Lebensmittelallergie angegeben → vorerst kein KI-Plan, Angabe gemerkt, keine Anfrage', open,
  { open: 'meal', nutrition: { profile: { ...PROF, at: Date.now(), safety: NONE } } }, async ({ page, sheet, tap }) => {
    await tap('Ja, stimmt');
    assert.match(await sheet.locator('h2').innerText(), /Lebensmittelallergie/);
    assert.deepEqual(await sheet.locator('button.sel').allInnerTexts(), [], 'keine Vorauswahl');
    await sheet.locator('button[data-v="yes"]').click();
    assert.equal(await sheet.locator('[data-code]').getAttribute('data-code'), 'FOOD_ALLERGY');
    assert.doesNotMatch(await text(sheet), /allergenfrei/);
    assert.equal((await st(page)).mp.foodAllergy, true);
    assert.equal((await page.evaluate(() => window.__requests)).length, 0);
  });

await scenario('KI-Ernährungsplan: Allergie im alten Wunschtext → gezielte Rückfrage, Allergie-Text geht nicht an die KI, alte Schlauchmagen-Antwort bleibt', open,
  { open: 'meal', nutrition: { profile: { ...PROF, at: Date.now(), safety: { ...NONE, reviewed: { bariatric: 1 } } } }, mealPlanAnswers: { diet: 'veg', meals: 4, effort: 'quick', extra: 'Nussallergie, keine Pilze', sleeve: true } },
  async ({ page, sheet, tap, tapStart, toastText }) => {
    await tap('Ja, stimmt');
    assert.match(await text(sheet), /In deinen früheren Wünschen steht: „Nussallergie, keine Pilze“/);
    await sheet.locator('button[data-v="no"]').click();
    await tapStart('Vegetarisch'); await tapStart('4 Mahlzeiten'); await tapStart('Schnell');
    assert.match(await text(sheet), /nicht auf Allergene oder Unverträglichkeiten geprüft/);
    await tapStart('Plan erstellen');
    // Geändert in Phase 4.1: kein Hinweis „ohne das Wort Allergie umformulieren“ mehr, sondern zurück zur Allergiefrage.
    assert.equal(await sheet.locator('[data-code="ALLERGY_IN_WISH"]').count(), 1, 'zurück zur ausdrücklichen Allergiefrage');
    assert.doesNotMatch(await text(sheet), /ohne das Wort|formulier/i);
    assert.equal((await page.evaluate(() => window.__requests)).length, 0, 'keine Anfrage mit Allergie-Text');
    await sheet.locator('button[data-v="no"]').click();
    assert.equal(await sheet.locator('[data-code="WISH_DISCARDED"]').count(), 1, 'direkt zurück zum Wunschtext, Text verworfen');
    assert.equal(await sheet.locator('textarea').inputValue(), '');
    await sheet.locator('textarea').fill('keine Pilze, Laktoseintoleranz');
    await tapStart('Plan erstellen');
    await page.waitForFunction(() => window.__requests.length === 1);
    const [b] = await page.evaluate(() => window.__requests);
    assert.equal(b.foodAllergy, false);
    assert.equal(b.extra, 'keine Pilze, Laktoseintoleranz');
    const s = await st(page);
    assert.equal(s.mp.sleeve, true, 'alte Schlauchmagen-Antwort nicht überschrieben');
    assert.equal(s.mp.foodAllergy, false);
  });

await scenario('KI-Ernährungsplan (Phase 4.1): Allergie im Wunschtext → Allergiefrage → „Ja“ sperrt, kein Umgehungshinweis, keine Anfrage', open,
  { open: 'meal', nutrition: { profile: { ...PROF, at: Date.now(), safety: { ...NONE, reviewed: { bariatric: 1 } } } }, mealPlanAnswers: { diet: 'all', meals: 4, effort: 'normal' } },
  async ({ page, sheet, tap, tapStart }) => {
    await tap('Ja, stimmt');
    await sheet.locator('button[data-v="no"]').click();
    await tapStart('Ich esse alles'); await tapStart('4 Mahlzeiten'); await tapStart('Normal');
    await sheet.locator('textarea').fill('Erdnussallergie');
    await tapStart('Plan erstellen');
    assert.equal(await sheet.locator('[data-code="ALLERGY_IN_WISH"]').count(), 1);
    assert.doesNotMatch(await text(sheet), /ohne das Wort|formulier/i);
    await sheet.locator('button[data-v="yes"]').click();
    assert.equal(await sheet.locator('[data-code]').first().getAttribute('data-code'), 'FOOD_ALLERGY');
    assert.equal((await st(page)).mp.foodAllergy, true, 'Sperre gespeichert');
    assert.equal((await page.evaluate(() => window.__requests)).length, 0, 'keine KI-Anfrage');
  });

await scenario('KI-Trainingsplan: „Mann“, aber Schwangerschaft im Bedarfsrechner → gezielte Rückfrage, Angabe geht bestätigt an den Server', open,
  { open: 'training', nutrition: { profile: { ...PROF, sex: 'm', at: Date.now(), safety: { ...NONE, pregnant: true } } }, aiPlanAnswers: { goal: 'muscle', focus: 'balanced', level: 'beginner', days: ['Montag'], minutes: 45, equipment: 'gym', cardio: 'none', pains: [] } },
  async ({ page, sheet, tap, tapStart }) => {
    await tapStart('Mann'); await tapStart('30 bis 44');
    assert.equal(await sheet.locator('[data-code]').getAttribute('data-code'), 'PREGNANCY_RECONFIRM');
    assert.match(await text(sheet), /Im Bedarfsrechner hast du eine Schwangerschaft angegeben/);
    await sheet.locator('button[data-v="pregnant"]').click();
    await tapStart('Muskelaufbau'); await tapStart('Ausgewogen'); await tapStart('Anfänger'); await tap('Weiter'); await tapStart('45 Minuten');
    await tapStart('Fitnessstudio'); await tapStart('Kein Cardio'); await tap('Keine Beschwerden'); await tap('Weiter');
    await tapStart('Plan erstellen'); await wait();
    const [b] = await page.evaluate(() => window.__requests);
    assert.equal(b.profile.sex, 'm');
    assert.equal(b.profile.pregnancy, 'pregnant', 'nicht wegen des Geschlechtsfelds verworfen');
    assert.equal(b.confirmed.pregnancy, true);
  });

await scenario('KI-Trainingsplan: Frau wählt „nein“, Bedarfsrechner sagt schwanger → Rückfrage; Änderung im Rechner nur ausdrücklich', open,
  { open: 'training', nutrition: { profile: { ...PROF, at: Date.now(), safety: { ...NONE, pregnant: true } } } }, async ({ page, sheet, tapStart, title }) => {
    await tapStart('Frau'); await tapStart('30 bis 44');
    await tapStart('Nein');
    assert.match(await text(sheet), /Im Bedarfsrechner hast du eine Schwangerschaft angegeben, hier nicht/);
    await tapStart('Ich bin nicht (mehr) schwanger');
    assert.match(await title(), /Ziel/);
    const sf = (await st(page)).n.profile.safety;
    assert.equal(sf.pregnant, false);
    assert.equal(typeof sf.reviewed.pregnant, 'number', 'Änderung protokolliert');
    assert.equal(sf.confirmedAt, 1, 'übrige Bestätigung unverändert');
  });

await scenario('Zielanzeige und eigene Werte: fehlende Makros „nicht festgelegt“, −0,4 wird abgelehnt', (o) => { window.fresh(o); document.body.append(window.F.renderFood()); },
  { targets: { kcal: 1800, protein: 120, carbs: null, fat: null, source: 'manual', at: 1 } }, async ({ page, sheet, tap, toastText }) => {
    const goal = (k) => page.locator(`.macro[data-k="${k}"]`).getAttribute('data-goal');
    assert.equal(await goal('kcal'), '1800');
    assert.equal(await goal('carbs'), 'none');
    assert.equal(await goal('fat'), 'none');
    assert.match(await page.locator('.macro[data-k="fat"]').innerText(), /kein Ziel festgelegt/);
    assert.doesNotMatch(await page.locator('.macro[data-k="fat"]').innerText(), /\/ 0 g/);
    await page.evaluate(() => window.F.editTargets());
    await sheet.locator('input[data-k="carbs"]').fill('-0,4');
    await tap('Speichern');
    assert.match(await toastText(), /Kohlenhydrate: darf nicht negativ sein/);
    await sheet.locator('input[data-k="carbs"]').fill('-0');
    await tap('Speichern');
    assert.match(await toastText(), /darf nicht negativ sein/);
    const t = await page.evaluate(() => window.S.state.nutrition.targets);
    assert.equal(t.carbs, null, 'nichts gespeichert');
  });

const failed = await finish();
process.exit(failed ? 1 : 0);
