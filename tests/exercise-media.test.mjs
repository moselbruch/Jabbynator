// Bilder für neue Datenbank-Übungen (js/exercise-media.js): Zuordnung zur gemeinfreien Free Exercise DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXDB_EXTERNAL_MEDIA, externalMediaFor } from '../js/exercise-media.js';
import * as DB from '../js/exercise-db.js';

test('MEDIA-01 Nur bestehende neue Übungen ohne eigenes Bild; IDs im Format der Free Exercise DB, keine AZM-Nummern', () => {
  const keys = Object.keys(EXDB_EXTERNAL_MEDIA);
  assert.ok(keys.length >= 20);
  for (const k of keys) {
    const r = DB.byId(k);
    assert.ok(r, `unbekannte Übung ${k}`);
    assert.equal(r.legacy.azmNr, null, `${k} ist eine Alt-Übung`);
    assert.equal(r.media.mediaId, null, `${k} hat schon ein eigenes Bild`);
    assert.match(EXDB_EXTERNAL_MEDIA[k], /^[A-Za-z0-9][A-Za-z0-9_-]*$/, k);
    assert.ok(!EXDB_EXTERNAL_MEDIA[k].startsWith('azm'), k);
  }
});

test('MEDIA-02 Katalog unverändert: Bilder nicht in exercise-db.js, Prüfstatus unberührt, validateDb leer', () => {
  assert.deepEqual(DB.validateDb(), []);
  const src = readFileSync(new URL('../js/exercise-db.js', import.meta.url), 'utf8');
  assert.ok(!/exercise-media/.test(src), 'exercise-db.js bleibt rein und importfrei');
  for (const k of Object.keys(EXDB_EXTERNAL_MEDIA)) assert.equal(DB.byId(k).media.status, 'missing', `${k}: Katalogstatus bleibt „missing“`);
});

test('MEDIA-03 externalMediaFor: nur eigene Schlüssel, sonst null', () => {
  assert.equal(externalMediaFor('dead_bug'), 'Dead_Bug');
  assert.equal(externalMediaFor('bird_dog'), null);
  assert.equal(externalMediaFor('toString'), null);
  assert.equal(externalMediaFor(undefined), null);
  assert.equal(externalMediaFor(null), null);
});
