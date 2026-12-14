#!/usr/bin/env node
// AZM 2.0 – isolierte Testversion (interne Beta) für ein Supabase-STAGING-Projekt bauen. Ändert das Repository NICHT.
//   node scripts/build-beta.mjs --out <Ordner> --supabase-url https://<ref>.supabase.co --anon-key <publishable/anon key>
//        [--staging-name azm-staging] [--app-version 2.0-beta.1] [--sw-version jabby-v73]
// Ergebnis:
//   <out>/site/         statische Web-App (für eine EIGENE Domain, z. B. <org>.github.io) mit Staging-URL und Beta-Schaltern
//                       aus release/beta-flags.json; Service Worker + App-Version per scripts/release-activate.mjs
//   <out>/staging.sql   EINE Datei für den SQL Editor des Staging-Projekts: Altskripte, alle Migrationen, Katalog, Staging-Setup
//   <out>/BETA_BUILD.json  Herkunft (Commit, Zeit, Schalter, Prüfsummen)
// Schutz: bricht ab, wenn die URL/der Schlüssel zum Produktivprojekt gehört oder danach noch irgendwo im Ergebnis steht.
// Die Schalter im Repository bleiben false; nur die Kopie im Build wird umgestellt.
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { activate } from './release-activate.mjs';
import { buildProposal } from './sw-manifest.mjs';
import { renderCandidate } from './build-sw-release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PROD_REF = 'cfhonrfvwswotgcniots';
const PROD_KEY = 'sb_publishable_Cod7GwGElINqyufIyg6iHQ_flvzUw9K';
const SITE_PARTS = ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'fonts', 'icons', 'js', 'anim', 'bg'];
const LEGACY_SQL = ['supabase/setup.sql', 'supabase/buddies.sql', 'supabase/photos.sql', 'supabase/nutrition.sql', 'supabase/reminders.sql',
  'supabase/update-security-backup.sql'];
const CATALOG_SQL = 'supabase/catalog/azm-exercise-catalog.generated.sql';
const URL_RE = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/;

/** @param {string} file @param {Record<string, any>} values @param {string} src */
export function applyFlags(file, values, src) {
  let out = src;
  for (const [k, v] of Object.entries(values)) {
    if (k.startsWith('_')) continue;
    if (typeof v !== 'boolean') throw new Error(`${file}: ${k} ist kein Wahrheitswert`);
    const re = new RegExp(`^export const ${k} = (true|false);`, 'm');
    if (!re.test(out)) throw new Error(`${file}: Schalter ${k} nicht gefunden`);
    out = out.replace(re, `export const ${k} = ${v};`);
  }
  return out;
}

export const SUPABASE_CLI_VERSION = '3.6.0';
/** GitHub-Actions-Workflow: Edge Functions + Staging-Secrets per Knopfdruck (Actions → „Run workflow“). @param {string} ref */
export function workflow(ref) {
  return `# ERZEUGT von scripts/build-beta.mjs – AZM Staging: Edge Functions deployen (nur Projekt ${ref}).
name: Staging-Functions deployen
on: workflow_dispatch
permissions:
  contents: read
jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      SUPABASE_ACCESS_TOKEN: \${{ secrets.SUPABASE_ACCESS_TOKEN }}
      PROJECT_REF: ${ref}
    steps:
      - uses: actions/checkout@v4
      - uses: supabase/setup-cli@v1
        with:
          version: ${SUPABASE_CLI_VERSION}
      - name: Sicherung – niemals Produktion, kein echter KI-Schlüssel
        run: |
          test "$PROJECT_REF" != "${PROD_REF}" || { echo "ABBRUCH: Produktivprojekt"; exit 1; }
          if supabase secrets list --project-ref "$PROJECT_REF" | grep -q ANTHROPIC_API_KEY; then echo "ABBRUCH: ANTHROPIC_API_KEY ist im Staging gesetzt – bitte entfernen (Testversion nur simuliert)"; exit 1; fi
      - name: Staging-Einstellungen (simulierte KI, Coach-Server an, Kontolöschung an)
        run: supabase secrets set --project-ref "$PROJECT_REF" --yes AZM_AI_TRANSPORT=simulated AI_COACH_SERVER_ENABLED=true AZM_ACCOUNT_DELETE_ENABLED=true AZM_AI_MODEL=claude-sonnet-5-5 AZM_AI_MONTHLY_BUDGET_USD=20 AZM_AI_BUDGET_WARN_RATIO=0.5
      - name: Functions deployen
        run: |
          for f in analyze-food generate-plan ai-coach push delete-account; do supabase functions deploy "$f" --project-ref "$PROJECT_REF" --yes; done
          supabase functions deploy reminders --project-ref "$PROJECT_REF" --no-verify-jwt --yes
`;
}
/** @param {string} ref @param {string} name @param {string} v */
function readme(ref, name, v) {
  return `# AZM Testversion ${v} (Staging ${name})\n\nERZEUGT von scripts/build-beta.mjs aus moselbruch/jabbynator. Nicht von Hand ändern.\n\n- Web-App: GitHub Pages dieses Repositorys (eigene Domain, getrennt von der echten App).\n- Datenbank: Supabase-Projekt \`${ref}\` – \`staging/staging.sql\` einmal im SQL Editor ausführen.\n- Edge Functions: Actions → „Staging-Functions deployen“ → Run workflow (braucht Secret SUPABASE_ACCESS_TOKEN).\n- Synthetische Testdaten, simulierte KI, keine fachliche Freigabe. Details: BETA_BUILD.json.\n`;
}

