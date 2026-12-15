// AZM 2.0 N2: deutsche Lebensmitteldaten (BLS 4.0, CC BY 4.0) neben USDA SR28 (CC0), Feldsemantik
// (verfügbare vs. gesamte Kohlenhydrate, Gesamt- vs. freie Zucker), Herkunft je Wert, Planer mit verfügbaren KH.
// Keine Netzaufrufe; Rohdateien optional (nur wenn /tmp/n2/food-raw/bls40-yummi vorhanden).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as F from '../js/nutrition-engine/foods.js';
import * as A from '../js/nutrition-engine/allergens.js';
import * as M from '../js/nutrition-engine/meals.js';
import * as GEN from '../scripts/build-food-db.mjs';
import * as BLS from '../scripts/food-db-bls.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REAL = F.realFoods();
const DE = REAL.filter((f) => f.provenance.source === 'BLS_4_0');
const US = REAL.filter((f) => f.provenance.source === 'USDA_SR28');
const byId = F.indexFoods(REAL);
const bx = JSON.parse(readFileSync(join(ROOT, BLS.BLS_EXTRACT), 'utf8'));
const ex = JSON.parse(readFileSync(join(ROOT, GEN.EXTRACT), 'utf8'));
const T = (o = {}) => ({ dayType: 'training', kcal: 2600, protein: 160, fat: 80, carbs: 300, fiber: 30, mealsPerDay: 4, distribution: [0.25, 0.3, 0.15, 0.3],
  tolerance: { kcalPct: 5, proteinMinPct: 95 }, sources: ['targets-test'], estimated: true, ...o });
const exl = (o = {}) => A.buildExclusions({ diet: 'all', foodAllergy: false, ...o });
const cell = (code, comp) => bx.foods[code].cells[bx.columns[comp].value];

test('N2-F01 BLS-Datensätze: Vertrag, Lizenz, Herkunft je Wert (Quelle, Regel oder Alias)', () => {
  assert.ok(DE.length >= 60 && DE.length <= 150, `BLS-Anzahl ${DE.length}`);
  assert.equal(US.length, 97);
  assert.equal(F.FOOD_DATA_META.recordCount, REAL.length);
  assert.deepEqual(F.FOOD_DATA_META.recordCountBySource, { USDA_SR28: US.length, BLS_4_0: DE.length });
  assert.deepEqual(F.validateFoodDb(REAL, { allowDraft: true }), []);
  for (const f of DE) {
    assert.match(f.id, /^fd\.de_[a-z0-9_]+$/);
    assert.match(f.provenance.sourceRecordId, /^[A-Z][0-9A-Z]{6}$/);
    assert.equal(f.provenance.license, BLS.BLS_SOURCE.license);
    assert.equal(f.provenance.status, 'released'); assert.equal(f.provenance.reviewerRole, 'owner'); // Prüfliste D, 15.12.
    assert.equal(f.verified, true);
    assert.equal(f.name_source, bx.foods[f.provenance.sourceRecordId].cells.B);
  }
  for (const f of REAL) for (const k of Object.keys(f.per100g)) {
    const vp = F.valueProvenance(f, k);
    if (f.per100g[k] === null) { assert.equal(vp.kind, 'missing'); continue; }
    assert.ok(['source', 'derived', 'alias'].includes(vp.kind), `${f.id}.${k}: ${vp.kind}`);
    assert.ok(vp.license, `${f.id}: Lizenz fehlt`);
    if (vp.kind === 'derived') assert.ok(F.DERIVATION_RULES[vp.rule], vp.rule);
    if (vp.kind === 'source' && f.provenance.source === 'BLS_4_0') assert.match(vp.ref, new RegExp(`^${f.provenance.sourceRecordId}/[A-Z0-9]+$`));
  }
  // Wert ohne Herkunft → ungültig.
  const t = structuredClone(DE[0]); delete t.provenance.nutrientRecords.protein;
  assert.ok(F.validateFoodRecord(t, { allowDraft: true }).some((e) => e.endsWith('VALUE_PROVENANCE_MISSING_protein')));
  const nl = structuredClone(DE[0]); delete nl.provenance.license;
  assert.ok(F.validateFoodRecord(nl, { allowDraft: true }).some((e) => e.endsWith('PROVENANCE_LICENSE_MISSING')));
});

