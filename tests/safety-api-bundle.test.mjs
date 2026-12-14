// P0.1b.1 – Server-Bündel des Safety Core: keine Drift, keine Test-Fabriken im Produktionsgraph, gleiche Entscheidungen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle, MODULES, OUT, TARGETS, stripTestOnly } from '../scripts/build-safety-core.mjs';
import * as BR from '../js/azm-safety-core.browser.generated.js';
import * as B from '../supabase/functions/generate-plan/azm-safety-core.generated.js';
import * as S from '../js/core/safety.js';
import * as P from '../js/core/policy.js';
import { TRAINING_TOPICS, CHECK_WARNING_FIELDS } from '../js/core/contracts.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const bn = (nr, text) => `[P01B1-B${String(nr).padStart(2, '0')}] ${text}`;

test(bn(1, 'Keine Drift: das eingecheckte Bündel ist exakt die Ableitung aus js/core (Byte für Byte)'), () => {
  assert.equal(read(OUT), buildBundle());
  for (const m of MODULES) assert.ok(read(OUT).includes(`// ---- js/core/${m}.js ----`), m);
});

test(bn(2, 'Bündel enthält keine Test-only-Blöcke und keine synthetische Fabrik; alle übrigen Core-Exporte vorhanden'), async () => {
  const src = read(OUT);
  for (const n of ['@azm-test-only', 'createSyntheticApprovedPolicy', 'syntheticResolver', "}), 'synthetic');"]) assert.equal(src.includes(n), false, n);
  assert.equal(typeof B.createSyntheticApprovedPolicy, 'undefined');
  const expected = new Set();
  for (const m of MODULES) for (const k of Object.keys(await import(`../js/core/${m}.js`))) expected.add(k);
  expected.delete('createSyntheticApprovedPolicy');
  assert.deepEqual(Object.keys(B).sort(), [...expected].sort());
});

