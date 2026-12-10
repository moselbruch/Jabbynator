// App-Seite: buildRequest() in js/aiplan.js schickt alles strukturiert; zusammen mit dem Server geprüft.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import './setup/dom.mjs';
import { mod } from './setup/edge.mjs';

const S = await import('../js/store.js');
const AI = await import('../js/aiplan.js');
const CAT = await import('../js/catalog.js');

// Wie die Antworten nach einem vollständigen Fragebogen-Durchgang aussehen (alle Sicherheitsangaben angetippt).
const ALL_CONFIRMED = { sex: true, ageGroup: true, pregnancy: true, pains: true, equipment: true };
const wizard = (over = {}) => ({ sex: 'm', age: '30', goal: 'muscle', focus: 'balanced', phase: 'none', level: 'intermediate', days: ['Montag', 'Mittwoch', 'Freitag'], minutes: 60, equipment: 'gym', cardio: 'after', pains: [], extra: '', confirmed: { ...ALL_CONFIRMED }, ...over });
const rate = (name, v, why = '', at = 1) => { const e = S.addExercise(name, 'weight'); e.feedback = { v, why, at }; return e; };
const serverPrompt = (body) => {
  const v = mod.validateTrainingRequest(body);
  assert.equal(v.ok, true, JSON.stringify(v.details));
  const s = mod.assessSafety(v.input);
  assert.equal(s.ok, true);
  return mod.buildTrainingPrompt(v.input, s);
};

beforeEach(() => { S.state.exercises = {}; });

test('Auswahllisten von App und Server passen zusammen (Beschwerden, Heim-Ausstattung)', () => {
  assert.deepEqual(AI.PAIN_KEYS, Object.keys(mod.PAINS));
  assert.deepEqual(CAT.HOME_EQUIP.map(([k]) => k), Object.keys(mod.HOME_EQUIP));
  assert.deepEqual(Object.fromEntries(CAT.HOME_EQUIP), mod.HOME_EQUIP, 'gleiche Bezeichnungen');
  assert.deepEqual({ ...AI.LIMITS }, { wishes: mod.LIMITS.wishes, name: mod.LIMITS.name, reason: mod.LIMITS.reason, liked: mod.LIMITS.liked, disliked: mod.LIMITS.disliked, known: mod.LIMITS.known, exclusions: mod.LIMITS.exclusions });
  assert.deepEqual(AI.EXCLUSION_KEYS, Object.keys(mod.EXCLUSION_CATEGORIES), 'gleiche verbindliche Kategorien');
  assert.deepEqual(AI.FB_REASONS.map(([k]) => k).filter((k) => !AI.EXCLUSION_KEYS.includes(k)).concat('unclassified').sort(), [...mod.DISLIKE_CATEGORIES].sort(), 'gleiche gewöhnliche Kategorien');
});

test('normales Profil: Version 2, alle Felder strukturiert, Server nimmt an', () => {
  const b = AI.buildRequest(wizard(), ['Bankdrücken (Langhantel)']);
  assert.equal(b.version, 2);
  assert.deepEqual(b.profile, { sex: 'm', ageGroup: '30', pregnancy: 'not_applicable', pains: [] });
  assert.deepEqual(b.equipment, { location: 'gym', home: [] });
  assert.equal('extra' in b, false, 'kein zusammengesetzter Text mehr');
  serverPrompt(b);
});

test('Regression Audit t4 (Ende-zu-Ende): Frau, unter 18, schwanger, Zuhause, Knie+Rücken, 6 👎 + 60 weitere, langer Wunsch', () => {
  ['Kniebeugen (Langhantel)', 'Ausfallschritte mit Kurzhanteln', 'Kreuzheben', 'Beinpresse', 'Burpees', 'Hip Thrusts'].forEach((n, i) => rate(n, 'down', 'Schmerzen / unangenehm', 100 + i));
  for (let i = 0; i < 60; i++) rate(`Zusatzübung ${i}`, 'down', 'Mag ich nicht', i);
  const a = wizard({ sex: 'f', age: 'u18', phase: 'pregnant', goal: 'tone', focus: 'glutes', equipment: 'dumbbells', home: ['db', 'bench', 'band'], pains: ['knee', 'back'], extra: 'Keine Sprünge bitte. ' + 'z'.repeat(900) });
  const known = CAT.CATALOG.filter((c) => CAT.fits(c.nr, a.home)).map((c) => c.name);
  const b = AI.buildRequest(a, known);
  assert.deepEqual(b.profile, { sex: 'f', ageGroup: 'u18', pregnancy: 'pregnant', pains: ['knee', 'back'] });
  // Phase 2.1.1: 👎 mit „Schmerzen“ sind verbindliche Ausschlüsse (vollständig, getrennt); nur gewöhnliche 👎 sind auf 40 begrenzt.
  assert.equal(b.exclusions.length, 6);
  assert.ok(b.exclusions.every((x) => x.category === 'pain'));
  assert.equal(b.preferences.disliked.length, AI.LIMITS.disliked, 'gewöhnliche Bewertungen begrenzt');
  assert.ok(b.preferences.disliked.every((d) => d.category === 'dislike'));
  assert.equal(b.wishes.length, AI.LIMITS.wishes, 'nur der Wunsch wird gekürzt');
  const prompt = serverPrompt(b);
  for (const must of [mod.SAFETY_TEXT.pregnant, mod.SAFETY_TEXT.minor, 'Knie, Unterer Rücken', 'Alter: unter 18 Jahre', 'Keine Sprünge bitte.', 'Vorhanden NUR: Kurzhanteln, Hantelbank, Widerstandsbänder', 'Kniebeugen (Langhantel) (Grund: Schmerzen', 'Hip Thrusts (Grund: Schmerzen']) {
    assert.ok(prompt.includes(must), `fehlt: ${must}`);
  }
});

