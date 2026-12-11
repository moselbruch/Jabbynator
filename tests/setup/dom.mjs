// Minimale Browser-Attrappen, damit die App-Module (js/*.js) in Node geladen werden können.
const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const el = () => new Proxy(function () {}, {
  get: (t, p) => (p === 'classList' ? { toggle() {}, add() {}, remove() {}, contains() { return false; } } : p === 'style' ? {} : p === Symbol.toPrimitive ? () => '' : el()),
  apply: () => el(), set: () => true,
});
globalThis.document = el();
globalThis.window = globalThis;
globalThis.location = { hash: '', href: '' };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.addEventListener = () => {};
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms) => { const t = realSetInterval(fn, ms); t.unref?.(); return t; };
