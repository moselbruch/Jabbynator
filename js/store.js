// Datenhaltung: alles liegt lokal auf dem Gerät (localStorage) und ist so aufgebaut,
// dass es später mit einem Konto synchronisiert werden kann (IDs + Zeitstempel).
import { buildTemplate, buildSuppTemplate } from './template.js';

const LEGACY_KEY = 'jabbynator.v1';
let KEY = LEGACY_KEY;
const listeners = [];
export const onSave = (fn) => listeners.push(fn);

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export const dayKey = (d = new Date()) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
export const daysBetween = (a, b) => {
  const da = new Date(dayKey(a) + 'T12:00:00');
  const db = new Date(dayKey(b) + 'T12:00:00');
  return Math.round((db - da) / 86400000);
};

function empty() {
  return {
    version: 1,
    setupDone: false,
    profile: { name: '' },
    exercises: {},
    days: [],
    sessions: [],
    active: null,
    bodyweight: [],
    measures: [],
    supps: [],
    suppLog: {},
    settings: { defaultRest: 90, remindMorning: '08:00', remindEvening: '21:00' },
    updatedAt: Date.now(),
  };
}

export let state = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return Object.assign(empty(), JSON.parse(raw));
  } catch (e) {
    console.error(e);
  }
  return empty();
}

export function save({ silent = false } = {}) {
  if (!silent) state.updatedAt = Date.now();
  localStorage.setItem(KEY, JSON.stringify(state));
  if (!silent) listeners.forEach((fn) => fn());
}

/** Auf die Daten eines Kontos umschalten. Daten von vor dem Login werden übernommen. */
export function useAccount(userId) {
  KEY = userId ? `${LEGACY_KEY}.${userId}` : LEGACY_KEY;
  if (userId && !localStorage.getItem(KEY) && localStorage.getItem(LEGACY_KEY)) {
    localStorage.setItem(KEY, localStorage.getItem(LEGACY_KEY));
    localStorage.removeItem(LEGACY_KEY);
  }
  state = load();
}

/** Zwei Datenstände zusammenführen (z. B. iPhone + Server). Nichts Erfasstes geht verloren. */
export function merge(a, b) {
  if (!b || !b.setupDone) return a;
  if (!a || !a.setupDone) return Object.assign(empty(), b);
  const [newer, older] = (a.updatedAt || 0) >= (b.updatedAt || 0) ? [a, b] : [b, a];
  const out = Object.assign(empty(), JSON.parse(JSON.stringify(newer)));
  out.exercises = { ...older.exercises, ...newer.exercises };
  const sessions = new Map();
  for (const s of [...older.sessions, ...newer.sessions]) sessions.set(s.id, s);
  out.sessions = [...sessions.values()].sort((x, y) => x.start - y.start);
  const bw = new Map();
  for (const x of [...older.bodyweight, ...newer.bodyweight]) bw.set(x.date, x);
  out.bodyweight = [...bw.values()].sort((x, y) => x.date.localeCompare(y.date));
  const ms = new Map();
  for (const x of [...(older.measures || []), ...(newer.measures || [])]) ms.set(x.date, x);
  out.measures = [...ms.values()].sort((x, y) => x.date.localeCompare(y.date));
  out.badges = [...new Set([...(older.badges || []), ...(newer.badges || [])])];
  out.suppLog = { ...older.suppLog };
  for (const [d, ids] of Object.entries(newer.suppLog || {})) out.suppLog[d] = [...new Set([...(out.suppLog[d] || []), ...ids])];
  if (out.active && sessions.has(out.active.id)) out.active = null;
  if (older.nutrition || newer.nutrition) {
    const on = older.nutrition || { log: [], favorites: [] };
    const nn = newer.nutrition || { log: [], favorites: [] };
    const log = new Map();
    for (const e of [...on.log, ...nn.log]) {
      const prev = log.get(e.id);
      if (!prev || (e.updatedAt || e.ts) >= (prev.updatedAt || prev.ts)) log.set(e.id, e);
    }
    // Profil (mit Sicherheitsangaben) und Tagesziele: ein leerer Stand (null) überschreibt nie einen gespeicherten;
    // sind beide vorhanden, gilt der zuletzt bestätigte (at). Vorher (bis v1.68) gewann der neuere Gesamtstand.
    const pick = (x, y) => (!x ? y : !y ? x : ((y.at || 0) >= (x.at || 0) ? y : x));
    out.nutrition = {
      ...on, ...nn,
      profile: pick(on.profile || null, nn.profile || null),
      targets: pick(on.targets || null, nn.targets || null),
      log: [...log.values()].sort((x, y) => x.ts - y.ts),
      favorites: [...new Set([...(on.favorites || []), ...(nn.favorites || [])])],
      water: { ...(on.water || {}), ...(nn.water || {}) },
    };
  }
  // Fragebogen-Antworten: Felder des älteren Stands bleiben erhalten, wenn der neuere sie nicht hat
  // (z. B. die alte Schlauchmagen-Angabe in mealPlanAnswers). Der neuere Stand gewinnt je Feld.
  for (const k of ['aiPlanAnswers', 'mealPlanAnswers']) {
    if (older[k] || newer[k]) out[k] = { ...(older[k] || {}), ...(newer[k] || {}) };
  }
  // Protokoll früherer Gesundheitshinweise: nur vereinigen, nie kürzen.
  if (older.healthHistory || newer.healthHistory) {
    const hh = new Map();
    for (const x of [...(older.healthHistory || []), ...(newer.healthHistory || [])]) if (x && x.topic) hh.set(`${x.topic}|${x.source}`, hh.get(`${x.topic}|${x.source}`) || x);
    out.healthHistory = [...hh.values()];
  }
  out.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
  return out;
}

