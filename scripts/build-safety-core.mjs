// Erzeugt die Bündel des AZM Safety Core (Phase P0.1b.1, ab P0.1b.2 zwei Ziele):
//   server:  supabase/functions/generate-plan/azm-safety-core.generated.js  (Edge Function generate-plan)
//   browser: js/azm-safety-core.browser.generated.js                        (App, über js/safety-gate.js)
//
//   node scripts/build-safety-core.mjs          schreibt beide Bündel
//   node scripts/build-safety-core.mjs --check  prüft nur, ob beide Bündel zum aktuellen js/core passen (Exit 1, wenn nicht)
//
// Eine kanonische Implementierung (js/core/*.js), keine Handkopie: Das Bündel wird deterministisch abgeleitet, und ein
// Test (tests/safety-api-bundle.test.mjs) erzeugt es bei jedem Lauf neu und vergleicht es Byte für Byte.
// Ohne Abhängigkeiten (nur Node-Bordmittel). Jedes Modul wird in einen eigenen Funktionsbereich gekapselt, damit
// gleichnamige interne Hilfsfunktionen (z. B. deepFreeze, own, fnv) nicht kollidieren.
// Blöcke zwischen „// @azm-test-only:begin“ und „// @azm-test-only:end“ (synthetische Policy-Fabrik) werden NICHT
// übernommen: Der produktive Server kann so keine synthetische Freigabe erzeugen.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Ziele: Reihenfolge = Abhängigkeitsreihenfolge (ein Modul darf nur frühere importieren). */
export const TARGETS = Object.freeze({
  server: Object.freeze({ out: 'supabase/functions/generate-plan/azm-safety-core.generated.js',
    modules: Object.freeze(['contracts', 'reason-codes', 'policy', 'safety', 'legacy', 'safety-display', 'server-adapter']) }),
  browser: Object.freeze({ out: 'js/azm-safety-core.browser.generated.js',
    modules: Object.freeze(['contracts', 'reason-codes', 'policy', 'safety', 'legacy', 'safety-display', 'client-adapter']) }),
});
export const MODULES = TARGETS.server.modules;
export const OUT = TARGETS.server.out;
const BEGIN = '// @azm-test-only:begin';
const END = '// @azm-test-only:end';
const MARK = '@azm-test-only';
const MARKER_LINE = /^\s*\/\/ @azm-test-only:(begin|end)\s*$/;

/**
 * Test-only-Blöcke entfernen. Marker müssen allein am Zeilenanfang stehen (nach Einrückung), dürfen nicht verschachtelt
 * oder vertauscht sein, und jeder Block muss geschlossen werden. Gibt Quelle ohne Blöcke und die entfernten Namen zurück.
 * @param {string} src @param {string} rel
 */
export function stripTestOnly(src, rel) {
  const out = [];
  const removedNames = new Set();
  let inBlock = false;
  let n = 0;
  for (const line of src.split('\n')) {
    n++;
    const hasBegin = line.includes(BEGIN);
    const hasEnd = line.includes(END);
    // P0.1b.3 (B12.6): Jede Zeile mit dem Marker-Namen muss GENAU eine Markerzeile sein (nur Einrückung davor, nichts
    // danach). Zusatzzeichen, andere Schreibweisen oder unbekannte Formen brechen den Build ab.
    if (line.includes(MARK) && !MARKER_LINE.test(line)) throw new Error(`${rel}:${n}: ungültige test-only-Markerzeile`);
    if ((hasBegin || hasEnd) && !MARKER_LINE.test(line)) throw new Error(`${rel}:${n}: test-only-Marker nicht allein am Zeilenanfang`);
    if (hasBegin && hasEnd) throw new Error(`${rel}:${n}: test-only-Marker doppelt in einer Zeile`);
    if (hasBegin) { if (inBlock) throw new Error(`${rel}:${n}: verschachtelter test-only-Block`); inBlock = true; continue; }
    if (hasEnd) { if (!inBlock) throw new Error(`${rel}:${n}: test-only-Ende ohne Anfang`); inBlock = false; continue; }
    if (inBlock) {
      // Nur Deklarationen auf oberster Ebene (ohne Einrückung) gelten als entfernte Namen.
      const m = line.match(/^(?:export\s+)?(?:const|let|function|class|async function)\s+([A-Za-z_$][\w$]*)/);
      if (m) removedNames.add(m[1]);
      continue;
    }
    out.push(line);
  }
  if (inBlock) throw new Error(`${rel}: unvollständiger test-only-Block`);
  const rest = out.join('\n');
  for (const name of removedNames) if (new RegExp(`\\b${name}\\b`).test(rest.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, ''))) throw new Error(`${rel}: entfernter test-only-Name ${name} wird außerhalb des Blocks verwendet`);
  return rest;
}
const ident = (m) => `__azm_${m.replace(/-/g, '_')}`;