/** Alle Dateien eines Ordners (rekursiv, relativ). @param {string} dir */
function walk(dir, base = dir) {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p)]; });
}

/** @param {{out:string, supabaseUrl:string, anonKey:string, stagingName?:string, appVersion?:string, swVersion?:string, root?:string}} o */
export function buildBeta({ out, supabaseUrl, anonKey, stagingName = 'azm-staging', appVersion = '2.0-beta.1', swVersion = 'jabby-v73', root = ROOT }) {
  const m = URL_RE.exec(String(supabaseUrl || ''));
  if (!m) throw new Error('--supabase-url muss https://<20 Zeichen>.supabase.co sein');
  const ref = m[1];
  if (ref === PROD_REF) throw new Error('Das ist das PRODUKTIV-Projekt. Die Testversion braucht ein eigenes Staging-Projekt.');
  if (!anonKey || anonKey === PROD_KEY || /service_role|sb_secret_/.test(anonKey)) throw new Error('--anon-key fehlt, ist der Produktivschlüssel oder ein geheimer Schlüssel (nur den öffentlichen Schlüssel verwenden)');
  if (!/^[a-z0-9-]{3,40}$/.test(stagingName)) throw new Error('--staging-name nur Kleinbuchstaben, Ziffern, Bindestrich');
  const profile = JSON.parse(readFileSync(join(root, 'release/beta-flags.json'), 'utf8'));

  rmSync(out, { recursive: true, force: true });
  const work = join(out, '.work'); const site = join(out, 'site');
  mkdirSync(work, { recursive: true });
  for (const p of [...SITE_PARTS, 'scripts', 'release']) cpSync(join(root, p), join(work, p), { recursive: true });

  // 1. Schalter nur in der Kopie
  for (const [file, values] of Object.entries(profile)) {
    if (file.startsWith('_')) continue;
    const p = join(work, file);
    writeFileSync(p, applyFlags(file, values, readFileSync(p, 'utf8')));
  }
  // 2. Staging-Projekt statt Produktion
  const cloud = join(work, 'js/cloud.js');
  let c = readFileSync(cloud, 'utf8');
  const urlLine = /^const URL_ = '[^']+';$/m, keyLine = /^const KEY = '[^']+';$/m;
  if (!urlLine.test(c) || !keyLine.test(c)) throw new Error('js/cloud.js: URL_/KEY nicht gefunden');
  c = c.replace(urlLine, `const URL_ = '${supabaseUrl}';`).replace(keyLine, `const KEY = '${anonKey}';`);
  writeFileSync(cloud, c);
  // 3. Erkennbar als Testversion (Name auf dem Home-Bildschirm, Tab-Titel); Design unverändert
  const man = JSON.parse(readFileSync(join(work, 'manifest.webmanifest'), 'utf8'));
  man.name = 'AZM Test'; man.short_name = 'AZM Test'; man.id = './?azm=beta';
  writeFileSync(join(work, 'manifest.webmanifest'), JSON.stringify(man, null, 2) + '\n');
  const idx = join(work, 'index.html');
  writeFileSync(idx, readFileSync(idx, 'utf8').replace('<title>AZM</title>', '<title>AZM Test</title>'));
  // 4. Service Worker + App-Version (gleiche Prüfungen wie beim Release); Dateiliste aus dem Modulgraphen der Kopie
  const p = buildProposal(work);
  writeFileSync(join(work, 'scripts/sw-precache.proposed.json'), JSON.stringify(p, null, 2) + '\n');
  writeFileSync(join(work, 'release/sw.candidate.js'), renderCandidate({ version: swVersion, files: p.files }));
  const act = activate({ root: work, appVersion, swVersion });
  // 5. Nur die Web-App ausliefern
  mkdirSync(site, { recursive: true });
  for (const part of SITE_PARTS) cpSync(join(work, part), join(site, part), { recursive: true });
  writeFileSync(join(site, '.nojekyll'), '');
  rmSync(work, { recursive: true, force: true });

  // 6. Eine SQL-Datei für das Staging-Projekt
  const migrations = readdirSync(join(root, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => `supabase/migrations/${f}`);
  const chain = [...LEGACY_SQL, ...migrations.slice(0, 3), CATALOG_SQL, ...migrations.slice(3), 'release/staging-setup.sql'];
  if (!migrations[2] || !/n1_server/.test(migrations[2])) throw new Error('Migrationsreihenfolge unerwartet (Katalog muss direkt nach n1_server)');
  let sql = `-- AZM Staging: komplette Einrichtung für Projekt ${ref} (${stagingName}). ERZEUGT von scripts/build-beta.mjs – nicht im Produktivprojekt ausführen.\n`;
  for (const f of chain) {
    let s = readFileSync(join(root, f), 'utf8').split(PROD_REF).join(ref);
    if (f === 'release/staging-setup.sql') {
      const before = s;
      s = s.replace("select set_config('azm.staging_bestaetigt', 'NEIN', true);", `select set_config('azm.staging_bestaetigt', '${stagingName}', true);`);
      if (s === before) throw new Error('release/staging-setup.sql: Bestätigungszeile nicht gefunden');
    }
    sql += `\n-- ===== ${f} =====\n${s}\n`;
  }
  writeFileSync(join(out, 'staging.sql'), sql);
  // 6b. Inhalt für das eigene Test-Repository (GitHub Pages + Knopf „Functions deployen“)
  cpSync(join(root, 'supabase/functions'), join(site, 'supabase/functions'), { recursive: true });
  mkdirSync(join(site, 'staging'), { recursive: true });
  writeFileSync(join(site, 'staging/staging.sql'), sql);
  mkdirSync(join(site, '.github/workflows'), { recursive: true });
  writeFileSync(join(site, '.github/workflows/staging-functions.yml'), workflow(ref));
  writeFileSync(join(site, 'README.md'), readme(ref, stagingName, appVersion));

  // 7. Gegenprobe: nirgends Produktion, Schalter wie im Profil
  const files = walk(site);
  for (const f of files) {
    if (!/\.(js|ts|html|json|webmanifest|css|yml|md|sql)$/.test(f)) continue;
    const t = readFileSync(join(site, f), 'utf8');
    if (t.includes(PROD_KEY) || (t.includes(PROD_REF) && f !== '.github/workflows/staging-functions.yml')) throw new Error(`Produktivbezug in ${f}`);
  }
  if (sql.includes(PROD_REF)) throw new Error('Produktivbezug in staging.sql');
  for (const [file, values] of Object.entries(profile)) {
    if (file.startsWith('_')) continue;
    const t = readFileSync(join(site, file), 'utf8');
    for (const [k, v] of Object.entries(values)) if (!k.startsWith('_') && !t.includes(`export const ${k} = ${v};`)) throw new Error(`${file}: ${k} nicht ${v}`);
  }
  let commit = null; try { commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* ohne Git */ }
  const sums = Object.fromEntries(files.sort().map((f) => [f, createHash('sha256').update(readFileSync(join(site, f))).digest('hex')]));
  const meta = { kind: 'azm-beta', stagingRef: ref, stagingName, appVersion, swVersion, commit, builtAt: new Date().toISOString(),
    flags: Object.fromEntries(Object.entries(profile).filter(([k]) => !k.startsWith('_')).map(([f, v]) => [f, Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')))])),
    sqlChain: chain, files: files.length, sha256: sums };
  writeFileSync(join(out, 'BETA_BUILD.json'), JSON.stringify(meta, null, 2) + '\n');
  writeFileSync(join(site, 'BETA_BUILD.json'), JSON.stringify(meta, null, 2) + '\n');
  return { site, sql: join(out, 'staging.sql'), files: files.length, act, ref };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  try {
    const out = resolve(arg('--out') || join(ROOT, '..', 'azm-beta-build'));
    if (resolve(out).startsWith(resolve(ROOT) + '/')) throw new Error('--out darf nicht im Repository liegen (GitHub Pages würde es mit veröffentlichen)');
    const r = buildBeta({ out, supabaseUrl: arg('--supabase-url'), anonKey: arg('--anon-key'), stagingName: arg('--staging-name'), appVersion: arg('--app-version'), swVersion: arg('--sw-version') });
    console.log(`Testversion gebaut: ${r.site} (${r.files} Dateien, App ${r.act.to.app}, SW ${r.act.to.sw}), SQL: ${r.sql}, Staging-Projekt ${r.ref}`);
  } catch (e) { console.error(`Abbruch: ${e.message}`); process.exit(1); }
}