test('N2-F02 Lizenz und Namensnennung in den Metadaten (CC BY 4.0 mit DOI; CC0)', () => {
  const s = Object.fromEntries(F.FOOD_DATA_META.sources.map((x) => [x.source, x]));
  assert.match(s.BLS_4_0.license, /^CC-BY-4\.0/);
  assert.match(s.BLS_4_0.attribution, /Max Rubner-Institut \(2025\).*Version 4\.0.*DOI: 10\.25826\/Data20251217-134202-0/);
  assert.match(s.USDA_SR28.license, /^CC0/);
  assert.ok(s.USDA_SR28.attribution.includes('Release 28'));
  assert.equal(F.FOOD_DATA_META.source.source, 'USDA_SR28'); // abwärtskompatibel
  for (const f of REAL) assert.equal(f.provenance.license, s[f.provenance.source].license);
  assert.equal(F.FOOD_DATA_META.blsRawSha256[BLS.BLS_RAW_FILE], '524bbefe25b691f5cb3de7a9f3e27fa2967aebfeabf217d99414ba7806e78c60');
});

test('N2-F03 Stichprobe BLS: Werte wörtlich aus den Zellen; Kennzeichen (<LOD) → null, nie 0', () => {
  const q = byId.get('fd.de_magerquark');
  assert.equal(q.provenance.sourceRecordId, 'M713100');
  assert.deepEqual([q.per100g.kcal, q.per100g.kJ, q.per100g.protein, q.per100g.fat, q.per100g.carbsAvailable, q.per100g.fiber], [66, 282, 11.85, 0.18, 3.68, 0]);
  assert.deepEqual([cell('M713100', 'ENERCC'), cell('M713100', 'PROT625'), cell('M713100', 'CHO')], ['66', '11.85', '3.68']);
  const o = byId.get('fd.de_haferflocken');
  assert.deepEqual([o.per100g.kcal, o.per100g.protein, o.per100g.carbsAvailable, o.per100g.fiber, o.per100g.carbsTotal], [348, 13.22, 53.3, 10.983, 64.283]);
  assert.equal(cell('C133000', 'FIBT'), '10.983000000000001'); // Zelltext wie gespeichert (Excel-Gleitkomma)
  const feta = byId.get('fd.de_feta');
  assert.equal(feta.per100g.fiber, null); assert.equal(feta.provenance.valueMarkers.fiber, '<LOD');
  assert.equal(F.valueProvenance(feta, 'fiber').marker, '<LOD');
  assert.equal(byId.get('fd.de_skyr').per100g.protein, 10.35);
  assert.equal(byId.get('fd.de_harzer').name_source, 'Sauermilchkäse < 10 % Fett i. Tr.');
});

test('N2-F04 Kohlenhydrate: carbs ≡ carbsAvailable; carbsTotal ≥ carbsAvailable + fiber; USDA by difference korrekt umgerechnet', () => {
  for (const f of REAL) {
    const p = f.per100g;
    assert.equal(p.carbs, p.carbsAvailable, f.id);
    assert.equal(p.sugar, p.sugarsTotal, f.id);
    if ([p.carbsTotal, p.carbsAvailable, p.fiber].every((x) => typeof x === 'number')) assert.ok(p.carbsTotal >= p.carbsAvailable + p.fiber - 0.5, f.id);
  }
  const oats = byId.get('fd.oats_dry');
  assert.equal(oats.per100g.carbsTotal, 67.7); assert.equal(oats.per100g.fiber, 10.1); assert.equal(oats.per100g.carbsAvailable, 57.6);
  assert.equal(oats.provenance.nutrientRecords.carbsTotal, '08120/205');
  assert.equal(F.valueProvenance(oats, 'carbsAvailable').rule, 'CHO_AVAIL_SR28_TOTAL_MINUS_FIBER');
  assert.equal(F.valueProvenance(oats, 'carbs').kind, 'alias');
  // Fehlende Ballaststoffe: Garnelen (KH gesamt 0) → verfügbar 0 (Regel); Tempeh → unbekannt → nicht planbar.
  assert.equal(byId.get('fd.shrimp_raw').per100g.carbsAvailable, 0);
  assert.equal(byId.get('fd.shrimp_raw').provenance.derived.carbsAvailable, 'CHO_AVAIL_ZERO_TOTAL');
  assert.equal(byId.get('fd.tempeh').per100g.carbs, null);
  assert.deepEqual(F.usableFoods([byId.get('fd.tempeh')], { testMode: true }).rejected, [{ id: 'fd.tempeh', code: 'CARBS_AVAILABLE_UNKNOWN' }]);
  // Inkonsistenz wird erkannt.
  const bad = structuredClone(byId.get('fd.de_haferflocken')); bad.per100g.carbsTotal = 50;
  assert.ok(F.validateFoodRecord(bad, { allowDraft: true }).some((e) => e.endsWith('CARBS_TOTAL_INCONSISTENT')));
  const alias = structuredClone(byId.get('fd.de_haferflocken')); alias.per100g.carbs = 64.283;
  assert.ok(F.validateFoodRecord(alias, { allowDraft: true }).some((e) => e.endsWith('ALIAS_MISMATCH_carbs')));
});

