// P1 – Exercise Database 2.0: gemeinsame Datenquelle, Altstand-Erhalt, Zuordnungen, Kanten, keine automatische Empfehlung.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const D = await import('../js/exercise-db.js');
const CAT = await import('../js/catalog.js');
const OLD = JSON.parse(readFileSync(new URL('./fixtures/exercise-db/legacy-catalog-v1.json', import.meta.url), 'utf8'));
const BUILD = await import('../scripts/build-exercise-db.mjs');
const legacy = () => D.exercises().filter((x) => x.legacy.azmNr);
const added = () => D.exercises().filter((x) => !x.legacy.azmNr);

test('EX-01 Build-Prüfung leer; 95 Alt-IDs lückenlos 01–95, neue Einträge ohne Nummer', () => {
  assert.deepEqual(D.validateDb(), []);
  assert.equal(legacy().length, 95);
  assert.deepEqual(legacy().map((x) => x.legacy.azmNr), Array.from({ length: 95 }, (_, i) => String(i + 1).padStart(2, '0')));
  assert.ok(added().length >= 40);
  assert.equal(new Set(D.exercises().map((x) => x.exerciseId)).size, D.exercises().length);
});

test('EX-02 Altkatalog (CATALOG, VALIDATOR_CATALOG, HOME_EQUIP, GROUPS, fits) unverändert gegenüber eingefrorenem Stand', () => {
  assert.deepEqual(CAT.CATALOG, OLD.catalog);
  // GEÄNDERT in P2 (C-121): VALIDATOR_CATALOG trägt zusätzlich exerciseId/familyId; alle Altfelder unverändert.
  assert.deepEqual(CAT.VALIDATOR_CATALOG.map(({ exerciseId, familyId, ...rest }) => rest), OLD.validator);
  for (const c of CAT.VALIDATOR_CATALOG) { const x = D.byLegacyNr(c.nr); assert.equal(c.exerciseId, x.exerciseId); assert.equal(c.familyId, x.familyId); }
  assert.deepEqual(CAT.HOME_EQUIP, OLD.homeEquip);
  assert.deepEqual(CAT.GROUPS, OLD.groups);
  for (const f of OLD.fits) assert.deepEqual(CAT.CATALOG.filter((c) => CAT.fits(c.nr, f.have)).map((c) => c.nr), f.nrs, JSON.stringify(f.have));
  // Namen, Typ, Schritt, Gruppe, Bereich, Ausstattung je Alt-Nummer im Datensatz erhalten
  for (const c of OLD.validator) {
    const x = D.byLegacyNr(c.nr);
    assert.deepEqual([x.legacy.legacyNames[0], x.legacy.legacyType, x.legacy.legacyGroup, x.legacy.legacySub, x.legacy.legacyNeeds, x.names.de, x.media.mediaId], [c.name, c.type, c.group, c.sub, c.needs, c.name, `azm:${c.nr}`]);
  }
});

