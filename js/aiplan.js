// Trainingsplan per KI: kurzer Fragebogen → Edge Function "generate-plan" → Vorschau → übernehmen.
import { h, openSheet, closeSheet, toast, confirmSheet } from './ui.js';
import { state, save } from './store.js';
import * as S from './store.js';
import * as C from './cloud.js';
import { fillDemos, demoId } from './demos.js';
import * as CAT from './catalog.js';
import * as HC from './health-consistency.js';
import * as F from './nutrition.js';

let rerender = () => {};
export const setRerender = (fn) => { rerender = fn; };

const SEX = [['m', 'Mann'], ['f', 'Frau']];
const AGES = [['u18', 'Unter 18'], ['18', '18 bis 29'], ['30', '30 bis 44'], ['45', '45 bis 59'], ['60', '60 oder älter']];
const GOALS_M = [['muscle', 'Muskelaufbau', 'Mehr Muskeln, sichtbare Form'], ['strength', 'Kraft', 'Schwerer heben, weniger Wiederholungen'], ['fatloss', 'Fett verlieren', 'Muskeln halten, Körperfett senken'], ['fitness', 'Fit & gesund', 'Allgemeine Fitness, Ausdauer']];
const GOALS_F = [['tone', 'Straffen & formen', 'Definierter Körper, Muskeln aufbauen'], ['fatloss', 'Abnehmen', 'Körperfett senken, Muskeln halten'], ['strength', 'Kraft', 'Stärker werden'], ['fitness', 'Fit & gesund', 'Allgemeine Fitness, Ausdauer']];
const FOCUS_M = [['balanced', 'Ausgewogen', 'Ganzer Körper gleichmäßig'], ['chest_arms', 'Brust & Arme'], ['vshape', 'Rücken & Schultern', 'Breites Kreuz, V-Form'], ['legs', 'Beine']];
const FOCUS_F = [['balanced', 'Ausgewogen', 'Ganzer Körper gleichmäßig'], ['glutes', 'Po & Beine'], ['core', 'Bauch & Taille'], ['upper', 'Oberkörper & Haltung', 'Arme, Rücken, Schultern']];
const PHASE_F = [['none', 'Nein'], ['pregnant', 'Ich bin schwanger'], ['postpartum', 'Geburt in den letzten 12 Monaten']];
const LEVELS = [['beginner', 'Anfänger', 'unter 1 Jahr Training'], ['intermediate', 'Fortgeschritten', '1 bis 3 Jahre'], ['advanced', 'Erfahren', 'über 3 Jahre']];
const MINUTES = [[30, '30 Minuten'], [45, '45 Minuten'], [60, '60 Minuten'], [90, '90 Minuten']];
const EQUIP = [['gym', 'Fitnessstudio', 'Geräte, Kabelzug, Hanteln'], ['dumbbells', 'Zuhause', 'Du wählst gleich aus, was du da hast'], ['bodyweight', 'Nur Körpergewicht', 'Ganz ohne Geräte']];
const CARDIO = [['none', 'Kein Cardio'], ['after', 'Kurz nach dem Krafttraining', '10 bis 20 Minuten'], ['days', 'Eigene Cardio-Einheiten', 'z. B. Laufband, Rad, Schwimmen']];
const PAINS = [['knee', 'Knie'], ['back', 'Unterer Rücken'], ['shoulder', 'Schulter'], ['elbow', 'Ellbogen / Handgelenk'], ['hip', 'Hüfte'], ['neck', 'Nacken']];

export function canUse() { return C.enabled && !!C.user; }

// Feste Gründe der Übungsbewertung (👎). Kategorie = Schlüssel; nur diese Auswahl wird ausgewertet, nie der Freitext.
// pain und forbidden sind verbindliche Ausschlüsse, alles andere gewöhnliche Präferenzen.
export const FB_REASONS = [
  ['equipment', 'Gerät fehlt / nicht verfügbar'], ['pain', 'Schmerzen / unangenehm'], ['forbidden', 'Darf ich nicht machen'],
  ['dislike', 'Mag ich nicht'], ['too_hard', 'Zu schwer'], ['too_easy', 'Zu leicht'], ['technique', 'Technik unklar'],
];
export const EXCLUSION_KEYS = ['pain', 'forbidden'];
/**
 * Kategorie einer 👎-Bewertung. Neu (ab v1.67): feedback.reason = Schlüssel aus FB_REASONS.
 * Alt (bis v1.66): nur feedback.why – zählt nur, wenn es exakt einer festen Auswahl entspricht.
 * Eigener Text (ältere Daten: hat die Auswahl überschrieben) ist nicht sicher einzuordnen → 'unclassified'.
 */
