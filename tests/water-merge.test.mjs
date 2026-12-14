// Beta-Befund: Wasser vom Computer kam nicht aufs iPhone, weil der neuere Gesamtstand je Tag gewann.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';

if (typeof globalThis.Node === 'undefined') globalThis.Node = class {};
const S = await import('../js/store.js');
const st = (updatedAt, water, waterAt) => ({ version: 1, setupDone: true, profile: { name: '' }, exercises: {}, days: [], sessions: [], active: null,
  bodyweight: [], measures: [], supps: [], suppLog: {}, settings: {}, updatedAt, nutrition: { log: [], favorites: [], water, waterAt } });

test('WM-01 zuletzt geänderter Tageswert gewinnt, auch wenn der andere Gesamtstand neuer ist', () => {
  const pc = st(100, { d1: 750, d2: 500 }, { d1: 90, d2: 10 }), phone = st(200, { d1: 250, d2: 1000 }, { d1: 50, d2: 80 });
  for (const m of [S.merge(phone, pc), S.merge(pc, phone)]) {
    assert.deepEqual(m.nutrition.water, { d1: 750, d2: 1000 });
    assert.deepEqual(m.nutrition.waterAt, { d1: 90, d2: 80 });
  }
});

test('WM-02 ohne Zeitstempel bleibt das bisherige Verhalten (neuerer Stand gewinnt)', () => {
  const a = st(100, { d1: 750 }), b = st(200, { d1: 250 });
  assert.equal(S.merge(a, b).nutrition.water.d1, 250);
});
