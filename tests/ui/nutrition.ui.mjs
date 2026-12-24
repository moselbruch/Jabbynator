// Browser-Tests des Bedarfsrechners (js/nutrition.js) und des KI-Ernährungsplan-Assistenten (js/mealplan.js)
// in Chromium, ohne Netz und ohne KI (Supabase-Attrappe speichert nur die Anfrage). Start: npm run test:ui
import assert from 'node:assert/strict';
import { scenario, finish } from './harness.mjs';

const openCalc = (st) => { window.fresh(st); window.F.runQuestionnaire(); };
const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmedAt: 1 };
const nut = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.S.state.nutrition)));
const sheetText = (sheet) => sheet.innerText();

await scenario('Bedarfsrechner: keine Vorauswahl, Pflicht-Bestätigung, Erwachsener mit Muskelaufbau übernimmt geprüfte Ziele', openCalc, null, async ({ page, sheet, tap, tapStart, title, selected, fill }) => {
  assert.match(await title(), /Trifft etwas davon/); assert.deepEqual(await selected(), []);
  await tap('Weiter');
  assert.match(await title(), /Trifft etwas davon/, 'ohne Antwort kein Weiter');
  await tap('Nichts davon'); await tap('Weiter');
  assert.deepEqual(await selected(), [], 'Geschlecht nicht vorausgewählt');
  await tapStart('Männlich');
  assert.equal(await sheet.locator('input').inputValue(), '', 'kein erfundenes Alter');
  await fill(30); await fill(180); await fill(80);
  await tapStart('Überwiegend sitzend'); await fill(3); await tapStart('Muskeln aufbauen');
  assert.match(await sheetText(sheet), /Dein geschätzter Bedarf/);
  assert.match(await sheetText(sheet), /Schätzung, kein Messwert/);
  await tap('Als Tagesziel übernehmen');
  const n = await nut(page);
  assert.equal(n.targets.source, 'calc');
  const expect = await page.evaluate(() => window.NR.assessNutrition({ sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'gain' }, { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true }).targets);
  for (const k of ['kcal', 'protein', 'carbs', 'fat']) assert.equal(n.targets[k], expect[k]);
  assert.deepEqual(Object.keys(n.profile.safety).sort(), ['bariatric', 'breastfeeding', 'confirmedAt', 'eatingDisorder', 'medical', 'pregnant']);
  assert.equal(await page.evaluate(() => window.F.targetsStatus().status), 'calc');
});

await scenario('Bedarfsrechner: Gewicht 0, negative Werte, Text und Kommazahlen beim Alter werden nicht angenommen', openCalc, null, async ({ sheet, tap, tapStart, title, fill }) => {
  await tap('Nichts davon'); await tap('Weiter'); await tapStart('Weiblich');
  for (const bad of ['17,5', 'abc', '']) { await fill(bad); assert.match(await title(), /Alter/, `Alter „${bad}“`); }
  await fill(35); await fill(0); assert.match(await title(), /Größe/, 'Größe 0 abgelehnt');
  await fill('1,70'); assert.match(await title(), /Größe/, 'Meter statt cm abgelehnt');
  await fill(170); await fill(0); assert.match(await title(), /Gewicht/, 'Gewicht 0 abgelehnt');
  await fill(-60); assert.match(await title(), /Gewicht/, 'negativ abgelehnt');
  await fill('64,5'); assert.match(await title(), /aktiv/);
});

await scenario('Stillzeit: früher Abbruch ohne Körperdaten, eigene Werte möglich (nicht für KI)', openCalc, null, async ({ page, sheet, tap, title }) => {
  await tap('Stillzeit'); await tap('Weiter');
  assert.equal(await sheet.locator('[data-code]').getAttribute('data-code'), 'NOT_SUPPORTED');
  assert.match(await sheetText(sheet), /Stillzeit/);
  const n = await nut(page);
  assert.equal(n.profile.safety.breastfeeding, true);
  assert.equal(n.profile.age, null, 'kein Alter abgefragt');
  assert.equal(n.targets, null, 'keine Ziele erzeugt');
  await tap('Eigene Werte eintragen');
  await sheet.locator('input[data-k="kcal"]').fill('2300'); await sheet.locator('input[data-k="protein"]').fill('90');
  await tap('Speichern');
  const t = (await nut(page)).targets;
  assert.deepEqual([t.kcal, t.protein, t.carbs, t.fat, t.source], [2300, 90, null, null, 'manual']);
});

