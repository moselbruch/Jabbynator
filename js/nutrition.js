// Ernährung: Bedarfsrechner, Essen per Foto/Text erfassen, Tagesübersicht.
import * as S from './store.js';
import { state, save, dayKey } from './store.js';
import * as C from './cloud.js';
import { h, fmtDate, openSheet, closeSheet, askNumber, askText, toast, confirmSheet } from './ui.js';

let rerender = () => {};
export const setRerender = (fn) => (rerender = fn);

const MEALS = { breakfast: 'Frühstück', lunch: 'Mittag', dinner: 'Abend', snack: 'Snack' };
const MACROS = [['kcal', 'Kalorien', 'kcal'], ['protein', 'Eiweiß', 'g'], ['carbs', 'Kohlenhydrate', 'g'], ['fat', 'Fett', 'g']];

export function N() {
  if (!state.nutrition) state.nutrition = { profile: null, targets: null, log: [], favorites: [] };
  return state.nutrition;
}

const r0 = (n) => Math.round(n || 0);
export function mealFor(ts) {
  const d = new Date(ts);
  const m = d.getHours() * 60 + d.getMinutes();
  if (m >= 300 && m < 630) return 'breakfast';
  if (m >= 690 && m < 900) return 'lunch';
  if (m >= 1020 && m < 1290) return 'dinner';
  return 'snack';
}

export function totals(items, factor = 1) {
  const t = { kcal: 0, protein: 0, carbs: 0, fat: 0 };
  for (const it of items) for (const k of Object.keys(t)) t[k] += (it[k] || 0) * factor;
  return t;
}

const dayEntries = (k = dayKey()) => N().log.filter((e) => e.date === k && !e.deleted).sort((a, b) => a.ts - b.ts);

// ---------------- Bedarfsrechner ----------------
const ACTIVITY = [
  ['sitting', 'Überwiegend sitzend', 'Büro, Auto, wenig Gehen', 1.2],
  ['light', 'Leicht aktiv', 'Viel Gehen oder Stehen', 1.3],
  ['active', 'Aktiv', 'Körperliche Arbeit, viel auf den Beinen', 1.45],
  ['very', 'Sehr aktiv', 'Schwere körperliche Arbeit', 1.6],
];
const GOALS = [
  ['gain', 'Muskeln aufbauen', '+300 kcal über dem Bedarf', 300],
  ['keep', 'Gewicht halten', 'Genau der Bedarf', 0],
  ['lose', 'Abnehmen', '−500 kcal unter dem Bedarf (ca. 0,5 kg pro Woche)', -500],
];

export function calcTargets(p) {
  const bmr = 10 * p.weight + 6.25 * p.height - 5 * p.age + (p.sex === 'm' ? 5 : -161);
  const base = ACTIVITY.find((a) => a[0] === p.activity)?.[3] || 1.2;
  const factor = base + Math.min(7, p.sessions) * 0.035;
  const tdee = bmr * factor;
  const goal = GOALS.find((g) => g[0] === p.goal)?.[3] || 0;
  const kcal = Math.round((tdee + goal) / 10) * 10;
  const protein = Math.round(p.weight * 2);
  const fat = Math.round(Math.max(p.weight * 0.9, (kcal * 0.25) / 9));
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, protein, carbs, fat, bmr: Math.round(bmr), tdee: Math.round(tdee) };
}