test(bn(3, 'Produktiver Importgraph: index.ts importiert nur die beiden npm-Pakete und das Bündel; das Bündel importiert nichts und hat keine I/O'), () => {
  const idx = read('supabase/functions/generate-plan/index.ts');
  const imports = [...idx.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map((m) => m[1]);
  // GEÄNDERT in P1: zusätzlich die gemeinsame Exercise Database 2.0 (erzeugte Kopie von js/exercise-db.js, ebenfalls ohne
  // Importe und ohne I/O – unten mitgeprüft).
  // GEÄNDERT in N1 (C-165): zusätzlich das gemeinsame Server-Gate (erzeugte Kopie von js/server-gate-core.js, ohne Importe und
  // ohne I/O – unten mitgeprüft; Safety Core und Katalog werden injiziert).
  // GEÄNDERT im Release (C-194): npm-Pakete auf konkrete Versionen gepinnt; zentrale KI-Konfiguration ../_shared/ai-config.ts
  // (rein, ohne I/O – unten mitgeprüft).
  // GEÄNDERT in Beta (E-K3): zusätzlich die Kostenbegrenzung ../_shared/ai-budget.ts (ohne Importe; I/O nur über den
  // injizierten Datenbank-Client – unten mitgeprüft).
  assert.deepEqual(imports, ['npm:@anthropic-ai/sdk@1.20.0', 'npm:@supabase/supabase-js@2.120.0', './azm-safety-core.generated.js', './azm-exercise-db.generated.js', './azm-server-gate.generated.js', '../_shared/ai-config.ts', '../_shared/ai-budget.ts', '../_shared/ai-simulated.ts']);
  const aibud = read('supabase/functions/_shared/ai-budget.ts').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const n of [/^\s*import\s/m, /\brequire\(/, /\bfetch\(/, /\bDeno\./, /localStorage/, /\beval\(/, /new Function/, /Math\.random/, /Date\.now/, /createClient/]) assert.equal(n.test(aibud), false, `ai-budget ${n}`);
  // Beta: simulierter KI-Transport ../_shared/ai-simulated.ts (rein: ohne Importe, Netz, Uhr, Zufall).
  const aisim = read('supabase/functions/_shared/ai-simulated.ts').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const n of [/^\s*import\s/m, /\brequire\(/, /\bfetch\(/, /\bDeno\./, /localStorage/, /\beval\(/, /new Function/, /Math\.random/, /Date\.now/, /createClient/]) assert.equal(n.test(aisim), false, `ai-simulated ${n}`);
  const aicfg = read('supabase/functions/_shared/ai-config.ts').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const n of [/^\s*import\s/m, /\brequire\(/, /\bfetch\(/, /\bDeno\./, /localStorage/, /\beval\(/, /new Function/, /Math\.random/, /Date\.now/]) assert.equal(n.test(aicfg), false, `ai-config ${n}`);
  const sgate = read('supabase/functions/generate-plan/azm-server-gate.generated.js').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const n of [/^\s*import\s/m, /\bimport\s*\(/, /\brequire\(/, /\bfetch\(/, /\bDeno\./, /localStorage/, /\bdocument\./, /supabase/i, /anthropic/i, /\beval\(/, /new Function/, /Math\.random/, /Date\.now/]) assert.equal(n.test(sgate), false, `server-gate ${n}`);
  const exdb = read('supabase/functions/generate-plan/azm-exercise-db.generated.js').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const n of [/^\s*import\s/m, /\brequire\(/, /\bfetch\(/, /\bDeno\./, /localStorage/, /\bdocument\./, /supabase/i, /anthropic/i, /\beval\(/, /new Function/, /Math\.random/, /Date\.now/]) assert.equal(n.test(exdb), false, `exdb ${n}`);
  assert.equal(/import\s*\(/.test(idx), false, 'keine dynamischen Importe');
  const code = read(OUT).replace(/\/\*\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const n of [/^\s*import\s/m, /\brequire\(/, /\bfetch\(/, /\bDeno\./, /localStorage/, /\bdocument\./, /XMLHttpRequest/, /supabase/i, /anthropic/i, /\beval\(/, /new Function/]) assert.equal(n.test(code), false, String(n));
  // P0.1b.2 (geänderte Erwartung): Die App lädt den Core NUR über js/safety-gate.js und das Browser-Bündel, nie js/core/
  // direkt. app.js/aiplan.js/store.js/coach.js/insights.js referenzieren das Bündel nicht selbst (siehe [P01B2-B03]).
  const swGen0 = /ERZEUGT von scripts\/build-sw-release\.mjs/.test(read('sw.js')); // Release 2.0: Vorladeliste, kein Import
  for (const f of ['index.html', ...(swGen0 ? [] : ['sw.js']), 'js/app.js', 'js/aiplan.js']) assert.equal(/azm-safety-core|js\/core\/|\.\/core\//.test(read(f)), false, f);
});

test(bn(4, 'Generator ist deterministisch und lehnt unsaubere Quellen ab (offener Test-only-Block, fremder Import, doppelter Export)'), () => {
  assert.equal(buildBundle(), buildBundle());
  const real = (rel) => read(rel);
  const patched = (file, fn) => (rel) => (rel === `js/core/${file}.js` ? fn(real(rel)) : real(rel));
  assert.throws(() => buildBundle(patched('policy', (s) => s.replace('// @azm-test-only:end', ''))), /test-only/i);
  assert.throws(() => buildBundle(patched('safety', (s) => `import { x } from './nope.js';\n${s}`)), /Import/);
  assert.throws(() => buildBundle(patched('legacy', (s) => `${s}\nexport const assessSafety = 1;\n`)), /doppelt/);
  assert.throws(() => buildBundle(patched('legacy', (s) => `${s}\nexport default 1;\n`)), /export/);
});

// Gleiche Entscheidung in Quelle und Bündel (Kontexte je Modul erzeugt – die Register sind getrennt).
const T0 = '2026-12-01T09:00:00Z';
const ans = (value, over = {}) => ({ value, confirmedAt: T0, source: 'user_confirmed', answerRevision: 7, ...over });
function corpus() {
  const base = () => ({ schemaVersion: 3, id: 'fx-profile-001', revision: 7, ageBand: ans('adult_18_64'), answers: Object.fromEntries(TRAINING_TOPICS.map((t) => [t, ans('no')])), historyRefs: [], stopLatches: [], exclusions: [], exclusionsConfirmed: true });
  const check = (o = {}) => ({ schemaVersion: 3, checkId: 'fx-check-001', profileId: 'fx-profile-001', safetyRevision: 7, purpose: 'generate', boundAction: 'generate', sessionId: null,
    capturedAt: '2026-12-01T09:30:00Z', emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no', confirmed: true, ...o });
  const out = [];
  for (const t of TRAINING_TOPICS) for (const v of ['yes', 'no', 'unknown', 'declined']) { const p = base(); p.answers[t] = ans(v); out.push({ profile: p, check: check() }); }
  for (const f of CHECK_WARNING_FIELDS) for (const v of ['yes', 'unknown', 'maybe']) out.push({ profile: base(), check: check({ [f]: v }) });
  out.push({ profile: base(), check: undefined }, { profile: { kaputt: 1 }, check: check({ emergencySigns: 'yes' }) }, { profile: base(), check: check({ capturedAt: '2027-01-01T00:00:00Z' }) });
  return out;
}
test(bn(5, 'Parität: assessSafety und evaluateTrainingGate liefern in Quelle und Bündel identische Entscheidungen'), async () => {
  const A = await import('../js/core/server-adapter.js');
  const now = '2026-12-11T10:00:00.000Z';
  for (const c of corpus()) for (const action of ['generate', 'repair', 'apply']) for (const authority of ['unverified_client', 'local_confirmed']) {
    const a = S.assessSafety({ action: { schemaVersion: 3, protocolVersion: 3, action }, ...c, trustedContext: P.createTrustedContext({ authority, boundAction: action }), policy: P.DRAFT_POLICY, now });
    const b = B.assessSafety({ action: { schemaVersion: 3, protocolVersion: 3, action }, ...c, trustedContext: B.createTrustedContext({ authority, boundAction: action }), policy: B.DRAFT_POLICY, now });
    assert.deepEqual(b, a);
  }
  for (const c of corpus()) {
    const body = { kind: 'training', schemaVersion: 3, protocolVersion: 3, ...c };
    const p = { body, handlerAction: 'generate', auth: { userId: 'u' }, nowMs: Date.parse(now) };
    assert.deepEqual(B.evaluateTrainingGate(p).response, A.evaluateTrainingGate(p).response);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// P0.1b.2 – zweites Ziel (Browser-Bündel), strengere Marker, Importgraph der App
// ---------------------------------------------------------------------------------------------------------------
const b2 = (nr, text) => `[P01B2-B${String(nr).padStart(2, '0')}] ${text}`;

test(b2(1, 'Keine Drift in beiden Zielen (Server und Browser), deterministisch'), () => {
  for (const [name, t] of Object.entries(TARGETS)) {
    assert.equal(read(t.out), buildBundle(undefined, name), name);
    assert.equal(buildBundle(undefined, name), buildBundle(undefined, name), name);
    for (const m of t.modules) assert.ok(read(t.out).includes(`// ---- js/core/${m}.js ----`), `${name}:${m}`);
  }
  assert.throws(() => buildBundle(undefined, 'unbekannt'), /Unbekanntes Ziel/);
});

test(b2(2, 'Exportliste je Ziel = Vereinigung der Modul-Exporte ohne synthetische Fabrik; Browser ohne Server-Adapter, Server ohne Client-Adapter'), async () => {
  for (const [name, t] of Object.entries(TARGETS)) {
    const mod = name === 'server' ? B : BR;
    const expected = new Set();
    for (const m of t.modules) for (const k of Object.keys(await import(`../js/core/${m}.js`))) expected.add(k);
    expected.delete('createSyntheticApprovedPolicy');
    assert.deepEqual(Object.keys(mod).sort(), [...expected].sort(), name);
    for (const n of ['@azm-test-only', 'createSyntheticApprovedPolicy', 'syntheticResolver']) assert.equal(read(t.out).includes(n), false, `${name}:${n}`);
  }
  assert.equal(typeof BR.evaluateTrainingGate, 'undefined');
  assert.equal(typeof B.evaluateClientAction, 'undefined');
  assert.equal(typeof BR.evaluateClientAction, 'function');
});

test(b2(3, 'Importgraph der App: nur js/safety-gate.js lädt das Browser-Bündel; kein App-Modul lädt js/core/ direkt; Bündel ohne I/O'), () => {
  const files = ['js/app.js', 'js/aiplan.js', 'js/store.js', 'js/coach.js', 'js/insights.js', 'js/cloud.js', 'js/ui.js', 'index.html', 'sw.js'];
  // Release 2.0: erzeugter Release-SW listet Module nur zum Vorladen (kein Import) und ist daher ausgenommen.
  const swGen = /ERZEUGT von scripts\/build-sw-release\.mjs/.test(read('sw.js'));
  for (const f of files) if (!(swGen && f === 'sw.js')) assert.equal(/azm-safety-core|js\/core\/|\.\/core\//.test(read(f)), false, f);
  const sg = read('js/safety-gate.js');
  const imports = [...sg.matchAll(/^import\s[^;]*?from\s+'([^']+)';/gm)].map((m) => m[1]);
  // P0.1c.3a: zusätzlich die Entwicklungs-Konfiguration; Store und Erfassungsbaustein nur dynamisch (nur bei Flag an).
  // GEÄNDERT in P0.1d: zusätzlich die reine Ernährungs-Entscheidungslogik (ohne eigene Importe, lädt nie den Core).
  assert.deepEqual(imports, ['./azm-safety-core.browser.generated.js', './ui.js', './safety-dev-config.js', './nutrition-safety.js']);
  assert.equal(/^\s*import\s|\bimport\(/m.test(read('js/nutrition-safety.js')), false, 'nutrition-safety.js ohne Importe');
  assert.deepEqual([...sg.matchAll(/\bimport\('([^']+)'\)/g)].map((m) => m[1]), ['./safety-local-store.js', './safety-capture.js']);
  for (const f of ['js/store.js', 'js/coach.js', 'js/insights.js']) assert.match(read(f), /from '\.\/safety-gate\.js'/, f);
  for (const f of ['js/app.js', 'js/aiplan.js']) assert.match(read(f), /import \* as SG from '\.\/safety-gate\.js'/, f);
  const code = read(TARGETS.browser.out).replace(/\/\*\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const n of [/^\s*import\s/m, /\brequire\(/, /\bfetch\(/, /\bDeno\./, /localStorage/, /sessionStorage/, /\bdocument\./, /XMLHttpRequest/, /supabase/i, /anthropic/i, /\beval\(/, /new Function/]) assert.equal(n.test(code), false, String(n));
});

test(b2(4, 'Strenge Test-only-Marker: verschachtelt, vertauscht, eingebettet, doppelt, offen und Nutzung entfernter Namen werden abgelehnt'), () => {
  const B_ = '// @azm-test-only:begin'; const E_ = '// @azm-test-only:end';
  const ok = `const a = 1;\n${B_}\nexport function fake() {}\n${E_}\nexport const b = a;\n`;
  assert.equal(stripTestOnly(ok, 'x'), 'const a = 1;\nexport const b = a;\n');
  const bad = {
    nested: `${B_}\n${B_}\n${E_}\n${E_}\n`,
    misordered: `${E_}\nconst x = 1;\n${B_}\n`,
    inline: `const x = 1; ${B_}\n${E_}\n`,
    double: `${B_} ${E_}\n`,
    open: `${B_}\nconst x = 1;\n`,
    removedUse: `${B_}\nexport function fake() {}\n${E_}\nexport const y = fake();\n`,
  };
  for (const [k, src] of Object.entries(bad)) assert.throws(() => stripTestOnly(src, k), Error, k);
  const real = (rel) => read(rel);
  assert.throws(() => buildBundle((rel) => (rel === 'js/core/policy.js' ? `${real(rel)}\nconst u = import.meta.url;\n` : real(rel)), 'browser'), /import\.meta/);
});

test(b2(5, 'Parität Browser-Bündel ↔ Quelle: evaluateClientAction identisch für alle Einstiegspunkte, Warnlagen und Zeiten'), async () => {
  const CA = await import('../js/core/client-adapter.js');
  const checks = [undefined, { emergencySigns: 'yes' }, { urgentSigns: 'yes' }, { newPainOrAcuteIllness: 'yes' }, { emergencySigns: 'no', urgentSigns: 'no', newPainOrAcuteIllness: 'no', newRestrictionOrHealthChange: 'no' }];
  for (const ep of [...Object.keys(CA.CLIENT_ENTRY_POINTS), 'unbekannt']) for (const check of checks) for (const nowMs of [Date.parse('2026-12-11T10:00:00Z'), NaN, 1e20]) {
    const p = { entryPoint: ep, profile: { kaputt: true }, check, nowMs };
    assert.deepEqual(JSON.parse(JSON.stringify(BR.evaluateClientAction(p))), JSON.parse(JSON.stringify(CA.evaluateClientAction(p))), `${ep}`);
  }
});
