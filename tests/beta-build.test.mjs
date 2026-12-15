// Beta-Build (scripts/build-beta.mjs): isolierte Testversion für ein Staging-Projekt. Baut in ein Wegwerfverzeichnis.
// Mit AZM_PG zusätzlich: staging.sql läuft auf frischer lokaler DB vollständig durch (Altskripte, Migrationen, Katalog, Staging-Setup).
import test from 'node:test';
import { repoFlag } from './setup/release-profile.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildBeta, applyFlags, PROD_REF } from '../scripts/build-beta.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REF = 'abcdefghijklmnopqrst';
const KEY = 'sb_publishable_TESTKEYTESTKEY';
const tmp = () => mkdtempSync(join(tmpdir(), 'azm-beta-'));

test('BETA-BUILD-01 Abbruch bei Produktivprojekt, Produktiv- oder Geheimschlüssel, ungültiger URL', () => {
  const out = tmp();
  try {
    assert.throws(() => buildBeta({ out, supabaseUrl: `https://${PROD_REF}.supabase.co`, anonKey: KEY }), /PRODUKTIV/);
    assert.throws(() => buildBeta({ out, supabaseUrl: `https://${REF}.supabase.co`, anonKey: 'sb_secret_x' }), /geheimer/);
    assert.throws(() => buildBeta({ out, supabaseUrl: 'http://example.com', anonKey: KEY }), /supabase-url/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('BETA-BUILD-02 Build: Staging-URL, Schalter nur in der Kopie, SW/App-Version, kein Produktivbezug, Repo unverändert', () => {
  const out = tmp();
  const repoFlags = readFileSync(join(ROOT, 'js/p7-dev-config.js'), 'utf8');
  try {
    const r = buildBeta({ out, supabaseUrl: `https://${REF}.supabase.co`, anonKey: KEY, stagingName: 'azm-staging', swVersion: 'jabby-v99' });
    const site = join(out, 'site');
    assert.match(readFileSync(join(site, 'js/cloud.js'), 'utf8'), new RegExp(`const URL_ = 'https://${REF}\\.supabase\\.co';`));
    assert.match(readFileSync(join(site, 'js/p7-dev-config.js'), 'utf8'), /export const AZM_ENGINE_UI = true;/);
    assert.match(readFileSync(join(site, 'js/p02-dev-config.js'), 'utf8'), /export const SAFETY_SERVER_SYNC = false;/);
    assert.match(readFileSync(join(site, 'js/app.js'), 'utf8'), /^const VERSION = '2\.0-beta\.1';$/m);
    assert.match(readFileSync(join(site, 'sw.js'), 'utf8'), /const VERSION = 'jabby-v99';/);
    assert.equal(JSON.parse(readFileSync(join(site, 'manifest.webmanifest'), 'utf8')).short_name, 'AZM Test');
    const sql = readFileSync(r.sql, 'utf8');
    assert.ok(!sql.includes(PROD_REF)); assert.ok(sql.includes(`https://${REF}.supabase.co/functions/v1/reminders`));
    assert.match(sql, /set_config\('azm\.staging_bestaetigt', 'azm-staging', true\)/);
    assert.equal(readFileSync(join(ROOT, 'js/p7-dev-config.js'), 'utf8'), repoFlags, 'Repository-Schalter unverändert');
    assert.match(repoFlags, new RegExp(`export const AZM_ENGINE_UI = ${repoFlag('js/p7-dev-config.js', 'AZM_ENGINE_UI')};`));
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('BETA-BUILD-03 applyFlags: unbekannter Schalter oder kein Wahrheitswert → Fehler', () => {
  assert.throws(() => applyFlags('x.js', { NOPE: true }, 'export const A = false;\n'), /nicht gefunden/);
  assert.throws(() => applyFlags('x.js', { A: 1 }, 'export const A = false;\n'), /Wahrheitswert/);
  assert.equal(applyFlags('x.js', { A: true, _why: {} }, 'export const A = false;\n'), 'export const A = true;\n');
});

const CFG = process.env.AZM_PG || '';
test('BETA-BUILD-04 staging.sql läuft auf frischer DB vollständig durch, Markierung gesetzt, zweiter Lauf idempotent', { skip: CFG ? false : 'AZM_PG nicht gesetzt' }, () => {
  const [HOST, PORT] = CFG.split(':'); const DB = 'azm_beta_build_test';
  const base = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', HOST, '-p', PORT, '-U', 'postgres'];
  const psql = (sql, db = DB) => execFileSync('psql', [...base, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const out = tmp();
  try {
    const r = buildBeta({ out, supabaseUrl: `https://${REF}.supabase.co`, anonKey: KEY, stagingName: 'azm-staging', swVersion: 'jabby-v99' });
    // Lokal fehlen nur pg_cron/pg_net (wie in tests/db/n2-db.test.mjs)
    const sql = readFileSync(r.sql, 'utf8').replace(/^create extension if not exists pg_cron;\n/m, '').replace(/^create extension if not exists pg_net;\n/m, '');
    psql(`drop database if exists ${DB}`, 'postgres'); psql(`create database ${DB}`, 'postgres');
    psql(readFileSync(join(ROOT, 'tests/db/supabase-shim.sql'), 'utf8'));
    psql(sql);
    assert.equal(psql("select kind || ':' || name from public.azm_environment"), 'staging:azm-staging');
    assert.equal(psql("select count(*) from public.azm_server_flags where flag = 'plan_commit_allow_simulated_catalog' and enabled"), '1');
    psql(sql); // zweiter Lauf
    assert.equal(psql('select count(*) from public.azm_environment'), '1');
  } finally { rmSync(out, { recursive: true, force: true }); try { psql(`drop database if exists ${DB}`, 'postgres'); } catch { /* egal */ } }
});
