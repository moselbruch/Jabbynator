// AZM 2.0 N1/N2 – Generator der Lebensmitteldatenbank (js/nutrition-engine/foods.data.js) aus mehreren offenen Quellen.
//
// Quelle 1: USDA National Nutrient Database for Standard Reference, Release 28 (USDA ARS, CC0 / gemeinfrei, US-Regierungswerk).
//   Auszug scripts/data/usda-sr28-extract.json (WÖRTLICHE Quellzeilen + sha256 der Rohdateien FOOD_DES/NUT_DATA/WEIGHT/NUTR_DEF).
// Quelle 2 (N2): Bundeslebensmittelschlüssel (BLS) 4.0, Max Rubner-Institut, CC BY 4.0 – siehe scripts/food-db-bls.mjs.
//   Auszug scripts/data/bls40-extract.json (WÖRTLICHE Zellinhalte + sha256 der XLSX).
// Rohdateien werden NICHT eingecheckt. Alle Nährwerte in foods.data.js werden ausschließlich aus den Auszügen geparst; Ableitungen
// (verfügbare/gesamte Kohlenhydrate, freie Zucker) sind je Wert als „derived“ mit Regel-ID gekennzeichnet (DERIVATION_RULES).
//
//   node scripts/build-food-db.mjs --extract --raw <dir>        SR28-Auszug neu erzeugen (Daten = untrusted, nur Text)
//   node scripts/build-food-db.mjs --extract-bls --raw <dir>    BLS-Auszug neu erzeugen (XLSX nur als ZIP/XML-Text gelesen)
//   node scripts/build-food-db.mjs                              foods.data.js aus Auszügen + Kuratierung schreiben
//   node scripts/build-food-db.mjs --check                      nur prüfen, offline (Exit 1 bei Drift oder Vertragsfehlern)
//   node scripts/build-food-db.mjs --check --raw <dir> [--raw-bls <dir>]   zusätzlich wörtlich gegen die Rohdateien
//
// Kuratiert (vom Auftraggeber freigegeben am 15.12.2026, Prüfliste D1–D3, Status released): deutscher Name, Kategorie, Rollen/Mahlzeiten, Allergen-/Unverträglichkeits-
// und Ernährungsform-Tags, Portionsgrenzen (H_DEV), Überschneidung USDA↔BLS. Diese Angaben sind KEINE Nährwerte.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Fachliche Freigabe der kuratierten Lebensmittel durch den Auftraggeber (AZM_RELEASE_FACHLICHE_PRUEFLISTE D1–D3). */
const FOOD_REVIEW = Object.freeze({ reviewerRole: 'owner', reviewedAt: '2026-12-15' });
import { BLS_EXTRACT, BLS_SOURCE, BLS_SELECTION, BLS_COMPONENTS, extractBls, verifyBlsAgainstRaw, blsValue } from './food-db-bls.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const EXTRACT = 'scripts/data/usda-sr28-extract.json';
export const OUT = 'js/nutrition-engine/foods.data.js';
export const SOURCE = Object.freeze({
  source: 'USDA_SR28',
  title: 'USDA National Nutrient Database for Standard Reference, Release 28',
  publisher: 'USDA Agricultural Research Service, Nutrient Data Laboratory',
  license: 'CC0-1.0 (U.S. Government Work, gemeinfrei; catalog.data.gov)',
  version: 'SR28',
  retrieved: '2026-12-13',
  attribution: 'U.S. Department of Agriculture, Agricultural Research Service. USDA National Nutrient Database for Standard Reference, Release 28. Nutrient Data Laboratory. (gemeinfrei, CC0)',
  mirror: 'https://github.com/maxsu/USDA-SR28 (Commit e9cf1bca802131e6a16f0e3cd35b6361b9026b69, Original-ASCII-Dateien)',
  crossCheck: 'https://github.com/Adyg/usdanl-sr28-postgresql (Commit 0cc4723d766acb5e815f3519be5cbd9dc9d04964, pg_dump derselben Release)',
});

/** SR28-Nährstoffnummern → Feld (je 100 g essbarer Anteil). */
/** 205 = „Carbohydrate, by difference“ = Kohlenhydrate GESAMT inkl. Ballaststoffe → carbsTotal; 269 = Zucker gesamt → sugarsTotal. */
export const NUTRIENTS = Object.freeze({ 208: 'kcal', 203: 'protein', 204: 'fat', 205: 'carbsTotal', 291: 'fiber', 269: 'sugarsTotal', 307: 'sodium_mg', 301: 'calcium_mg', 303: 'iron_mg', 304: 'magnesium_mg', 306: 'potassium_mg', 328: 'vitD_ug', 418: 'vitB12_ug' });