export function feedbackCategory(fb) {
  if (!fb || fb.v !== 'down') return null;
  if (typeof fb.reason === 'string' && FB_REASONS.some(([k]) => k === fb.reason)) return fb.reason;
  const hit = FB_REASONS.find(([, label]) => label === String(fb.why || '').trim());
  return hit ? hit[0] : 'unclassified';
}
const reasonLabel = (k) => (FB_REASONS.find(([x]) => x === k) || [])[1] || '';

export function runPlanWizard() {
  if (!canUse()) return toast('Bitte zuerst anmelden.');
  // Sicherheitsangaben (Alter, Schwangerschaft/Geburt, Beschwerden) haben keine Vorgabe mehr. Gespeicherte Antworten
  // werden nur angezeigt; bestätigt ist eine Angabe erst, wenn sie in diesem Durchgang angetippt wurde (a.confirmed).
  const a = Object.assign({ sex: null, age: null, goal: 'muscle', focus: 'balanced', phase: null, level: 'intermediate', days: ['Montag', 'Mittwoch', 'Freitag'], minutes: 60, equipment: 'gym', cardio: 'after', pains: [], extra: '' }, state.aiPlanAnswers || {});
  if (!Array.isArray(a.pains)) a.pains = [];
  a.confirmed = {};
  const CONFIRM_KEY = { sex: 'sex', age: 'ageGroup', phase: 'pregnancy' };
  const isF = () => a.sex === 'f';
  F.healthCheck(); // frühere Hinweise ins Protokoll übernehmen
  // Angaben aus dem Bedarfsrechner (nur lesen): Schwangerschaft und genaues Alter
  const nutri = () => (state.nutrition && state.nutrition.profile) || null;
  const nutriPregnant = () => { const pr = nutri(); return !!(pr && pr.safety && pr.safety.pregnant === true); };
  const PHASE_STEP = { when: () => a.sex !== 'm', run: () => choice('Bist du schwanger oder hattest du kürzlich eine Geburt?', PHASE_F, 'phase', 'Dann plant die KI besonders schonend. Sprich das Training bitte mit deiner Ärztin oder Hebamme ab.') };
  const SEXC_STEP = { when: () => a.sex === 'm' && (a.phase === 'pregnant' || a.phase === 'postpartum' || nutriPregnant()), run: sexConflict };
  const steps = [
    { run: () => choice('Bist du ein Mann oder eine Frau?', SEX, 'sex', 'Damit Übungsauswahl und Schwerpunkte passen.') },
    { run: () => choice('Wie alt bist du?', AGES, 'age') },
    { when: ageConflict, run: ageCheck },
    PHASE_STEP,
    // Das Geschlechtsfeld ist kein Nachweis: Gibt es eine gespeicherte Schwangerschaft/Geburt (hier oder im
    // Bedarfsrechner), wird auch bei „Mann“ gezielt nachgefragt statt die Angabe zu verwerfen.
    SEXC_STEP,
    { when: pregConflict, run: pregnancyCheck },
    { run: () => choice('Was ist dein Ziel?', isF() ? GOALS_F : GOALS_M, 'goal') },
    { run: () => choice('Worauf soll der Schwerpunkt liegen?', isF() ? FOCUS_F : FOCUS_M, 'focus') },
    { run: () => choice('Wie viel Trainingserfahrung hast du?', LEVELS, 'level') },
    { run: weekdays },
    { run: () => choice('Wie lange soll ein Training dauern?', MINUTES, 'minutes') },
    { run: () => choice('Wo trainierst du?', EQUIP, 'equipment') },
    { when: () => a.equipment === 'dumbbells', run: homeEquip },
    { run: () => choice('Möchtest du Cardio im Plan?', CARDIO, 'cardio') },
    { run: pains },
    { run: extra },
  ];
  let i = 0; let q = 0;
  const total = () => steps.filter((st) => !st.when || st.when()).length;
  const next = () => {
    while (i < steps.length) { const st = steps[i++]; if (!st.when || st.when()) { q++; return st.run(); } }
    return generate(a);
  };
  const header = (title, hint) => h('div', { class: 'stack' },
    h('div', { class: 'small muted' }, `Frage ${q} von ${total()}`), h('h2', {}, title), hint ? h('p', { class: 'small muted' }, hint) : null);
  function choice(title, opts, key, hint) {
    if (!opts.some(([v]) => v === a[key])) a[key] = null;
    openSheet('Plan mit KI', (close) => h('div', { class: 'stack' }, header(title, hint),
      opts.map(([v, label, sub]) => h('button', { class: `btn block left choice ${a[key] === v ? 'sel' : ''}`, onclick: () => {
        a[key] = v;
        if (CONFIRM_KEY[key]) a.confirmed[CONFIRM_KEY[key]] = true;
        if (key === 'equipment') { if (v === 'dumbbells') delete a.confirmed.equipment; else a.confirmed.equipment = true; }
        close(); next();
      } },
        h('span', { class: 'grow' }, h('div', {}, label), sub ? h('div', { class: 'small muted' }, sub) : null)))));
  }
  function weekdays() {
    openSheet('Plan mit KI', (close) => {
      const wrap = h('div', { class: 'wd-pick' });
      const draw = () => wrap.replaceChildren(...S.WEEKDAYS.map((wd) => h('button', {
        class: `btn ${a.days.includes(wd) ? 'primary' : ''}`,
        onclick: () => { a.days = a.days.includes(wd) ? a.days.filter((x) => x !== wd) : S.WEEKDAYS.filter((x) => x === wd || a.days.includes(x)); draw(); },
      }, wd.slice(0, 2))));
      draw();
      return h('div', { class: 'stack' }, header('An welchen Tagen willst du trainieren?', 'Tippe die Tage an. Die anderen Tage werden Ruhetage.'), wrap,
        h('button', { class: 'btn primary block', onclick: () => { if (!a.days.length) return toast('Bitte mindestens einen Tag wählen'); close(); next(); } }, 'Weiter'));
    });
  }
  function homeEquip() {
    // Keine Vorauswahl erfinden: ohne gespeicherte Liste ist nichts ausgewählt. „Nichts davon“ muss angetippt werden.
    let list = Array.isArray(a.home) ? a.home.filter((v) => CAT.HOME_EQUIP.some(([k]) => k === v)) : [];
    let noneTapped = false;
    openSheet('Plan mit KI', (close) => {
      const wrap = h('div', { class: 'stack' });
      const draw = () => wrap.replaceChildren(
        ...CAT.HOME_EQUIP.map(([v, label]) => h('button', { class: `btn block left choice ${list.includes(v) ? 'sel' : ''}`, onclick: () => { list = list.includes(v) ? list.filter((x) => x !== v) : [...list, v]; noneTapped = false; draw(); } },
          h('span', { class: 'grow' }, label), list.includes(v) ? '✓' : '')),
        h('button', { class: `btn block left choice ${noneTapped ? 'sel' : ''}`, onclick: () => { list = []; noneTapped = true; draw(); } }, 'Nichts davon'));
      draw();
      return h('div', { class: 'stack' }, header('Was hast du zuhause?', 'Tippe alles an, was du hast, oder „Nichts davon“. Die KI nimmt nur Übungen, die damit gehen. Übungen mit dem eigenen Körpergewicht sind immer möglich.'), wrap,
        h('button', { class: 'btn primary block', onclick: () => {
          if (!list.length && !noneTapped) return toast('Bitte wähle deine Geräte oder „Nichts davon“.');
          a.home = list.slice(); a.confirmed.equipment = true; close(); next();
        } }, 'Weiter'));
    });
  }
  function sexConflict() {
    openSheet('Plan mit KI', (close) => h('div', { class: 'stack', 'data-code': 'PREGNANCY_RECONFIRM' },
      header('Bitte kurz bestätigen', nutriPregnant() && a.phase !== 'pregnant' && a.phase !== 'postpartum'
        ? 'Im Bedarfsrechner hast du eine Schwangerschaft angegeben. Trifft das aktuell zu?'
        : 'In deinen früheren Antworten ist eine Schwangerschaft oder Geburt gespeichert. Trifft das aktuell zu?'),
      [['pregnant', 'Ich bin schwanger'], ['postpartum', 'Geburt in den letzten 12 Monaten'], ['not_applicable', 'Nein, trifft nicht zu']].map(([v, label]) =>
        h('button', { class: 'btn block left choice', 'data-v': v, onclick: () => { a.phase = v; a.confirmed.pregnancy = true; close(); next(); } }, label)),
      h('button', { class: 'btn block left choice', onclick: () => { a.sex = null; a.confirmed = {}; i = 0; q = 0; close(); next(); } },
        h('span', { class: 'grow' }, h('div', {}, 'Angaben korrigieren'), h('div', { class: 'small muted' }, 'Zurück zur ersten Frage.')))));
  }
  // Abgleich mit dem Bedarfsrechner: Widerspruch → gezielte Rückfrage. Geändert wird nur, was die Person ausdrücklich wählt.
  function ask(title, text, options) {
    openSheet('Plan mit KI', (close) => h('div', { class: 'stack reconfirm', 'data-topic': title }, header('Bitte kurz bestätigen', text),
      options.map(([label, sub, fn]) => h('button', { class: 'btn block left choice', onclick: () => { close(); fn(); } },
        h('span', { class: 'grow' }, h('div', {}, label), sub ? h('div', { class: 'small muted' }, sub) : null)))));
  }
  function nutriAge() { const pr = nutri(); return pr && Number.isInteger(pr.age) ? pr.age : null; }
  function ageConflict() { const age = nutriAge(); return age != null && !!a.age && HC.ageGroupOf(age) !== String(a.age); }
  function nutriPreg() { const pr = nutri(); return pr && pr.safety && typeof pr.safety.pregnant === 'boolean' ? pr.safety.pregnant : null; }
  function pregConflict() { const np = nutriPreg(); return (a.phase === 'pregnant' && np === false) || ((a.phase === 'none' || a.phase === 'not_applicable') && np === true); }
  function backToPregnancy() {
    a.phase = null; delete a.confirmed.pregnancy;
    i = steps.indexOf(a.sex === 'm' ? SEXC_STEP : PHASE_STEP);
    q = steps.slice(0, i).filter((st) => !st.when || st.when()).length;
    next();
  }
  function ageCheck() {
    const age = nutriAge();
    const label = (AGES.find(([v]) => v === a.age) || [])[1] || a.age;
    ask('Alter', `Im Bedarfsrechner steht Alter ${age}, hier hast du „${label}“ gewählt. Was stimmt?`, [
      [`„${label}“ stimmt`, 'Bitte aktualisiere dein Alter später auch im Bedarfsrechner. Bis dahin erstellt die KI keinen Ernährungsplan.', () => next()],
      [`${age} stimmt`, `Altersgruppe „${HC.AGE_GROUP_LABELS[HC.ageGroupOf(age)]}“ wird übernommen.`, () => { a.age = HC.ageGroupOf(age); a.confirmed.ageGroup = true; next(); }],
    ]);
  }
  function pregnancyCheck() {
    const nuPreg = nutriPreg();
    if (a.phase === 'pregnant' && nuPreg === false) {
      return ask('Schwangerschaft', 'Im Bedarfsrechner hast du keine Schwangerschaft angegeben, hier schon. Was stimmt aktuell?', [
        ['Ich bin schwanger', 'Wird auch im Bedarfsrechner vermerkt. Automatische Ernährungsziele gibt es dann nicht.', () => { F.setSafetyFlag('pregnant', true); next(); }],
        ['Ich bin nicht schwanger', 'Zurück zur Frage.', backToPregnancy],
      ]);
    }
    if ((a.phase === 'none' || a.phase === 'not_applicable') && nuPreg === true) {
      return ask('Schwangerschaft', 'Im Bedarfsrechner hast du eine Schwangerschaft angegeben, hier nicht. Was stimmt aktuell?', [
        ['Ich bin schwanger', null, () => { a.phase = 'pregnant'; a.confirmed.pregnancy = true; next(); }],
        ['Ich bin nicht (mehr) schwanger', 'Wird auch im Bedarfsrechner geändert. Bitte berechne deinen Bedarf danach neu.', () => { F.setSafetyFlag('pregnant', false); next(); }],
      ]);
    }
    next();
  }
  function pains() {
    // „Keine Beschwerden“ ist nicht mehr vorausgewählt: Weiter erst nach Antippen von „Keine Beschwerden“
    // oder mit mindestens einer angezeigten Beschwerde.
    let noneTapped = false;
    openSheet('Plan mit KI', (close) => {
      const wrap = h('div', { class: 'stack' });
      const draw = () => wrap.replaceChildren(
        h('button', { class: `btn block left choice ${noneTapped ? 'sel' : ''}`, onclick: () => { a.pains = []; noneTapped = true; draw(); } }, 'Keine Beschwerden'),
        ...PAINS.map(([v, label]) => h('button', { class: `btn block left choice ${a.pains.includes(v) ? 'sel' : ''}`, onclick: () => { a.pains = a.pains.includes(v) ? a.pains.filter((x) => x !== v) : [...a.pains, v]; noneTapped = false; draw(); } },
          h('span', { class: 'grow' }, label), a.pains.includes(v) ? '✓' : '')));
      draw();
      return h('div', { class: 'stack' }, header('Hast du Beschwerden oder alte Verletzungen?', 'Mehrere möglich. Die KI wählt dann schonende Übungen.'), wrap,
        h('button', { class: 'btn primary block', onclick: () => {
          if (!a.pains.length && !noneTapped) return toast('Bitte wähle „Keine Beschwerden“ oder deine Beschwerden.');
          a.confirmed.pains = true; close(); next();
        } }, 'Weiter'));
    });
  }
  function extra() {
    openSheet('Plan mit KI', (close) => {
      const ta = h('textarea', { class: 'text-input', rows: 3, maxlength: LIMITS.wishes, placeholder: 'z. B. Lieblingsübungen, keine Kniebeugen, Wettkampf im Mai' }, a.extra || '');
      return h('div', { class: 'stack' }, header('Sonst noch etwas?', 'Optional: Lieblingsübungen, Übungen, die du nicht magst, besondere Ziele.'), ta,
        h('button', { class: 'btn primary block big', onclick: () => { a.extra = ta.value.trim(); close(); next(); } }, '✨ Plan erstellen'));
    });
  }
  next();
}