await scenario('Minderjährig: Abbruch direkt nach dem Alter', openCalc, null, async ({ page, sheet, tap, tapStart, fill }) => {
  await tap('Nichts davon'); await tap('Weiter'); await tapStart('Weiblich'); await fill(16);
  assert.equal(await sheet.locator('[data-code]').getAttribute('data-code'), 'NOT_SUPPORTED');
  assert.match(await sheetText(sheet), /Unter 18/);
  assert.equal((await nut(page)).profile.height, null, 'Größe nicht mehr abgefragt');
});

await scenario('Normalgewicht mit Abnehmziel: abgelehnt, „Gewicht halten“ als Alternative', openCalc, null, async ({ page, sheet, tap, tapStart, fill }) => {
  await tap('Nichts davon'); await tap('Weiter'); await tapStart('Weiblich');
  await fill(30); await fill(168); await fill(62); await tapStart('Leicht aktiv'); await fill(2); await tapStart('Abnehmen');
  assert.equal(await sheet.locator('[data-code]').getAttribute('data-code'), 'GOAL_NOT_ALLOWED');
  assert.equal((await nut(page)).targets, null);
  await tap('Mit „Gewicht halten“ berechnen');
  assert.match(await sheetText(sheet), /Dein geschätzter Bedarf/);
  await tap('Als Tagesziel übernehmen');
  assert.equal((await nut(page)).profile.goal, 'keep');
});

await scenario('Eigene Werte: widersprüchliche Angaben (Eiweiß > Kalorien) werden nicht gespeichert', (st) => { window.S.state.nutrition = { profile: null, targets: { kcal: 2000, protein: 150, carbs: 200, fat: 60, source: 'manual' }, log: [], favorites: [] }; window.F.editTargets(); }, null, async ({ page, sheet, tap, toastText }) => {
  await sheet.locator('input[data-k="kcal"]').fill('900'); await sheet.locator('input[data-k="protein"]').fill('260');
  await sheet.locator('input[data-k="carbs"]').fill(''); await sheet.locator('input[data-k="fat"]').fill('');
  await tap('Speichern');
  assert.match(await toastText(), /ergeben zusammen/);
  assert.equal((await nut(page)).targets.kcal, 2000, 'nichts überschrieben');
});

await scenario('Altziele: Hinweis „Tagesziele prüfen“, Werte bleiben unverändert', (st) => { window.fresh(st); document.body.append(window.F.renderFood()); }, { targets: { kcal: 550, protein: 90, carbs: 0, fat: 41 } }, async ({ page }) => {
  assert.equal(await page.locator('.targets-notice').getAttribute('data-status'), 'invalid');
  assert.equal((await nut(page)).targets.kcal, 550);
});

const PROF = { sex: 'm', age: 34, height: 182, weight: 96, activity: 'light', sessions: 4, goal: 'lose' };
await scenario('KI-Ernährungsplan: altes Profil ohne Sicherheitsangaben → erst Bedarfsrechner', (p) => { window.fresh({ profile: p, targets: { kcal: 2400, protein: 190, carbs: 230, fat: 75 } }); window.M.runWizard(); }, PROF, async ({ sheet, requests }) => {
  assert.match(await sheetText(sheet), /Erst deinen Bedarf ermitteln/);
  assert.equal((await requests()).length, 0);
});

