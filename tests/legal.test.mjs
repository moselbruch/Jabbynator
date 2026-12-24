// Datenschutz (js/legal.js): Einwilligung prüfen/erteilen/widerrufen, Erklärung vollständig, Platzhalter für den Verantwortlichen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as LG from '../js/legal.js';

test('LEGAL-01 Einwilligung: fehlt → nötig; erteilt → nicht nötig; alte Fassung → nötig; Widerruf → nötig', () => {
  const st = { settings: {} };
  assert.equal(LG.needsConsent(st), true);
  const c = LG.giveConsent(st, 1000);
  assert.deepEqual(c, { version: LG.PRIVACY_VERSION, at: 1000, health: true, privacy: true });
  assert.equal(LG.needsConsent(st), false);
  st.settings.privacyConsent = { ...c, version: '2000-01-01' };
  assert.equal(LG.needsConsent(st), true);
  LG.giveConsent(st); LG.withdrawConsent(st, 2000);
  assert.equal(LG.needsConsent(st), true); assert.equal(st.settings.privacyWithdrawnAt, 2000);
  for (const bad of [null, {}, { settings: { privacyConsent: { version: LG.PRIVACY_VERSION, at: 1 } } }, { settings: { privacyConsent: 'ja' } }]) assert.equal(LG.needsConsent(bad), true);
});

test('LEGAL-02 Erklärung: alle Pflichtthemen, Rechtsgrundlagen, Empfänger; Platzhalter solange der Verantwortliche fehlt', () => {
  const txt = LG.privacySections().map((x) => `${x.title} ${x.paras.join(' ')}`).join(' ');
  for (const w of ['Art. 9 Abs. 2 lit. a', 'Art. 6 Abs. 1 lit. b', 'Supabase', 'Frankfurt', 'GitHub', 'Anthropic', 'Open Food Facts', 'widerrufen', 'Aufsichtsbehörde', 'Auskunft', 'Konto löschen', 'keine ärztliche Beratung'.replace('keine', 'Keine')])
    assert.ok(txt.includes(w), w);
  assert.equal(LG.controllerComplete({ name: '', address: '', email: '' }), false);
  assert.ok(LG.privacySections({ name: '', address: '', email: '' })[0].paras[0].includes('[Angabe folgt]'));
  const full = LG.privacySections({ name: 'Max Muster', address: 'Weg 1, 12345 Ort', email: 'a@b.de' })[0].paras[0];
  assert.ok(full.includes('Max Muster') && full.includes('a@b.de') && !full.includes('[Angabe folgt]'));
  assert.equal(LG.controllerComplete({ name: 'X', address: 'Y', email: 'a@b.de' }), true);
});