// Kuratierung. Spalten: SR28-NDB-Nr., ID, deutscher Name, Kategorie, Rollen, Mahlzeiten, Allergene (EU-14-Schlüssel),
// Allergenangabe vollständig?, Unverträglichkeiten, Tierherkunft, Schwein?, Portion [min, max, Schritt] in g (H_DEV).
// Allergene: Einzelzutat → vollständig (Entwurf); verarbeitete Produkte mit unbekannter Rezeptur → unvollständig.
const B = ['breakfast'], L = ['lunch'], D = ['dinner'], S = ['snack'];
const LD = [...L, ...D], BS = [...B, ...S], ALL = [...B, ...L, ...D, ...S];
/** @type {[string, string, string, string, string[], string[], string[], boolean, string[], string, boolean, [number, number, number]][]} */
export const SELECTION = [
  // Getreide (Trockengewicht)
  ['08120', 'fd.oats_dry', 'Haferflocken (trocken)', 'grain', ['carb'], BS, ['gluten'], true, ['gluten'], 'none', false, [30, 120, 10]],
  ['20444', 'fd.rice_white_dry', 'Reis, weiß, Langkorn (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 150, 10]],
  ['20036', 'fd.rice_brown_dry', 'Naturreis, Langkorn (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 150, 10]],
  ['20420', 'fd.pasta_dry', 'Nudeln, Hartweizen (trocken)', 'grain', ['carb'], LD, ['gluten'], false, ['gluten'], 'none', false, [40, 150, 10]],
  ['20035', 'fd.quinoa_dry', 'Quinoa (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 120, 10]],
  ['20028', 'fd.couscous_dry', 'Couscous (trocken)', 'grain', ['carb'], LD, ['gluten'], true, ['gluten'], 'none', false, [40, 120, 10]],
  ['20012', 'fd.bulgur_dry', 'Bulgur (trocken)', 'grain', ['carb'], LD, ['gluten'], true, ['gluten'], 'none', false, [40, 120, 10]],
  ['20009', 'fd.buckwheat_dry', 'Buchweizen, geröstet (trocken)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 120, 10]],
  ['20031', 'fd.millet_dry', 'Hirse (roh)', 'grain', ['carb'], [...B, ...L, ...D], [], true, [], 'none', false, [30, 120, 10]],
  ['18075', 'fd.bread_wholewheat', 'Vollkornbrot, Weizen (Fertigprodukt US)', 'bread', ['carb'], [...B, ...S, ...D], ['gluten'], false, ['gluten'], 'none', false, [30, 150, 10]],
  ['18060', 'fd.bread_rye', 'Roggenbrot (Fertigprodukt US)', 'bread', ['carb'], [...B, ...S, ...D], ['gluten'], false, ['gluten'], 'none', false, [30, 150, 10]],
  ['18216', 'fd.crispbread_rye', 'Knäckebrot, Roggen', 'bread', ['carb'], BS, ['gluten'], false, ['gluten'], 'none', false, [10, 60, 10]],
  ['19816', 'fd.rice_cakes', 'Reiswaffeln, Naturreis, ungesalzen', 'bread', ['carb'], BS, [], true, [], 'none', false, [10, 60, 10]],
  // Kartoffeln & Co.
  ['11354', 'fd.potato_raw', 'Kartoffeln, mit Schale (roh)', 'vegetable_starchy', ['carb'], LD, [], true, [], 'none', false, [100, 500, 50]],
  ['11507', 'fd.sweet_potato_raw', 'Süßkartoffel (roh)', 'vegetable_starchy', ['carb'], LD, [], true, [], 'none', false, [100, 450, 50]],
  ['11178', 'fd.corn_sweet_frozen', 'Mais, tiefgekühlt (unzubereitet)', 'vegetable_starchy', ['carb', 'veg'], LD, [], true, [], 'none', false, [50, 200, 25]],
  // Hülsenfrüchte & Soja
  ['16070', 'fd.lentils_cooked', 'Linsen, gekocht, ungesalzen', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25]],
  ['16069', 'fd.lentils_dry', 'Linsen (trocken)', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [40, 120, 10]],
  ['16057', 'fd.chickpeas_cooked', 'Kichererbsen, gekocht, ungesalzen', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25]],
  ['16015', 'fd.black_beans_cooked', 'Schwarze Bohnen, gekocht, ungesalzen', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25]],
  ['16033', 'fd.kidney_beans_cooked', 'Kidneybohnen, rot, gekocht, ungesalzen', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25]],
  ['11312', 'fd.peas_green_frozen', 'Erbsen, grün, tiefgekühlt (unzubereitet)', 'legume', ['veg', 'carb'], LD, [], true, [], 'none', false, [50, 200, 25]],
  ['11211', 'fd.edamame_frozen', 'Edamame, tiefgekühlt (unzubereitet)', 'soy', ['protein'], [...L, ...D, ...S], ['soy'], true, [], 'none', false, [50, 200, 25]],
  ['16126', 'fd.tofu_firm', 'Tofu, fest (Nigari/Calciumsulfat)', 'soy', ['protein'], LD, ['soy'], true, [], 'none', false, [100, 300, 25]],
  ['16114', 'fd.tempeh', 'Tempeh', 'soy', ['protein'], LD, ['soy'], true, [], 'none', false, [100, 250, 25]],
  ['16120', 'fd.soymilk_unfortified', 'Sojadrink, ungesüßt-original, nicht angereichert', 'soy', ['protein'], BS, ['soy'], false, [], 'none', false, [100, 400, 50]],
  // Milchprodukte & Ei
  ['01123', 'fd.egg_whole_raw', 'Hühnerei, ganz (roh)', 'egg', ['protein', 'fat'], [...B, ...L, ...D], ['eggs'], true, [], 'dairy_egg', false, [50, 200, 50]],
  ['01124', 'fd.egg_white_raw', 'Eiklar (roh)', 'egg', ['protein'], [...B, ...L, ...D], ['eggs'], true, [], 'dairy_egg', false, [30, 200, 30]],
  ['01256', 'fd.yogurt_greek_nonfat', 'Griechischer Joghurt, natur, fettfrei', 'dairy', ['protein'], BS, ['milk'], true, ['lactose'], 'dairy_egg', false, [100, 400, 50]],
  ['01287', 'fd.yogurt_greek_lowfat', 'Griechischer Joghurt, natur, fettarm', 'dairy', ['protein'], BS, ['milk'], true, ['lactose'], 'dairy_egg', false, [100, 400, 50]],
  ['01117', 'fd.yogurt_plain_lowfat', 'Joghurt, natur, fettarm', 'dairy', ['protein', 'carb'], BS, ['milk'], true, ['lactose'], 'dairy_egg', false, [100, 400, 50]],
  ['01016', 'fd.cottage_cheese_1pct', 'Hüttenkäse, 1 % Fett', 'dairy', ['protein'], [...B, ...S, ...D], ['milk'], false, ['lactose'], 'dairy_egg', false, [100, 300, 50]],
  ['01082', 'fd.milk_1pct', 'Milch, 1 % Fett (mit Vit. A/D)', 'dairy', ['protein', 'carb'], BS, ['milk'], true, ['lactose'], 'dairy_egg', false, [100, 400, 50]],
  ['01211', 'fd.milk_whole', 'Vollmilch, 3,25 % Fett (ohne Zusätze)', 'dairy', ['protein', 'carb', 'fat'], BS, ['milk'], true, ['lactose'], 'dairy_egg', false, [100, 400, 50]],
  ['01289', 'fd.kefir_lowfat', 'Kefir, fettarm, natur (Markenprodukt US)', 'dairy', ['protein', 'carb'], BS, ['milk'], false, ['lactose'], 'dairy_egg', false, [100, 400, 50]],
  ['01028', 'fd.mozzarella_partskim', 'Mozzarella, teilentrahmt', 'cheese', ['protein', 'fat'], [...L, ...D, ...S], ['milk'], true, ['lactose'], 'dairy_egg', false, [20, 125, 5]],
  ['01009', 'fd.cheddar', 'Cheddar', 'cheese', ['fat', 'protein'], [...B, ...L, ...D, ...S], ['milk'], true, ['lactose'], 'dairy_egg', false, [15, 60, 5]],
  ['01019', 'fd.feta', 'Feta', 'cheese', ['fat', 'protein'], LD, ['milk'], true, ['lactose'], 'dairy_egg', false, [20, 80, 5]],
  ['01032', 'fd.parmesan_grated', 'Parmesan, gerieben', 'cheese', ['fat', 'protein'], LD, ['milk'], true, ['lactose'], 'dairy_egg', false, [5, 30, 5]],
  ['01037', 'fd.ricotta_partskim', 'Ricotta, teilentrahmt', 'cheese', ['protein'], [...B, ...L, ...D], ['milk'], true, ['lactose'], 'dairy_egg', false, [50, 200, 25]],
  ['01040', 'fd.swiss_cheese', 'Emmentaler-Typ (Swiss cheese)', 'cheese', ['fat', 'protein'], [...B, ...S, ...D], ['milk'], true, ['lactose'], 'dairy_egg', false, [15, 60, 5]],
  // Fleisch & Geflügel (roh)
  ['05062', 'fd.chicken_breast_raw', 'Hähnchenbrust, ohne Haut (roh)', 'poultry', ['protein'], LD, [], true, [], 'meat', false, [80, 250, 10]],
  ['05219', 'fd.turkey_breast_raw', 'Putenbrust, nur Fleisch (roh)', 'poultry', ['protein'], LD, [], true, [], 'meat', false, [80, 250, 10]],
  ['23472', 'fd.beef_ground_93_raw', 'Rinderhack, 93 % mager (roh)', 'meat', ['protein', 'fat'], LD, [], true, [], 'meat', false, [80, 250, 10]],
  ['23611', 'fd.beef_sirloin_lean_raw', 'Rind, Hüftsteak, nur mager (roh)', 'meat', ['protein'], LD, [], true, [], 'meat', false, [80, 250, 10]],
  ['10060', 'fd.pork_tenderloin_raw', 'Schweinefilet, mager (roh)', 'meat', ['protein'], LD, [], true, [], 'meat', true, [80, 250, 10]],
  // Fisch & Meeresfrüchte
  ['15236', 'fd.salmon_atlantic_farmed_raw', 'Lachs, Atlantik, Zucht (roh)', 'fish', ['protein', 'fat'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10]],
  ['15015', 'fd.cod_atlantic_raw', 'Kabeljau, Atlantik (roh)', 'fish', ['protein'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10]],
  ['15066', 'fd.pollock_alaska_raw', 'Alaska-Seelachs (roh)', 'fish', ['protein'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10]],
  ['15115', 'fd.trout_rainbow_wild_raw', 'Regenbogenforelle, Wildfang (roh)', 'fish', ['protein', 'fat'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10]],
  ['15046', 'fd.mackerel_atlantic_raw', 'Makrele, Atlantik (roh)', 'fish', ['protein', 'fat'], LD, ['fish'], true, [], 'fish', false, [80, 200, 10]],
  ['15121', 'fd.tuna_light_canned_water', 'Thunfisch, hell, in Wasser, abgetropft (Konserve US)', 'fish', ['protein'], [...L, ...D, ...S], ['fish'], false, [], 'fish', false, [50, 200, 10]],
  ['15270', 'fd.shrimp_raw', 'Garnelen (roh, nicht vorgefroren)', 'seafood', ['protein'], LD, ['crustaceans'], true, [], 'fish', false, [80, 250, 10]],
  // Gemüse (roh)
  ['11090', 'fd.broccoli_raw', 'Brokkoli (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50]],
  ['11457', 'fd.spinach_raw', 'Spinat (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [30, 200, 10]],
  ['11124', 'fd.carrots_raw', 'Karotten (roh)', 'vegetable', ['veg'], [...L, ...D, ...S], [], true, [], 'none', false, [50, 250, 50]],
  ['11529', 'fd.tomatoes_raw', 'Tomaten, rot, reif (roh)', 'vegetable', ['veg'], ALL, [], true, [], 'none', false, [50, 300, 50]],
  ['11821', 'fd.bell_pepper_red_raw', 'Paprika, rot (roh)', 'vegetable', ['veg'], ALL, [], true, [], 'none', false, [50, 250, 50]],
  ['11205', 'fd.cucumber_raw', 'Salatgurke, mit Schale (roh)', 'vegetable', ['veg'], ALL, [], true, [], 'none', false, [50, 300, 50]],
  ['11477', 'fd.zucchini_raw', 'Zucchini (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50]],
  ['11282', 'fd.onion_raw', 'Zwiebel (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [20, 150, 10]],
  ['11135', 'fd.cauliflower_raw', 'Blumenkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50]],
  ['11251', 'fd.romaine_raw', 'Romanasalat (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [30, 200, 10]],
  ['11233', 'fd.kale_raw', 'Grünkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [30, 200, 10]],
  ['11260', 'fd.mushrooms_white_raw', 'Champignons, weiß (roh)', 'vegetable', ['veg'], [...B, ...L, ...D], [], true, [], 'none', false, [50, 250, 50]],
  ['11052', 'fd.green_beans_raw', 'Grüne Bohnen (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 250, 50]],
  ['11011', 'fd.asparagus_raw', 'Spargel, grün (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50]],
  ['11109', 'fd.cabbage_raw', 'Weißkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50]],
  ['11098', 'fd.brussels_sprouts_raw', 'Rosenkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 250, 50]],
  ['11209', 'fd.eggplant_raw', 'Aubergine (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50]],
  ['11080', 'fd.beets_raw', 'Rote Bete (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 250, 50]],
  // Obst (roh)
  ['09040', 'fd.banana_raw', 'Banane (roh)', 'fruit', ['fruit', 'carb'], BS, [], true, [], 'none', false, [50, 250, 50]],
  ['09003', 'fd.apple_raw', 'Apfel, mit Schale (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50]],
  ['09050', 'fd.blueberries_raw', 'Heidelbeeren (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25]],
  ['09316', 'fd.strawberries_raw', 'Erdbeeren (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50]],
  ['09302', 'fd.raspberries_raw', 'Himbeeren (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25]],
  ['09200', 'fd.orange_raw', 'Orange (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [100, 300, 50]],
  ['09252', 'fd.pear_raw', 'Birne (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [100, 300, 50]],
  ['09148', 'fd.kiwi_green_raw', 'Kiwi, grün (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25]],
  ['09132', 'fd.grapes_raw', 'Weintrauben (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25]],
  ['09266', 'fd.pineapple_raw', 'Ananas (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50]],
  ['09176', 'fd.mango_raw', 'Mango (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50]],
  ['09037', 'fd.avocado_raw', 'Avocado (roh)', 'fruit', ['fat', 'veg'], [...B, ...L, ...D], [], true, [], 'none', false, [30, 150, 10]],
  // Nüsse, Samen, Öle, Sonstiges
  ['12061', 'fd.almonds', 'Mandeln', 'nut_seed', ['fat', 'protein'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5]],
  ['12155', 'fd.walnuts', 'Walnüsse', 'nut_seed', ['fat'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5]],
  ['12120', 'fd.hazelnuts', 'Haselnüsse', 'nut_seed', ['fat'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5]],
  ['12087', 'fd.cashews_raw', 'Cashewkerne (roh)', 'nut_seed', ['fat', 'protein'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5]],
  ['16087', 'fd.peanuts_raw', 'Erdnüsse (roh)', 'nut_seed', ['fat', 'protein'], ALL, ['peanuts'], true, [], 'none', false, [10, 50, 5]],
  ['16398', 'fd.peanut_butter_unsalted', 'Erdnussbutter, cremig, ungesalzen', 'nut_seed', ['fat', 'protein'], BS, ['peanuts'], false, [], 'none', false, [10, 40, 5]],
  ['12006', 'fd.chia_seeds', 'Chiasamen', 'nut_seed', ['fat'], BS, [], true, [], 'none', false, [5, 30, 5]],
  ['12220', 'fd.flaxseed', 'Leinsamen', 'nut_seed', ['fat'], BS, [], true, [], 'none', false, [5, 30, 5]],
  ['12036', 'fd.sunflower_seeds', 'Sonnenblumenkerne', 'nut_seed', ['fat', 'protein'], ALL, [], true, [], 'none', false, [10, 40, 5]],
  ['12014', 'fd.pumpkin_seeds', 'Kürbiskerne', 'nut_seed', ['fat', 'protein'], ALL, [], true, [], 'none', false, [10, 40, 5]],
  ['04053', 'fd.olive_oil', 'Olivenöl', 'fat_oil', ['fat'], LD, [], true, [], 'none', false, [5, 30, 5]],
  ['04582', 'fd.canola_oil', 'Rapsöl', 'fat_oil', ['fat'], LD, [], true, [], 'none', false, [5, 30, 5]],
  ['01145', 'fd.butter_unsalted', 'Butter, ungesalzen', 'fat_oil', ['fat'], [...B, ...D], ['milk'], true, ['lactose'], 'dairy_egg', false, [5, 20, 5]],
  ['19296', 'fd.honey', 'Honig', 'sweet', ['carb'], B, [], true, [], 'bee_product', false, [5, 30, 5]],
];


/** Feldreihenfolge je 100 g (essbarer Anteil). Siehe FIELD_SEMANTICS in js/nutrition-engine/foods.js. */
export const PER100G_KEYS = Object.freeze(['kcal', 'kJ', 'protein', 'fat', 'carbs', 'carbsAvailable', 'carbsTotal', 'fiber', 'sugar', 'sugarsTotal', 'sugarsFree',
  'sodium_mg', 'calcium_mg', 'iron_mg', 'magnesium_mg', 'potassium_mg', 'vitD_ug', 'vitB12_ug']);
/** Aliasfelder (abwärtskompatibel): carbs = carbsAvailable, sugar = sugarsTotal. */
export const ALIASES = Object.freeze({ carbs: 'carbsAvailable', sugar: 'sugarsTotal' });

const sha = (/** @type {string|Buffer} */ s) => createHash('sha256').update(s).digest('hex');
const unq = (/** @type {string} */ s) => (s.startsWith('~') && s.endsWith('~') ? s.slice(1, -1) : s);
const fields = (/** @type {string} */ line) => line.split('^').map(unq);
/** Rundung abgeleiteter Werte auf 0,001 g (nur Gleitkomma-Rauschen, keine fachliche Rundung). @param {number} x */
const r3 = (x) => Math.round(x * 1000) / 1000;

/** Auszug aus Rohdateien (nur Textverarbeitung, keine Ausführung). @param {string} rawDir */
export function extract(rawDir) {
  const want = new Set(SELECTION.map((s) => s[0]));
  const nut = new Set(Object.keys(NUTRIENTS));
  /** @type {Record<string, Buffer>} */ const files = {};
  for (const f of ['FOOD_DES.txt', 'NUT_DATA.txt', 'WEIGHT.txt', 'NUTR_DEF.txt']) files[f] = readFileSync(join(rawDir, f));
  const lines = (/** @type {string} */ f) => files[f].toString('latin1').split(/\r?\n/).filter(Boolean);
  /** @type {Record<string, {foodDes: string, nutData: string[], weight: string[]}>} */ const foods = {};
  for (const id of want) foods[id] = { foodDes: '', nutData: [], weight: [] };
  for (const l of lines('FOOD_DES.txt')) { const id = fields(l)[0]; if (want.has(id)) foods[id].foodDes = l; }
  for (const l of lines('NUT_DATA.txt')) { const f = fields(l); if (want.has(f[0]) && nut.has(f[1])) foods[f[0]].nutData.push(l); }
  for (const l of lines('WEIGHT.txt')) { const id = fields(l)[0]; if (want.has(id)) foods[id].weight.push(l); }
  const nutrDef = lines('NUTR_DEF.txt').filter((l) => nut.has(fields(l)[0]));
  const missing = [...want].filter((id) => !foods[id].foodDes);
  if (missing.length) throw new Error('NDB-Nummern nicht in FOOD_DES.txt: ' + missing.join(', '));
  return { source: SOURCE, encoding: 'latin1', rawSha256: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)])), nutrDef,
    foods: Object.fromEntries(Object.keys(foods).sort().map((k) => [k, foods[k]])) };
}

/** Wörtliche Prüfung: jede Auszugszeile steht in den Rohdateien. @param {any} ex @param {string} rawDir */
export function verifyAgainstRaw(ex, rawDir) {
  const errs = [];
  for (const [f, h] of Object.entries(ex.rawSha256)) { const have = sha(readFileSync(join(rawDir, f))); if (have !== h) errs.push(`${f}: sha256 abweichend`); }
  const fresh = extract(rawDir);
  if (JSON.stringify(fresh.foods) !== JSON.stringify(ex.foods) || JSON.stringify(fresh.nutrDef) !== JSON.stringify(ex.nutrDef)) errs.push('Auszug weicht von den Rohdateien ab');
  return errs;
}

const num = (/** @type {string} */ s) => { if (s === '' || s === undefined) return null; const n = Number(s); if (!Number.isFinite(n)) throw new Error('Kein Zahlwert: ' + s); return n; };
const dietFor = (/** @type {string} */ animal) => (animal === 'none' ? ['vegan', 'vegetarian', 'pescetarian'] : animal === 'dairy_egg' || animal === 'bee_product' ? ['vegetarian', 'pescetarian'] : animal === 'fish' ? ['pescetarian'] : []);
/** Regel freie Zucker für USDA-Datensätze (gleiche Logik wie BLS-Kuratierung): Einzelzutat mit vollständiger Allergenangabe und
 *  nicht Brot/Süßes/Mischprodukt → intrinsisch (0); Honig → alle Zucker frei; sonst nicht bestimmbar (null).
 *  @param {string} category @param {boolean} complete @param {string} animal */
const usdaFreeSugarRule = (category, complete, animal) => (animal === 'bee_product' ? 'honey' : complete && !['bread', 'sweet', 'mixed'].includes(category) ? 'intrinsic' : null);

/**
 * Gemeinsame Ableitungen (je Wert gekennzeichnet). per100g enthält bereits die Quellwerte.
 * @param {Record<string, number|null>} p @param {Record<string, string>} derived @param {'intrinsic'|'honey'|null} fsRule
 */
function deriveCommon(p, derived, fsRule) {
  if (fsRule === 'intrinsic') { p.sugarsFree = 0; derived.sugarsFree = 'FREE_SUGARS_INTRINSIC_ONLY'; }
  else if (fsRule === 'honey' && p.sugarsTotal !== null) { p.sugarsFree = p.sugarsTotal; derived.sugarsFree = 'FREE_SUGARS_ALL_HONEY'; }
  p.carbs = p.carbsAvailable; p.sugar = p.sugarsTotal;
}
/** @param {Record<string, number|null>} p */
const ordered = (p) => Object.fromEntries(PER100G_KEYS.map((k) => [k, p[k] === undefined ? null : p[k]]));

/** USDA-Datensätze aus Auszug + Kuratierung. @param {any} ex */
export function buildUsdaRecords(ex) {
  return SELECTION.map(([ndb, id, nameDe, category, roles, slots, allergens, allergensComplete, intolerances, animal, pork, [minG, maxG, stepG]]) => {
    const src = ex.foods[ndb];
    if (!src || !src.foodDes) throw new Error('Auszug fehlt für ' + ndb);
    const fd = fields(src.foodDes);
    /** @type {Record<string, number|null>} */ const p = Object.fromEntries(PER100G_KEYS.map((k) => [k, null]));
    /** @type {Record<string, string>} */ const nutrientRecords = {};
    for (const l of src.nutData) {
      const f = fields(l); const key = NUTRIENTS[/** @type {keyof typeof NUTRIENTS} */ (f[1])];
      p[key] = num(f[2]);
      nutrientRecords[key] = `${f[0]}/${f[1]}`;
    }
    /** @type {Record<string, string>} */ const derived = {};
    // Verfügbare KH (EU-Definition, ohne Ballaststoffe) = „by difference“ − Ballaststoffe.
    if (p.carbsTotal !== null && p.fiber !== null) {
      const v = r3(p.carbsTotal - p.fiber);
      if (v < 0) throw new Error(`${id}: verfügbare KH negativ (${v}) – Quelle prüfen`);
      p.carbsAvailable = v; derived.carbsAvailable = 'CHO_AVAIL_SR28_TOTAL_MINUS_FIBER';
    } else if (p.carbsTotal === 0) { p.carbsAvailable = 0; derived.carbsAvailable = 'CHO_AVAIL_ZERO_TOTAL'; }
    deriveCommon(p, derived, usdaFreeSugarRule(category, allergensComplete, animal));
    const portionsSource = src.weight.map((/** @type {string} */ l) => { const f = fields(l); return { seq: Number(f[1]), amount: num(f[2]), desc: f[3], grams: num(f[4]) }; });
    return {
      id, name_de: nameDe, name_source: fd[2], category, roles: roles.slice(), slots: slots.slice(),
      per100g: ordered(p), portion: { unit: 'g', minG, maxG, stepG, basis: 'H_DEV_PORTION_BOUNDS' }, portionsSource,
      allergens: allergens.slice(), allergensComplete, intolerances: intolerances.slice(), dietTags: dietFor(animal), animalSource: animal, containsPork: pork,
      provenance: { source: SOURCE.source, sourceRecordId: ndb, version: SOURCE.version, retrieved: SOURCE.retrieved, status: 'released', reviewerRole: FOOD_REVIEW.reviewerRole, reviewedAt: FOOD_REVIEW.reviewedAt, license: SOURCE.license,
        mirror: SOURCE.mirror, foodGroup: fd[1], nutrientRecords, derived, curation: 'manual_owner_reviewed', simulated: false },
      verified: true,
    };
  });
}

/** BLS-Datensätze aus Auszug + Kuratierung. @param {any} bx */
export function buildBlsRecords(bx) {
  return BLS_SELECTION.map(([code, id, nameDe, category, roles, slots, allergens, allergensComplete, intolerances, animal, pork, [minG, maxG, stepG], , fsRule]) => {
    const src = bx.foods[code];
    if (!src) throw new Error('BLS-Auszug fehlt für ' + code);
    if (src.cells.A !== code) throw new Error('BLS-Code abweichend: ' + code);
    /** @type {Record<string, number|null>} */ const p = Object.fromEntries(PER100G_KEYS.map((k) => [k, null]));
    /** @type {Record<string, string>} */ const nutrientRecords = {};
    /** @type {Record<string, string>} */ const valueMarkers = {};
    for (const [comp, key] of Object.entries(BLS_COMPONENTS)) {
      const col = bx.columns[comp];
      const { value, marker } = blsValue(src.cells[col.value]);
      p[key] = value;
      if (value !== null) nutrientRecords[key] = `${code}/${comp}`;
      if (marker) valueMarkers[key] = marker;
    }
    /** @type {Record<string, string>} */ const derived = {};
    if (p.carbsAvailable !== null && p.fiber !== null) { p.carbsTotal = r3(p.carbsAvailable + p.fiber); derived.carbsTotal = 'CHO_TOTAL_BLS_AVAIL_PLUS_FIBER'; }
    deriveCommon(p, derived, fsRule);
    return {
      id, name_de: nameDe, name_source: src.cells.B, name_source_en: src.cells.C, category, roles: roles.slice(), slots: slots.slice(),
      per100g: ordered(p), portion: { unit: 'g', minG, maxG, stepG, basis: 'H_DEV_PORTION_BOUNDS' }, portionsSource: [],
      allergens: allergens.slice(), allergensComplete, intolerances: intolerances.slice(), dietTags: dietFor(animal), animalSource: animal, containsPork: pork,
      provenance: { source: BLS_SOURCE.source, sourceRecordId: code, version: BLS_SOURCE.version, retrieved: BLS_SOURCE.retrieved, status: 'released', reviewerRole: FOOD_REVIEW.reviewerRole, reviewedAt: FOOD_REVIEW.reviewedAt, license: BLS_SOURCE.license,
        foodGroup: code.slice(0, 1), nutrientRecords, derived,
        ...(Object.keys(valueMarkers).length ? { valueMarkers } : {}), curation: 'manual_owner_reviewed', simulated: false },
      verified: true,
    };
  });
}

/** BLS-Auszug von der Platte (offline). */
export const loadBlsExtract = () => JSON.parse(readFileSync(join(ROOT, BLS_EXTRACT), 'utf8'));

/**
 * Alle Datensätze: USDA + BLS, Überschneidungen markiert (BLS bevorzugt; USDA-Datensatz bleibt erhalten, wird aber in der
 * automatischen Planung durch den BLS-Datensatz ersetzt, siehe dedupeOverlaps in foods.js).
 * @param {any} ex SR28-Auszug @param {any} [bx] BLS-Auszug (Standard: scripts/data/bls40-extract.json)
 */
export function buildRecords(ex, bx = loadBlsExtract()) {
  const usda = buildUsdaRecords(ex); const bls = buildBlsRecords(bx);
  const byId = new Map(usda.map((r) => [r.id, r]));
  for (const sel of BLS_SELECTION) {
    const rep = sel[12]; if (!rep) continue;
    const u = byId.get(rep); if (!u) throw new Error(`BLS ${sel[1]} ersetzt unbekannte USDA-ID ${rep}`);
    if (/** @type {any} */ (u).overlap) throw new Error(`USDA ${rep} doppelt ersetzt`);
    /** @type {any} */ (u).overlap = { preferredId: sel[1], decision: 'BLS_PREFERRED_DE' };
    const b = /** @type {any} */ (bls.find((r) => r.id === sel[1]));
    b.overlap = { replaces: [...(b.overlap ? b.overlap.replaces : []), rep] };
  }
  return [...usda, ...bls];
}

/** @param {any[]} records @param {any} ex @param {any} [bx] */
export function render(records, ex, bx = loadBlsExtract()) {
  const { DERIVATION_RULES } = FOODS_MODULE;
  const count = (/** @type {string} */ s) => records.filter((r) => r.provenance.source === s).length;
  const meta = {
    source: SOURCE, sources: [SOURCE, BLS_SOURCE], nutrients: NUTRIENTS, blsComponents: BLS_COMPONENTS, aliases: ALIASES, derivationRules: DERIVATION_RULES,
    basis: 'je 100 g essbarer Anteil; Energie wie in der Quelle angegeben (kcal; kJ nur BLS), keine Umrechnung',
    rawSha256: ex.rawSha256, blsRawSha256: bx.rawSha256, recordCount: records.length, recordCountBySource: { [SOURCE.source]: count(SOURCE.source), [BLS_SOURCE.source]: count(BLS_SOURCE.source) },
    extractSha256: sha(JSON.stringify(ex.foods)), blsExtractSha256: sha(JSON.stringify(bx.foods)), generator: 'scripts/build-food-db.mjs',
  };
  return `// AUTOMATISCH ERZEUGT durch scripts/build-food-db.mjs aus ${EXTRACT} und ${BLS_EXTRACT} – nicht von Hand ändern.\n`
    + `// Nährwerte je 100 g essbarer Anteil aus USDA SR28 (CC0) und BLS 4.0 (Max Rubner-Institut, CC BY 4.0, DOI 10.25826/Data20251217-134202-0).\n`
    + `// null = in der Quelle nicht vorhanden (nie 0 raten). Ableitungen je Wert in provenance.derived (Regeln in FOOD_DATA_META.derivationRules);\n`
    + `// carbs/sugar sind Aliasfelder von carbsAvailable/sugarsTotal. Namensnennung/Attribution je Quelle: FOOD_DATA_META.sources[].attribution.\n`
    + `// Kuratierte Felder (Name, Tags, Portionen) vom Auftraggeber freigegeben (Prüfliste D, 15.12.2026): provenance.status = 'released'.\n`
    + `export const FOOD_DATA_META = Object.freeze(${JSON.stringify(meta)});\n`
    + `/** @type {ReadonlyArray<any>} */\nexport const FOOD_RECORDS = Object.freeze([\n${records.map((r) => JSON.stringify(r)).join(',\n')}\n]);\n`;
}

// foods.js importiert foods.data.js – Erstlauf: leeren Platzhalter anlegen, falls noch nicht vorhanden.
if (!existsSync(join(ROOT, OUT))) writeFileSync(join(ROOT, OUT), 'export const FOOD_DATA_META = Object.freeze({});\nexport const FOOD_RECORDS = Object.freeze([]);\n');
const FOODS_MODULE = await import(pathToFileURL(join(ROOT, 'js/nutrition-engine/foods.js')).href);

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href;
if (isMain) {
  const args = process.argv.slice(2);
  const argOf = (/** @type {string} */ k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const rawDir = argOf('--raw'); const rawBls = argOf('--raw-bls');
  if (args.includes('--extract') || args.includes('--extract-bls')) {
    if (!rawDir) { console.error('--extract/--extract-bls braucht --raw <dir>'); process.exit(2); }
    mkdirSync(join(ROOT, 'scripts/data'), { recursive: true });
    if (args.includes('--extract-bls')) {
      const bx = extractBls(rawDir);
      writeFileSync(join(ROOT, BLS_EXTRACT), JSON.stringify(bx, null, 1) + '\n');
      console.log(`${BLS_EXTRACT} geschrieben (${Object.keys(bx.foods).length} Lebensmittel).`);
    } else {
      const ex = extract(rawDir);
      writeFileSync(join(ROOT, EXTRACT), JSON.stringify(ex, null, 1) + '\n');
      console.log(`${EXTRACT} geschrieben (${Object.keys(ex.foods).length} Lebensmittel).`);
    }
    process.exit(0);
  }
  const ex = JSON.parse(readFileSync(join(ROOT, EXTRACT), 'utf8'));
  const bx = loadBlsExtract();
  const records = buildRecords(ex, bx);
  const errs = FOODS_MODULE.validateFoodDb(records, { allowDraft: true });
  if (errs.length) { console.error('Lebensmitteldaten ungültig:\n' + errs.join('\n')); process.exit(1); }
  const want = render(records, ex, bx);
  if (args.includes('--check')) {
    const fail = [];
    if (rawDir) fail.push(...verifyAgainstRaw(ex, rawDir));
    if (rawBls) fail.push(...verifyBlsAgainstRaw(bx, rawBls));
    const have = existsSync(join(ROOT, OUT)) ? readFileSync(join(ROOT, OUT), 'utf8') : null;
    if (have !== want) fail.push(`${OUT} ist veraltet – node scripts/build-food-db.mjs ausführen.`);
    if (fail.length) { console.error(fail.join('\n')); process.exit(1); }
    console.log(`${OUT} ist aktuell (${records.length} Lebensmittel${rawDir ? ', SR28 wörtlich geprüft' : ''}${rawBls ? ', BLS wörtlich geprüft' : ''}).`);
  } else {
    writeFileSync(join(ROOT, OUT), want);
    console.log(`${OUT} geschrieben (${records.length} Lebensmittel, ${Buffer.byteLength(want)} Bytes).`);
  }
}