test('N2-F05 Freie Zucker: null, außer Quelle oder gekennzeichnete Regel; nie bei Rezepturprodukten', () => {
  for (const f of REAL) {
    const p = f.per100g;
    if (p.sugarsFree === null) continue;
    const vp = F.valueProvenance(f, 'sugarsFree');
    assert.ok(vp.kind === 'derived' && ['FREE_SUGARS_INTRINSIC_ONLY', 'FREE_SUGARS_ALL_HONEY'].includes(vp.rule), f.id);
    assert.equal(f.allergensComplete, true, `${f.id}: Rezepturprodukt mit freien Zuckern`);
    assert.ok(!['bread', 'mixed'].includes(f.category), f.id);
  }
  for (const id of ['fd.de_roggenmischbrot', 'fd.de_sojadrink', 'fd.de_seitan', 'fd.de_erdnussbutter', 'fd.de_sauerkraut', 'fd.bread_rye', 'fd.kefir_lowfat']) assert.equal(byId.get(id).per100g.sugarsFree, null, id);
  assert.equal(byId.get('fd.de_honig').per100g.sugarsFree, byId.get('fd.de_honig').per100g.sugarsTotal);
  assert.equal(byId.get('fd.de_apfel').per100g.sugarsFree, 0);
  assert.ok(byId.get('fd.de_apfel').per100g.sugarsTotal > 5);
  // Ohne Herkunft → ungültig (auch bei synthetischen Datensätzen).
  const t = structuredClone(byId.get('fd.de_roggenmischbrot')); t.per100g.sugarsFree = 1;
  const errs = F.validateFoodRecord(t, { allowDraft: true });
  assert.ok(errs.some((e) => e.endsWith('SUGARS_FREE_UNSOURCED')) && errs.some((e) => e.endsWith('VALUE_PROVENANCE_MISSING_sugarsFree')));
});

test('N2-F06 Energie: Quellwerte bleiben, passen aber zu den Makros (BLS: EU-Faktoren; USDA: verfügbare KH + 2 kcal/g Ballaststoffe)', () => {
  const n = (s) => { const v = BLS.blsValue(s).value; return v === null ? 0 : v; };
  for (const f of DE) {
    const p = f.per100g; const c = f.provenance.sourceRecordId;
    const pol = n(cell(c, 'POLYL'));
    const kcal = 4 * p.protein + 9 * p.fat + 4 * (p.carbsAvailable - pol) + 2.4 * pol + 2 * (p.fiber ?? 0) + 7 * n(cell(c, 'ALC')) + 3 * n(cell(c, 'OA'));
    assert.ok(Math.abs(kcal - p.kcal) <= Math.max(8, 0.05 * p.kcal), `${f.id}: ${p.kcal} vs ${kcal.toFixed(1)}`);
    const kJ = 17 * p.protein + 37 * p.fat + 17 * (p.carbsAvailable - pol) + 10 * pol + 8 * (p.fiber ?? 0) + 29 * n(cell(c, 'ALC')) + 13 * n(cell(c, 'OA'));
    assert.ok(Math.abs(kJ - p.kJ) <= Math.max(33, 0.05 * p.kJ), `${f.id}: ${p.kJ} kJ vs ${kJ.toFixed(0)}`); // kJ eigene Faktoren (Anhang XIV), nicht kcal × 4,184
  }
  for (const f of US) {
    const p = f.per100g; if (p.carbs === null) continue;
    const kcal = 4 * p.protein + 9 * p.fat + 4 * p.carbsAvailable + 2 * (p.fiber ?? 0);
    assert.ok(Math.abs(kcal - p.kcal) <= Math.max(10, 0.15 * p.kcal), `${f.id}: ${p.kcal} vs ${kcal.toFixed(1)}`);
    assert.equal(p.kJ, null);
  }
});