export function runQuestionnaire() {
  const lastBw = state.bodyweight[state.bodyweight.length - 1];
  const p = Object.assign({ sex: 'm', age: 30, height: 180, weight: lastBw ? lastBw.kg : 80, activity: 'sitting', sessions: 5, goal: 'gain' }, N().profile || {});
  const steps = [
    () => choice('Geschlecht', 'Für die Grundumsatz-Formel.', [['m', 'Männlich'], ['f', 'Weiblich']], 'sex'),
    () => number('Alter', 'Jahre', 'age', false),
    () => number('Größe', 'cm', 'height', false),
    () => number('Gewicht', 'kg', 'weight', true),
    () => choice('Wie aktiv ist dein Alltag (ohne Training)?', '', ACTIVITY.map((a) => [a[0], a[1], a[2]]), 'activity'),
    () => number('Wie oft trainierst du pro Woche?', 'Einheiten', 'sessions', false),
    () => choice('Was ist dein Ziel?', '', GOALS.map((g) => [g[0], g[1], g[2]]), 'goal'),
  ];
  let i = 0;
  const next = () => (i < steps.length ? steps[i++]() : result());
  const header = (title, hint) => h('div', { class: 'stack' },
    h('div', { class: 'small muted' }, `Frage ${i} von ${steps.length}`), h('h2', {}, title), hint ? h('p', { class: 'small muted' }, hint) : null);
  function choice(title, hint, opts, key) {
    openSheet('Bedarfsrechner', (close) => h('div', { class: 'stack' }, header(title, hint),
      opts.map(([v, label, sub]) => h('button', { class: `btn block left choice ${p[key] === v ? 'sel' : ''}`, onclick: () => { p[key] = v; close(); next(); } },
        h('span', { class: 'grow' }, h('div', {}, label), sub ? h('div', { class: 'small muted' }, sub) : null)))));
  }
  function number(title, unit, key, decimals) {
    openSheet('Bedarfsrechner', (close) => {
      const input = h('input', { class: 'big-input', type: 'text', inputmode: decimals ? 'decimal' : 'numeric', value: String(p[key]).replace('.', ',') });
      setTimeout(() => { input.focus(); input.select(); }, 50);
      const ok = () => {
        const v = parseFloat(input.value.replace(',', '.'));
        if (!Number.isFinite(v) || v < 0) return toast('Bitte eine Zahl eingeben');
        p[key] = v; close(); next();
      };
      input.addEventListener('keydown', (e) => e.key === 'Enter' && ok());
      return h('div', { class: 'stack' }, header(title), h('div', { class: 'row' }, input, h('span', { class: 'unit' }, unit)),
        h('button', { class: 'btn primary block', onclick: ok }, 'Weiter'));
    });
  }
  function result() {
    const t = calcTargets(p);
    openSheet('Dein Bedarf', (close) => h('div', { class: 'stack' },
      h('p', { class: 'small muted' }, `Grundumsatz ${t.bmr} kcal · Gesamtbedarf ${t.tdee} kcal · Ziel: ${GOALS.find((g) => g[0] === p.goal)[1]}`),
      h('div', { class: 'stats four' }, MACROS.map(([k, , u], i) => h('div', { class: 'stat' }, h('strong', {}, `${t[k]}`), h('span', { class: 'muted small' }, `${u} ${['', 'Eiweiß', 'KH', 'Fett'][i]}`)))),
      h('p', { class: 'small muted' }, 'Berechnet mit der Mifflin-St-Jeor-Formel. Eiweiß ca. 2 g pro kg, Fett mind. 25 % der Kalorien, der Rest Kohlenhydrate. Das ist ein Richtwert, keine medizinische Beratung.'),
      h('button', { class: 'btn primary block big', onclick: () => {
        N().profile = p;
        N().targets = { kcal: t.kcal, protein: t.protein, carbs: t.carbs, fat: t.fat };
        save(); close(); rerender();
      } }, 'Als Tagesziel übernehmen')));
  }
  next();
}

function editTargets() {
  const t = N().targets || { kcal: 2500, protein: 160, carbs: 280, fat: 80 };
  openSheet('Tagesziele', (close) => {
    const inputs = {};
    return h('div', { class: 'stack' },
      MACROS.map(([k, l, u]) => h('label', { class: 'field' }, h('span', { class: 'small muted' }, `${l} (${u})`),
        inputs[k] = h('input', { class: 'text-input', type: 'text', inputmode: 'numeric', value: t[k] }))),
      h('button', { class: 'btn primary block', onclick: () => {
        const n = {};
        for (const [k] of MACROS) n[k] = Math.round(parseFloat(inputs[k].value) || t[k]);
        N().targets = n; save(); close(); rerender();
      } }, 'Speichern'),
      h('button', { class: 'btn block', onclick: () => { close(); runQuestionnaire(); } }, 'Bedarfsrechner neu starten'));
  });
}

