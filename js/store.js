// Datenhaltung: alles liegt lokal auf dem Gerät (localStorage) und ist so aufgebaut,
// dass es später mit einem Konto synchronisiert werden kann (IDs + Zeitstempel).
import { buildTemplate, buildSuppTemplate } from './template.js';
import { gate, released, currentNotice, retainLocalWarnings, mergeRetainedWarnings } from './safety-gate.js';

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

let prepared = false; // P0.1b.3: load() hat Warnungen aufbewahrt oder eine Session neutral behandelt → sofort speichern
export let state = load();
persistPrepared();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return prepare(Object.assign(empty(), JSON.parse(raw)));
  } catch (e) {
    console.error(e);
  }
  return empty();
}

/**
 * P0.1b.3: geladenen/übernommenen Stand absichern – bekannte akute Warnmeldungen lokal aufbewahren (B09) und eine
 * ältere aktive Session neutral behandeln (B07). Beides idempotent, ohne bestätigte Ist-Werte zu ändern.
 */
function prepare(st) {
  try { if (retainLocalWarnings(st)) prepared = true; } catch (e) { console.error(e); }
  try { if (normalizeActiveSession(st)) prepared = true; } catch (e) { console.error(e); }
  return st;
}
/** Nach dem Laden behandelte Daten sofort lokal sichern (still, ohne Zeitstempel), damit Neuladen idempotent ist. */
function persistPrepared() {
  if (!prepared) return;
  prepared = false;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { console.error(e); }
}

/** Wert verlustfrei sichern: erste Sicherung unter key; jeder spätere, abweichende Wert zusätzlich unter key+'More'
 * (P0.1b.4, B15). Eine vorhandene Sicherung wird nie überschrieben. @param {any} o @param {string} key @param {any} v */
