// Apple Health über iOS-Kurzbefehl: strenge Prüfung der Import-Adresse, Übernahme erst nach Bestätigung (applyImport),
// Schritte beim Zusammenführen zweier Stände; Coach nennt fehlende Angaben beim Namen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import * as HI from '../js/health-import.js';

const NOW = new Date(2026, 11, 24, 9, 0);

test('HI-01 gültige Adresse: Gewicht mit Punkt oder Komma, Schritte, Datum', () => {
  const r = HI.parseImport('#/import?weight=82.4&date=2026-12-24&steps=8000', NOW);
  assert.deepEqual({ ok: r.ok, date: r.date, kg: r.kg, steps: r.steps, errors: r.errors }, { ok: true, date: '2026-12-24', kg: 82.4, steps: 8000, errors: [] });
  assert.equal(HI.parseImport('#/import?weight=82,45', NOW).kg, 82.5);
  assert.equal(HI.parseImport('#/import?weight=82.4%20kg', NOW).kg, 82.4);
  assert.equal(HI.parseImport('#/import?steps=8.000', NOW).steps, 8000, 'Tausenderpunkt');
  assert.equal(HI.parseImport('#/import?steps=8000.0', NOW).steps, 8000);
  const noDate = HI.parseImport('#/import?weight=80', NOW);
  assert.equal(noDate.ok, true); assert.equal(noDate.date, '2026-12-24', 'ohne Datum gilt heute');
});

test('HI-02 streng: ungültige Werte, Datum in der Zukunft/zu alt, doppelte Felder, leer', () => {
  for (const [q, err] of [
    ['weight=500', 'weight'], ['weight=12', 'weight'], ['weight=abc', 'weight'], ['weight=80.123', 'weight'], ['weight=-80', 'weight'],
    ['steps=-1', 'steps'], ['steps=1.5', 'steps'], ['steps=200000', 'steps'], ['steps=8000.5', 'steps'],
    ['weight=80&date=2026-12-25', 'date'], ['weight=80&date=2026-02-30', 'date'], ['weight=80&date=24.12.2026', 'date'], ['weight=80&date=2026-10-01', 'date'],
    ['weight=80&weight=81', 'weight:doppelt'], ['', 'empty'], ['foo=1', 'empty'],
  ]) {
    const r = HI.parseImport(`#/import?${q}`, NOW);
    assert.equal(r.ok, false, q); assert.ok(r.errors.includes(err), `${q}: ${r.errors}`);
  }
  assert.deepEqual(HI.parseImport('#/import?weight=80&evil=<script>', NOW).ignored, ['evil'], 'unbekannte Felder nur gemeldet');
  assert.equal(HI.parseImport('#/import?weight=80&evil=1', NOW).ok, true);
  assert.ok(HI.errorTexts(['weight', 'steps', 'date', 'empty', 'weight:doppelt']).every((t) => typeof t === 'string' && t.length > 10));
});

test('HI-03 applyImport: ersetzt den Wert desselben Tages, sortiert, Schritte als eigenes Feld; Ungültiges nie', () => {
  const st = { bodyweight: [{ date: '2026-12-20', kg: 83 }, { date: '2026-12-24', kg: 84 }] };
  const r = HI.applyImport(st, { date: '2026-12-24', kg: 82.4, steps: 8000 });
  assert.deepEqual(r, { kg: true, steps: true });
  assert.deepEqual(st.bodyweight, [{ date: '2026-12-20', kg: 83 }, { date: '2026-12-24', kg: 82.4 }]);
  assert.deepEqual(st.steps, [{ date: '2026-12-24', n: 8000 }]);
  HI.applyImport(st, { date: '2026-12-22', steps: 5000 });
  assert.deepEqual(st.steps.map((x) => x.date), ['2026-12-22', '2026-12-24']);
  const before = JSON.stringify(st);
  assert.deepEqual(HI.applyImport(st, { date: 'x', kg: 80 }), { kg: false, steps: false });
  assert.deepEqual(HI.applyImport(st, { date: '2026-12-24', kg: 999, steps: -3 }), { kg: false, steps: false });
  assert.equal(JSON.stringify(st), before);
  assert.match(HI.urlTemplate(), /^https:\/\/moselbruch\.github\.io\/Jabbynator\/#\/import\?weight=/);
});

test('HI-04 Zusammenführen (iPhone + Server): Schritte beider Stände bleiben erhalten, je Tag gewinnt der neuere', async () => {
  const S = await import('../js/store.js');
  const base = { setupDone: true, exercises: {}, days: [], sessions: [], bodyweight: [], measures: [], supps: [], suppLog: {} };
  const a = { ...base, updatedAt: 2, steps: [{ date: '2026-12-23', n: 100 }, { date: '2026-12-24', n: 9000 }] };
  const b = { ...base, updatedAt: 1, steps: [{ date: '2026-12-22', n: 50 }, { date: '2026-12-24', n: 1 }] };
  assert.deepEqual(S.merge(a, b).steps, [{ date: '2026-12-22', n: 50 }, { date: '2026-12-23', n: 100 }, { date: '2026-12-24', n: 9000 }]);
  assert.equal(S.merge({ ...base, updatedAt: 2 }, { ...base, updatedAt: 1 }).steps, undefined, 'ohne Schritte kein neues Feld');
});

test('HI-05 Coach: „Einige Angaben fehlen“ nennt die betroffenen Felder', async () => {
  const CUI = await import('../js/azm-coach-ui.js');
  assert.deepEqual(CUI.missingFields({ code: 'INVALID_INPUT', reasons: [{ field: 'age' }, { field: 'weight' }, { field: 'age' }] }), ['Alter', 'Körpergewicht']);
  assert.deepEqual(CUI.missingFields({ code: 'INVALID_INPUT', fields: ['pal'] }), ['Alltagsaktivität']);
  assert.deepEqual(CUI.missingFields(null), []);
  const NE = await import('../js/nutrition-engine/index.js');
  const r = NE.gateNutrition({ sex: 'm', height: 180, weight: 80, goal: 'keep' }, { flags: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true }, access: {} });
  if (r.code === 'INVALID_INPUT') assert.ok(CUI.missingFields(r).includes('Alter'), JSON.stringify(r.reasons));
});