// ---------------- Ansicht ----------------
let viewDay = null;

export function renderFood() {
  const n = N();
  const k = viewDay || dayKey();
  const isToday = k === dayKey();
  const entries = dayEntries(k);
  const sum = entries.reduce((acc, e) => { const t = totals(e.items, e.factor); for (const x in acc) acc[x] += t[x]; return acc; }, { kcal: 0, protein: 0, carbs: 0, fat: 0 });
  const shift = (d) => { const x = new Date(k + 'T12:00'); x.setDate(x.getDate() + d); viewDay = dayKey(x) === dayKey() ? null : dayKey(x); rerender(); };

  const page = h('div', { class: 'page' },
    h('div', { class: 'top' },
      h('button', { class: 'btn icon', onclick: () => shift(-1) }, '‹'),
      h('h1', { class: 'grow center' }, isToday ? 'Essen heute' : new Date(k + 'T12:00').toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' })),
      h('button', { class: 'btn icon', disabled: isToday, onclick: () => shift(1) }, '›')));

  if (!n.targets) {
    page.append(h('div', { class: 'card accent stack' }, h('h2', {}, 'Wie viel solltest du essen?'),
      h('p', { class: 'muted small' }, '7 kurze Fragen, dann kennst du deinen Bedarf an Kalorien, Eiweiß, Kohlenhydraten und Fett.'),
      h('button', { class: 'btn primary block big', onclick: runQuestionnaire }, 'Bedarf ermitteln')));
  }

  const t = n.targets;
  page.append(h('div', { class: 'card stack', onclick: t ? editTargets : null },
    MACROS.map(([key, label, unit]) => {
      const val = r0(sum[key]);
      const goal = t ? t[key] : null;
      const pct = goal ? Math.min(100, (val / goal) * 100) : 0;
      const over = goal && val > goal * 1.05;
      return h('div', { class: 'macro' },
        h('div', { class: 'row between' }, h('span', { class: key === 'kcal' ? 'strong' : '' }, label),
          h('span', { class: 'small' }, h('strong', {}, val), goal ? ` / ${goal} ${unit}` : ` ${unit}`,
            goal ? h('span', { class: 'muted' }, ` · ${over ? `+${val - goal}` : `noch ${goal - val}`}`) : null)),
        h('div', { class: 'bar' }, h('div', { class: `fill ${key} ${over ? 'over' : ''}`, style: `width:${pct}%` })));
    })));

  page.append(waterCard(k));

  page.append(h('div', { class: 'add-row' },
    h('button', { class: 'btn primary big grow', onclick: () => takePhoto(k) }, '📷 Foto'),
    h('button', { class: 'btn big', onclick: () => describeText(k) }, '✍️ Text'),
    h('button', { class: 'btn big', onclick: () => pickRecent(k) }, '↺ Nochmal')));

  for (const [m, label] of Object.entries(MEALS)) {
    const list = entries.filter((e) => e.meal === m);
    if (!list.length) continue;
    const mt = list.reduce((a, e) => a + totals(e.items, e.factor).kcal, 0);
    page.append(h('div', { class: 'card stack' },
      h('div', { class: 'row between' }, h('h2', {}, label), h('span', { class: 'muted small' }, `${r0(mt)} kcal`)),
      list.map((e) => entryRow(e))));
  }
  if (!entries.length) page.append(h('p', { class: 'muted center small' }, isToday ? 'Noch nichts erfasst. Fotografier einfach deine nächste Mahlzeit.' : 'An diesem Tag wurde nichts erfasst.'));
  return page;
}

function entryRow(e) {
  const t = totals(e.items, e.factor);
  const fav = N().favorites.includes(e.key);
  return h('button', { class: 'list-row', onclick: () => editEntry(e) },
    e.thumb ? h('img', { class: 'thumb', src: e.thumb, alt: '' }) : h('span', { class: 'thumb ph' }, fav ? '★' : '🍽'),
    h('span', { class: 'grow left' }, h('div', {}, e.title),
      h('div', { class: 'muted small' }, `${new Date(e.ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} · E ${r0(t.protein)} · K ${r0(t.carbs)} · F ${r0(t.fat)}`)),
    h('strong', {}, `${r0(t.kcal)}`));
}

// ---------------- Erfassen ----------------
function entryKey(title, items) {
  return (title + '|' + items.map((i) => `${i.name}:${Math.round(i.grams)}`).join(',')).toLowerCase();
}

function takePhoto(k) {
  if (!C.user) return toast('Für die KI-Erkennung musst du angemeldet sein.');
  const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment' });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const { data, thumb } = await shrinkImage(file);
      await analyze({ image: data, mediaType: 'image/jpeg' }, k, thumb);
    } catch (e) { toast('Foto konnte nicht gelesen werden'); }
  });
  input.click();
}

