// AZM 2.0 P7 – vorbereitete Service-Worker-Dateiliste (R-04/R-05). sw.js selbst bleibt unverändert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { buildProposal, currentSwFiles, importSpecifiers, SERVER_ONLY } from '../scripts/sw-manifest.mjs';

test('P7-SW-01 Vorgeschlagene Liste ist aktuell und deckt den gesamten Client-Modulgraphen ab', () => {
  const p = buildProposal();
  const saved = JSON.parse(readFileSync(new URL('../scripts/sw-precache.proposed.json', import.meta.url), 'utf8'));
  assert.deepEqual(saved, p, 'node scripts/sw-manifest.mjs ausführen');
  assert.deepEqual(p.missingImports, []);
  for (const f of p.files) assert.ok(existsSync(new URL('../' + f.replace(/^\.\/$/, 'index.html'), import.meta.url)), f);
  for (const must of ['js/app.js', 'js/azm-integration.js', 'js/azm-engine-ui.js', 'js/p7-dev-config.js', 'js/training-engine/index.js', 'js/p6-preview/sim-catalog.js', 'js/vendor/supabase.js', 'index.html', 'css/app.css'])
    assert.ok(p.files.includes(must), must);
  assert.equal(new Set(p.files).size, p.files.length, 'keine Duplikate');
});

test('P7-SW-02 Keine Server-, Test- oder Generatordateien im Client-Cache', () => {
  const p = buildProposal();
  for (const f of p.files) assert.ok(!SERVER_ONLY.includes(f) && !/^(tests|scripts|supabase|audit)\//.test(f) && !/\.generated\.js$/.test(f) || f === 'js/azm-safety-core.browser.generated.js', f);
});

test('P7-SW-03 sw.js unverändert (Version jabby-v72); Importparser erkennt statische, dynamische und Re-Exporte', () => {
  const a = currentSwFiles(); // Release 2.0: nach scripts/release-activate.mjs ist sw.js der erzeugte Release-SW
  if (!a.generated) assert.equal(a.version, 'jabby-v72');
  else assert.match(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), /AKTIV als \.\/sw\.js/);
  assert.deepEqual(importSpecifiers("import a from './a.js';\nexport { b } from './b.js';\nconst c = await import('./c.js');\n// import x from './x.js'\nimport * as d from '../d.js';").sort(), ['../d.js', './a.js', './b.js', './c.js']);
});
