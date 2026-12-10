// Browser-Test des KI-Plan-Fragebogens (js/aiplan.js runPlanWizard) in Chromium, ohne Netz und ohne KI:
// Supabase ist eine Attrappe, functions.invoke speichert nur die Anfrage. Start: npm run test:ui
// Braucht Playwright + Chromium (nicht Teil von npm test).
import assert from 'node:assert/strict';
import { scenario, finish } from './harness.mjs';

const openWizard = (st) => { window.S.state.aiPlanAnswers = st; window.S.state.exercises = {}; window.AI.runPlanWizard(); };

// 1) Neuer Nutzer: keine Vorauswahl bei Alter, Schwangerschaft, Beschwerden, Heim-Ausstattung
await scenario('neuer Nutzer: keine Vorauswahl, Weiter erst nach Antippen, Bestätigungen gesendet', openWizard, null, async ({ tap, tapStart, title, selected, requests }) => {
  assert.match(await title(), /Mann oder eine Frau/); assert.deepEqual(await selected(), []);
  await tapStart('Frau');
  assert.match(await title(), /Wie alt/); assert.deepEqual(await selected(), [], 'Alter nicht vorausgewählt');
  await tapStart('30 bis 44');
  assert.match(await title(), /schwanger/); assert.deepEqual(await selected(), [], 'Schwangerschaft nicht vorausgewählt');
  await tapStart('Nein');
  await tapStart('Straffen'); await tapStart('Ausgewogen'); await tapStart('Anfänger');
  await tap('Weiter'); // Wochentage (Vorgabe Mo/Mi/Fr, nicht sicherheitsrelevant)
  await tapStart('45 Minuten');
  await tapStart('Zuhause');
  assert.match(await title(), /zuhause/); assert.deepEqual(await selected(), [], 'keine erfundene Ausstattung');
  await tap('Weiter');
  assert.match(await title(), /zuhause/, 'ohne Auswahl kein Weiter');
  await tapStart('Kurzhanteln'); await tap('Weiter');
  await tapStart('Kein Cardio');
  assert.match(await title(), /Beschwerden/); assert.deepEqual(await selected(), [], '„Keine Beschwerden“ nicht vorausgewählt');
  await tap('Weiter');
  assert.match(await title(), /Beschwerden/, 'ohne Antippen kein Weiter');
  await tap('Keine Beschwerden'); await tap('Weiter');
  await tapStart('Plan erstellen');
  await new Promise((r) => setTimeout(r, 300));
  const [b] = await requests();
  assert.deepEqual(b.confirmed, { sex: true, ageGroup: true, pregnancy: true, pains: true, equipment: true });
  assert.deepEqual(b.profile, { sex: 'f', ageGroup: '30', pregnancy: 'none', pains: [] });
  assert.deepEqual(b.equipment, { location: 'home', home: ['db'] });
});

// 2) Gespeicherte Antworten (alt, mit Mann + Schwangerschaft) → Rückfrage statt stillem Überschreiben
await scenario('Mann + gespeicherte Schwangerschaft: Rückfrage, dann „nicht zutreffend“', openWizard, { sex: 'm', age: '30', phase: 'pregnant', goal: 'muscle', focus: 'balanced', level: 'beginner', days: ['Montag'], minutes: 45, equipment: 'gym', cardio: 'none', pains: ['knee'], extra: '' }, async ({ tap, tapStart, title, selected, requests }) => {
  await tapStart('Mann');
  assert.deepEqual(await selected(), ['30 bis 44'], 'eigene gespeicherte Antwort wird nur angezeigt');
  await tapStart('30 bis 44');
  assert.match(await title(), /bestätigen/, 'Widerspruch wird nachgefragt');
  await tapStart('Nein, trifft nicht zu'); // Phase 3.2: neutrale Antwort statt „Ich bin ein Mann“ (Geschlecht ist kein Nachweis)
  await tapStart('Muskelaufbau'); await tapStart('Ausgewogen'); await tapStart('Anfänger'); await tap('Weiter'); await tapStart('45 Minuten');
  await tapStart('Fitnessstudio'); await tapStart('Kein Cardio');
  assert.deepEqual(await selected(), ['Knie✓'], 'gespeicherte Beschwerde angezeigt');
  await tap('Weiter'); // angezeigte Beschwerde mit Weiter bestätigt
  await tapStart('Plan erstellen');
  await new Promise((r) => setTimeout(r, 300));
  const [b] = await requests();
  assert.equal(b.profile.pregnancy, 'not_applicable');
  assert.deepEqual(b.profile.pains, ['knee']);
  assert.equal(b.confirmed.pains, true);
});

// 3) „Angaben korrigieren“ beim Widerspruch führt zur ersten Frage zurück
await scenario('Widerspruch: „Angaben korrigieren“ startet von vorn', openWizard, { sex: 'm', age: '30', phase: 'postpartum' }, async ({ tapStart, title }) => {
  await tapStart('Mann'); await tapStart('30 bis 44');
  await tapStart('Angaben korrigieren');
  assert.match(await title(), /Mann oder eine Frau/);
});

const failed = await finish();
process.exit(failed ? 1 : 0);
