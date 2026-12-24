// AZM 2.0.4: Einkaufsliste aus dem aktuellen Ernährungsplan – gruppiert, Gramm je Lebensmittel summiert, abhaken, Text.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';

const S = await import('../js/store.js');
const M = await import('../js/mealplan.js');

const it = (name, grams) => ({ name, grams, kcal: grams, protein: 1, carbs: 1, fat: 1 });
const day = (wd, items) => ({ weekday: wd, meals: [{ meal: 'lunch', title: 'Test', prep: '', items }] });
function plan() {
  M._applyData({ name: 'Test', days: [
    day('Montag', [it('Haferflocken', 80), it('Hähnchenbrustfilet (roh)', 150), it('Brokkoli', 200)]),
    day('Dienstag', [it('Haferflocken (trocken)', 60), it('haferflocken', 40), it('Erdnussbutter', 20), it('Grüne Bohnen', 100)]),
    day('Mittwoch', [it('Magerquark', 250), it('Spezialgewürz XY', 5), it('Erbsen, grün, tiefgefroren', 150)]),
  ] });
  return S.state.mealPlan;
}
beforeEach(() => { S.state.mealPlan = null; S.state.nutrition = { profile: null, targets: null, log: [], favorites: [] }; });

test('Gramm je Lebensmittel summiert (Schreibweisen/Klammerzusatz zusammengefasst)', () => {
  const l = M.shoppingList(plan());
  const oats = l.filter((x) => /hafer/i.test(x.name));
  assert.equal(oats.length, 1);
  assert.equal(oats[0].grams, 180); assert.equal(oats[0].count, 3);
});

test('Gruppiert nach Bereichen (Datenbank-Kategorie vor Wortsuche)', () => {
  const by = Object.fromEntries(M.shoppingList(plan()).map((x) => [x.name, x.aisle]));
  assert.equal(by['Haferflocken'], '🍝 Nudeln, Reis & Getreide');
  assert.equal(by['Hähnchenbrustfilet (roh)'], '🥩 Fleisch & Fisch');
  assert.equal(by['Brokkoli'], '🥦 Obst & Gemüse');
  assert.equal(by['Grüne Bohnen'], '🥦 Obst & Gemüse');
  assert.equal(by['Erdnussbutter'], '🥫 Konserven & Vorrat');
  assert.equal(by['Magerquark'], '🧀 Kühlregal');
  assert.equal(by['Erbsen, grün, tiefgefroren'], '🧊 Tiefkühl');
  assert.equal(by['Spezialgewürz XY'], '🥫 Konserven & Vorrat');
});

test('Aus dem aktuellen Plan: Änderungen am Plan erscheinen sofort, abgehakte fehlen im Text', () => {
  const p = plan();
  assert.match(M.shoppingText(p), /^Einkaufsliste:\n/);
  assert.match(M.shoppingText(p), /• Haferflocken \(180 g\)/);
  p.days[0].meals[0].items.push(it('Banane', 120));
  assert.match(M.shoppingText(p), /🥦 Obst & Gemüse\n(• .*\n)*• Banane \(120 g\)/);
  const oats = M.shoppingList(p).find((x) => /hafer/i.test(x.name));
  p.shopping = { [oats.key]: true };
  assert.doesNotMatch(M.shoppingText(p), /Haferflocken/);
  // Alte Haken (Name als Schlüssel) gelten weiter
  p.shopping = { 'haferflocken (trocken)': true };
  assert.doesNotMatch(M.shoppingText(p), /Haferflocken/);
});

test('Nur die gewählten Tage (3/5/7 ab heute)', () => {
  const p = plan();
  p.shopDays = 3;
  const wd = (new Date().getDay() + 6) % 7;
  const days = [wd, (wd + 1) % 7, (wd + 2) % 7];
  const expect = days.some((d) => d <= 2);
  assert.equal(M.shoppingList(p).length > 0, expect);
});