function describeText(k) {
  if (!C.user) return toast('Für die KI-Erkennung musst du angemeldet sein.');
  openSheet('Was hast du gegessen?', (close) => {
    const ta = h('textarea', { class: 'text-input', rows: 3, placeholder: 'z. B. 200 g Hähnchenbrust, 150 g Reis, etwas Soße' });
    setTimeout(() => ta.focus(), 50);
    return h('div', { class: 'stack' }, ta, h('button', { class: 'btn primary block', onclick: () => {
      const text = ta.value.trim();
      if (!text) return;
      close();
      analyze({ text }, k, null);
    } }, 'Berechnen'));
  });
}

async function analyze(payload, k, thumb) {
  openSheet('KI schaut sich das an …', h('div', { class: 'stack center' }, h('div', { class: 'spinner' }), h('p', { class: 'muted small' }, 'Das dauert meist 5 bis 15 Sekunden.')));
  try {
    const { data, error } = await C.client.functions.invoke('analyze-food', { body: payload });
    if (error) {
      let msg = `Die KI ist gerade nicht erreichbar. (${error.message || 'unbekannt'})`;
      try { const j = await error.context.json(); if (j.error) msg = j.error; } catch (e) { /* ignorieren */ }
      if (error.context && error.context.status === 404) msg = 'Die Funktion „analyze-food“ ist in Supabase nicht angelegt.';
      throw new Error(msg);
    }
    if (!data.is_food || !data.items?.length) throw new Error('Auf dem Foto wurde kein Essen erkannt.');
    const ts = k === dayKey() ? Date.now() : new Date(k + 'T12:00').getTime();
    const entry = { id: S.uid(), ts, date: k, meal: mealFor(ts), title: data.title, note: data.note, items: data.items, factor: 1, thumb, source: payload.image ? 'photo' : 'text' };
    entry.key = entryKey(entry.title, entry.items);
    closeSheet();
    reviewEntry(entry, true);
  } catch (e) {
    openSheet('Erkennung hat nicht geklappt', h('div', { class: 'stack' },
      h('p', {}, e.message || 'Fehler bei der Erkennung'),
      h('p', { class: 'small muted' }, 'Schick mir gern einen Screenshot davon.')));
  }
}

