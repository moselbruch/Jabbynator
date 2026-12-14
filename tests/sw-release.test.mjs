// AZM N2 – Release-Kandidat Service Worker (scripts/build-sw-release.mjs). sw.js selbst bleibt unverändert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { buildProposal, currentSwFiles } from '../scripts/sw-manifest.mjs';
import { renderCandidate, splitFiles, candidateFiles, candidateVersion, versionNumber, DEFAULT_OUT } from '../scripts/build-sw-release.mjs';

test('N2-SWR-01 Kandidat enthält genau die vorgeschlagene Liste (Pflicht atomar, Bilder/Schriften optional)', () => {
  const p = buildProposal();
  const src = renderCandidate({ version: 'jabby-v99', files: p.files });
  const f = candidateFiles(src);
  assert.equal(candidateVersion(src), 'jabby-v99');
  assert.deepEqual([...f.required, ...f.optional].sort(), [...p.files].sort());
  assert.ok(f.required.includes('./') && f.required.includes('index.html') && f.required.includes('js/app.js'));
  assert.ok(f.required.every((x) => !/\.(png|jpe?g|woff2?)$/.test(x)));
  assert.ok(f.optional.every((x) => /\.(png|jpe?g|webp|svg|gif|woff2?)$/.test(x)));
  assert.ok(!/__VERSION__|\/\*__/.test(src));
  new Function(src.replace(/self\.addEventListener/g, 'void ')); // syntaktisch gültig
});

test('N2-SWR-02 Ungültige Version, Duplikate und fehlende Pflichtdateien werden abgelehnt', () => {
  assert.throws(() => renderCandidate({ version: 'v73', files: ['./', 'index.html', 'js/app.js'] }));
  assert.throws(() => renderCandidate({ version: 'jabby-v73', files: ['./', 'index.html', 'js/app.js', 'js/app.js'] }));
  assert.throws(() => renderCandidate({ version: 'jabby-v73', files: ['./', 'index.html'] }));
  assert.equal(versionNumber('jabby-v73'), 73);
  assert.ok(Number.isNaN(versionNumber('x')));
  assert.deepEqual(splitFiles(['a.js', 'b.png', 'c.woff2']), { required: ['a.js'], optional: ['b.png', 'c.woff2'] });
});

test('N2-SWR-03 Kandidat-Logik: keine fremden Herkünfte im Cache, Rückfall nur für Navigation, Demo-/Medien-Cache bleiben', () => {
  const src = renderCandidate({ version: 'jabby-v99', files: buildProposal().files });
  assert.match(src, /if \(url\.origin !== location\.origin\) return;/);
  assert.match(src, /if \(navigate\) return/);
  assert.match(src, /k !== VERSION && k !== DEMO_CACHE && k !== MEDIA_CACHE/);
  assert.match(src, /res\.type !== 'basic'/);
  assert.match(src, /addEventListener\('push'/, 'B9 push-Handler');
  assert.match(src, /addEventListener\('notificationclick'/);
  assert.match(src, /raw\.startsWith\(scope\) \? raw : scope/, 'nur URLs im Scope öffnen');
  // Vor der Aktivierung: sw.js v72 (Altstand). Nach scripts/release-activate.mjs: sw.js = erzeugter Kandidat.
  const a = currentSwFiles();
  if (!a.generated) assert.equal(a.version, 'jabby-v72', 'aktiver sw.js unverändert');
  else assert.ok(versionNumber(a.version) > 72);
});

test('N2-SWR-04 release/sw.candidate.js (falls vorhanden) ist aktuell', () => {
  if (!existsSync(DEFAULT_OUT)) return;
  const cur = readFileSync(DEFAULT_OUT, 'utf8');
  const v = candidateVersion(cur);
  const a = currentSwFiles();
  if (a.generated) assert.ok(versionNumber(v) >= versionNumber(a.version), 'Kandidat nicht älter als aktive sw.js');
  else assert.ok(versionNumber(v) > versionNumber(a.version), 'Kandidat muss höhere Version als sw.js haben');
  assert.equal(cur, renderCandidate({ version: v, files: buildProposal().files }), `node scripts/build-sw-release.mjs --version ${v}`);
});