// Vorhandene Geräte: null = Studio (alles), [] = keine, Liste = zuhause. undefined = unklar → kein Plan, nichts raten.
const LOCATION = { gym: 'gym', dumbbells: 'home', bodyweight: 'bodyweight' };
const haveOf = (a) => (a.equipment === 'gym' ? null : a.equipment === 'bodyweight' ? [] : a.equipment === 'dumbbells' && Array.isArray(a.home) ? a.home : undefined);

const disliked = () => Object.values(state.exercises).filter((e) => e.feedback && e.feedback.v === 'down');
const excludedList = () => disliked().filter((e) => EXCLUSION_KEYS.includes(feedbackCategory(e.feedback)));
const ordinaryDisliked = () => disliked().filter((e) => !EXCLUSION_KEYS.includes(feedbackCategory(e.feedback)));
const liked = () => Object.values(state.exercises).filter((e) => e.feedback && e.feedback.v === 'up');
const newestFirst = (list) => list.slice().sort((x, y) => (y.feedback.at || 0) - (x.feedback.at || 0));

// Grenzen wie in der Edge Function generate-plan (LIMITS)
export const LIMITS = { wishes: 600, name: 80, reason: 120, liked: 40, disliked: 40, known: 120, exclusions: 200 };

/**
 * Anfrage für die Edge Function generate-plan (Version 2): alle Angaben strukturiert.
 * Sicherheitsangaben (Geschlecht, Alter, Schwangerschaft, Beschwerden) werden nie gekürzt;
 * begrenzt werden nur Freitext, Bewertungen und Übungsliste. Den Prompt baut der Server.
 */
