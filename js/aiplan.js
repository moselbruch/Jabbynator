// Trainingsplan per KI: kurzer Fragebogen → Edge Function "generate-plan" → Vorschau → übernehmen.
import { h, openSheet, closeSheet, toast, confirmSheet } from './ui.js';
import { state, save } from './store.js';
import * as S from './store.js';
import * as C from './cloud.js';

let rerender = () => {};
export const setRerender = (fn) => { rerender = fn; };

const GOALS = [['muscle', 'Muskelaufbau', 'Mehr Muskeln, sichtbare Form'], ['strength', 'Kraft', 'Schwerer heben, weniger Wiederholungen'], ['fatloss', 'Fett verlieren', 'Muskeln halten, Körperfett senken'], ['fitness', 'Fit & gesund', 'Allgemeine Fitness, Ausdauer']];
const LEVELS = [['beginner', 'Anfänger', 'unter 1 Jahr Training'], ['intermediate', 'Fortgeschritten', '1 bis 3 Jahre'], ['advanced', 'Erfahren', 'über 3 Jahre']];
const MINUTES = [[45, '45 Minuten'], [60, '60 Minuten'], [90, '90 Minuten']];
const EQUIP = [['gym', 'Fitnessstudio', 'Geräte, Kabelzug, Hanteln'], ['dumbbells', 'Zuhause mit Kurzhanteln', 'Kurzhanteln und Bank'], ['bodyweight', 'Nur Körpergewicht', 'evtl. Klimmzugstange']];

export function canUse() { return C.enabled && !!C.user; }

export function runPlanWizard() {
  if (!canUse()) return toast('Bitte zuerst anmelden.');
  const a = Object.assign({ goal: 'muscle', level: 'intermediate', days: ['Montag', 'Mittwoch', 'Freitag'], minutes: 60, equipment: 'gym', extra: '' }, state.aiPlanAnswers || {});
  const steps = [
    () => choice('Was ist dein Ziel?', GOALS, 'goal'),
    () => choice('Wie viel Trainingserfahrung hast du?', LEVELS, 'level'),
    weekdays,
    () => choice('Wie lange soll ein Training dauern?', MINUTES, 'minutes'),
    () => choice('Wo trainierst du?', EQUIP, 'equipment'),
    extra,
  ];
  let i = 0;
  const next = () => (i < steps.length ? steps[i++]() : generate(a));
  const header = (title, hint) => h('div', { class: 'stack' },
    h('div', { class: 'small muted' }, `Frage ${i} von ${steps.length}`), h('h2', {}, title), hint ? h('p', { class: 'small muted' }, hint) : null);
  function choice(title, opts, key) {
    openSheet('Plan mit KI', (close) => h('div', { class: 'stack' }, header(title),
      opts.map(([v, label, sub]) => h('button', { class: `btn block left choice ${a[key] === v ? 'sel' : ''}`, onclick: () => { a[key] = v; close(); next(); } },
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
  function extra() {
    openSheet('Plan mit KI', (close) => {
      const ta = h('textarea', { class: 'text-input', rows: 3, placeholder: 'z. B. Schwerpunkt Schultern, Knieprobleme, keine Kniebeugen' }, a.extra || '');
      return h('div', { class: 'stack' }, header('Gibt es Besonderheiten?', 'Optional: Schwerpunkt, Verletzungen, Lieblingsübungen.'), ta,
        h('button', { class: 'btn primary block big', onclick: () => { a.extra = ta.value.trim(); close(); next(); } }, '✨ Plan erstellen'));
    });
  }
  next();
}

async function generate(a) {
  state.aiPlanAnswers = a; save({ silent: true });
  openSheet('KI erstellt deinen Plan …', h('div', { class: 'stack center' }, h('div', { class: 'spinner' }),
    h('p', { class: 'muted small' }, 'Das dauert meist 30 bis 60 Sekunden. Lass die App dabei offen.')));
  try {
    const known = [...new Set(Object.values(state.exercises).map((e) => e.name))];
    const { data, error } = await C.client.functions.invoke('generate-plan', { body: { ...a, known } });
    if (error) {
      let msg = 'Die KI ist gerade nicht erreichbar.';
      try { const j = await error.context.json(); if (j.error) msg = j.error; } catch (e) { /* ignorieren */ }
      if (error.context && error.context.status === 404) msg = 'Die KI-Funktion „generate-plan“ ist noch nicht eingerichtet.';
      throw new Error(msg);
    }
    const plan = normalize(data);
    if (!plan.days.some((d) => !d.rest && d.exercises.length)) throw new Error('Die KI hat keinen brauchbaren Plan geliefert. Bitte nochmal versuchen.');
    closeSheet();
    preview(plan, a);
  } catch (e) {
    closeSheet();
    toast(e.message || 'Fehler beim Erstellen');
  }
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
