// AZM 2.0.4 – Lebensmittelsuche ohne KI im Essen-Tab (echte App in Chromium, kein Netz, keine KI) und
// Einkaufsliste aus dem Ernährungsplan (gruppiert, Gramm summiert, abhaken, teilen/kopieren). Nur synthetische Daten.
import assert from 'node:assert/strict';
import { appScenario, baseState, finish } from './app-harness.mjs';

const NOW = Date.now();
const NONE = { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmedAt: NOW };
const PROF = { sex: 'm', age: 34, height: 182, weight: 86, activity: 'light', sessions: 3, goal: 'keep' };
const nstate = (nover = {}, over = {}) => baseState({ nutrition: { profile: { ...PROF, safety: NONE, rules: 1, at: NOW }, targets: { kcal: 2600, protein: 140, carbs: 330, fat: 80, source: 'calc', rules: 1 }, log: [], favorites: [], ...nover }, ...over });
const log = (page) => page.evaluate(async () => JSON.parse(JSON.stringify((await import('/js/store.js')).state.nutrition.log)));
const noAi = async (page) => assert.deepEqual(await page.evaluate(() => window.__fnCalls), [], 'keine KI-/Function-Aufrufe');

await appScenario('Suche: „Haferflocken“ tippen, 80 g wählen, eintragen – gleiche Form wie andere Einträge, kein KI-Aufruf', nstate(), '#/food', async ({ page, view, sheet, stored }) => {
  const input = view.locator('[data-food-search]');
  assert.equal(await input.getAttribute('placeholder'), 'Lebensmittel suchen');
  await input.fill('haferfl');
  const row = view.locator('[data-food-results] .list-row').first();
  assert.match(await row.innerText(), /Haferflocken/);
  await row.click();
  assert.equal(await sheet.locator('[data-code="FOOD_AMOUNT"]').count(), 1);
  // Portionsschritte aus dem Datensatz (30–120 g, Schritt 10)
  assert.deepEqual(await sheet.locator('[data-portion]').evaluateAll((els) => els.map((e) => e.getAttribute('data-portion'))), ['30', '80', '120']);
  assert.equal(await sheet.locator('[data-grams]').getAttribute('data-grams'), '80');
  await sheet.getByRole('button', { name: 'mehr' }).click();
  assert.equal(await sheet.locator('[data-grams]').getAttribute('data-grams'), '90');
  await sheet.getByRole('button', { name: 'weniger' }).click();
  await sheet.getByRole('button', { name: 'Frühstück' }).click();
  const shownKcal = Number(await sheet.locator('[data-food-totals] [data-k="kcal"]').innerText());
  await sheet.locator('[data-food-add]').click();
  const l = await log(page);
  assert.equal(l.length, 1);
  const e = l[0];
  assert.equal(e.source, 'food_db'); assert.equal(e.meal, 'breakfast'); assert.equal(e.factor, 1); assert.ok(e.key && e.id && e.date && e.ts);
  assert.equal(e.title, 'Haferflocken'); assert.equal(e.items.length, 1); assert.equal(e.items[0].grams, 80);
  for (const k of ['kcal', 'protein', 'carbs', 'fat']) assert.equal(typeof e.items[0][k], 'number', k);
  assert.equal(Math.round(e.items[0].kcal), shownKcal);
  assert.ok(e.micros && e.micros.fiber > 0);
  // Tagesübersicht zählt den Eintrag mit
  assert.match(await view.locator('[data-code="DAY_TARGET"] .macro[data-k="kcal"]').innerText(), new RegExp(`${shownKcal} / 2600`));
  assert.equal((await stored()).nutrition.log.length, 1, 'gespeichert');
  await noAi(page);
});

await appScenario('Suche: Umlaute und Großschreibung egal, „Nichts gefunden“, lange Trefferliste mit „Mehr anzeigen“', nstate(), '#/food', async ({ page, view }) => {
  const input = view.locator('[data-food-search]');
  for (const q of ['KAESE', 'kase', 'Käse']) {
    await input.fill(q);
    assert.match(await view.locator('[data-food-results]').innerText(), /Käse/, q);
  }
  await input.fill('xyzunbekannt');
  assert.equal(await view.locator('[data-code="FOOD_NOT_FOUND"]').count(), 1);
  await input.fill('e');
  assert.equal(await view.locator('[data-food-results] .list-row').count(), 5, 'nur 5 sichtbar');
  await view.locator('[data-food-results] [data-more]').click();
  assert.ok(await view.locator('[data-food-results] .list-row').count() > 5);
  await noAi(page);
});