export function buildRequest(a, known = []) {
  // Ort: fehlend bleibt null, unbekannte Werte gehen unverändert an den Server (wird dort abgelehnt) – nie „zuhause“ raten.
  const location = a.equipment == null ? null : (LOCATION[a.equipment] ?? String(a.equipment));
  // Verbindliche Ausschlüsse vollständig (keine 40er-Grenze); gewöhnliche 👎: nicht einordenbare zuerst, dann neueste.
  const excl = excludedList();
  const ordinary = newestFirst(ordinaryDisliked());
  const no = [...ordinary.filter((e) => feedbackCategory(e.feedback) === 'unclassified'), ...ordinary.filter((e) => feedbackCategory(e.feedback) !== 'unclassified')].slice(0, LIMITS.disliked);
  const noNames = new Set([...excl, ...disliked()].map((e) => e.name.toLowerCase()));
  const yes = newestFirst(liked()).filter((e) => !noNames.has(e.name.toLowerCase())).slice(0, LIMITS.liked);
  const c = a.confirmed || {};
  // Mann + gespeicherte Schwangerschaft/Geburt: Wert unverändert schicken (Server meldet Widerspruch), nicht still ändern.
  const stalePhase = a.phase === 'pregnant' || a.phase === 'postpartum';
  return {
    kind: 'training',
    version: 2,
    profile: {
      sex: a.sex ?? null,
      ageGroup: a.age ?? null,
      pregnancy: a.sex === 'm' ? (stalePhase ? a.phase : 'not_applicable') : (a.phase ?? null),
      pains: Array.isArray(a.pains) ? a.pains.slice() : null,
    },
    // true nur, wenn die Angabe in diesem Fragebogen-Durchgang angetippt wurde (siehe runPlanWizard).
    confirmed: { sex: c.sex === true, ageGroup: c.ageGroup === true, pregnancy: c.pregnancy === true, pains: c.pains === true, equipment: c.equipment === true },
    training: { goal: a.goal ?? null, focus: a.focus ?? null, level: a.level ?? null, days: Array.isArray(a.days) ? a.days.slice() : null, minutes: a.minutes ?? null, cardio: a.cardio ?? null },
    equipment: { location, home: location === 'home' ? (Array.isArray(a.home) ? a.home.slice() : null) : [] },
    exclusions: excl.map((e) => ({ name: e.name.slice(0, LIMITS.name), category: feedbackCategory(e.feedback) })),
    preferences: {
      liked: yes.map((e) => e.name.slice(0, LIMITS.name)),
      disliked: no.map((e) => {
        const cat = feedbackCategory(e.feedback);
        const reason = e.feedback.note || reasonLabel(e.feedback.reason) || e.feedback.why || '';
        return { name: e.name.slice(0, LIMITS.name), reason: String(reason).slice(0, LIMITS.reason), category: cat };
      }),
    },
    wishes: String(a.extra || '').slice(0, LIMITS.wishes),
    known: known.map((n) => String(n).slice(0, LIMITS.name)).slice(0, LIMITS.known),
  };
}

