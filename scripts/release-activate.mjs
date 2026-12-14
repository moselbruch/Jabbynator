#!/usr/bin/env node
// AZM Release 2.0 – Aktivierung des Service-Worker-Kandidaten und App-Version in EINEM Schritt (R-04/R-05, C-169, C-189, C-196).
// Ändert NUR sw.js und die Zeile `const VERSION = '…'` in js/app.js. Kein Commit, kein Deployment, keine Flags.
//   node scripts/release-activate.mjs --app-version 2.0 --sw-version jabby-v73 [--root <Ordner>]
// Voraussetzungen (sonst Abbruch ohne Änderung): Vorschlagsliste aktuell, keine fehlenden Importe, Kandidat in
// release/sw.candidate.js aktuell und mit genau --sw-version, Version größer als die aktive sw.js.
// Rollback: NIE alte sw.js zurückkopieren, sondern alten Stand mit NEUER, höherer Version erneut aktivieren
// (siehe audit/AZM_RELEASE_PLAN.md). Danach immer: npm test, npm run test:ui (sw-release), Commit, Deploy nach Freigabe.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProposal, currentSwFiles } from './sw-manifest.mjs';
import { renderCandidate, candidateVersion, versionNumber } from './build-sw-release.mjs';

const APP_VERSION_RE = /^\d+\.\d+(\.\d+)?(-beta\.\d+)?$/; // Beta-Build: z. B. 2.0-beta.1

/** Aktivierung berechnen und (wenn write) schreiben. @param {{root:string, appVersion:string, swVersion:string, write?:boolean}} o */
export function activate({ root, appVersion, swVersion, write = true }) {
  if (!APP_VERSION_RE.test(String(appVersion || ''))) throw new Error(`Ungültige App-Version "${appVersion}" (z. B. 2.0)`);
  const active = currentSwFiles(root);
  if (!(versionNumber(swVersion) > versionNumber(active.version))) throw new Error(`SW-Version ${swVersion} muss größer sein als die aktive ${active.version}`);
  const p = buildProposal(root);
  const saved = JSON.parse(readFileSync(join(root, 'scripts/sw-precache.proposed.json'), 'utf8'));
  if (JSON.stringify(saved) !== JSON.stringify(p)) throw new Error('scripts/sw-precache.proposed.json veraltet – node scripts/sw-manifest.mjs');
  if (p.missingImports.length) throw new Error(`Fehlende Importe: ${p.missingImports.join(', ')}`);
  const cand = readFileSync(join(root, 'release/sw.candidate.js'), 'utf8');
  if (candidateVersion(cand) !== swVersion) throw new Error(`Kandidat hat ${candidateVersion(cand)}, erwartet ${swVersion} – node scripts/build-sw-release.mjs --version ${swVersion}`);
  if (cand !== renderCandidate({ version: swVersion, files: p.files })) throw new Error('Kandidat veraltet – node scripts/build-sw-release.mjs --version ' + swVersion);
  const appPath = join(root, 'js/app.js');
  const app = readFileSync(appPath, 'utf8');
  const m = app.match(/^const VERSION = '([^']+)';$/m);
  if (!m) throw new Error('js/app.js: Zeile const VERSION nicht gefunden');
  const sw = cand.replace(/^\/\/ Erzeugt: release\/sw\.candidate\.js .*$/m,
    `// AKTIV als ./sw.js (scripts/release-activate.mjs, App ${appVersion}). Nicht von Hand ändern; Rollback nur mit neuer Version.`);
  const newApp = app.replace(m[0], `const VERSION = '${appVersion}';`);
  if (write) {
    writeFileSync(join(root, 'sw.js'), sw); writeFileSync(appPath, newApp);
    // Vorschlag neu schreiben (nur Metadaten ändern sich: aktive Version, fehlende Dateien = 0); Dateiliste muss gleich bleiben.
    const after = buildProposal(root);
    if (JSON.stringify(after.files) !== JSON.stringify(p.files)) throw new Error('Dateiliste nach Aktivierung verändert – sw.js prüfen');
    writeFileSync(join(root, 'scripts/sw-precache.proposed.json'), JSON.stringify(after, null, 2) + '\n');
  }
  return { from: { app: m[1], sw: active.version }, to: { app: appVersion, sw: swVersion }, files: p.files.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const root = resolve(arg('--root') || join(dirname(fileURLToPath(import.meta.url)), '..'));
  try {
    const r = activate({ root, appVersion: arg('--app-version'), swVersion: arg('--sw-version') });
    console.log(`aktiviert: App ${r.from.app} → ${r.to.app}, sw.js ${r.from.sw} → ${r.to.sw} (${r.files} Dateien). Jetzt: npm test && npm run test:ui`);
  } catch (e) { console.error(`Abbruch, nichts geändert: ${e.message}`); process.exit(1); }
}
