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
    out.nutrition = {
      ...on, ...nn,
      log: [...log.values()].sort((x, y) => x.ts - y.ts),
      favorites: [...new Set([...(on.favorites || []), ...(nn.favorites || [])])],
    };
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
    state.days = t.days;
  }
  if (supps) state.supps = buildSuppTemplate(uid, '2026-12-05');
  state.setupDone = true;
  save();
}

export function startBlank() {
  state.days = [{ id: uid(), name: 'Tag 1', rest: false, items: [] }];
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

/** Vorschlag für Satz i: Werte vom letzten Mal, bei geschafften Ziel-Wdh. Gewicht + 1 Schritt. */
export function prefill(exId, i, targets) {
  const e = ex(exId);
  const last = history(exId)[0];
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
  const last = history(exId)[0];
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

// ---------- Plan-Reihenfolge ----------

export function lastFinished() {
  for (let i = state.sessions.length - 1; i >= 0; i--) {
    const s = state.sessions[i];
    if (state.days.some((d) => d.id === s.dayId)) return s;
  }
  return null;
}

/** Was steht heute an? -> {restToday, next (Tag), doneToday (Session|null)} */
export function todayPlan(now = new Date()) {
  const days = state.days;
  const trainDays = days.filter((d) => !d.rest);
  const doneToday = state.sessions.filter((s) => dayKey(s.start) === dayKey(now)).pop() || null;
  if (!trainDays.length) return { restToday: false, next: null, doneToday };
  const last = lastFinished();
  if (!last) {
    const first = days.findIndex((d) => !d.rest);
    return { restToday: false, next: days[first], doneToday };
  }
  const idx = days.findIndex((d) => d.id === last.dayId);
  let i = (idx + 1) % days.length;
  let rests = 0;
  while (days[i].rest && rests < days.length) {
    rests++;
    i = (i + 1) % days.length;
  }
  const elapsed = daysBetween(last.start, now);
  const restToday = !doneToday && elapsed >= 1 && elapsed <= rests;
  return { restToday, next: days[i], doneToday };
}

export function isTrainingDay(date = new Date()) {
  const k = dayKey(date);
  if (state.active && dayKey(state.active.start) === k) return true;
  if (state.sessions.some((s) => dayKey(s.start) === k)) return true;
  if (k !== dayKey()) return false;
  return !todayPlan(date).restToday;
}

// ---------- Training ----------

export function startSession(dayId) {
  const day = state.days.find((d) => d.id === dayId);
  const entries = (day ? day.items : []).map((it) => newEntry(it.exId, it.targets, it.optional));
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

export function finishSession() {
  const s = state.active;
  if (!s) return null;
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

// ---------- Export ----------

export function toCSV() {
  const rows = [['Datum', 'Einheit', 'Übung', 'Satz', 'Aufwärmen', 'Gewicht (kg)', 'Wdh.', 'Cardio Min.', 'Gerät', 'Puls']];
  for (const s of state.sessions) {
    const d = new Date(s.start).toLocaleDateString('de-DE');
    for (const e of s.entries) {
      const name = ex(e.exId)?.name || '?';
      if (e.cardio && e.cardio.done) rows.push([d, s.dayName, name, '', '', '', '', e.cardio.min, e.cardio.device, e.cardio.hr ?? '']);
      e.sets.filter((x) => x.done).forEach((x, i) => rows.push([d, s.dayName, name, i + 1, x.warm ? 'ja' : '', x.w ?? '', x.r, '', '', '']));
    }
  }
  for (const b of state.bodyweight) rows.push([b.date, 'Körpergewicht', '', '', '', b.kg, '', '', '', '']);
  return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\n');
}
