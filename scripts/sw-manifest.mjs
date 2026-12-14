#!/usr/bin/env node
// AZM 2.0 P7 – Vorbereitung Service-Worker-Dateiliste (R-04/R-05). Ändert sw.js NICHT.
// Ermittelt aus index.html und js/app.js den vollständigen Modulgraphen (statische und dynamische Importe) und vergleicht ihn
// mit der aktuellen FILES-Liste in sw.js. Ausgabe: vorgeschlagene Precache-Liste (scripts/sw-precache.proposed.json).
//   node scripts/sw-manifest.mjs          → Datei schreiben und Lücken melden
//   node scripts/sw-manifest.mjs --check  → Exit 1, wenn die vorgeschlagene Liste veraltet ist
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'scripts', 'sw-precache.proposed.json');
/** Nie in den Client-Cache: Server-Kern, Generatoren, Tests. */
export const SERVER_ONLY = Object.freeze(['js/ai-coach-server-core.js']);

/** Relative Modulpfade aus Quelltext (import … from '…', import('…'), export … from '…'). @param {string} src */
export function importSpecifiers(src) {
  const out = new Set();
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  for (const re of [/\bimport\s+(?:[^'"()]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/g, /\bexport\s+[^'";]*?\s+from\s+['"](\.{1,2}\/[^'"]+)['"]/g, /\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g]) {
    for (const m of noComments.matchAll(re)) out.add(m[1]);
  }
  return [...out];
}

/** Modulgraph ab Einstiegspunkten. @param {string[]} entries relativ zu ROOT */
export function moduleGraph(entries, root = ROOT) {
  const seen = new Set(); const missing = []; const stack = [...entries];
  while (stack.length) {
    const rel = stack.pop();
    if (seen.has(rel)) continue;
    const abs = join(root, rel);
    if (!existsSync(abs)) { missing.push(rel); continue; }
    seen.add(rel);
    for (const s of importSpecifiers(readFileSync(abs, 'utf8'))) stack.push(relative(root, normalize(join(dirname(abs), s))).split('\\').join('/'));
  }
  return { modules: [...seen].sort(), missing };
}

/** FILES-Liste aus sw.js lesen (ohne Ausführung). */
export function currentSwFiles(root = ROOT) {
  const src = readFileSync(join(root, 'sw.js'), 'utf8');
  const version = (src.match(/const VERSION = '([^']+)'/) || [])[1] || null;
  const pick = (name) => { const m = src.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`)); return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null; };
  // Release 2.0: nach der Aktivierung (scripts/release-activate.mjs) hat sw.js die Listen REQUIRED + OPTIONAL statt FILES.
  const files = pick('FILES') || [...(pick('REQUIRED') || []), ...(pick('OPTIONAL') || [])];
  return { version, files, generated: /ERZEUGT von scripts\/build-sw-release\.mjs/.test(src) };
}

export function buildProposal(root = ROOT) {
  const sw = currentSwFiles(root);
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const entries = [...html.matchAll(/<script[^>]*\ssrc="([^"?]+)/g)].map((m) => m[1]);
  const g = moduleGraph(entries, root);
  const assets = sw.files.filter((f) => !f.endsWith('.js'));
  const modules = g.modules.filter((f) => !SERVER_ONLY.includes(f));
  const files = [...assets, ...modules];
  return {
    note: sw.generated ? 'AKTIV: sw.js ist der erzeugte Release-Service-Worker (VERSION ' + sw.version + ').'
      : 'Vorbereitet in P7, NICHT aktiv. sw.js bleibt unverändert (VERSION ' + sw.version + ') bis zur Release-Freigabe.',
    currentVersion: sw.version,
    files,
    addedVsCurrent: modules.filter((f) => !sw.files.includes(f)),
    removedVsCurrent: sw.files.filter((f) => f.endsWith('.js') && !modules.includes(f)),
    missingImports: g.missing,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const p = buildProposal();
  const text = JSON.stringify(p, null, 2) + '\n';
  if (process.argv.includes('--check')) {
    const cur = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (cur !== text) { console.error('sw-precache.proposed.json veraltet – node scripts/sw-manifest.mjs ausführen'); process.exit(1); }
    console.log(`OK: ${p.files.length} Dateien, ${p.addedVsCurrent.length} fehlen in sw.js, fehlende Importe ${p.missingImports.length}`);
  } else {
    writeFileSync(OUT, text);
    console.log(`geschrieben: ${relative(ROOT, OUT)} (${p.files.length} Dateien; ${p.addedVsCurrent.length} fehlen derzeit in sw.js; fehlende Importe ${p.missingImports.length})`);
  }
}