export function adopt(next) {
  state = Object.assign(empty(), next);
  save({ silent: true });
}

export function replaceState(next) {
  state = Object.assign(empty(), next);
  save();
}

export function applyTemplate({ plan = true, supps = true } = {}) {
  if (plan) {
    const t = buildTemplate(uid);
    Object.assign(state.exercises, t.exercises);
    // Vorlage ab Montag: Mo Brust/Bizeps, Di Rücken/Trizeps, Mi Beine/Bauch, Do Ruhe, Fr Schultern, Sa Arme/Cardio, So Ruhe
    state.week = t.days.slice(0, 7).map((d) => (d.rest ? null : d.id));
    state.days = t.days.filter((d) => !d.rest);
    state.weekMondayStart = true;
  }
  if (supps) state.supps = buildSuppTemplate(uid, '2026-12-05');
  state.setupDone = true;
  save();
}

export function startBlank() {
  state.days = [{ id: uid(), name: 'Einheit 1', rest: false, items: [] }];
  state.week = [state.days[0].id, null, null, null, null, null, null];
  state.setupDone = true;
  save();
}

// ---------- Übungen & Verlauf ----------

export const ex = (id) => state.exercises[id];

export function addExercise(name, type = 'weight', step = 2.5) {
  const found = Object.values(state.exercises).find((e) => e.name.toLowerCase() === name.trim().toLowerCase());
  if (found) return found;
  const e = { id: uid(), name: name.trim(), type, step, rest: state.settings.defaultRest, note: '' };
  state.exercises[e.id] = e;
  save();
  return e;
}

export const workingSets = (entry) => (entry.sets || []).filter((s) => s.done && !s.warm);

/** Alle abgeschlossenen Einträge einer Übung, neueste zuerst: [{date, entry, session}] */
export function history(exId) {
  const out = [];
  for (let i = state.sessions.length - 1; i >= 0; i--) {
    const s = state.sessions[i];
    for (const e of s.entries) {
      if (e.exId !== exId) continue;
      if (workingSets(e).length || (e.cardio && e.cardio.done)) out.push({ date: s.start, entry: e, session: s });
    }
  }
  return out;
}

const minTarget = (t) => {
  const n = parseInt(String(t), 10);
  return Number.isFinite(n) ? n : null;
};

/** Letztes Training als Vorlage: leichte Trainings (Tagesform, leichte Woche) zählen nicht. */
export function refHistory(exId) {
  const all = history(exId);
  const normal = all.filter((x) => !x.session.light);
  return normal.length ? normal : all;
}

/** Vorschlag für Satz i: Werte vom letzten Mal, bei geschafften Ziel-Wdh. Gewicht + 1 Schritt. */
export function prefill(exId, i, targets) {
  const e = ex(exId);
  const last = refHistory(exId)[0];
  const target = minTarget(targets[i] ?? targets[targets.length - 1]);
  if (!last) return { w: e.type === 'weight' ? null : 0, r: target ?? 10, up: false };
  const ws = workingSets(last.entry);
  const ref = ws[i] || ws[ws.length - 1];
  if (!ref) return { w: null, r: target ?? 10, up: false };
  let w = ref.w;
  let up = false;
  if (e.type === 'weight' && w != null && progressionDue(exId)) {
    w = round(w + e.step);
    up = true;
  }
  return { w, r: ref.r, up };
}

const round = (n) => Math.round(n * 100) / 100;

/** Wurden beim letzten Mal alle Ziel-Wiederholungen aller Arbeitssätze geschafft? */
export function progressionDue(exId) {
  const last = refHistory(exId)[0];
  if (!last) return false;
  const targets = last.entry.targets || [];
  const ws = workingSets(last.entry);
  if (!targets.length || ws.length < targets.length) return false;
  return targets.every((t, i) => {
    const m = minTarget(t);
    return m != null && ws[i] && ws[i].r >= m;
  });
}