/** @param {(rel: string) => string} read @param {keyof typeof TARGETS} target */
export function buildBundle(read = (rel) => readFileSync(join(ROOT, rel), 'utf8'), target = 'server') {
  if (!Object.prototype.hasOwnProperty.call(TARGETS, target)) throw new Error(`Unbekanntes Ziel: ${target}`);
  const MODULES = TARGETS[target].modules;
  const exported = new Map(); // Name → Modul
  const parts = [];
  const sums = [];
  for (const m of MODULES) {
    const rel = `js/core/${m}.js`;
    let src = read(rel).replace(/\r\n/g, '\n');
    sums.push(`//   ${createHash('sha256').update(src).digest('hex')}  ${rel}`);
    // Test-only-Blöcke entfernen (inklusive Markerzeilen), mit strenger Markerprüfung.
    src = stripTestOnly(src, rel);
    if (/\bimport\.meta\b/.test(src)) throw new Error(`${rel}: import.meta wird nicht unterstützt`);
    src = src.replace(/^\/\/ @ts-check\n/, '');
    // Importe → Destrukturierung aus bereits erzeugten Modulen (nur relative Core-Importe zulässig).
    const prologue = [];
    src = src.replace(/^import\s*\{([^}]*)\}\s*from\s*'\.\/([a-z-]+)\.js';\n/gm, (_, names, from) => {
      if (!MODULES.includes(from) || MODULES.indexOf(from) >= MODULES.indexOf(m)) throw new Error(`${rel}: unzulässiger Import ${from}`);
      const list = names.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\s+as\s+/, ': '));
      prologue.push(`  const { ${list.join(', ')} } = ${ident(from)};`);
      return '';
    });
    if (/^\s*import\s/m.test(src) || /\bimport\s*\(/.test(src.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))) throw new Error(`${rel}: nicht unterstützter Import`);
    // N2 (C-176): JSDoc-Typimporte („{import('./contracts.js').ParsedAnswer}“) stehen nur noch in Kommentaren (siehe Prüfung oben).
    // Deno löst sie trotz @ts-nocheck als Modulabhängigkeit auf (deno check scheitert, da das Bündel keine Nachbardateien hat).
    // Im Bündel daher auf den bloßen Typnamen reduzieren; die Typprüfung erfolgt weiterhin an den Quelldateien.
    src = src.replace(/import\(\s*['"]\.\/[a-z-]+\.js['"]\s*\)\./g, '');
    if (/\bimport\s*\(/.test(src)) throw new Error(`${rel}: nicht umschreibbarer import()-Ausdruck`);
    // Exporte erfassen und „export “ entfernen.
    const names = [];
    src = src.replace(/^export\s+(const|let|function|class|async function)\s+([A-Za-z_$][\w$]*)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
    if (/^\s*export\s/m.test(src)) throw new Error(`${rel}: nicht unterstützte export-Form`);
    for (const n of names) {
      if (exported.has(n)) throw new Error(`Exportname doppelt: ${n} (${exported.get(n)} und ${m})`);
      exported.set(n, m);
    }
    const body = src.split('\n').map((l) => (l ? `  ${l}` : l)).join('\n');
    parts.push(`// ---- js/core/${m}.js ----\nconst ${ident(m)} = (() => {\n${prologue.join('\n')}${prologue.length ? '\n' : ''}${body}\n  return Object.freeze({ ${names.join(', ')} });\n})();\n`);
  }
  const exports = [...exported.entries()].map(([n, m]) => `export const ${n} = ${ident(m)}.${n};`).join('\n');
  return [
    `// GENERIERT – NICHT VON HAND ÄNDERN. Ziel: ${target}. Quelle: js/core/*.js (kanonische Implementierung des AZM Safety Core).`,
    '// Neu erzeugen: node scripts/build-safety-core.mjs   ·   Drift-Prüfung: tests/safety-api-bundle.test.mjs',
    '// Ohne Test-only-Blöcke (keine synthetische Policy-Fabrik). Typprüfung erfolgt an den Quelldateien (tsc --strict).',
    '// Quellen (SHA-256):',
    ...sums,
    '// @ts-nocheck',
    '// deno-lint-ignore-file',
    '',
    ...parts,
    exports,
    '',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let stale = false;
  for (const target of /** @type {(keyof typeof TARGETS)[]} */ (Object.keys(TARGETS))) {
    const { out: rel } = TARGETS[target];
    const out = buildBundle(undefined, target);
    const file = join(ROOT, rel);
    if (process.argv.includes('--check')) {
      let cur = '';
      try { cur = readFileSync(file, 'utf8'); } catch { /* fehlt */ }
      if (cur !== out) { console.error(`${rel} ist veraltet. Bitte „node scripts/build-safety-core.mjs“ ausführen.`); stale = true; } else console.log(`${rel} ist aktuell.`);
    } else {
      writeFileSync(file, out);
      console.log(`${rel} geschrieben (${out.length} Zeichen).`);
    }
  }
  if (stale) process.exit(1);
}