async function generate(a) {
  const { confirmed, ...keep } = a; // Bestätigungen gelten nur für diesen Durchgang und werden nicht gespeichert
  state.aiPlanAnswers = keep; save({ silent: true });
  const have = haveOf(a);
  if (have === undefined) return toast('Bitte beantworte die Fragen zur Ausstattung noch einmal.');
  openSheet('KI erstellt deinen Plan …', h('div', { class: 'stack center' }, h('div', { class: 'spinner' }),
    h('p', { class: 'muted small' }, 'Das dauert meist 30 bis 60 Sekunden. Lass die App dabei offen.')));
  try {
    const no = new Set(disliked().map((e) => e.name.toLowerCase()));
    const known = (have ? CAT.CATALOG.filter((c) => CAT.fits(c.nr, have)).map((c) => c.name) : [...new Set([...liked(), ...Object.values(state.exercises)].map((e) => e.name))]).filter((n) => !no.has(n.toLowerCase()));
    const { data, error } = await C.client.functions.invoke('generate-plan', { body: buildRequest(a, known) });
    if (error) {
      let msg = 'Die KI ist gerade nicht erreichbar.';
      try {
        const j = await error.context.json();
        if (j.error) msg = j.error;
        if (j.details && j.details.length && j.code !== 'MISSING_SAFETY_INFO' && j.code !== 'CLIENT_OUTDATED') msg += ` (${j.details[0].message})`;
        // Alte Server-Funktion kennt das neue Format noch nicht
        if (!j.code && /mindestens einen Trainingstag/.test(j.error || '')) msg = 'Die KI-Funktion „generate-plan“ muss noch aktualisiert werden.';
      } catch (e) { /* ignorieren */ }
      if (error.context && error.context.status === 404) msg = 'Die KI-Funktion „generate-plan“ ist noch nicht eingerichtet.';
      throw new Error(msg);
    }
    const plan = fitPlan(normalize(data), have);
    if (!plan.days.some((d) => !d.rest && d.exercises.length)) throw new Error('Die KI hat keinen brauchbaren Plan geliefert. Bitte nochmal versuchen.');
    closeSheet();
    preview(plan, a);
  } catch (e) {
    closeSheet();
    toast(e.message || 'Fehler beim Erstellen');
  }
}

