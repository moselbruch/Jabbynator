// Erzeugt das Bündel des serverseitigen KI-Coach-Kerns (P7) für die Edge Function ai-coach:
//   supabase/functions/ai-coach/azm-ai-coach.generated.js
//
// N1 (C-165): zusätzlich das gemeinsame Server-Gate (js/server-gate-core.js) – im Bündel des KI-Coach UND als erzeugte
// Kopie für generate-plan:  supabase/functions/generate-plan/azm-server-gate.generated.js
//
//   node scripts/build-ai-coach.mjs          schreibt beide Dateien
//   node scripts/build-ai-coach.mjs --check  prüft nur, ob beide Dateien zu den Quellen passen (Exit 1, wenn nicht)
//
// Eine kanonische Implementierung (js/training-engine/ai-interface.js + js/server-gate-core.js + js/ai-coach-server-core.js),
// keine Handkopie. Die Quellen werden in Abhängigkeitsreihenfolge aneinandergehängt; nur die erlaubten Importzeilen des Kerns
// (aus ./training-engine/ai-interface.js und ./server-gate-core.js) werden entfernt. Andere Importe, import.meta, dynamische
// Importe oder doppelte Namen auf oberster Ebene brechen den Build ab. Das Server-Gate selbst hat keine Importe (Safety Core
// und Katalog werden injiziert). Ohne Abhängigkeiten (nur Node-Bordmittel).
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = 'supabase/functions/ai-coach/azm-ai-coach.generated.js';
export const GATE_SRC = 'js/server-gate-core.js';
export const GATE_OUT = 'supabase/functions/generate-plan/azm-server-gate.generated.js';
export const SOURCES = Object.freeze(['js/training-engine/ai-interface.js', GATE_SRC, 'js/ai-coach-server-core.js']);
const ALLOWED_IMPORTS = [/^import\s*\{[^}]*\}\s*from\s*'\.\/training-engine\/ai-interface\.js';\n/m, /^import\s*\{[^}]*\}\s*from\s*'\.\/server-gate-core\.js';\n/m];

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');

/** @param {(rel: string) => string} read */
export function buildBundle(read = (rel) => readFileSync(join(ROOT, rel), 'utf8')) {
  const sums = [];
  const parts = [];
  const names = new Map();
  for (const rel of SOURCES) {
    let src = read(rel).replace(/\r\n/g, '\n');
    sums.push(`//   ${createHash('sha256').update(src).digest('hex')}  ${rel}`);
    if (rel === 'js/ai-coach-server-core.js') {
      for (const re of ALLOWED_IMPORTS) {
        if (!re.test(src)) throw new Error(`${rel}: erwarteter Import ${re} fehlt`);
        src = src.replace(re, '');
      }
    }
    const code = stripComments(src);
    if (/^\s*import\s/m.test(code) || /\bimport\s*\(/.test(code)) throw new Error(`${rel}: nicht unterstützter Import`);
    if (/\bimport\.meta\b/.test(code)) throw new Error(`${rel}: import.meta wird nicht unterstützt`);
    for (const m of src.matchAll(/^(?:export\s+)?(?:const|let|var|function|class|async function)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (names.has(m[1])) throw new Error(`Name doppelt auf oberster Ebene: ${m[1]} (${names.get(m[1])} und ${rel})`);
      names.set(m[1], rel);
    }
    parts.push(`// ---- ${rel} ----\n${src.replace(/\n+$/, '')}\n`);
  }
  return [
    '// GENERIERT – NICHT VON HAND ÄNDERN. Quelle: js/training-engine/ai-interface.js + js/server-gate-core.js + js/ai-coach-server-core.js.',
    '// Neu erzeugen: node scripts/build-ai-coach.mjs   ·   Drift-Prüfung: node scripts/build-ai-coach.mjs --check',
    '// Typprüfung erfolgt an den Quelldateien (tsc --strict).',
    '// Quellen (SHA-256):',
    ...sums,
    '// @ts-nocheck',
    '// deno-lint-ignore-file',
    '',
    ...parts,
  ].join('\n');
}

/**
 * Erzeugte Kopie des gemeinsamen Server-Gates für generate-plan: Kopfzeilen + Quelle byte-gleich (die Quelle hat keine Importe).
 * @param {(rel: string) => string} read
 */
export function buildGate(read = (rel) => readFileSync(join(ROOT, rel), 'utf8')) {
  const src = read(GATE_SRC).replace(/\r\n/g, '\n');
  const code = stripComments(src);
  if (/^\s*import\s/m.test(code) || /\bimport\s*\(/.test(code) || /\bimport\.meta\b/.test(code)) throw new Error(`${GATE_SRC}: Importe sind im Server-Gate nicht erlaubt`);
  return [
    `// GENERIERT – NICHT VON HAND ÄNDERN. Quelle: ${GATE_SRC} (gemeinsames Server-Gate, N1/C-165).`,
    '// Neu erzeugen: node scripts/build-ai-coach.mjs   ·   Drift-Prüfung: node scripts/build-ai-coach.mjs --check',
    `// sha256(Quelle) = ${createHash('sha256').update(src).digest('hex')}`,
    '// @ts-nocheck',
    '// deno-lint-ignore-file',
    '',
    src.replace(/\n+$/, ''),
    '',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let stale = false;
  for (const [rel, out] of [[OUT, buildBundle()], [GATE_OUT, buildGate()]]) {
    const file = join(ROOT, rel);
    if (process.argv.includes('--check')) {
      let cur = '';
      try { cur = readFileSync(file, 'utf8'); } catch { /* fehlt */ }
      if (cur !== out) { console.error(`${rel} ist veraltet. Bitte „node scripts/build-ai-coach.mjs“ ausführen.`); stale = true; } else console.log(`${rel} ist aktuell.`);
    } else {
      writeFileSync(file, out);
      console.log(`${rel} geschrieben (${out.length} Zeichen).`);
    }
  }
  if (stale) process.exit(1);
}