// Geändert in Phase 2.1.1: Früher wurde eine gespeicherte Schwangerschaftsangabe bei „Mann“ still zu „nicht zutreffend“.
// Jetzt bleibt der Widerspruch sichtbar und muss im Fragebogen ausdrücklich aufgelöst werden.
test('Mann + gespeicherte Schwangerschaft/Geburt: kein stilles Überschreiben, Server meldet Widerspruch', () => {
  for (const phase of ['pregnant', 'postpartum']) {
    // Geändert in Phase 3.2: Widerspruch nur noch, wenn die gespeicherte Angabe in diesem Durchgang NICHT bestätigt wurde.
    const b = AI.buildRequest(wizard({ phase, confirmed: { ...ALL_CONFIRMED, pregnancy: false } }));
    assert.equal(b.profile.pregnancy, phase, 'alter Wert wird unverändert geschickt');
    const v = mod.validateTrainingRequest(b);
    assert.equal(v.ok, false);
    assert.equal(v.code, 'CONTRADICTION');
    // Ausdrücklich bestätigt: Geschlechtsfeld verwirft die Angabe nicht, Sicherheitstext kommt in den Prompt.
    const prompt = serverPrompt(AI.buildRequest(wizard({ phase })));
    assert.ok(prompt.includes(phase === 'pregnant' ? 'SCHWANGER' : 'Geburt in den letzten 12 Monaten: Beckenboden'));
    assert.ok(!prompt.includes('nicht zutreffend'));
  }
  // Nach ausdrücklicher Bestätigung „Ich bin ein Mann“ setzt der Fragebogen phase = 'not_applicable'
  const ok = AI.buildRequest(wizard({ phase: 'not_applicable' }));
  assert.equal(ok.profile.pregnancy, 'not_applicable');
  serverPrompt(ok);
  // „Nein“ (none) aus alten Antworten ist kein Widerspruch
  assert.equal(AI.buildRequest(wizard({ phase: 'none' })).profile.pregnancy, 'not_applicable');
});

test('fehlende Sicherheitsangaben werden als null geschickt und vom Server abgelehnt', () => {
  const b = AI.buildRequest(wizard({ sex: null, pains: undefined }));
  assert.equal(b.profile.sex, null);
  assert.equal(b.profile.pains, null);
  const v = mod.validateTrainingRequest(b);
  assert.equal(v.ok, false);
  assert.equal(v.code, 'MISSING_SAFETY_INFO');
});

test('👍 und 👎 (Schmerzen): 👎 wird verbindlicher Ausschluss, kein Widerspruch beim Server', () => {
  rate('Kniebeugen', 'down', 'Schmerzen / unangenehm', 2);
  rate('Bankdrücken', 'up', '', 1);
  const b = AI.buildRequest(wizard());
  assert.deepEqual(b.preferences.liked, ['Bankdrücken']);
  assert.deepEqual(b.exclusions, [{ name: 'Kniebeugen', category: 'pain' }]);
  assert.deepEqual(b.preferences.disliked, []);
  serverPrompt(b);
});

test('nur Körpergewicht: keine Heim-Ausstattung, Server nimmt an', () => {
  const b = AI.buildRequest(wizard({ equipment: 'bodyweight', home: ['db', 'bar'] }));
  assert.deepEqual(b.equipment, { location: 'bodyweight', home: [] });
  assert.match(serverPrompt(b), /Nur Körpergewicht, keinerlei Geräte/);
});