// Übungen, die mit der Ausstattung nicht gehen, gegen passende AZM-Übungen derselben Muskelgruppe tauschen.
const NEEDS_GYM = /maschine|gerät|kabel|latzug|latziehen|multipresse|smith|beinpresse|beinstrecker|beinbeuger|butterfly|pec.?deck|hackenschmidt|t-bar|face.?pull/i;
const GUESS = [[/brust|bank|fliegend|liegestütz|push/i, 'brust'], [/ruder|zug|klimm|lat|rücken|kreuzheb/i, 'ruecken'], [/schulter|seitheb|frontheb|press|shrug|nacken/i, 'schultern'],
  [/curl|bizeps|trizeps|dip|kickback|french/i, 'arme'], [/knie|squat|bein|ausfall|lunge|hüft|glute|po|wade|step/i, 'beine'], [/bauch|crunch|plank|twist|stütz/i, 'bauch'], [/lauf|rad|cardio|seil|ruderger/i, 'cardio']];
function fitPlan(plan, have) {
  const noNames = new Set(disliked().map((e) => e.name.toLowerCase()));
  const noNrs = new Set(disliked().map((e) => { const id = demoId(e); return id && id.startsWith('azm:') ? id.slice(4) : null; }).filter(Boolean));
  if (!have && !noNames.size) return plan;
  let changed = 0;
  for (const d of plan.days) {
    const used = new Set();
    const orig = new Set(d.exercises.map((x) => { const id = demoId({ name: x.name }); return id && id.startsWith('azm:') ? id.slice(4) : null; }).filter(Boolean));
    const out = [];
    for (const x of d.exercises) {
      const id = demoId({ name: x.name });
      const nr = id && id.startsWith('azm:') ? id.slice(4) : null;
      const c = nr && CAT.byNr(nr);
      const bad = noNames.has(x.name.toLowerCase()) || (nr && noNrs.has(nr));
      const ok = bad ? false : c ? CAT.fits(nr, have) : !have ? true : !NEEDS_GYM.test(x.name) && !(/klimmz|pull.?up|chin/i.test(x.name) && !have.includes('bar')) && !(/langhantel|sz-|sz /i.test(x.name) && !have.includes('bb'));
      if (ok) { if (nr && used.has(nr)) continue; if (nr) used.add(nr); out.push(x); continue; }
      const group = c ? c.group : (GUESS.find(([re]) => re.test(x.name)) || [])[1];
      const pool = CAT.CATALOG.filter((k) => CAT.fits(k.nr, have) && !noNrs.has(k.nr) && !noNames.has(k.name.toLowerCase()) && !used.has(k.nr) && !orig.has(k.nr) && k.group === group);
      const rep = (c && pool.find((k) => k.sub === c.sub)) || pool[0];
      changed++;
      if (!rep) continue;
      used.add(rep.nr);
      const targets = rep.type === x.type ? x.targets : rep.type === 'cardio' ? ['20-30 Min'] : rep.type === 'reps' ? ['12-15', '12-15', '12-15'] : x.targets;
      out.push({ ...x, name: rep.name, type: rep.type, targets, note: `Statt „${x.name}“ (${bad ? 'du hast 👎 gegeben' : 'passt zu deiner Ausstattung'}). ${x.note || ''}`.trim().slice(0, 200) });
    }
    d.exercises = out;
  }
  plan.adjusted = changed;
  return plan;
}