await appScenario('Suche: zuletzt gegessene Lebensmittel und Favoriten zuerst, letzte Menge vorgeschlagen', nstate(), '#/food', async ({ page, view, sheet }) => {
  const input = view.locator('[data-food-search]');
  // Magerquark 250 g eintragen
  await input.fill('quark');
  const names = await view.locator('[data-food-results] .list-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-food-id')));
  const target = names[names.length - 1];
  await view.locator(`[data-food-results] [data-food-id="${target}"]`).click();
  await sheet.locator('[data-grams]').click();
  await sheet.locator('input').fill('250'); await sheet.getByRole('button', { name: 'Übernehmen' }).click();
  assert.equal(await sheet.locator('[data-grams]').getAttribute('data-grams'), '250');
  await sheet.locator('[data-food-add]').click();
  // Leere Suche (Fokus) zeigt „Zuletzt gegessen“, Treffer zuerst
  await view.locator('[data-food-search]').focus();
  assert.match(await view.locator('[data-food-results]').innerText(), /Zuletzt gegessen/i);
  assert.equal(await view.locator('[data-food-results] .list-row').first().getAttribute('data-food-id'), target);
  await view.locator('[data-food-search]').fill('quark');
  assert.equal(await view.locator('[data-food-results] .list-row').first().getAttribute('data-food-id'), target, 'zuletzt gegessen zuerst');
  await view.locator('[data-food-results] .list-row').first().click();
  assert.equal(await sheet.locator('[data-grams]').getAttribute('data-grams'), '250', 'letzte Menge');
  // Favorit: über den bestehenden Eintrag markieren → Stern in der Suche
  const k = (await log(page))[0].key;
  await page.evaluate(async (key) => { const S = await import('/js/store.js'); S.state.nutrition.favorites.push(key); S.save(); }, k);
  await page.evaluate(() => { location.hash = '#/home'; }); await page.evaluate(() => { location.hash = '#/food'; }); await page.waitForTimeout(200);
  await view.locator('[data-food-search]').fill('quark');
  assert.match(await view.locator('[data-food-results] .list-row').first().innerText(), /★/);
  await noAi(page);
});

// ---------------------------------------------------------------- Einkaufsliste --------------------------------------
const meal = (id, items) => ({ id, meal: 'lunch', title: `Gericht ${id}`, prep: '', items: items.map(([name, grams]) => ({ name, grams, kcal: grams, protein: 1, carbs: 1, fat: 1 })) });
const PLAN = { name: 'Testplan', summary: '', createdAt: 1, shopping: {}, days: [
  { meals: [meal('m1', [['Haferflocken', 80], ['Hähnchenbrustfilet (roh)', 150], ['Brokkoli', 200]])] },
  { meals: [meal('m2', [['Haferflocken (trocken)', 60], ['Magerquark', 250]])] },
  { meals: [meal('m3', [['Haferflocken', 40], ['Reis, poliert (roh)', 120]])] },
  { meals: [] }, { meals: [] }, { meals: [] }, { meals: [] }] };

await appScenario('Einkaufsliste: aus dem Plan, nach Bereichen, Gramm summiert, abhaken (Erledigt eingeklappt), teilen', nstate({}, { mealPlan: PLAN }), '#/mealplan', async ({ page, view, stored }) => {
  await view.getByRole('button', { name: '🛒 Einkaufsliste' }).click();
  const card = view.locator('[data-code="SHOPPING"]');
  assert.equal(await card.count(), 1);
  const text = await card.innerText();
  assert.match(text, /Haferflocken\s+180 g/, 'Haferflocken aus drei Gerichten summiert');
  const aisles = await card.locator('[data-aisle]').evaluateAll((els) => els.map((e) => e.getAttribute('data-aisle')));
  assert.deepEqual(aisles, ['🥦 Obst & Gemüse', '🥩 Fleisch & Fisch', '🧀 Kühlregal', '🍝 Nudeln, Reis & Getreide']);
  assert.equal(await card.locator('[data-open]').getAttribute('data-open'), '5');
  // abhaken → offen 4, Erledigt eingeklappt
  await card.locator('.list-row', { hasText: 'Brokkoli' }).click();
  assert.equal(await view.locator('[data-code="SHOPPING"] [data-open]').getAttribute('data-open'), '4');
  assert.equal(await view.locator('[data-code="SHOPPING"] .list-row', { hasText: 'Brokkoli' }).count(), 0, 'erledigt eingeklappt');
  await view.locator('[data-done-toggle]').click();
  assert.equal(await view.locator('[data-code="SHOPPING"] .list-row.done', { hasText: 'Brokkoli' }).count(), 1);
  assert.ok(Object.values((await stored()).mealPlan.shopping).includes(true), 'Haken gespeichert');
  // Teilen über das Teilen-Menü
  await page.evaluate(() => { Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { window.__shared = d; } }); });
  await view.locator('[data-share]').click();
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared.title, 'Einkaufsliste');
  assert.match(shared.text, /^Einkaufsliste:\n/); assert.match(shared.text, /• Haferflocken \(180 g\)/); assert.doesNotMatch(shared.text, /Brokkoli/);
  // Ohne Teilen-Menü: in die Zwischenablage
  await page.evaluate(() => { Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }); Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } }); });
  await view.locator('[data-share]').click();
  assert.match(await page.evaluate(() => window.__copied), /• Magerquark \(250 g\)/);
  // Ohne Zwischenablage: Text zum Kopieren anzeigen
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('nein'); } } }); });
  await view.locator('[data-share]').click();
  assert.match(await page.locator('#sheet [data-share-text]').inputValue(), /Einkaufsliste:/);
  await noAi(page);
});

await appScenario('Einkaufsliste: vom Essen-Tab (Vorschau morgen) direkt geöffnet', nstate({}, { mealPlan: PLAN }), '#/food', async ({ page, view }) => {
  await view.locator('.top .btn.icon').last().click();
  await view.getByRole('button', { name: '🛒 Einkaufsliste & Woche' }).click();
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => location.hash), '#/mealplan');
  assert.equal(await view.locator('[data-code="SHOPPING"]').count(), 1);
});

process.exit(await finish() ? 1 : 0);