export function bests(exId) {
  let maxW = null, maxVol = null, bestByW = {};
  for (const h of history(exId)) {
    let vol = 0;
    for (const s of workingSets(h.entry)) {
      const w = s.w || 0;
      vol += w * s.r;
      if (!maxW || w > maxW.w) maxW = { w, r: s.r, date: h.date };
      if (!bestByW[w] || s.r > bestByW[w].r) bestByW[w] = { w, r: s.r, date: h.date };
    }
    if (!maxVol || vol > maxVol.vol) maxVol = { vol, date: h.date };
  }
  return { maxW, maxVol, bestByW };
}

// ---------- Wochenplan ----------
export const WEEKDAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const weekdayIndex = (d = new Date()) => (new Date(d).getDay() + 6) % 7; // 0 = Montag

/** Wochenplan: 7 Plätze (Mo–So), jeweils die ID einer Einheit oder null für Ruhetag.
 *  Ältere Daten (Reihenfolge mit Ruhetagen) werden einmalig umgewandelt. */
const OLD_TEMPLATE_WEEK = ['Beine & Bauch', null, 'Schultern & Nacken + Bauch', 'Arme, Bauch & Cardio', null, 'Brust & Bizeps', 'Rücken & Trizeps'];

export function week() {
  if (Array.isArray(state.week) && state.week.length === 7) {
    // Einmalig: unveränderte alte Vorlage (Start Samstag) auf Start Montag umstellen.
    if (!state.weekMondayStart) {
      state.weekMondayStart = true;
      const names = state.week.map((id) => (dayById(id) ? dayById(id).name : null));
      if (names.every((n, i) => n === OLD_TEMPLATE_WEEK[i])) {
        const w = state.week;
        state.week = [w[5], w[6], w[0], null, w[2], w[3], null];
        save();
      } else save({ silent: true });
    }
    return state.week;
  }
  const seq = state.days || [];
  const w = [null, null, null, null, null, null, null];
  const start = seq.length === 7 ? 5 : 0; // die Vorlage beginnt am Samstag
  seq.slice(0, 7).forEach((d, i) => { if (!d.rest) w[(start + i) % 7] = d.id; });
  state.week = w;
  state.days = seq.filter((d) => !d.rest);
  save({ silent: true });
  return w;
}

// Serie: geplante Trainingstage in Folge erledigt. Ein verpasster geplanter Tag setzt auf 0.
// Ruhetage unterbrechen nicht; Extra-Trainings an Ruhetagen zählen mit.
export function streak() {
  if (!state.sessions.length) return 0;
  const w = week();
  const done = new Set(state.sessions.map((s) => dayKey(s.start)));
  const first = dayKey(state.sessions.reduce((m, s) => Math.min(m, s.start), Infinity));
  let count = 0;
  const d = new Date();
  for (let i = 0; i < 3660; i++, d.setDate(d.getDate() - 1)) {
    const k = dayKey(d);
    if (k < first) break;
    if (done.has(k)) { count++; continue; }
    if (planFor(d) && i > 0) break; // heute zählt erst als verpasst, wenn der Tag vorbei ist
  }
  return count;
}

export const dayById = (id) => state.days.find((d) => d.id === id) || null;

/** Einheit für ein bestimmtes Datum: Wochenplan, außer das Training wurde für diesen Tag verschoben. */
export function planFor(date = new Date()) {
  const k = dayKey(date);
  const o = state.overrides || {};
  if (Object.prototype.hasOwnProperty.call(o, k)) return dayById(o[k]);
  return dayById(week()[weekdayIndex(date)]);
}

/** Training von einem Tag auf einen anderen verschieben (tauscht, falls dort schon etwas geplant ist). Nur diese Termine, der Plan bleibt. */
export function moveTraining(from, to) {
  const a = planFor(from);
  const b = planFor(to);
  const o = { ...(state.overrides || {}) };
  const old = dayKey(new Date(Date.now() - 30 * 864e5));
  for (const k of Object.keys(o)) if (k < old) delete o[k];
  o[dayKey(from)] = b ? b.id : null;
  o[dayKey(to)] = a ? a.id : null;
  state.overrides = o;
  save();
}

export function resetDay(date) {
  const o = { ...(state.overrides || {}) };
  delete o[dayKey(date)];
  state.overrides = o;
  save();
}

