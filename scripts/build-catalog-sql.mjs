// N1: Erzeugt den Datenbank-Abgleich des Serverkatalogs (Plan-Validierung in plan_commit, Migration 20261215_n1_server.sql):
//   supabase/catalog/azm-exercise-catalog.generated.sql
//
//   node scripts/build-catalog-sql.mjs          schreibt die Datei
//   node scripts/build-catalog-sql.mjs --check  prüft nur (Exit 1 bei Abweichung)
//
// Quelle: js/exercise-db.js (Exercise Database 2.0). Zeilen und „erlaubt“ kommen aus catalogRows() des gemeinsamen
// Server-Gates (js/server-gate-core.js) – dieselbe Definition wie im KI-Coach. Deterministisch, ohne Abhängigkeiten.
// Die erzeugte Datei ruft nur public.azm_exercise_catalog_sync auf (idempotent; nach jeder Kataloganpassung einspielen).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as EXDB from '../js/exercise-db.js';
import { catalogRows } from '../js/server-gate-core.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = 'supabase/catalog/azm-exercise-catalog.generated.sql';

/** @param {any} [db] */
export function buildCatalogSql(db = EXDB) {
  const errs = db.validateDb ? db.validateDb() : [];
  if (errs.length) throw new Error('Exercise DB ungültig:\n' + errs.join('\n'));
  const rows = catalogRows(db);
  const json = JSON.stringify(rows);
  if (json.includes('$azm$')) throw new Error('Trennzeichen im Katalog');
  const src = readFileSync(join(ROOT, 'js/exercise-db.js'), 'utf8');
  return [
    '-- GENERIERT – NICHT VON HAND ÄNDERN. Quelle: js/exercise-db.js über catalogRows() (js/server-gate-core.js).',
    '-- Neu erzeugen: node scripts/build-catalog-sql.mjs   ·   Drift-Prüfung: node scripts/build-catalog-sql.mjs --check',
    `-- sha256(js/exercise-db.js) = ${createHash('sha256').update(src).digest('hex')}`,
    `-- ${rows.length} Einträge, davon erlaubt: ${rows.filter((r) => r.allowed).length}. Voraussetzung: supabase/migrations/20261215_n1_server.sql.`,
    `select public.azm_exercise_catalog_sync('${String(db.EXDB_VERSION).replace(/'/g, "''")}', $azm$${json}$azm$::jsonb);`,
    '',
  ].join('\n');
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href;
if (isMain) {
  const want = buildCatalogSql();
  const file = join(ROOT, OUT);
  if (process.argv.includes('--check')) {
    const have = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (have !== want) { console.error(`${OUT} ist veraltet – node scripts/build-catalog-sql.mjs ausführen.`); process.exit(1); }
    console.log(`${OUT} ist aktuell.`);
  } else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, want);
    console.log(`${OUT} geschrieben.`);
  }
}