await scenario('KI-Ernährungsplan: Bestätigung, berechnete statt eigener Ziele, Anfrage Version 2', (p) => { window.fresh({ profile: p, targets: { kcal: 1500, protein: 120, carbs: null, fat: null, source: 'manual' } }); window.M.runWizard(); }, { ...PROF, safety: NONE }, async ({ page, sheet, tap, tapStart, title, requests }) => {
  assert.match(await title(), /Stimmen deine Angaben noch/);
  await tap('Ja, stimmt');
  await tapStart('Nein'); // Phase 3.2: Frage nach Lebensmittelallergie
  await tapStart('Ich esse alles'); await tapStart('4 Mahlzeiten'); await tapStart('Normal');
  assert.match(await sheetText(sheet), /nicht deine eigenen Tagesziele/);
  await tapStart('Plan erstellen');
  await page.waitForFunction(() => window.__requests.length === 1);
  const [b] = await requests();
  const calc = await page.evaluate((p) => window.NR.assessNutrition(p, { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true }).targets, PROF);
  assert.equal(b.version, 2); assert.equal(b.kind, 'meal');
  assert.equal(b.safety.confirmed, true);
  assert.deepEqual(b.profile, { ...PROF, bariatricPhase: null });
  assert.deepEqual(b.targets, calc, 'nur berechnete Werte (Übergang), nicht die eigenen 1.500 kcal');
  assert.equal('dayTarget' in b, false, 'eigene Werte gehen nicht als Tagesziel an den Server');
  assert.equal('sleeve' in b, false);
  const saved = await page.evaluate(() => window.S.state.mealPlanAnswers);
  assert.equal('confirmed' in saved, false, 'Bestätigung wird nicht gespeichert');
});

await scenario('KI-Ernährungsplan: berechnetes Tagesziel des Essen-Tabs geht als dayTarget mit (ein Tagesziel)', (p) => { window.fresh({ profile: p, targets: { kcal: 2620, protein: 192, carbs: 255, fat: 90, source: 'calc', rules: 1 } }); window.M.runWizard(); }, { ...PROF, safety: NONE }, async ({ page, sheet, tap, tapStart, requests }) => {
  await tap('Ja, stimmt');
  await tapStart('Nein');
  await tapStart('Ich esse alles'); await tapStart('4 Mahlzeiten'); await tapStart('Normal');
  assert.match(await sheetText(sheet), /Tagesziel: 2\.620 kcal/);
  await tapStart('Plan erstellen');
  await page.waitForFunction(() => window.__requests.length === 1);
  const [b] = await requests();
  assert.deepEqual(b.dayTarget, { kcal: 2620, protein: 192, carbs: 255, fat: 90 });
});

await scenario('KI-Ernährungsplan: Schlauchmagen ohne OP-Phase → Rückfrage, keine Anfrage', (p) => { window.fresh({ profile: p }); window.M.runWizard(); }, { ...PROF, safety: { ...NONE, bariatric: true } }, async ({ sheet, tap, requests }) => {
  await tap('Ja, stimmt');
  assert.match(await sheetText(sheet), /wie lange deine OP her ist/);
  assert.equal((await requests()).length, 0);
});

await scenario('KI-Ernährungsplan: Schlauchmagen-Modus (3–6 Monate) → Plan mit Phasenzielen, Phase im Profil', (p) => { window.fresh({ profile: p }); window.M.runWizard(); }, { ...PROF, bariatricPhase: '3-6', safety: { ...NONE, bariatric: true } }, async ({ page, tap, tapStart, requests }) => {
  await tap('Ja, stimmt');
  await tapStart('Nein');
  await tapStart('Ich esse alles'); await tapStart('4 Mahlzeiten'); await tapStart('Normal');
  await tapStart('Plan erstellen');
  await page.waitForFunction(() => window.__requests.length === 1);
  const [b] = await requests();
  assert.equal(b.profile.bariatricPhase, '3-6'); assert.equal(b.safety.bariatric, true);
  assert.equal(b.targets.kcal, 1000);
});

await scenario('Bedarfsrechner: Schlauchmagen → Frage nach der OP-Phase, Ziele mit Hinweisen (Trinken, kleine Mahlzeiten)', openCalc, null, async ({ sheet, tap, tapStart, fill }) => {
  await tapStart('Schlauchmagen'); await tap('Weiter');
  assert.match(await sheetText(sheet), /Wie lange ist deine OP her/);
  await tapStart('3 bis 6 Monate');
  await tapStart('Männlich');
  await fill(35); await fill(180); await fill(120);
  await tapStart('Überwiegend sitzend'); await fill(2); await tapStart('Abnehmen');
  const t = await sheetText(sheet);
  assert.match(t, /Schlauchmagen-Modus/); assert.match(t, /1,5 Liter/); assert.match(t, /1000/);
});

const failed = await finish();
process.exit(failed ? 1 : 0);
