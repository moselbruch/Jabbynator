// Kleine UI-Helfer ohne Framework.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const fmtKg = (w) => (w == null ? '–' : String(w).replace('.', ','));
export const fmtDate = (t, opts = { day: '2-digit', month: '2-digit' }) => new Date(t).toLocaleDateString('de-DE', opts);
export const fmtWeekday = (t) => new Date(t).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
export const parseNum = (s) => {
  const n = parseFloat(String(s).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

// ---------- Bottom-Sheet ----------
const sheetEl = () => document.getElementById('sheet');

export function openSheet(title, body, { onClose } = {}) {
  const el = sheetEl();
  el.innerHTML = '';
  const close = () => {
    el.hidden = true;
    el.innerHTML = '';
    onClose && onClose();
  };
  el.append(
    h('div', { class: 'sheet-bg', onclick: close }),
    h('div', { class: 'sheet-card' },
      h('div', { class: 'sheet-head' }, h('h3', {}, title), h('button', { class: 'btn ghost', onclick: close }, 'Schließen')),
      typeof body === 'function' ? body(close) : body)
  );
  el.hidden = false;
  return close;
}

export function closeSheet() {
  const el = sheetEl();
  el.hidden = true;
  el.innerHTML = '';
}

/** Zahlen-Eingabe per Sheet (Ziffernblock des iPhones). */
export function askNumber(title, value, onOk, { decimals = true, unit = '' } = {}) {
  openSheet(title, (close) => {
    const input = h('input', {
      class: 'big-input', type: 'text', inputmode: decimals ? 'decimal' : 'numeric',
      value: value == null ? '' : String(value).replace('.', ','),
    });
    setTimeout(() => { input.focus(); input.select(); }, 50);
    const ok = () => { onOk(parseNum(input.value)); close(); };
    input.addEventListener('keydown', (e) => e.key === 'Enter' && ok());
    return h('div', { class: 'stack' }, h('div', { class: 'row' }, input, unit && h('span', { class: 'unit' }, unit)),
      h('button', { class: 'btn primary block', onclick: ok }, 'Übernehmen'));
  });
}

export function askText(title, value, onOk, { placeholder = '', multiline = false } = {}) {
  openSheet(title, (close) => {
    const input = multiline
      ? h('textarea', { class: 'text-input', rows: 3, placeholder }, value || '')
      : h('input', { class: 'text-input', type: 'text', value: value || '', placeholder });
    setTimeout(() => input.focus(), 50);
    const ok = () => { onOk(input.value.trim()); close(); };
    if (!multiline) input.addEventListener('keydown', (e) => e.key === 'Enter' && ok());
    return h('div', { class: 'stack' }, input, h('button', { class: 'btn primary block', onclick: ok }, 'Speichern'));
  });
}

export function confirmSheet(title, text, okLabel, onOk, danger = false) {
  openSheet(title, (close) => h('div', { class: 'stack' }, h('p', {}, text),
    h('button', { class: `btn ${danger ? 'danger' : 'primary'} block`, onclick: () => { close(); onOk(); } }, okLabel)));
}

// ---------- Hinweis ----------
export function toast(msg) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 2200);
}

// ---------- Signal am Ende der Pause ----------
let audioCtx;
export function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { /* ignorieren */ }
}
export function signal() {
  if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
  try {
    unlockAudio();
    const t0 = audioCtx.currentTime;
    [0, 0.25, 0.5].forEach((d) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.4, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.18);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + d);
      o.stop(t0 + d + 0.2);
    });
  } catch (e) { /* ignorieren */ }
}

// ---------- Bildschirm anlassen ----------
let wakeLock = null;
export async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (e) { /* nicht unterstützt */ }
}

// ---------- Mini-Liniendiagramm (SVG) ----------
export function lineChart(points, { unit = 'kg', height = 160 } = {}) {
  // points: [{x: timestamp, y: number}], älteste zuerst
  const W = 340, H = height, P = { l: 36, r: 10, t: 12, b: 22 };
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'chart');
  if (points.length < 2) {
    const t = document.createElementNS(svgNS, 'text');
    t.setAttribute('x', W / 2); t.setAttribute('y', H / 2); t.setAttribute('text-anchor', 'middle');
    t.setAttribute('class', 'chart-empty');
    t.textContent = 'Kurve ab 2 Einheiten';
    svg.append(t);
    return svg;
  }
  const ys = points.map((p) => p.y);
  let min = Math.min(...ys), max = Math.max(...ys);
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * 0.1; min -= pad; max += pad;
  const x0 = points[0].x, x1 = points[points.length - 1].x || x0 + 1;
  const X = (x) => P.l + ((x - x0) / Math.max(1, x1 - x0)) * (W - P.l - P.r);
  const Y = (y) => P.t + (1 - (y - min) / (max - min)) * (H - P.t - P.b);
  const add = (tag, attrs, text) => {
    const el = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text != null) el.textContent = text;
    svg.append(el);
    return el;
  };
  for (const v of [min + pad, (min + max) / 2, max - pad]) {
    add('line', { x1: P.l, x2: W - P.r, y1: Y(v), y2: Y(v), class: 'grid' });
    add('text', { x: P.l - 6, y: Y(v) + 4, 'text-anchor': 'end', class: 'axis' }, fmtKg(Math.round(v * 10) / 10));
  }
  add('text', { x: P.l, y: H - 6, class: 'axis' }, fmtDate(x0));
  add('text', { x: W - P.r, y: H - 6, 'text-anchor': 'end', class: 'axis' }, fmtDate(x1));
  add('path', { d: points.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' '), class: 'line' });
  points.forEach((p) => add('circle', { cx: X(p.x), cy: Y(p.y), r: 3.5, class: 'dot' }).append(
    Object.assign(document.createElementNS(svgNS, 'title'), { textContent: `${fmtDate(p.x)}: ${fmtKg(p.y)} ${unit}` })));
  return svg;
}