test('N2-F07 Deutsche Lebensmittel vorhanden; Überschneidung USDA↔BLS markiert und aufgelöst', () => {
  const names = DE.map((f) => f.name_de).join(' | ');
  for (const w of ['Magerquark', 'Speisequark', 'Skyr', 'Hüttenkäse', 'Joghurt natur 1,5', 'Kefir', 'Buttermilch', 'Milch 1,5', 'Vollmilch 3,5', 'Gouda', 'Emmentaler', 'Mozzarella', 'Harzer',
    'Roggenmischbrot', 'Vollkornbrot', 'Pumpernickel', 'Weizenbrötchen', 'Knäckebrot', 'Dinkelbrot', 'Haferflocken', 'Vollkornnudeln', 'Reis', 'Kartoffeln', 'Linsen', 'Kichererbsen', 'Bohnen',
    'Tofu', 'Seitan', 'Sojadrink', 'Hähnchenbrust', 'Putenbrust', 'Rind', 'Lachs', 'Seelachs', 'Hering', 'Hühnerei', 'Rapsöl', 'Olivenöl', 'Walnüsse', 'Leinsamen', 'Apfel', 'Grünkohl', 'Rotkohl', 'Sauerkraut'])
    assert.ok(names.includes(w), w);
  const overl = US.filter((f) => f.overlap);
  assert.ok(overl.length >= 50);
  for (const u of overl) {
    const b = byId.get(u.overlap.preferredId);
    assert.ok(b && b.provenance.source === 'BLS_4_0' && b.overlap.replaces.includes(u.id), u.id);
  }
  const ded = F.dedupeOverlaps(REAL);
  assert.equal(ded.length, REAL.length - overl.length);
  assert.ok(!ded.some((f) => f.id === 'fd.oats_dry') && ded.some((f) => f.id === 'fd.de_haferflocken') && ded.some((f) => f.id === 'fd.yogurt_greek_nonfat'));
  assert.deepEqual(F.dedupeOverlaps(US).length, US.length); // ohne BLS bleibt USDA vollständig
  assert.deepEqual(F.equivalentFoodIds(['fd.tofu_firm'], REAL), ['fd.de_tofu', 'fd.tofu_firm']);
});

test('N2-P01 Planer: deterministisch, nur bevorzugte Datensätze, KH-Prüfung mit verfügbaren KH', () => {
  const a = M.planDay(T(), REAL, exl(), { testMode: true });
  const b = M.planDay(T(), REAL, exl(), { testMode: true });
  assert.equal(a.ok, true, a.code); assert.equal(a.plan.revision, b.plan.revision);
  assert.deepEqual(a.plan, b.plan);
  const items = a.plan.meals.flatMap((m) => m.items);
  assert.ok(!items.some((i) => byId.get(i.foodId).overlap && byId.get(i.foodId).overlap.preferredId), 'USDA-Duplikat trotz BLS-Datensatz');
  assert.ok(items.some((i) => i.source === 'BLS_4_0'));
  let avail = 0; let total = 0;
  for (const i of items) { const p = byId.get(i.foodId).per100g; avail += (p.carbsAvailable * i.grams) / 100; total += ((p.carbsTotal ?? p.carbsAvailable) * i.grams) / 100; }
  assert.ok(Math.abs(a.plan.totals.carbs - avail) < 0.6, `${a.plan.totals.carbs} vs ${avail}`);
  assert.ok(total > avail + 10, 'Gesamt-KH (inkl. Ballaststoffe) wären deutlich höher');
  assert.equal(a.plan.checks.carbs.ok, true);
  assert.ok(Math.abs(a.plan.checks.carbs.value - 300) <= 45);
  // Woche ebenfalls deterministisch.
  const w1 = M.planWeek([T(), T({ dayType: 'rest', carbs: 250, kcal: 2400 })], REAL, exl(), { testMode: true });
  const w2 = M.planWeek([T(), T({ dayType: 'rest', carbs: 250, kcal: 2400 })], REAL, exl(), { testMode: true });
  assert.equal(w1.revision, w2.revision);
  // Rezept: verfügbare KH aus der Datenbank (Haferflocken BLS 53,3 g/100 g).
  const r = M.validateRecipe({ ingredients: [{ foodId: 'fd.de_haferflocken', grams: 100 }] }, REAL, exl(), { testMode: true });
  assert.equal(r.totals.carbs, 53.3);
});