function normalize(data) {
  const byDay = {};
  (data.days || []).forEach((d) => { if (d && S.WEEKDAYS.includes(d.weekday)) byDay[d.weekday] = d; });
  const days = S.WEEKDAYS.map((wd) => {
    const d = byDay[wd];
    if (!d || d.rest || !(d.exercises || []).length) return { weekday: wd, rest: true, name: 'Ruhetag', exercises: [] };
    return {
      weekday: wd, rest: false, name: String(d.name || 'Training').slice(0, 60),
      exercises: d.exercises.filter((x) => x && x.name).slice(0, 14).map((x) => ({
        name: String(x.name).trim().slice(0, 80),
        type: ['weight', 'reps', 'cardio'].includes(x.type) ? x.type : 'weight',
        targets: (x.targets || []).slice(0, 8).map((t) => (/^\d+$/.test(String(t).trim()) ? Number(t) : String(t).trim())).filter((t) => t !== ''),
        rest: Math.min(Math.max(Math.round(Number(x.rest_seconds) || 90), 30), 300),
        note: String(x.note || '').slice(0, 200),
      })).map((x) => ({ ...x, targets: x.targets.length ? x.targets : x.type === 'cardio' ? ['20-30 Min'] : [12, 10, 8] })),
    };
  });
  return { name: String(data.name || 'KI-Plan'), summary: String(data.summary || ''), tips: String(data.tips || ''), days };
}