test('EX-03 Server nutzt dieselbe Quelle: generierte Kopie bytegleich, AZM_CATALOG = VALIDATOR_CATALOG', async () => {
  const src = readFileSync(new URL('../js/exercise-db.js', import.meta.url), 'utf8');
  const gen = readFileSync(new URL('../supabase/functions/generate-plan/azm-exercise-db.generated.js', import.meta.url), 'utf8');
  assert.equal(gen, BUILD.render(src));
  const ts = readFileSync(new URL('../supabase/functions/generate-plan/index.ts', import.meta.url), 'utf8');
  assert.match(ts, /AZM_CATALOG[^=]*= EXDB\.validatorCatalog\(\);/);
  assert.equal((ts.match(/name: "Butterfly/g) || []).length, 0, 'keine Handkopie mehr');
  const G = await import('../supabase/functions/generate-plan/azm-exercise-db.generated.js');
  assert.deepEqual(G.validatorCatalog(), CAT.VALIDATOR_CATALOG);
  assert.equal(G.EXDB_VERSION, D.EXDB_VERSION);
});

test('EX-04 Freigabe durch Auftraggeber (Prüfliste B1): verified mit Prüfer/Datum, nie medizinisch bewertet, HIIT gesperrt, tief eingefroren', () => {
  for (const x of D.exercises()) {
    assert.equal(x.provenance.status, 'verified');
    assert.equal(x.muscleMap.status, 'verified');
    assert.equal(x.provenance.reviewerRole, D.DOMAIN_REVIEW.reviewerRole);
    assert.equal(x.provenance.reviewedAt, '2026-12-15');
    assert.equal(x.safety.medicalSuitability, 'not_assessed');
    assert.equal(D.recommendable(x), x.safety.intensityClassOpen !== true);
    assert.ok(Object.isFrozen(x) && Object.isFrozen(x.muscleMap.roles) && Object.isFrozen(x.requirements.anyOf[0].allOf));
  }
  assert.throws(() => { 'use strict'; D.byId('pushup').names.de = 'x'; });
});

test('EX-05 Kanten: nie medizinisch/Schmerz, keine Waisen, Ersatz beidseitig, Progression ↔ Regression', () => {
  for (const e of D.edges()) {
    assert.ok(e.allowedReasons.every((r) => D.EDGE_REASONS.includes(r)));
    assert.ok(!e.allowedReasons.some((r) => D.FORBIDDEN_EDGE_REASONS.includes(r)));
    assert.equal(e.transitive, false); assert.equal(e.loadTransfer, false);
    assert.ok(D.byId(e.from) && D.byId(e.to));
    const back = e.kind === 'substitution' ? 'substitution' : e.kind === 'progression' ? 'regression' : 'progression';
    assert.ok(D.edges().some((f) => f.kind === back && f.from === e.to && f.to === e.from), e.edgeId);
  }
  for (const r of ['medical', 'pain', 'injury', 'contraindication']) assert.deepEqual(D.edgesFrom('back_squat_barbell', null, r), []);
  assert.ok(D.edgesFrom('back_squat_barbell', 'substitution', 'equipment_unavailable').some((e) => e.to === 'goblet_squat'));
  assert.deepEqual(D.edgesFrom('pullup', 'regression').map((e) => e.to).sort(), ['pullup_assisted_band', 'pullup_assisted_machine']);
});

test('EX-06 Bildkorrektur: exakter Name liefert eigenes Bild (87, 89, 91, 94 nicht mehr fremd); Konflikte 22/24 markiert', () => {
  for (const nr of ['87', '89', '91', '94']) assert.equal(D.byExactName(D.byLegacyNr(nr).names.de).media.mediaId, `azm:${nr}`);
  for (const nr of ['22', '24']) assert.equal(D.byLegacyNr(nr).media.status, 'conflict');
  assert.equal(D.byId('lateral_raise_dumbbell').media.mediaId, 'azm:22');
  assert.equal(D.byId('shrug_barbell').media.mediaId, 'azm:24');
  assert.equal(D.byId('squat_bodyweight').media.mediaId, null);
});

test('EX-07 Nutzerübung zuordnen: ID > Bild > exakter Name; Widerspruch → conflict; kein Regex', () => {
  assert.deepEqual(D.resolveUserExercise({ name: 'egal', demo: 'azm:43' }), { exerciseId: 'pullup', via: 'demo', status: 'resolved' });
  assert.deepEqual(D.resolveUserExercise({ name: 'Klimmzüge Untergriff' }), { exerciseId: 'chinup', via: 'name', status: 'resolved' });
  assert.equal(D.resolveUserExercise({ name: '  KLIMMZÜGE   untergriff ' }).exerciseId, 'chinup');
  assert.equal(D.resolveUserExercise({ name: 'Klimmzüge Untergriff breit' }).status, 'unresolved');
  assert.equal(D.resolveUserExercise({ name: 'Klimmzüge', demo: 'azm:30' }).status, 'conflict');
  assert.deepEqual(D.resolveUserExercise({ name: 'Seitheben mit Kurzhanteln', demo: 'azm:22' }), { exerciseId: 'lateral_raise_dumbbell', via: 'name', status: 'resolved' });
  assert.deepEqual(D.resolveUserExercise({ name: 'x', exerciseId: 'glute_bridge_bodyweight' }), { exerciseId: 'glute_bridge_bodyweight', via: 'id', status: 'resolved' });
  assert.equal(D.resolveUserExercise({ name: 'Liegestütze', exerciseId: 'gibt_es_nicht' }).status, 'unresolved');
  assert.equal(D.resolveUserExercise(null).status, 'none');
});

test('EX-08 Ausschlüsse → IDs und Familien; Unbekanntes bleibt erhalten (unresolved), nichts verworfen', () => {
  const r = D.resolveExclusions(['Kniebeugen (Langhantel)', { name: 'Front Squats' }, 'Meine Spezialübung', 'Kniebeugen (Langhantel)']);
  assert.deepEqual(r, { exerciseIds: ['back_squat_barbell', 'front_squat_barbell'], familyIds: ['squat'], unresolved: ['Meine Spezialübung'] });
  assert.deepEqual(D.resolveExclusions(null), { exerciseIds: [], familyIds: [], unresolved: [] });
});

test('EX-09 Nutzerdaten-Verknüpfung nur lesend: Eingabe unverändert, unlesbarer Eintrag gemeldet', () => {
  const map = { a: { id: 'a', name: 'Bankdrücken (Langhantel)', type: 'weight', demo: 'azm:30', feedback: { v: 'down' } }, b: { id: 'b', name: 'Eigene Übung', type: 'reps' } };
  const before = structuredClone(map);
  Object.defineProperty(map, 'c', { enumerable: true, get() { return { get name() { throw new Error('x'); } }; } });
  const r = D.linkUserExercises(map);
  assert.deepEqual(r.a, { exerciseId: 'bench_press_barbell', via: 'demo', status: 'resolved', familyId: 'bench_press' });
  assert.equal(r.b.status, 'unresolved');
  assert.equal(r.c.status, 'unreadable');
  assert.deepEqual({ a: map.a, b: map.b }, before);
});

test('EX-10 Muskelstatistik aus Muskelrollen: Bankdrücken = Brust (nicht Rücken), Adduktoren ohne Rücken, Cardio leer', () => {
  assert.deepEqual(D.statsGroups(D.byLegacyNr('30')), { main: ['chest'], side: ['shoulders', 'triceps'] });
  for (const nr of ['31', '32', '63', '86', '42']) assert.ok(!D.statsGroups(D.byLegacyNr(nr)).main.includes('back'), nr);
  assert.deepEqual(D.statsGroups(D.byLegacyNr('42')), { main: [], side: [] });
  assert.deepEqual(D.statsGroups(D.byLegacyNr('43')).main, ['back']);
  assert.deepEqual(D.statsGroups(D.byLegacyNr('27')), { main: [], side: [] });
});

test('EX-11 Lücke Körpergewicht geschlossen: ohne Ausstattung Beine, Zug-Regression nur mit Stange, Cardio, Warm-up verfügbar', () => {
  const bw = D.exercises().filter((x) => D.fitsEquipment(x, []));
  const pats = new Set(bw.map((x) => x.movement.primaryPattern));
  for (const p of ['knee_dominant', 'hip_extension', 'ankle_plantarflexion', 'locomotion_cardio', 'general_preparation', 'horizontal_push']) assert.ok(pats.has(p), p);
  assert.ok(D.exercises().filter((x) => D.fitsEquipment(x, ['band'])).some((x) => x.movement.primaryPattern === 'horizontal_pull'));
  assert.equal(D.fitsEquipment(D.byId('pullup_assisted_band'), ['band']), false);
  assert.equal(D.fitsEquipment(D.byId('pullup_assisted_band'), ['band', 'bar']), true);
  assert.equal(D.fitsEquipment(D.byId('goblet_squat'), ['kb']), true, 'ODER-Anforderung');
  assert.equal(D.fitsEquipment(D.byId('bench_press_barbell'), ['bb', 'bench']), false, 'Rack ist Sicherheitsausstattung');
});

test('EX-12 neue Einträge: Alt-Ausstattungsschlüssel passt zu Anforderungen, Kategorie/Ziel/Lastsemantik gesetzt', () => {
  for (const x of added()) {
    assert.equal(x.legacy.mappingStatus, 'new');
    assert.equal(x.provenance.origin, 'gap_candidate');
    assert.ok(D.TARGET_KINDS.includes(x.targetKinds[0]) && D.LOAD_SEMANTICS.includes(x.load.semantics) && D.SIDE_MODES.includes(x.movement.sideMode));
    const tokens = x.legacy.legacyNeeds.split(' ').filter(Boolean);
    if (!tokens.includes('gym')) assert.equal(D.fitsEquipment(x, tokens), true, x.exerciseId);
    if (x.category === 'warmup') assert.equal(x.warmupProfile.countsTowardWorkVolume, false);
  }
  // Intensitätsklasse offen → gekennzeichnet (HIIT-Gate), Halteübungen mit Haltezeit-Ziel
  for (const nr of ['68', '71', '75', '83', '84', '95']) assert.equal(D.byLegacyNr(nr).safety.intensityClassOpen, true, nr);
  assert.deepEqual(D.byLegacyNr('65').targetKinds, ['hold_seconds']);
});