test('N2-A01 Allergie-/Sicherheitssperren unverändert; Abneigungen gelten quellübergreifend', () => {
  // Freitext mit Allergiebezug und Sicherheitsentscheidung sperren weiterhin.
  assert.equal(exl({ freeText: 'Allergie gegen Nüsse' }).blockAutomatic, true);
  assert.equal(M.planDay(T(), REAL, exl({ freeText: 'Allergie gegen Nüsse' }), { testMode: true }).code, 'EXCLUSIONS_BLOCKED');
  assert.equal(M.planDay(T(), REAL, exl(), { testMode: true, safetyAccess: { blocked: true, code: 'FOOD_ALLERGY' } }).code, 'SAFETY_BLOCKED');
  assert.equal(exl({ foodAllergy: true }).code, 'ALLERGY_UNSPECIFIED');
  // Strukturierte Allergie: nur vollständig getaggte Lebensmittel, nie Rezepturprodukte (Brot, Seitan, Sojadrink …).
  const pr = exl({ foodAllergy: true, allergens: ['milk'] });
  const fl = A.filterFoods(F.usableFoods(REAL, { testMode: true }).foods, pr);
  assert.ok(!fl.allowed.some((f) => f.allergens.includes('milk') || f.allergensComplete !== true));
  assert.ok(fl.excluded.find((x) => x.id === 'fd.de_roggenmischbrot').reasons.includes('ALLERGEN_TAGS_INCOMPLETE'));
  for (const f of DE) {
    if (/quark|joghurt|milch|käse|kefir|skyr|butter|mozzarella|gouda|emmentaler|edamer|harzer|feta/i.test(f.name_de) && f.id !== 'fd.de_erdnussbutter') assert.ok(f.allergens.includes('milk'), f.id);
    if (/brot|brötchen|nudeln|seitan|dinkel|hafer|bulgur|couscous|grünkern|toast/i.test(f.name_de)) assert.ok(f.allergens.includes('gluten'), f.id);
    if (f.category === 'fish') assert.ok(f.allergens.includes('fish'), f.id);
  }
  // Abneigung per Freitext → beide Quellen ausgeschlossen.
  for (const [txt, ids] of [['kein Tofu', ['fd.tofu_firm', 'fd.de_tofu']], ['keine Kartoffeln', ['fd.potato_raw', 'fd.de_kartoffel', 'fd.de_kartoffel_geschaelt']], ['kein Reis', ['fd.de_reis', 'fd.de_parboiled_reis']]]) {
    const e = exl({ freeText: txt });
    for (const id of ids) assert.ok(A.exclusionReasons(byId.get(id), e).includes('DISLIKED_FOOD'), `${txt}: ${id}`);
  }
  // Ausschluss über die alte USDA-ID wirkt auch auf den BLS-Datensatz (Planer, Rezept).
  const dis = exl({ dislikedFoodIds: ['fd.chicken_breast_raw'] });
  const d = M.planDay(T(), REAL, dis, { testMode: true });
  assert.ok(!d.plan.foodIds.includes('fd.de_haehnchenbrustfilet'));
  const r = M.validateRecipe({ ingredients: [{ foodId: 'fd.de_haehnchenbrustfilet', grams: 150 }] }, REAL, dis, { testMode: true });
  assert.equal(r.code, 'INGREDIENT_EXCLUDED');
});

test('N2-G01 Generator --check offline aktuell; Drift im BLS-Auszug erkannt; optional wörtlich gegen Rohdatei', () => {
  const r = spawnSync(process.execPath, ['scripts/build-food-db.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const file = readFileSync(join(ROOT, GEN.OUT), 'utf8');
  assert.equal(GEN.render(GEN.buildRecords(ex, bx), ex, bx), file);
  const t = structuredClone(bx); t.foods.M713100.cells[t.columns.PROT625.value] = '12.85';
  assert.notEqual(GEN.render(GEN.buildRecords(ex, t), ex, t), file);
  // Spaltenköpfe wörtlich wie in der BLS-Release.
  for (const [comp, head] of Object.entries(BLS.BLS_HEADER_PREFIX)) assert.equal(bx.header[bx.columns[comp].value], head);
  assert.equal(Object.keys(bx.foods).length, BLS.BLS_SELECTION.length);
  // Kennzeichen-Parser: nie 0 raten.
  assert.deepEqual(BLS.blsValue('<LOD'), { value: null, marker: '<LOD' });
  assert.deepEqual(BLS.blsValue('-'), { value: null, marker: 'NO_VALUE' });
  assert.throws(() => BLS.blsValue('abc'));
  const raw = '/tmp/n2/food-raw/bls40-yummi';
  if (existsSync(join(raw, BLS.BLS_RAW_FILE))) {
    const rr = spawnSync(process.execPath, ['scripts/build-food-db.mjs', '--check', '--raw-bls', raw], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(rr.status, 0, rr.stderr);
    assert.match(rr.stdout, /BLS wörtlich geprüft/);
  }
});
