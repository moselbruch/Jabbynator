// Boxtraining: eigene Piktogramme zu „Schläge erklärt“ (js/boxing-art.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { artSvg, ART_KEYS } from '../js/boxing-art.js';
import * as B from '../js/boxing-core.js';

test('BOX-ART-01 Jede Erklärung hat ein Bild, keine Bilder ohne Erklärung', () => {
  assert.deepEqual([...ART_KEYS].sort(), B.TECH.map((t) => t.k).sort());
  assert.equal(artSvg('nope'), null);
  assert.equal(artSvg('toString'), null);
});

test('BOX-ART-02 Kleines, statisches SVG: kein Skript, keine Handler, keine fremden Adressen, Farben nur über CSS/currentColor', () => {
  for (const k of ART_KEYS) {
    const s = artSvg(k);
    assert.match(s, /^<svg class="box-art-svg" viewBox="0 0 120 120"[^>]*aria-hidden="true"/, k);
    assert.ok(s.endsWith('</svg>'), k);
    assert.ok(s.length < 2500, `${k}: ${s.length} Zeichen`);
    assert.ok(!/<script|\son\w+=|href|url\(|#[0-9a-f]{3,6}\b|NaN|undefined/i.test(s), k);
    assert.equal((s.match(/<path/g) || []).length, (s.match(/\sd="M[\d .LQ-]+"/g) || []).length, `${k}: Pfade gültig`);
  }
});

test('BOX-ART-03 Pausentipp nennt den Schlüssel der Erklärung (für das Bild)', () => {
  const { phases } = B.buildPlan({ gear: ['bag', 'gloves'], level: 'some', program: 'cond' });
  const tips = phases.map((p, i) => (p.k === 'rest' ? B.restTip(phases[i + 1]) : null)).filter(Boolean);
  assert.ok(tips.length > 0);
  for (const t of tips) { assert.ok(artSvg(t.k), t.k); assert.equal(B.TECH.find((x) => x.k === t.k).name, t.name); }
});