/** Zusätzlich geplante Trainings pro Datum: [{ id, t: 'cardio' | 'day', dayId? }] */
export const extrasFor = (date) => ((state.extras || {})[dayKey(date)] || []);
export function addExtra(date, item) {
  const k = dayKey(date);
  const ex = { ...(state.extras || {}) };
  const old = dayKey(new Date(Date.now() - 30 * 864e5));
  for (const key of Object.keys(ex)) if (key < old) delete ex[key];
  ex[k] = [...(ex[k] || []), { id: uid(), ...item }];
  state.extras = ex;
  save();
}
export function removeExtra(date, id) {
  const k = dayKey(date);
  const ex = { ...(state.extras || {}) };
  ex[k] = (ex[k] || []).filter((x) => x.id !== id);
  if (!ex[k].length) delete ex[k];
  state.extras = ex;
  save();
}
export const extraName = (x) => (x.t === 'cardio' ? 'Cardio' : (dayById(x.dayId) || { name: 'Training' }).name);

export const isMoved = (date) => Object.prototype.hasOwnProperty.call(state.overrides || {}, dayKey(date));

/** Was steht heute an? -> {restToday, today (Einheit|null), next (nächste Einheit), doneToday} */
export function todayPlan(now = new Date()) {
  const doneToday = state.sessions.filter((s) => dayKey(s.start) === dayKey(now)).pop() || null;
  const wi = weekdayIndex(now);
  const today = planFor(now);
  let next = today;
  let nextWeekday = wi;
  let nextDate = new Date(now);
  if (!next || doneToday) {
    next = null;
    for (let k = 1; k <= 14; k++) {
      const dt = new Date(now); dt.setDate(dt.getDate() + k);
      const d = planFor(dt);
      if (d) { next = d; nextWeekday = weekdayIndex(dt); nextDate = dt; break; }
    }
  }
  return { restToday: !today, today, next, nextWeekday, nextDate, doneToday, moved: isMoved(now) };
}

export function isTrainingDay(date = new Date()) {
  const k = dayKey(date);
  if (state.active && dayKey(state.active.start) === k) return true;
  if (state.sessions.some((s) => dayKey(s.start) === k)) return true;
  if (k !== dayKey()) return false;
  return !todayPlan(date).restToday || !!state.sessions.some((x) => dayKey(x.start) === k);
}

// ---------- Training ----------

export function startSession(dayId) {
  const day = state.days.find((d) => d.id === dayId);
  const entries = (day ? day.items : []).map((it) => Object.assign(newEntry(it.exId, it.targets, it.optional), it.ss ? { ss: true } : {}));
  state.active = { id: uid(), dayId: day ? day.id : null, dayName: day ? day.name : 'Freies Training', start: Date.now(), entries, supps: {} };
  save();
  return state.active;
}

export function newEntry(exId, targets, optional = false) {
  const e = ex(exId);
  const entry = { id: uid(), exId, targets: [...(targets || [12, 10, 8, 6])], optional, skipped: false, sets: [] };
  if (e.type === 'cardio') {
    const last = history(exId)[0];
    const lc = last && last.entry.cardio;
    entry.cardio = { min: lc ? lc.min : 25, device: lc ? lc.device : 'Laufband', hr: lc ? lc.hr : null, done: false };
  } else {
    entry.sets = entry.targets.map((_, i) => {
      const p = prefill(exId, i, entry.targets);
      return { w: p.w, r: p.r, up: p.up, warm: false, done: false };
    });
  }
  return entry;
}

// Reine Trainingszeit ohne Pausen.
export function activeMs(s, now = Date.now()) {
  const end = s.pausedAt || s.end || now;
  return Math.max(0, end - s.start - (s.pausedMs || 0));
}
export function togglePause(s) {
  if (s.pausedAt) { s.pausedMs = (s.pausedMs || 0) + (Date.now() - s.pausedAt); delete s.pausedAt; }
  else s.pausedAt = Date.now();
  save();
}

export function finishSession() {
  const s = state.active;
  if (!s) return null;
  if (s.pausedAt) togglePause(s);
  s.end = Date.now();
  s.entries = s.entries.filter((e) => workingSets(e).length || (e.cardio && e.cardio.done) || e.sets.some((x) => x.done));
  if (s.entries.length) state.sessions.push(s);
  state.active = null;
  save();
  return s;
}

export function discardSession() {
  state.active = null;
  save();
}

// ---------- Supplemente ----------

export function suppDue(sp, date = new Date()) {
  const training = isTrainingDay(date);
  if (sp.days === 'training') return training;
  if (sp.days === 'rest') return !training;
  if (sp.days === 'alt') return daysBetween(sp.start || dayKey(), date) % 2 === 0;
  return true;
}

export const suppDone = (id, date = new Date()) => (state.suppLog[dayKey(date)] || []).includes(id);

export function toggleSupp(id, date = new Date()) {
  const k = dayKey(date);
  const list = state.suppLog[k] || (state.suppLog[k] = []);
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
  else list.push(id);
  save();
}