/** Ergebnis prüfen: Portion mit + und − anpassen, dann speichern. */
function reviewEntry(entry, isNew) {
  const draw = (wrap) => {
    const t = totals(entry.items, entry.factor);
    const put = (...nodes) => wrap.replaceChildren(...nodes.flat(Infinity).filter(Boolean));
    put(
      entry.thumb ? h('img', { class: 'review-img', src: entry.thumb, alt: '' }) : null,
      h('h2', { onclick: () => renameEntry(entry, () => draw(wrap)) }, entry.title, ' ✎'),
      entry.note ? h('p', { class: 'small muted' }, entry.note) : null,
      h('div', { class: 'stats four' }, MACROS.map(([k, , u], i) => h('div', { class: 'stat' }, h('strong', {}, r0(t[k])), h('span', { class: 'muted small' }, `${u} ${['', 'Eiweiß', 'KH', 'Fett'][i]}`)))),
      h('div', { class: 'group-label' }, 'Portion'),
      h('div', { class: 'stepper wide' },
        h('button', { class: 'sbtn', onclick: () => { entry.factor = Math.max(0.25, +(entry.factor - 0.25).toFixed(2)); draw(wrap); } }, '−'),
        h('div', { class: 'sval' }, h('span', {}, `${Math.round(entry.factor * 100)} %`), h('small', {}, 'der geschätzten Menge')),
        h('button', { class: 'sbtn', onclick: () => { entry.factor = +(entry.factor + 0.25).toFixed(2); draw(wrap); } }, '+')),
      h('div', { class: 'group-label' }, 'Bestandteile (antippen zum Ändern)'),
      entry.items.map((it, i) => h('button', { class: 'list-row', onclick: () => editItem(entry, i, () => draw(wrap)) },
        h('span', { class: 'grow left' }, h('div', {}, it.name), h('div', { class: 'muted small' }, `${r0(it.grams * entry.factor)} g · E ${r0(it.protein * entry.factor)} · K ${r0(it.carbs * entry.factor)} · F ${r0(it.fat * entry.factor)}`)),
        h('strong', {}, r0(it.kcal * entry.factor)))),
      h('div', { class: 'group-label' }, 'Mahlzeit'),
      h('div', { class: 'chips' }, Object.entries(MEALS).map(([m, l]) => h('button', { class: `chip ${entry.meal === m ? 'sel' : ''}`, onclick: () => { entry.meal = m; draw(wrap); } }, l))),
      h('button', { class: 'btn primary block big', onclick: () => {
        const log = N().log;
        if (isNew) log.push(entry);
        entry.updatedAt = Date.now();
        pruneThumbs();
        save(); closeSheet(); rerender(); toast('Gespeichert');
      } }, isNew ? 'Speichern' : 'Fertig'),
      h('div', { class: 'row gap' },
        h('button', { class: 'btn small grow', onclick: () => { toggleFav(entry); draw(wrap); } }, N().favorites.includes(entry.key) ? '★ Favorit' : '☆ Als Favorit'),
        !isNew && h('button', { class: 'btn small danger grow', onclick: () => confirmSheet('Eintrag löschen?', entry.title, 'Löschen', () => { entry.deleted = true; entry.updatedAt = Date.now(); save(); rerender(); }, true) }, 'Löschen')));
  };
  openSheet(isNew ? 'Erkannt' : 'Eintrag', () => { const wrap = h('div', { class: 'stack' }); draw(wrap); return wrap; });
}

const editEntry = (e) => reviewEntry(e, false);

/** Vorschaubilder nur 14 Tage behalten, damit die gesicherten Daten klein bleiben. */
function pruneThumbs() {
  const limit = Date.now() - 14 * 86400000;
  for (const e of N().log) if (e.thumb && e.ts < limit) delete e.thumb;
}

function renameEntry(entry) {
  askText('Name der Mahlzeit', entry.title, (v) => { if (v) entry.title = v; reopenReview(entry); });
}

function editItem(entry, i, done) {
  const it = entry.items[i];
  askNumber(`${it.name}: Menge in g`, r0(it.grams * entry.factor), (g) => {
    if (g == null) return;
    const base = it.grams * entry.factor;
    if (g === 0) entry.items.splice(i, 1);
    else if (base > 0) {
      const f = g / base;
      for (const k of ['grams', 'kcal', 'protein', 'carbs', 'fat']) it[k] = it[k] * f;
    }
    reopenReview(entry, done);
  }, { unit: 'g', decimals: false });
}

function reopenReview(entry) {
  const isNew = !N().log.includes(entry);
  reviewEntry(entry, isNew);
}

function toggleFav(entry) {
  const f = N().favorites;
  const i = f.indexOf(entry.key);
  if (i >= 0) f.splice(i, 1); else f.push(entry.key);
  if (N().log.includes(entry)) save();
}

