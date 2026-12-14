// Kopiert die gemeinsame Exercise Database 2.0 (js/exercise-db.js) in die Edge Function generate-plan.
//   node scripts/build-exercise-db.mjs          schreibt supabase/functions/generate-plan/azm-exercise-db.generated.js
//   node scripts/build-exercise-db.mjs --check  prüft nur (Exit 1 bei Abweichung oder Build-Fehlern der Datenbank)
// Keine Handkopie: Inhalt = Kopfzeilen + Quelle byte-gleich. Vorher muss validateDb() leer sein (M05 EX-T38).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SRC = 'js/exercise-db.js';
export const OUT = 'supabase/functions/generate-plan/azm-exercise-db.generated.js';

export function render(src) {
  const sha = createHash('sha256').update(src).digest('hex');
  return `// AUTOMATISCH ERZEUGT aus ${SRC} durch scripts/build-exercise-db.mjs – nicht von Hand ändern.\n// sha256(Quelle) = ${sha}\n${src}`;
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href;
if (isMain) {
  const src = readFileSync(join(ROOT, SRC), 'utf8');
  const db = await import(pathToFileURL(join(ROOT, SRC)).href);
  const errs = db.validateDb();
  if (errs.length) { console.error('Exercise DB ungültig:\n' + errs.join('\n')); process.exit(1); }
  const want = render(src);
  if (process.argv.includes('--check')) {
    const have = existsSync(join(ROOT, OUT)) ? readFileSync(join(ROOT, OUT), 'utf8') : null;
    if (have !== want) { console.error(`${OUT} ist veraltet – node scripts/build-exercise-db.mjs ausführen.`); process.exit(1); }
    console.log(`${OUT} ist aktuell.`);
  } else {
    writeFileSync(join(ROOT, OUT), want);
    console.log(`${OUT} geschrieben (${db.exercises().length} Übungen, ${db.edges().length} Kanten).`);
  }
}
