// AZM 2.0.4: Lebensmittelsuche ohne KI im Essen-Tab (freigegebene Lebensmitteldatenbank, keine Netzwerkanfrage).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as FD from '../js/nutrition-engine/foods.js';

const names = (q, o) => FD.searchFoods(q, o).map((f) => f.name_de);

test('Suche findet „Haferflocken“, unabhängig von Groß-/Kleinschreibung und Teilwörtern', () => {
  for (const q of ['Haferflocken', 'haferflocken', 'HAFERFL', '  hafer ']) assert.ok(names(q).includes('Haferflocken'), q);
});

test('Umlaute: „Käse“, „Kaese“ und „Kase“ finden dasselbe; ß = ss', () => {
  const a = names('Käse'); assert.ok(a.length >= 3);
  assert.deepEqual(names('Kaese'), a); assert.deepEqual(names('kase'), a);
  assert.ok(names('hahnchen').includes('Hähnchenbrustfilet (roh)'));
  assert.ok(names('suesskartoffel').some((n) => n.startsWith('Süßkartoffel')));
  assert.ok(names('sußkartoffel').some((n) => n.startsWith('Süßkartoffel')));
});

test('Mehrere Wörter müssen alle vorkommen; ganze Wörter und Wortanfänge zuerst', () => {
  assert.deepEqual(names('quark 40'), ['Speisequark 40 % Fett i. Tr.']);
  assert.equal(names('reis')[0], 'Reis, poliert (roh)');
  assert.equal(names('xyzunbekannt').length, 0);
});

test('Nur freigegebene Lebensmittel, ohne Dubletten anderer Quellen', () => {
  const all = FD.searchableFoods();
  assert.ok(all.length > 100);
  assert.ok(all.every((f) => f.provenance.status === 'released' && f.verified === true && !FD.isSimulated(f)));
  assert.equal(new Set(all.map((f) => f.name_de)).size, all.length, 'jeder Name nur einmal');
});

test('Favoriten und zuletzt gegessene Lebensmittel zuerst; leere Suche zeigt nur diese', () => {
  const quark = FD.searchFoods('quark');
  const last = quark[quark.length - 1];
  assert.equal(FD.searchFoods('quark', { recentIds: [last.id] })[0].id, last.id);
  const [a, b] = quark;
  assert.equal(FD.searchFoods('quark', { recentIds: [a.id], favoriteIds: [b.id] })[0].id, b.id, 'Favorit vor zuletzt gegessen');
  assert.deepEqual(FD.searchFoods(''), []);
  const oats = FD.searchFoods('haferflocken')[0];
  assert.deepEqual(FD.searchFoods('', { recentIds: [oats.id, a.id] }).map((f) => f.id), [oats.id, a.id]);
});

test('Portionsschritte aus dem Datensatz und Einträge in der Tagebuch-Form', () => {
  const oats = FD.searchFoods('Haferflocken')[0];
  const p = FD.portionSteps(oats);
  assert.equal(p.step, oats.portion.stepG); assert.equal(p.min, oats.portion.minG); assert.equal(p.max, oats.portion.maxG);
  assert.ok(p.start >= p.min && p.start <= p.max && p.start % p.step === 0);
  const { item, micros } = FD.foodLogItem(oats, 80);
  assert.deepEqual(Object.keys(item).sort(), ['carbs', 'fat', 'grams', 'kcal', 'name', 'per100', 'protein']);
  assert.equal(item.grams, 80);
  assert.ok(Math.abs(item.kcal - oats.per100g.kcal * 0.8) < 1e-9);
  assert.ok(Math.abs(item.protein - oats.per100g.protein * 0.8) < 1e-9);
  assert.ok(Math.abs(item.carbs - oats.per100g.carbs * 0.8) < 1e-9);
  assert.ok(micros.fiber > 0);
  assert.equal(FD.portionSteps({}).step, 10);
});
