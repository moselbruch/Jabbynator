// Release 2.0 – Aktivierung des Service Workers und der App-Version (scripts/release-activate.mjs) in einer Wegwerfkopie.
// Das Repository selbst bleibt unverändert (sw.js/App-Version werden erst beim freigegebenen Release aktiviert).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activate } from '../scripts/release-activate.mjs';
import { buildProposal, currentSwFiles } from '../scripts/sw-manifest.mjs';
import { candidateVersion } from '../scripts/build-sw-release.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const copy = () => {
  const d = mkdtempSync(join(tmpdir(), 'azm-act-'));
  for (const x of ['index.html', 'sw.js', 'js', 'css', 'scripts', 'release', 'manifest.webmanifest']) cpSync(join(ROOT, x), join(d, x), { recursive: true });
  return d;
};

const already = currentSwFiles(ROOT).generated ? 'Repository bereits aktiviert' : false;
test('REL-ACT-01 Aktivierung: sw.js = Kandidat, App-Version gesetzt, Dateiliste unverändert (Fixpunkt), zweite Aktivierung abgelehnt', { skip: already }, () => {
  const d = copy();
  try {
    const v = candidateVersion(readFileSync(join(ROOT, 'release/sw.candidate.js'), 'utf8'));
    const before = buildProposal(d).files;
    const r = activate({ root: d, appVersion: '2.0', swVersion: v });
    assert.equal(r.to.sw, v);
    const a = currentSwFiles(d);
    assert.equal(a.version, v); assert.equal(a.generated, true);
    assert.deepEqual(a.files.slice().sort(), before.slice().sort());
    assert.deepEqual(buildProposal(d).files, before);
    assert.match(readFileSync(join(d, 'js/app.js'), 'utf8'), /^const VERSION = '2\.0';$/m);
    assert.throws(() => activate({ root: d, appVersion: '2.0', swVersion: v }), /größer/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('REL-ACT-02 Abbruch ohne Änderung: falsche Kandidatenversion, ungültige App-Version', { skip: already }, () => {
  const d = copy();
  try {
    const sw = readFileSync(join(d, 'sw.js'), 'utf8'); const app = readFileSync(join(d, 'js/app.js'), 'utf8');
    assert.throws(() => activate({ root: d, appVersion: '2.0', swVersion: 'jabby-v999' }), /Kandidat/);
    assert.throws(() => activate({ root: d, appVersion: 'zwei', swVersion: 'jabby-v73' }), /App-Version/);
    assert.equal(readFileSync(join(d, 'sw.js'), 'utf8'), sw); assert.equal(readFileSync(join(d, 'js/app.js'), 'utf8'), app);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
