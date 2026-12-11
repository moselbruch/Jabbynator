// Gemeinsame Testdaten
export const adult = () => ({
  kind: 'training', version: 2,
  profile: { sex: 'm', ageGroup: '30', pregnancy: 'not_applicable', pains: [] },
  confirmed: { sex: true, ageGroup: true, pregnancy: true, pains: true, equipment: true },
  training: { goal: 'muscle', focus: 'balanced', level: 'intermediate', days: ['Montag', 'Mittwoch', 'Freitag'], minutes: 60, cardio: 'after' },
  equipment: { location: 'gym', home: [] },
  exclusions: [],
  preferences: { liked: [], disliked: [] },
  wishes: '',
  known: ['Bankdrücken (Langhantel)', 'Latzug, breiter Griff'],
});
// Wie die App bis v1.65 die Anfrage geschickt hat (flache Wizard-Antworten + gekürzter Text)
export const legacyV165 = () => ({
  sex: 'f', age: '30', goal: 'muscle', focus: 'glutes', phase: 'none', level: 'beginner', days: ['Montag', 'Donnerstag'], minutes: 45,
  equipment: 'dumbbells', home: ['db', 'bench', 'band'], cardio: 'none', pains: ['knee'],
  extra: 'STRENG: Training zuhause. Vorhanden NUR: Kurzhanteln, Hantelbank, Widerstandsbänder. Person: Frau, 30–44 Jahre. Beschwerden: Knie (schonende Alternativen wählen)',
  known: ['Kurzhantel-Bankdrücken', 'Goblet Squats', 'Crunches'],
});
export const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
// Gültige Ernährungsplan-Anfrage (Version 2, wie in generate-plan-handler.test). P0.1b.1: Der KI-Aufrufpfad
// (Fehlerbehandlung, Tageslimit) wird über den unveränderten Ernährungspfad geprüft, weil Training jetzt gesperrt ist.
export const meal = () => ({ kind: 'meal', version: 2, profile: { sex: 'm', age: 30, height: 180, weight: 80, activity: 'sitting', sessions: 3, goal: 'keep' },
  safety: { pregnant: false, breastfeeding: false, bariatric: false, eatingDisorder: false, medical: false, confirmed: true },
  foodAllergy: false, diet: 'veg', meals: 4, effort: 'quick', extra: 'keine Pilze', targets: { kcal: 2200, protein: 140, carbs: 250, fat: 70 } });