function preview(plan, a) {
  openSheet(plan.name, (close) => h('div', { class: 'stack' },
    plan.summary && h('p', { class: 'small' }, plan.summary),
    plan.adjusted ? h('p', { class: 'small ok' }, `✓ ${plan.adjusted} Übung${plan.adjusted > 1 ? 'en' : ''} an deine Ausstattung und dein Feedback angepasst.`) : null,
    plan.days.map((d) => h('div', { class: `card inner stack ${d.rest ? 'muted' : ''}` },
      h('div', { class: 'row between' }, h('strong', {}, d.weekday), h('span', { class: 'small muted' }, d.rest ? 'Ruhetag' : d.name)),
      d.exercises.map((x) => h('div', { class: 'day-ex' }, h('div', {}, x.name),
        h('div', { class: 'muted small' }, x.type === 'cardio' ? x.targets.join(' ') : `${x.targets.length} Sätze · ${x.targets.join(' / ')} · ${x.rest} s Pause`),
        x.note ? h('div', { class: 'muted small' }, x.note) : null)))),
    plan.tips && h('p', { class: 'small muted' }, '💡 ', plan.tips),
    h('button', { class: 'btn primary block big', onclick: () => {
      const doIt = () => { apply(plan); close(); toast('Neuer Plan übernommen'); location.hash = '#/plan'; rerender(); };
      if (state.setupDone && state.days.some((d) => d.items.length)) {
        confirmSheet('Plan ersetzen?', 'Dein aktueller Plan wird ersetzt. Dein Trainingsverlauf bleibt erhalten, und du kannst den alten Plan im Trainingsplan wiederherstellen.', 'Ersetzen', doIt);
      } else doIt();
    } }, 'Plan übernehmen'),
    h('button', { class: 'btn block', onclick: () => { close(); generate(a); } }, '↻ Neu erstellen'),
    h('p', { class: 'small muted' }, 'Von einer KI erstellt. Höre auf deinen Körper und frag bei Beschwerden einen Arzt.')));
}

function apply(plan) {
  if (state.days && state.days.length) state.planBackup = { days: state.days, week: state.week, at: Date.now() };
  const days = [];
  const week = [];
  for (const d of plan.days) {
    if (d.rest) { week.push(null); continue; }
    const day = { id: S.uid(), name: d.name, rest: false, items: [] };
    for (const x of d.exercises) {
      const isNew = !Object.values(state.exercises).some((e) => e.name.toLowerCase() === x.name.toLowerCase());
      const step = /kurzhantel|\bkh\b|dumbbell/i.test(x.name) ? 1 : 2.5;
      const e = S.addExercise(x.name, x.type, step);
      if (isNew) { e.rest = x.rest; if (x.note) e.note = x.note; }
      day.items.push({ exId: e.id, optional: false, targets: x.targets });
    }
    days.push(day);
    week.push(day.id);
  }
  state.days = days;
  state.week = week;
  state.setupDone = true;
  save();
  fillDemos(Object.values(state.exercises));
}

export function restoreBackup() {
  const b = state.planBackup;
  if (!b) return;
  confirmSheet('Vorherigen Plan wiederherstellen?', 'Der aktuelle Plan wird dabei gesichert, du kannst also zurückwechseln.', 'Wiederherstellen', () => {
    const cur = { days: state.days, week: state.week, at: Date.now() };
    state.days = b.days; state.week = b.week; state.planBackup = cur;
    save(); rerender(); toast('Plan wiederhergestellt');
  });
}

// Für Tests: Vorschau direkt aus einer KI-Antwort öffnen.
export const previewFromData = (data) => preview(normalize(data), {});
export const _fit = (data, have) => fitPlan(normalize(data), have);
export const PAIN_KEYS = PAINS.map(([k]) => k);