/** Frühere Einträge zum erneuten Eintragen: Favoriten zuerst, dann die häufigsten. */
function pickRecent(k) {
  const seen = new Map();
  for (const e of [...N().log].reverse()) {
    if (e.deleted) continue;
    const x = seen.get(e.key);
    if (x) x.count++; else seen.set(e.key, { e, count: 1 });
  }
  const favs = N().favorites;
  const list = [...seen.values()].sort((a, b) => (favs.includes(b.e.key) - favs.includes(a.e.key)) || b.count - a.count || b.e.ts - a.e.ts).slice(0, 40);
  openSheet('Nochmal essen', (close) => h('div', { class: 'stack list' },
    list.length ? list.map(({ e, count }) => {
      const t = totals(e.items, e.factor);
      return h('button', { class: 'list-row', onclick: () => {
        const ts = k === dayKey() ? Date.now() : new Date(k + 'T12:00').getTime();
        const copy = { ...JSON.parse(JSON.stringify(e)), id: S.uid(), ts, date: k, meal: mealFor(ts), updatedAt: Date.now() };
        N().log.push(copy); save(); close(); rerender(); toast(`${e.title} eingetragen`);
      } },
        e.thumb ? h('img', { class: 'thumb', src: e.thumb, alt: '' }) : h('span', { class: 'thumb ph' }, favs.includes(e.key) ? '★' : '🍽'),
        h('span', { class: 'grow left' }, h('div', {}, e.title), h('div', { class: 'muted small' }, `${count}× gegessen · ${fmtDate(e.ts)}`)),
        h('strong', {}, `${r0(t.kcal)}`));
    }) : h('p', { class: 'muted' }, 'Noch keine früheren Einträge.')));
}

// ---------------- Bild verkleinern ----------------
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = reject;
    img.src = url;
  });
}

async function shrinkImage(file) {
  const img = await loadImage(file);
  const draw = (max, quality) => {
    const s = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * s);
    c.height = Math.round(img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', quality);
  };
  const big = draw(1024, 0.8);
  return { data: big.split(',')[1], thumb: draw(72, 0.55) };
}


// ---------- Wasser ----------
const fmtL = (ml) => `${(ml / 1000).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 2 })} l`;
function waterGoal() {
  const n = N();
  if (n.waterGoal) return n.waterGoal;
  const bw = state.bodyweight[state.bodyweight.length - 1];
  const kg = (bw && bw.kg) || (n.profile && n.profile.weight) || 80;
  return Math.round((kg * 35) / 250) * 250; // ca. 35 ml pro kg, auf 250 ml gerundet
}
function addWater(k, ml) {
  const n = N();
  n.water = { ...(n.water || {}) };
  n.water[k] = Math.max(0, (n.water[k] || 0) + ml);
  const old = dayKey(new Date(Date.now() - 120 * 864e5));
  for (const key of Object.keys(n.water)) if (key < old) delete n.water[key];
  save();
  rerender();
}
function waterCard(k) {
  const goal = waterGoal();
  const ml = (N().water || {})[k] || 0;
  const pct = Math.min(100, (ml / goal) * 100);
  return h('div', { class: 'card stack water' },
    h('div', { class: 'row between' },
      h('span', { class: 'strong' }, '💧 Wasser'),
      h('button', { class: 'plain small', onclick: () => askNumber('Tagesziel Wasser', goal / 1000, (v) => { if (v) { N().waterGoal = Math.round(v * 1000); save(); rerender(); } }, { unit: 'Liter' }) },
        h('strong', {}, fmtL(ml)), ` / ${fmtL(goal)} `, h('span', { class: 'muted' }, ml >= goal ? '✓ geschafft' : `· noch ${fmtL(goal - ml)}`))),
    h('div', { class: 'bar' }, h('div', { class: `fill water ${ml >= goal ? 'done' : ''}`, style: `width:${pct}%` })),
    h('div', { class: 'water-btns' },
      h('button', { class: 'btn', onclick: () => addWater(k, 250) }, '🥛 +250 ml'),
      h('button', { class: 'btn', onclick: () => addWater(k, 500) }, '🍶 +500 ml'),
      h('button', { class: 'btn icon', 'aria-label': 'Rückgängig', disabled: !ml, onclick: () => addWater(k, -250) }, '−')));
}