function stash(o, key, v) {
  if (o[key] === undefined) { o[key] = v; return; }
  const sig = (x) => { try { return JSON.stringify(x); } catch { return String(x); } };
  const k = sig(v);
  if (sig(o[key]) === k) return;
  const more = Array.isArray(o[key + 'More']) ? o[key + 'More'] : (o[key + 'More'] === undefined ? [] : [o[key + 'More']]);
  if (more.some((x) => sig(x) === k)) return;
  o[key + 'More'] = [...more, v];
}
/** @param {any} v */
function plain(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
/** @param {any} v */
function num(v) { return v === null || v === undefined || isNum(v); }
/** Tatsächlich vorhandene Zahl (0 ist gültig; keine neuen Grenzwerte, nur die bisherige Untergrenze 0). @param {any} v */
function isNum(v) { return typeof v === 'number' && Number.isFinite(v) && v >= 0; }
/** Bekannte Übungstypen (wie TYPES in app.js). Funktionsdeklaration statt const: wird schon beim ersten load() vor der
 * Initialisierung späterer Konstanten gebraucht (vgl. TDZ-Befund P0.1b.4). @param {any} t */
function knownExerciseType(t) { return t === 'weight' || t === 'reps' || t === 'cardio'; }
/** P0.1b.5 (B19): Ein BESTÄTIGTER Satz braucht die für den Übungstyp nötigen Ist-Werte (Gewicht nur bei 'weight',
 * Wiederholungen immer). Offene Sätze dürfen unvollständig sein. @param {any} x @param {string} type */
function doneSetComplete(x, type) { return isNum(x.r) && (type !== 'weight' || isNum(x.w)); }
/** Feldbezogene Herkunft (P0.1b.4, B14): true nur, wenn das Feld ausdrücklich als manuelle Eingabe markiert ist. */
/** @param {any} x @param {string} f */
function manualField(x, f) { try { return plain(x.manual) && x.manual[f] === true; } catch { return false; } }

/**
 * P0.1b.3 (B07) / P0.1b.4 (B14, B15): Ältere, manipulierte oder beschädigte aktive Session konservativ und idempotent
 * neutral behandeln, solange keine Freigabe besteht (im Browser immer). Grundsätze:
 *  * Bestätigte Ist-Werte (set.done, cardio.done) bleiben unverändert (byte-identisch).
 *  * Feldbezogene Herkunft: Nur Felder mit manual.<feld> === true (Gewicht w, Wiederholungen r, Cardio min/hr) gelten
 *    als manuelle Eingabe. Ein pauschales userSet (P0.1b.3) ist uneindeutig und schützt KEIN Feld.
 *  * Nicht bestätigte Vorgaben und uneindeutige Altwerte werden nie gelöscht, sondern nach legacyPrefill/legacyTargets/
 *    legacyCardio/legacyLight/legacyMode gesichert (spätere abweichende Werte zusätzlich in …More) und nie wieder als
 *    Empfehlung angezeigt oder als erledigt gewertet.
 *  * Beschädigte Teile (Eintrag kein Objekt, unbekannte Übung, Sätze kein Array, Satz kein Objekt oder mit ungültigen
 *    Zahlen, ungültige Cardio-Struktur) werden verlustfrei nach quarantinedEntries/quarantinedSets/quarantinedCardio/
 *    legacySets verschoben und nie als absolviertes Training gezählt.
 *  * mode/neutral aus den Daten zählen nicht. Supersätze, Pausenstatus, Notizen und Reihenfolge bleiben erhalten.
 * Rückgabe: true, wenn etwas geändert wurde (zweiter Lauf ändert nichts).
 * @param {any} st
 */
export function normalizeActiveSession(st) {
  const s = st && st.active;
  if (!s || typeof s !== 'object') return false;
  if (released(gate(st, 'store.prefill'))) return false;
  let changed = false;
  if (s.mode !== 'neutral') { if (s.mode !== undefined) stash(s, 'legacyMode', s.mode); s.mode = 'neutral'; changed = true; }
  if (s.light !== undefined) { stash(s, 'legacyLight', s.light); delete s.light; changed = true; }
  if (!Array.isArray(s.entries)) { if (s.entries !== undefined) stash(s, 'legacyEntries', s.entries); s.entries = []; changed = true; }
  const exs = plain(st.exercises) ? st.exercises : {};
  const quarantine = (o, key, item) => { o[key] = [...(Array.isArray(o[key]) ? o[key] : o[key] === undefined ? [] : [o[key]]), item]; changed = true; };
  for (let i = s.entries.length - 1; i >= 0; i--) {
    const e = s.entries[i];
    const exo = plain(e) && typeof e.exId === 'string' && Object.prototype.hasOwnProperty.call(exs, e.exId) && plain(exs[e.exId]) ? exs[e.exId] : null;
    // P0.1b.5 (B19): Übungsdefinition ohne oder mit unbekanntem Typ → Eintrag nicht bewertbar, verlustfrei absondern
    // (kein erfundener Typ).
    const reason = !plain(e) ? 'ENTRY_INVALID' : !exo ? 'EXERCISE_UNKNOWN' : !knownExerciseType(exo.type) ? 'EXERCISE_TYPE_INVALID' : null;
    if (reason) { quarantine(s, 'quarantinedEntries', { index: i, reason, value: e }); s.entries.splice(i, 1); }
  }
  for (const e of s.entries) {
    const exo = exs[e.exId];
    if (e.neutral !== true) { e.neutral = true; changed = true; }
    if (!Array.isArray(e.targets) || e.targets.length) {
      if (e.targets !== undefined) stash(e, 'legacyTargets', e.targets);
      e.targets = []; changed = true;
    }
    if (!Array.isArray(e.sets)) { if (e.sets !== undefined) stash(e, 'legacySets', e.sets); e.sets = []; changed = true; }
    for (let j = e.sets.length - 1; j >= 0; j--) {
      const x = e.sets[j];
      if (!plain(x) || !num(x.w) || !num(x.r) || (x.done !== undefined && typeof x.done !== 'boolean')) {
        quarantine(e, 'quarantinedSets', { index: j, reason: 'SET_INVALID', value: x }); e.sets.splice(j, 1);
      } else if (x.done === true && !doneSetComplete(x, exo.type)) {
        // P0.1b.5 (B19): bestätigt, aber ohne nötige Ist-Werte → nie als absolviert zählen, vollständig sichern.
        quarantine(e, 'quarantinedSets', { index: j, reason: 'SET_DONE_INCOMPLETE', value: x }); e.sets.splice(j, 1);
      }
    }
    for (const x of e.sets) {
      if (x.done === true) continue;
      const removed = { w: null, r: null, up: false };
      let any = false;
      if (x.w != null && !manualField(x, 'w')) { removed.w = x.w; x.w = null; any = true; }
      if (x.r != null && !manualField(x, 'r')) { removed.r = x.r; x.r = null; any = true; }
      if (x.up) { removed.up = true; x.up = false; any = true; }
      if (any) { stash(x, 'legacyPrefill', removed); changed = true; }
    }
    const isCardio = exo.type === 'cardio';
    if (e.cardio !== undefined && !isCardio) {
      // P0.1b.5 (B19): Cardio-Daten an einer Nicht-Cardio-Übung zählen nie als Training (vorher: e.cardio.done reichte).
      quarantine(e, 'quarantinedCardio', e.cardio); delete e.cardio;
    } else if (isCardio) {
      const c = e.cardio;
      // P0.1b.5 (B19): bestätigtes Cardio braucht Minuten (Puls bleibt optional).
      const valid = plain(c) && num(c.min) && num(c.hr) && (c.done === undefined || typeof c.done === 'boolean') && (c.done !== true || isNum(c.min));
      if (!valid) {
        if (c !== undefined) quarantine(e, 'quarantinedCardio', c);
        if (isCardio) e.cardio = { min: null, device: 'Laufband', hr: null, done: false }; else delete e.cardio;
        changed = true;
      } else if (c.done !== true) {
        const removed = { min: null, hr: null };
        let any = false;
        if (c.min != null && !manualField(c, 'min')) { removed.min = c.min; c.min = null; any = true; }
        if (c.hr != null && !manualField(c, 'hr')) { removed.hr = c.hr; c.hr = null; any = true; }
        if (any) { stash(e, 'legacyCardio', removed); changed = true; }
      }
    }
  }
  return changed;
}

export function save({ silent = false } = {}) {
  if (!silent) state.updatedAt = Date.now();
  // P0.1b.3 (B09): bekannte akute Warnmeldungen vor jedem Speichern lokal aufbewahren (nie herabstufen).
  retainLocalWarnings(state);
  localStorage.setItem(KEY, JSON.stringify(state));
  if (!silent) listeners.forEach((fn) => fn());
}

/** Auf die Daten eines Kontos umschalten. Daten von vor dem Login werden übernommen. */
export function useAccount(userId) {
  // P0.1b.4 (B13): Noch nicht gespeicherte Warnungen des bisherigen Kontos in DESSEN Speicher sichern (keine Vermischung
  // zwischen Konten: der neue Stand wird ausschließlich aus dem Speicher des neuen Kontos geladen).
  try { if (state && retainLocalWarnings(state)) localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { console.error(e); }
  KEY = userId ? `${LEGACY_KEY}.${userId}` : LEGACY_KEY;
  if (userId && !localStorage.getItem(KEY) && localStorage.getItem(LEGACY_KEY)) {
    localStorage.setItem(KEY, localStorage.getItem(LEGACY_KEY));
    localStorage.removeItem(LEGACY_KEY);
  }
  state = load();
  persistPrepared();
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
  // P0.1b.3 (B09): Warnmeldungen des bisherigen Stands gehen beim Übernehmen nicht verloren (Cloud-Merge selbst bleibt P0.2).
  // P0.1b.4 (B13): VOR dem Ersetzen auch noch nicht gespeicherte Warnungen (aktiver/globaler Check) erfassen.
  const keep = warningsBeforeReplace();
  state = prepare(Object.assign(empty(), next));
  keepWarnings(keep);
  save({ silent: true });
}

export function replaceState(next) {
  const keep = warningsBeforeReplace();
  state = prepare(Object.assign(empty(), next));
  keepWarnings(keep);
  save();
}

/** Aufbewahrung des bisherigen Stands (desselben Kontos) inkl. noch nicht gespeicherter Checks. Wirft nie. */
function warningsBeforeReplace() {
  try { if (state) retainLocalWarnings(state); } catch (e) { console.error(e); }
  try { return state ? state.safetyWarnings : undefined; } catch { return undefined; }
}

/** Frühere lokal aufbewahrte Warnmeldungen mit dem neuen Stand vereinigen (nur hinzufügen; Begrenzung ohne Codeverlust). */
function keepWarnings(prev) {
  if (prev === undefined || prev === null) return;
  state.safetyWarnings = mergeRetainedWarnings(prev, state.safetyWarnings, Date.now());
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

/**
 * Vorschlag für Satz i: Werte vom letzten Mal, bei geschafften Ziel-Wdh. Gewicht + 1 Schritt.
 * P0.1b.2: Automatische Vorgaben und Steigerungen brauchen die Safety-Freigabe (adapt/load_progression,
 * Feature auto_load_progression). Ohne Freigabe: neutrale Erfassung ohne Sollwerte (w/r null, kein „up“); der
 * zuletzt tatsächlich erfasste Wert steht nur als historische Information in „last“.
 */
export function prefill(exId, i, targets) {
  if (!released(gate(state, 'store.prefill'))) return neutralPrefill(exId, i);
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

/** Neutral: keine Vorgabe, nur der zuletzt tatsächlich erfasste Satz als historische Angabe. */
export function neutralPrefill(exId, i = 0) {
  const last = refHistory(exId)[0];
  const ws = last ? workingSets(last.entry) : [];
  const ref = ws[i] || ws[ws.length - 1] || null;
  return { w: null, r: null, up: false, neutral: true, last: ref ? { w: ref.w ?? null, r: ref.r ?? null, date: last.date } : null };
}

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

/**
 * Training starten. P0.1b.2: Der automatische Start einer geplanten Einheit (mit Vorgaben aus Plan und Verlauf) braucht
 * die Safety-Freigabe session_start. Bei einer aktuellen Stop-, Dringend- oder Notfallmeldung (ab S3) startet nichts
 * (Rückgabe null); bereits Erledigtes kann über startRecording() erfasst werden.
 * P0.1b.3 (§11): Ohne Freigabe startet eine LEERE neutrale Aufzeichnung. Die Übungen der geplanten Einheit werden nicht
 * als aktuelle Anweisung übernommen; planRefDayId verweist nur zum getrennten Ansehen auf den Plan.
 * P0.1b.3 (B12.2): Eine laufende Session wird nie stillschweigend ersetzt – sie wird unverändert zurückgegeben.
 */
export function startSession(dayId) {
  if (state.active) return state.active;
  const day = state.days.find((d) => d.id === dayId);
  const id = uid();
  const g = gate(state, 'store.startSession', { sessionId: `session-${id}` });
  if (g.severity >= 3) return null;
  const auto = released(g);
  const entries = auto ? (day ? day.items : []).map((it) => Object.assign(newEntry(it.exId, it.targets, it.optional), it.ss ? { ss: true } : {})) : [];
  state.active = { id, dayId: day ? day.id : null, dayName: day ? day.name : 'Freies Training', start: Date.now(), entries, supps: {},
    ...(auto ? {} : { mode: 'neutral', blockedKind: g.display.kind, planRefDayId: day ? day.id : null }) };
  save();
  return state.active;
}

/** Neutrale Ist-Protokollierung (immer möglich): freie Aufzeichnung ohne Plan, ohne Vorgaben.
 * P0.1b.3 (B12.2): Eine laufende Session wird nie stillschweigend ersetzt. */
export function startRecording(name = 'Aufzeichnung') {
  if (state.active) return state.active;
  state.active = { id: uid(), dayId: null, dayName: name, start: Date.now(), entries: [], supps: {}, mode: 'neutral', blockedKind: 'RECORDING' };
  save();
  return state.active;
}

/** Neutraler Eintrag: Übung ohne Ziele; ein leerer Satz bzw. Cardio ohne Minuten/Puls. Keine Werte aus dem Verlauf. */
export function neutralEntry(exId, optional = false) {
  const e = ex(exId);
  const entry = { id: uid(), exId, targets: [], optional, skipped: false, sets: [], neutral: true };
  if (e && e.type === 'cardio') {
    const last = history(exId)[0];
    entry.cardio = { min: null, device: last && last.entry.cardio ? last.entry.cardio.device : 'Laufband', hr: null, done: false };
  } else entry.sets = [{ w: null, r: null, up: false, warm: false, done: false }];
  return entry;
}

export function newEntry(exId, targets, optional = false) {
  const e = ex(exId);
  // P0.1b.2: Vorgaben (Ziele, Gewichte, Cardio-Minuten vom letzten Mal) nur mit Freigabe, sonst neutraler Eintrag.
  if (!released(gate(state, e && e.type === 'cardio' ? 'app.newEntry.cardio' : 'store.prefill'))) return neutralEntry(exId, optional);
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
function unpause(s) { s.pausedMs = (s.pausedMs || 0) + (Date.now() - s.pausedAt); delete s.pausedAt; }
/**
 * Pause umschalten. P0.1b.3 (B06/B10): Fortsetzen ist bei einer aktuellen Stop-/Dringend-/Notfallmeldung gesperrt –
 * auch über alte Callbacks oder direkte Aufrufe (Rückgabe false, nichts geändert). Pausieren bleibt immer möglich.
 */
export function togglePause(s) {
  // P0.1b.4 (B16): Ein alter Callback einer beendeten oder gewechselten Session ändert nichts.
  if (!s || s !== state.active) return false;
  if (s.pausedAt) {
    if (currentNotice(state)) return false;
    unpause(s);
  } else s.pausedAt = Date.now();
  save();
  return true;
}

/** Sicherungs- und Quarantänefelder (P0.1b.4, B15): bleiben erhalten, werden aber nie als Training gewertet. */
// P0.1b.5 (B18): einschließlich der …More-Erweiterungen aus stash() und bereits geparkter Einträge.
const BACKUP_BASE = ['legacyMode', 'legacyLight', 'legacyEntries', 'quarantinedEntries', 'legacyTargets', 'legacySets', 'quarantinedSets', 'quarantinedCardio', 'legacyCardio', 'parkedEntries'];
const BACKUP_KEYS = BACKUP_BASE.flatMap((k) => [k, `${k}More`]);
/** Sicherungsfelder eines einzelnen Satzes (P0.1b.4 B14 / P0.1b.5 B18). */
const SET_BACKUP_KEYS = ['legacyPrefill', 'legacyPrefillMore'];
/** @param {any} o @param {string[]} keys */
const hasAny = (o, keys) => keys.some((k) => o[k] !== undefined);
/** @param {any} o */
function hasBackup(o) {
  try {
    if (!plain(o)) return false;
    if (hasAny(o, BACKUP_KEYS)) return true;
    return Array.isArray(o.sets) && o.sets.some((x) => plain(x) && hasAny(x, SET_BACKUP_KEYS));
  } catch { return true; } // P0.1b.5 (B18): unlesbar = möglicherweise gesichert → nie still verwerfen
}
/** @param {any} o @param {string[]} [keys] */
function pickBackups(o, keys = BACKUP_KEYS) { /** @type {any} */ const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; }
/** Nur die gesicherten Teile einer verworfenen Session – mit ursprünglicher Position von Eintrag und Satz (B18), ohne
 * reguläre Ist-Werte (verworfen ist verworfen). @param {any} s */
function backupsOnly(s) {
  const entries = [];
  const list = Array.isArray(s.entries) ? s.entries : [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!hasBackup(e)) continue;
    const sets = [];
    const raw = Array.isArray(e.sets) ? e.sets : [];
    for (let j = 0; j < raw.length; j++) if (plain(raw[j]) && hasAny(raw[j], SET_BACKUP_KEYS)) sets.push({ index: j, warm: raw[j].warm === true, ...pickBackups(raw[j], SET_BACKUP_KEYS) });
    entries.push({ index: i, id: e.id, exId: e.exId, ...pickBackups(e), ...(sets.length ? { sets } : {}) });
  }
  return { id: s.id, start: s.start, ...pickBackups(s), entries };
}
/** Liste erweitern; ein vorhandener Nicht-Array-Wert (beschädigter Container) bleibt als Eintrag erhalten (B18). @param {any} v @param {any[]} add */
const extend = (v, add) => [...(Array.isArray(v) ? v : v === undefined ? [] : [v]), ...add];
/** Gesicherte Teile einer Session, die nicht im Verlauf landet, getrennt aufbewahren (nie als Training gezählt). */
function parkBackups(s, reason) {
  state.quarantinedSessions = extend(state.quarantinedSessions, [{ reason, parkedAt: Date.now(), session: s }]);
}

/**
 * Session beenden. P0.1b.4 (B15/B16): Mit expected wird nur genau diese Session beendet (veralteter Dialog → null).
 * Vorher wird die Session neutral behandelt, damit beschädigte Teile nie zum Absturz oder zu gezähltem Training führen.
 * Nicht abgeschlossene Einträge mit gesicherten Altwerten gehen nicht verloren (parkedEntries bzw. quarantinedSessions).
 * @param {any} [expected]
 */
export function finishSession(expected) {
  const s = state.active;
  if (!s) return null;
  if (expected !== undefined && expected !== s) return null;
  retainLocalWarnings(state); // B09: Warnmeldung der Session bleibt nach dem Beenden bekannt.
  // P0.1b.5 (B19): Prüfung unmittelbar vor dem Abschluss. Scheitert sie, wird NICHT ungeprüft ausgewertet: Die Session
  // bleibt unverändert aktiv (nichts gezählt, nichts verloren), Rückgabe null.
  try { normalizeActiveSession(state); } catch (e) { console.error(e); return null; }
  // Beenden ist neutral (kein Weitertrainieren): Pausenzeit abschließen, ohne Gate.
  if (s.pausedAt) unpause(s);
  s.end = Date.now();
  const keep = [], parked = [];
  for (const e of s.entries) {
    if (workingSets(e).length || (e.cardio && e.cardio.done) || e.sets.some((x) => x.done)) keep.push(e);
    else if (hasBackup(e)) parked.push(e);
  }
  s.entries = keep;
  if (parked.length) s.parkedEntries = extend(s.parkedEntries, parked);
  if (s.entries.length) state.sessions.push(s);
  else if (parked.length || hasBackup(s)) parkBackups(s, 'FINISHED_WITHOUT_ENTRIES');
  state.active = null;
  save();
  return s;
}

/** Verwerfen. P0.1b.4: mit expected nur genau diese Session; gesicherte/abgesonderte Altdaten bleiben getrennt erhalten.
 * @param {any} [expected] */
export function discardSession(expected) {
  const s = state.active;
  if (expected !== undefined && expected !== s) return false;
  retainLocalWarnings(state); // B09: Verwerfen löscht Einträge, nie eine bekannte Warnmeldung.
  // Nur die gesicherten Altdaten bleiben, nicht die verworfenen Einträge selbst.
  // P0.1b.5 (B18): auch eine noch nicht behandelte Session zuerst sichern (Vorgaben/Altwerte → legacy*), sonst gingen
  // ihre uneindeutigen Altwerte beim direkten Verwerfen verloren.
  if (s && typeof s === 'object') {
    try { normalizeActiveSession(state); } catch (e) { console.error(e); }
    try {
      if (hasBackup(s) || (Array.isArray(s.entries) && s.entries.some(hasBackup))) parkBackups(backupsOnly(s), 'DISCARDED');
    } catch (e) { console.error(e); parkBackups(s, 'DISCARDED_UNREADABLE'); }
  }
  state.active = null;
  save();
  return true;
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
