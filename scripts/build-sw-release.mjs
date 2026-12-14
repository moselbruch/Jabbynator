#!/usr/bin/env node
// AZM N2 – Release-Kandidat für den Service Worker (R-04/R-05). Ändert sw.js NICHT.
// Quelle: scripts/sw-release.template.js (Logik) + Dateiliste aus dem Modulgraphen (scripts/sw-manifest.mjs, buildProposal).
//   node scripts/build-sw-release.mjs --version jabby-v73   → release/sw.candidate.js schreiben
//   node scripts/build-sw-release.mjs --check               → Exit 1, wenn Kandidat veraltet (Version aus dem Kandidaten)
//   Optionen: --out <pfad> (Standard release/sw.candidate.js), --allow-same (Version darf ≤ sw.js sein, nur für Tests)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProposal, currentSwFiles } from './sw-manifest.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUT = join(ROOT, 'release', 'sw.candidate.js');
const TEMPLATE = join(ROOT, 'scripts', 'sw-release.template.js');
const PROPOSAL = join(ROOT, 'scripts', 'sw-precache.proposed.json');
/** Optionale Dateien: Bilder und Schriften (App startet ohne sie). Alles andere ist Pflicht. */
export const OPTIONAL_RE = /\.(png|jpe?g|webp|svg|gif|woff2?)$/i;
const VERSION_RE = /^jabby-v(\d+)$/;

/** @param {string} v */
export const versionNumber = (v) => { const m = VERSION_RE.exec(String(v || '')); return m ? Number(m[1]) : NaN; };

/** Dateien in Pflicht/optional teilen. @param {string[]} files */
export function splitFiles(files) {
  const required = files.filter((f) => !OPTIONAL_RE.test(f));
  const optional = files.filter((f) => OPTIONAL_RE.test(f));
  return { required, optional };
}

/** Kandidaten-Quelltext erzeugen. @param {{version:string, files:string[], template?:string}} o */
export function renderCandidate({ version, files, template = readFileSync(TEMPLATE, 'utf8') }) {
  if (!VERSION_RE.test(version)) throw new Error(`Ungültige Version "${version}" (erwartet jabby-vNN)`);
  if (new Set(files).size !== files.length) throw new Error('Doppelte Einträge in der Dateiliste');
  const { required, optional } = splitFiles(files);
  for (const must of ['./', 'index.html', 'js/app.js']) if (!required.includes(must)) throw new Error(`Pflichtdatei fehlt: ${must}`);
  const list = (a) => '[\n' + a.map((f) => `  ${JSON.stringify(f).replace(/^"|"$/g, "'")},`).join('\n') + '\n]';
  const out = template
    .replace("const VERSION = '__VERSION__';", `const VERSION = '${version}';`)
    .replace('/*__REQUIRED__*/[]', list(required))
    .replace('/*__OPTIONAL__*/[]', list(optional))
    .replace('// AZM Release-Kandidat Service Worker – VORLAGE für scripts/build-sw-release.mjs (nicht direkt ausliefern).',
      `// AZM Release-Kandidat Service Worker ${version} – ERZEUGT von scripts/build-sw-release.mjs, nicht von Hand ändern.`);
  if (out.includes('__VERSION__') || out.includes('/*__')) throw new Error('Vorlage: Platzhalter nicht ersetzt');
  return out;
}

/** Version aus vorhandenem Kandidaten lesen. @param {string} src */
export const candidateVersion = (src) => (src.match(/const VERSION = '([^']+)'/) || [])[1] || null;

/** Liste der Dateien im Kandidaten (Pflicht + optional). @param {string} src */
export function candidateFiles(src) {
  const pick = (name) => { const m = src.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`)); return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : []; };
  return { required: pick('REQUIRED'), optional: pick('OPTIONAL') };
}

function arg(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; }

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = arg('--out') ? join(process.cwd(), arg('--out')) : DEFAULT_OUT;
  const p = buildProposal();
  const fail = (m) => { console.error(m); process.exit(1); };
  const savedProposal = existsSync(PROPOSAL) ? JSON.parse(readFileSync(PROPOSAL, 'utf8')) : null;
  if (JSON.stringify(savedProposal) !== JSON.stringify(p)) fail('scripts/sw-precache.proposed.json veraltet – zuerst node scripts/sw-manifest.mjs ausführen');
  if (p.missingImports.length) fail(`Fehlende Importe im Modulgraphen: ${p.missingImports.join(', ')}`);
  if (process.argv.includes('--check')) {
    if (!existsSync(out)) fail(`${relative(ROOT, out)} fehlt – node scripts/build-sw-release.mjs --version jabby-vNN`);
    const cur = readFileSync(out, 'utf8');
    const version = candidateVersion(cur);
    const want = renderCandidate({ version, files: p.files });
    if (cur !== want) fail(`${relative(ROOT, out)} veraltet – node scripts/build-sw-release.mjs --version ${version}`);
    console.log(`OK: Kandidat ${version}, ${p.files.length} Dateien (aktiv: sw.js ${currentSwFiles().version})`);
  } else {
    const version = arg('--version');
    if (!version) fail('--version jabby-vNN fehlt');
    const active = currentSwFiles().version;
    if (!process.argv.includes('--allow-same') && !(versionNumber(version) > versionNumber(active)))
      fail(`Version ${version} muss größer sein als die aktive ${active} (auch beim Rollback immer hochzählen)`);
    const src = renderCandidate({ version, files: p.files });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, src);
    const s = splitFiles(p.files);
    console.log(`geschrieben: ${relative(ROOT, out)} (${version}; ${s.required.length} Pflicht, ${s.optional.length} optional)`);
  }
}
