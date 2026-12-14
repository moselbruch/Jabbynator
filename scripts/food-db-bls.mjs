// AZM 2.0 N2 – Quelle 2 der Lebensmitteldatenbank: Bundeslebensmittelschlüssel (BLS) 4.0, Max Rubner-Institut.
//
// Lizenz: CC BY 4.0 (Namensnennung). Zitat laut MRI: „Max Rubner-Institut (2025): Bundeslebensmittelschlüssel (BLS), Version 4.0
// – Deutsche Nährstoffdatenbank. Karlsruhe. DOI 10.25826/Data20251217-134202-0“. Werte wurden nicht verändert, nur ausgewählt;
// Ableitungen (z. B. carbsTotal = verfügbare KH + Ballaststoffe) sind je Wert als „derived“ gekennzeichnet.
//
// Rohdatei (NICHT eingecheckt, untrusted, nur als Text/ZIP gelesen, nie ausgeführt): BLS_4_0_Daten_2025_DE.xlsx
// (sha256 524bbefe…6e78c60). blsdb.de ist aus der Sandbox nicht erreichbar; bezogen aus einem GitHub-Spiegel, dessen sha256 mit
// unabhängig veröffentlichten Manifesten anderer Projekte übereinstimmt (siehe BLS_SOURCE.integrity).
// Eingecheckt ist nur scripts/data/bls40-extract.json: die WÖRTLICHEN Zellinhalte (Zelltext wie in der XLSX gespeichert) der
// ausgewählten Zeilen und Spalten + sha256 der Rohdatei. --check läuft ohne Rohdatei (offline).
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const BLS_EXTRACT = 'scripts/data/bls40-extract.json';
export const BLS_RAW_FILE = 'BLS_4_0_Daten_2025_DE.xlsx';
export const BLS_SOURCE = Object.freeze({
  source: 'BLS_4_0',
  title: 'Bundeslebensmittelschlüssel (BLS), Version 4.0 – Deutsche Nährstoffdatenbank',
  publisher: 'Max Rubner-Institut (MRI), Karlsruhe',
  license: 'CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)',
  attribution: 'Max Rubner-Institut (2025): Bundeslebensmittelschlüssel (BLS), Version 4.0 – Deutsche Nährstoffdatenbank. Karlsruhe. DOI: 10.25826/Data20251217-134202-0. Lizenz CC BY 4.0. Auswahl und Ableitungen (gekennzeichnet) durch AZM; Werte unverändert.',
  doi: '10.25826/Data20251217-134202-0',
  version: '4.0 (2025)',
  retrieved: '2026-12-14',
  officialUrl: 'https://blsdb.de/ (Download-Seite; aus der Sandbox nicht erreichbar)',
  mirror: 'https://raw.githubusercontent.com/ApfelPresse/yummi/183b217c7de94f034adb3e1859aeafa62192c996/BLS_4_0_2025_DE/BLS_4_0_Daten_2025_DE.xlsx',
  integrity: 'sha256 identisch mit unabhängigen Manifesten u. a. timkrebs/ryft-platform (scripts/etl/data/bls_4_0.manifest.json, Commit 6c826bd7), rfivesix/train-libre-bls-catalog (data/source/bls/4.0/manifest.json), makroklar/makroklar (bls-4.0-2025.manifest.json); 7.140 Lebensmittel, 418 Spalten wie in der BLS-Dokumentation',
});

/** BLS-Komponente → Feld je 100 g. Spaltenköpfe werden beim Auszug wörtlich geprüft. */
export const BLS_COMPONENTS = Object.freeze({
  ENERCJ: 'kJ', ENERCC: 'kcal', PROT625: 'protein', FAT: 'fat', CHO: 'carbsAvailable', FIBT: 'fiber', SUGAR: 'sugarsTotal',
  NA: 'sodium_mg', CA: 'calcium_mg', FE: 'iron_mg', MG: 'magnesium_mg', K: 'potassium_mg', VITD: 'vitD_ug', VITB12: 'vitB12_ug',
});
/** Nur für die Energieprüfung (Tests) im Auszug, nicht in foods.data.js: Alkohol, organische Säuren, Zuckeralkohole. */
export const BLS_ENERGY_EXTRA = Object.freeze(['ALC', 'OA', 'POLYL']);
/** Erwartete Spaltenköpfe (Anfang), schützt vor verschobenen Spalten in einer anderen Release. */
export const BLS_HEADER_PREFIX = Object.freeze({
  ENERCJ: 'ENERCJ Energie (Kilojoule) [kJ/100g]', ENERCC: 'ENERCC Energie (Kilokalorien) [kcal/100g]', PROT625: 'PROT625 Protein (Nx6,25) [g/100g]',
  FAT: 'FAT Fett [g/100g]', CHO: 'CHO Kohlenhydrate, verfügbar [g/100g]', FIBT: 'FIBT Ballaststoffe, gesamt [g/100g]',
  SUGAR: 'SUGAR Zucker (Mono- und Disaccharide), gesamt [g/100g]', NA: 'NA Natrium [mg/100g]', CA: 'CA Calcium [mg/100g]', FE: 'FE Eisen [mg/100g]',
  MG: 'MG Magnesium [mg/100g]', K: 'K Kalium [mg/100g]', VITD: 'VITD Vitamin D [µg/100g]', VITB12: 'VITB12 Vitamin B12 (Cobalamine) [µg/100g]',
  ALC: 'ALC Alkohol (Ethanol) [g/100g]', OA: 'OA Organische Säuren, gesamt [g/100g]', POLYL: 'POLYL Zuckeralkohole, gesamt [g/100g]',
});
/** BLS-Kennzeichen für Werte unter Nachweis-/Bestimmungsgrenze bzw. Spuren → null (nie 0 geraten), Kennzeichen bleibt erhalten. */
export const BLS_MARKERS = Object.freeze(['<LOD', '<LOQ', '<LOD or <LOQ', 'TR']);

// Kuratierung (Entwurf, fachlich ungeprüft). Spalten: BLS-Code, ID, deutscher Name, Kategorie, Rollen, Mahlzeiten, Allergene,
// Allergenangabe vollständig?, Unverträglichkeiten, Tierherkunft, Schwein?, Portion [min, max, Schritt] g (H_DEV),
// ersetzt USDA-ID (Überschneidung; BLS bevorzugt) oder null, Regel freie Zucker ('intrinsic' | 'honey' | null).
// Allergene: Einzelzutat → vollständig; Rezepturprodukte (Brot, Teigwaren, Seitan, Sojadrink, Aufstriche, Sauerkraut) → unvollständig.
// freie Zucker (WHO 2015): 'intrinsic' nur für unverarbeitete Einzelzutaten ohne Zuckerzusatz (Zucker in intaktem Obst/Gemüse
// und Milch zählen nicht als frei) → 0; 'honey' → freie Zucker = Gesamtzucker; sonst null (nicht bestimmbar).
const B = ['breakfast'], L = ['lunch'], D = ['dinner'], S = ['snack'];
const LD = [...L, ...D], BS = [...B, ...S], ALL = [...B, ...L, ...D, ...S], BSD = [...B, ...S, ...D], BLD = [...B, ...L, ...D];
const MILK = ['milk'], LAC = ['lactose'], GL = ['gluten'];
/** @typedef {[string, string, string, string, string[], string[], string[], boolean, string[], string, boolean, [number, number, number], string|null, ('intrinsic'|'honey'|null)]} BlsSel */
/** @type {BlsSel[]} */
export const BLS_SELECTION = [
  // Milchprodukte, Käse, Ei
  ['M713100', 'fd.de_magerquark', 'Magerquark (< 10 % Fett i. Tr.)', 'dairy', ['protein'], BSD, MILK, true, LAC, 'dairy_egg', false, [100, 500, 50], null, 'intrinsic'],
  ['M713300', 'fd.de_speisequark_20', 'Speisequark 20 % Fett i. Tr.', 'dairy', ['protein'], BSD, MILK, true, LAC, 'dairy_egg', false, [100, 400, 50], null, 'intrinsic'],
  ['M713500', 'fd.de_speisequark_40', 'Speisequark 40 % Fett i. Tr.', 'dairy', ['protein', 'fat'], BSD, MILK, true, LAC, 'dairy_egg', false, [100, 300, 50], null, 'intrinsic'],
  ['M710100', 'fd.de_skyr', 'Skyr, natur', 'dairy', ['protein'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 500, 50], null, 'intrinsic'],
  ['M711100', 'fd.de_koerniger_frischkaese', 'Körniger Frischkäse (Hüttenkäse) < 10 % Fett i. Tr.', 'dairy', ['protein'], BSD, MILK, true, LAC, 'dairy_egg', false, [100, 300, 50], 'fd.cottage_cheese_1pct', 'intrinsic'],
  ['M141100', 'fd.de_joghurt_01', 'Joghurt natur, entrahmt (max. 0,5 % Fett)', 'dairy', ['protein', 'carb'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 400, 50], null, 'intrinsic'],
  ['M141200', 'fd.de_joghurt_15', 'Joghurt natur 1,5 % Fett', 'dairy', ['protein', 'carb'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 400, 50], 'fd.yogurt_plain_lowfat', 'intrinsic'],
  ['M141300', 'fd.de_joghurt_35', 'Joghurt natur 3,5 % Fett', 'dairy', ['protein', 'carb', 'fat'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 400, 50], null, 'intrinsic'],
  ['M130200', 'fd.de_kefir_15', 'Kefir 1,5 % Fett', 'dairy', ['protein', 'carb'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 400, 50], 'fd.kefir_lowfat', 'intrinsic'],
  ['M150000', 'fd.de_buttermilch', 'Buttermilch', 'dairy', ['protein', 'carb'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 500, 50], null, 'intrinsic'],
  ['M111200', 'fd.de_milch_15', 'Milch 1,5 % Fett (frisch)', 'dairy', ['protein', 'carb'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 400, 50], 'fd.milk_1pct', 'intrinsic'],
  ['M111300', 'fd.de_milch_35', 'Vollmilch 3,5 % Fett (frisch)', 'dairy', ['protein', 'carb', 'fat'], BS, MILK, true, LAC, 'dairy_egg', false, [100, 400, 50], 'fd.milk_whole', 'intrinsic'],
  ['M402600', 'fd.de_gouda', 'Gouda 48 % Fett i. Tr.', 'cheese', ['fat', 'protein'], BSD, MILK, true, LAC, 'dairy_egg', false, [15, 60, 5], null, 'intrinsic'],
  ['M401400', 'fd.de_edamer_30', 'Edamer 30 % Fett i. Tr.', 'cheese', ['protein', 'fat'], BSD, MILK, true, LAC, 'dairy_egg', false, [15, 60, 5], null, 'intrinsic'],
  ['M304600', 'fd.de_emmentaler', 'Emmentaler 45 % Fett i. Tr.', 'cheese', ['fat', 'protein'], BSD, MILK, true, LAC, 'dairy_egg', false, [15, 60, 5], 'fd.swiss_cheese', 'intrinsic'],
  ['M302600', 'fd.de_bergkaese', 'Bergkäse 45 % Fett i. Tr.', 'cheese', ['fat', 'protein'], BSD, MILK, true, LAC, 'dairy_egg', false, [15, 60, 5], null, 'intrinsic'],
  ['M032100', 'fd.de_mozzarella', 'Mozzarella 45 % Fett i. Tr.', 'cheese', ['protein', 'fat'], [...L, ...D, ...S], MILK, true, LAC, 'dairy_egg', false, [20, 125, 5], null, 'intrinsic'],
  ['M0A1000', 'fd.de_mozzarella_light', 'Mozzarella 20 % Fett i. Tr.', 'cheese', ['protein', 'fat'], [...L, ...D, ...S], MILK, true, LAC, 'dairy_egg', false, [20, 125, 5], 'fd.mozzarella_partskim', 'intrinsic'],
  ['M730100', 'fd.de_harzer', 'Harzer Käse (Sauermilchkäse < 10 % Fett i. Tr.)', 'cheese', ['protein'], BSD, MILK, true, LAC, 'dairy_egg', false, [20, 125, 5], null, 'intrinsic'],
  ['M012200', 'fd.de_feta', 'Feta 45 % Fett i. Tr.', 'cheese', ['fat', 'protein'], LD, MILK, true, LAC, 'dairy_egg', false, [20, 80, 5], 'fd.feta', 'intrinsic'],
  ['E111100', 'fd.de_huehnerei', 'Hühnerei (roh)', 'egg', ['protein', 'fat'], BLD, ['eggs'], true, [], 'dairy_egg', false, [50, 200, 50], 'fd.egg_whole_raw', 'intrinsic'],
  ['E113100', 'fd.de_eiklar', 'Hühnerei, Eiklar (roh)', 'egg', ['protein'], BLD, ['eggs'], true, [], 'dairy_egg', false, [30, 200, 30], 'fd.egg_white_raw', 'intrinsic'],
  ['Q611000', 'fd.de_butter', 'Butter (mild gesäuert)', 'fat_oil', ['fat'], [...B, ...D], MILK, true, LAC, 'dairy_egg', false, [5, 20, 5], 'fd.butter_unsalted', 'intrinsic'],
  // Brot (Rezepturprodukte: Allergene unvollständig, freie Zucker nicht bestimmbar)
  ['B271000', 'fd.de_roggenmischbrot', 'Roggenmischbrot', 'bread', ['carb'], BSD, GL, false, GL, 'none', false, [30, 150, 10], 'fd.bread_rye', null],
  ['B101000', 'fd.de_vollkornbrot', 'Vollkornbrot', 'bread', ['carb'], BSD, GL, false, GL, 'none', false, [30, 150, 10], 'fd.bread_wholewheat', null],
  ['B121000', 'fd.de_roggenvollkornbrot', 'Roggenvollkornbrot', 'bread', ['carb'], BSD, GL, false, GL, 'none', false, [30, 150, 10], null, null],
  ['B780500', 'fd.de_pumpernickel', 'Pumpernickel', 'bread', ['carb'], BSD, GL, false, GL, 'none', false, [30, 150, 10], null, null],
  ['B710500', 'fd.de_dinkelbrot', 'Dinkelbrot', 'bread', ['carb'], BSD, GL, false, GL, 'none', false, [30, 150, 10], null, null],
  ['B511000', 'fd.de_weizenbroetchen', 'Weizenbrötchen', 'bread', ['carb'], BSD, GL, false, GL, 'none', false, [30, 150, 10], null, null],
  ['B314000', 'fd.de_weizentoast', 'Weizentoastbrot', 'bread', ['carb'], BSD, GL, false, GL, 'none', false, [25, 125, 25], null, null],
  ['B6A2100', 'fd.de_knaeckebrot_roggen', 'Roggenvollkorn-Knäckebrot', 'bread', ['carb'], BS, GL, false, GL, 'none', false, [10, 60, 10], 'fd.crispbread_rye', null],
  ['C532700', 'fd.de_reiswaffeln', 'Reiswaffeln, ungesalzen', 'bread', ['carb'], BS, [], false, [], 'none', false, [10, 60, 10], 'fd.rice_cakes', null],
  // Getreide (roh/trocken)
  ['C133000', 'fd.de_haferflocken', 'Haferflocken', 'grain', ['carb'], BS, GL, true, GL, 'none', false, [30, 120, 10], 'fd.oats_dry', 'intrinsic'],
  ['C138000', 'fd.de_haferkleie', 'Haferkleie', 'grain', ['carb'], BS, GL, true, GL, 'none', false, [10, 50, 5], null, 'intrinsic'],
  ['C236100', 'fd.de_dinkelflocken', 'Dinkelflocken', 'grain', ['carb'], BS, GL, true, GL, 'none', false, [30, 120, 10], null, 'intrinsic'],
  ['E401000', 'fd.de_nudeln', 'Nudeln, eifrei (roh)', 'grain', ['carb'], LD, GL, false, GL, 'none', false, [40, 150, 10], 'fd.pasta_dry', null],
  ['E510000', 'fd.de_vollkornnudeln', 'Vollkornnudeln, eifrei (roh)', 'grain', ['carb'], LD, GL, false, GL, 'none', false, [40, 150, 10], null, null],
  ['E432000', 'fd.de_eiernudeln', 'Eiernudeln (roh)', 'grain', ['carb'], LD, ['gluten', 'eggs'], false, GL, 'dairy_egg', false, [40, 150, 10], null, null],
  ['C352000', 'fd.de_reis', 'Reis, poliert (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 150, 10], 'fd.rice_white_dry', 'intrinsic'],
  ['C351000', 'fd.de_naturreis', 'Naturreis, unpoliert (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 150, 10], 'fd.rice_brown_dry', 'intrinsic'],
  ['C359000', 'fd.de_parboiled_reis', 'Parboiled-Reis (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 150, 10], null, 'intrinsic'],
  ['C118000', 'fd.de_quinoa', 'Quinoa, weiß (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 120, 10], 'fd.quinoa_dry', 'intrinsic'],
  ['C119100', 'fd.de_bulgur', 'Bulgur, Hartweizen (roh)', 'grain', ['carb'], LD, GL, true, GL, 'none', false, [40, 120, 10], 'fd.bulgur_dry', 'intrinsic'],
  ['C119200', 'fd.de_couscous', 'Couscous, Hartweizen (roh)', 'grain', ['carb'], LD, GL, true, GL, 'none', false, [40, 120, 10], 'fd.couscous_dry', 'intrinsic'],
  ['C322000', 'fd.de_buchweizen', 'Buchweizen (roh)', 'grain', ['carb'], LD, [], true, [], 'none', false, [40, 120, 10], 'fd.buckwheat_dry', 'intrinsic'],
  ['C332000', 'fd.de_hirse', 'Hirse (roh)', 'grain', ['carb'], BLD, [], true, [], 'none', false, [30, 120, 10], 'fd.millet_dry', 'intrinsic'],
  ['C311000', 'fd.de_gruenkern', 'Grünkern, ganzes Korn (roh)', 'grain', ['carb'], LD, GL, true, GL, 'none', false, [40, 120, 10], null, 'intrinsic'],
  // Kartoffeln
  ['K120100', 'fd.de_kartoffel', 'Kartoffeln, ungeschält (roh)', 'vegetable_starchy', ['carb'], LD, [], true, [], 'none', false, [100, 500, 50], 'fd.potato_raw', 'intrinsic'],
  ['K110100', 'fd.de_kartoffel_geschaelt', 'Kartoffeln, geschält (roh)', 'vegetable_starchy', ['carb'], LD, [], true, [], 'none', false, [100, 500, 50], null, 'intrinsic'],
  // Hülsenfrüchte, Soja, Seitan
  ['H725100', 'fd.de_linsen', 'Linsen (getrocknet)', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [40, 120, 10], 'fd.lentils_dry', 'intrinsic'],
  ['H730000', 'fd.de_linsen_rot', 'Rote Linsen (getrocknet)', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [40, 120, 10], null, 'intrinsic'],
  ['H730132', 'fd.de_linsen_gekocht', 'Linsen, gekocht', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25], 'fd.lentils_cooked', 'intrinsic'],
  ['G770400', 'fd.de_kichererbsen', 'Kichererbsen (getrocknet)', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [40, 120, 10], null, 'intrinsic'],
  ['G770432', 'fd.de_kichererbsen_gekocht', 'Kichererbsen, gekocht', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25], 'fd.chickpeas_cooked', 'intrinsic'],
  ['H742132', 'fd.de_kidneybohnen_gekocht', 'Kidneybohnen, gekocht', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25], 'fd.kidney_beans_cooked', 'intrinsic'],
  ['H740132', 'fd.de_weisse_bohnen_gekocht', 'Weiße Bohnen (Gartenbohne, reif), gekocht', 'legume', ['protein', 'carb'], LD, [], true, [], 'none', false, [100, 300, 25], null, 'intrinsic'],
  ['G760200', 'fd.de_erbsen_tk', 'Erbsen, grün, tiefgefroren', 'legume', ['veg', 'carb'], LD, [], true, [], 'none', false, [50, 200, 25], 'fd.peas_green_frozen', 'intrinsic'],
  ['G750100', 'fd.de_edamame', 'Edamame (Sojabohne, unreif, roh)', 'soy', ['protein'], [...L, ...D, ...S], ['soy'], true, [], 'none', false, [50, 200, 25], 'fd.edamame_frozen', 'intrinsic'],
  ['H861000', 'fd.de_tofu', 'Tofu', 'soy', ['protein'], LD, ['soy'], true, [], 'none', false, [100, 300, 25], 'fd.tofu_firm', 'intrinsic'],
  ['H841100', 'fd.de_sojadrink', 'Sojadrink, ungesüßt', 'soy', ['protein'], BS, ['soy'], false, [], 'none', false, [100, 400, 50], 'fd.soymilk_unfortified', null],
  ['C558000', 'fd.de_seitan', 'Seitan (Fleischersatz aus Weizengluten)', 'mixed', ['protein'], LD, GL, false, GL, 'none', false, [80, 200, 10], null, null],
  // Fleisch, Geflügel (roh)
  ['V416100', 'fd.de_haehnchenbrustfilet', 'Hähnchenbrustfilet (roh)', 'poultry', ['protein'], LD, [], true, [], 'meat', false, [80, 250, 10], 'fd.chicken_breast_raw', 'intrinsic'],
  ['V486100', 'fd.de_putenbrust', 'Putenbrust, ohne Haut (roh)', 'poultry', ['protein'], LD, [], true, [], 'meat', false, [80, 250, 10], 'fd.turkey_breast_raw', 'intrinsic'],
  ['U284100', 'fd.de_rind_huefte', 'Rind, Hüfte (roh)', 'meat', ['protein'], LD, [], true, [], 'meat', false, [80, 250, 10], 'fd.beef_sirloin_lean_raw', 'intrinsic'],
  ['U070100', 'fd.de_rindertatar', 'Rindertatar/Schabefleisch (roh)', 'meat', ['protein'], LD, [], true, [], 'meat', false, [80, 250, 10], null, 'intrinsic'],
  ['U010100', 'fd.de_rinderhack', 'Rinderhackfleisch (roh)', 'meat', ['protein', 'fat'], LD, [], true, [], 'meat', false, [80, 250, 10], null, 'intrinsic'],
  ['U611100', 'fd.de_schweinefilet', 'Schweinefilet (roh)', 'meat', ['protein'], LD, [], true, [], 'meat', true, [80, 250, 10], 'fd.pork_tenderloin_raw', 'intrinsic'],
  ['U541100', 'fd.de_schweineschnitzel', 'Schweineschnitzel, Oberschale (roh)', 'meat', ['protein'], LD, [], true, [], 'meat', true, [80, 250, 10], null, 'intrinsic'],
  // Fisch, Meeresfrüchte (roh)
  ['T410100', 'fd.de_lachs', 'Lachs (roh)', 'fish', ['protein', 'fat'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10], 'fd.salmon_atlantic_farmed_raw', 'intrinsic'],
  ['T207100', 'fd.de_seelachs', 'Seelachs/Köhler (roh)', 'fish', ['protein'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10], null, 'intrinsic'],
  ['T213100', 'fd.de_alaska_seelachs', 'Alaska-Seelachs (roh)', 'fish', ['protein'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10], 'fd.pollock_alaska_raw', 'intrinsic'],
  ['T204100', 'fd.de_kabeljau', 'Kabeljau/Dorsch (roh)', 'fish', ['protein'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10], 'fd.cod_atlantic_raw', 'intrinsic'],
  ['T102100', 'fd.de_hering', 'Hering (roh)', 'fish', ['protein', 'fat'], LD, ['fish'], true, [], 'fish', false, [80, 200, 10], null, 'intrinsic'],
  ['T107100', 'fd.de_makrele', 'Makrele (roh)', 'fish', ['protein', 'fat'], LD, ['fish'], true, [], 'fish', false, [80, 200, 10], 'fd.mackerel_atlantic_raw', 'intrinsic'],
  ['T422100', 'fd.de_forelle', 'Forelle (roh)', 'fish', ['protein', 'fat'], LD, ['fish'], true, [], 'fish', false, [80, 250, 10], 'fd.trout_rainbow_wild_raw', 'intrinsic'],
  ['T753100', 'fd.de_garnelen', 'Garnelen/Krabben (roh)', 'seafood', ['protein'], LD, ['crustaceans'], true, [], 'fish', false, [80, 250, 10], 'fd.shrimp_raw', 'intrinsic'],
  // Nüsse, Samen, Aufstriche
  ['H210100', 'fd.de_mandeln', 'Mandeln, süß', 'nut_seed', ['fat', 'protein'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5], 'fd.almonds', 'intrinsic'],
  ['H120100', 'fd.de_walnuesse', 'Walnüsse', 'nut_seed', ['fat'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5], 'fd.walnuts', 'intrinsic'],
  ['H130100', 'fd.de_haselnuesse', 'Haselnüsse', 'nut_seed', ['fat'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5], 'fd.hazelnuts', 'intrinsic'],
  ['H170100', 'fd.de_cashews', 'Cashewkerne', 'nut_seed', ['fat', 'protein'], ALL, ['nuts'], true, [], 'none', false, [10, 50, 5], 'fd.cashews_raw', 'intrinsic'],
  ['H110600', 'fd.de_erdnuesse_geroestet', 'Erdnüsse, geröstet (ungesalzen)', 'nut_seed', ['fat', 'protein'], ALL, ['peanuts'], true, [], 'none', false, [10, 50, 5], null, 'intrinsic'],
  ['H880200', 'fd.de_erdnussbutter', 'Erdnussbutter/Erdnusscreme', 'nut_seed', ['fat', 'protein'], BS, ['peanuts'], false, [], 'none', false, [10, 40, 5], 'fd.peanut_butter_unsalted', null],
  ['H212800', 'fd.de_mandelmus', 'Mandelmus', 'nut_seed', ['fat', 'protein'], BS, ['nuts'], false, [], 'none', false, [10, 40, 5], null, null],
  ['H410100', 'fd.de_leinsamen', 'Leinsamen', 'nut_seed', ['fat'], BS, [], true, [], 'none', false, [5, 30, 5], 'fd.flaxseed', 'intrinsic'],
  ['H480100', 'fd.de_chiasamen', 'Chiasamen', 'nut_seed', ['fat'], BS, [], true, [], 'none', false, [5, 30, 5], 'fd.chia_seeds', 'intrinsic'],
  ['H430100', 'fd.de_sonnenblumenkerne', 'Sonnenblumenkerne', 'nut_seed', ['fat', 'protein'], ALL, [], true, [], 'none', false, [10, 40, 5], 'fd.sunflower_seeds', 'intrinsic'],
  ['H310100', 'fd.de_kuerbiskerne', 'Kürbiskerne', 'nut_seed', ['fat', 'protein'], ALL, [], true, [], 'none', false, [10, 40, 5], 'fd.pumpkin_seeds', 'intrinsic'],
  ['H420100', 'fd.de_sesam', 'Sesam', 'nut_seed', ['fat'], ALL, ['sesame'], true, [], 'none', false, [5, 30, 5], null, 'intrinsic'],
  // Öle
  ['Q180000', 'fd.de_rapsoel', 'Rapsöl', 'fat_oil', ['fat'], LD, [], true, [], 'none', false, [5, 30, 5], 'fd.canola_oil', 'intrinsic'],
  ['Q120000', 'fd.de_olivenoel', 'Olivenöl', 'fat_oil', ['fat'], LD, [], true, [], 'none', false, [5, 30, 5], 'fd.olive_oil', 'intrinsic'],
  ['Q160000', 'fd.de_leinoel', 'Leinöl', 'fat_oil', ['fat'], LD, [], true, [], 'none', false, [5, 20, 5], null, 'intrinsic'],
  ['Q320000', 'fd.de_sonnenblumenoel', 'Sonnenblumenöl', 'fat_oil', ['fat'], LD, [], true, [], 'none', false, [5, 30, 5], null, 'intrinsic'],
  // Gemüse (roh)
  ['G312100', 'fd.de_brokkoli', 'Brokkoli (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], 'fd.broccoli_raw', 'intrinsic'],
  ['G211100', 'fd.de_spinat', 'Spinat (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [30, 200, 10], 'fd.spinach_raw', 'intrinsic'],
  ['G620100', 'fd.de_karotte', 'Karotte/Möhre (roh)', 'vegetable', ['veg'], [...L, ...D, ...S], [], true, [], 'none', false, [50, 250, 50], 'fd.carrots_raw', 'intrinsic'],
  ['G561100', 'fd.de_tomate', 'Tomate (roh)', 'vegetable', ['veg'], ALL, [], true, [], 'none', false, [50, 300, 50], 'fd.tomatoes_raw', 'intrinsic'],
  ['G543100', 'fd.de_paprika_rot', 'Gemüsepaprika, rot (roh)', 'vegetable', ['veg'], ALL, [], true, [], 'none', false, [50, 250, 50], 'fd.bell_pepper_red_raw', 'intrinsic'],
  ['G520100', 'fd.de_gurke', 'Gurke (roh)', 'vegetable', ['veg'], ALL, [], true, [], 'none', false, [50, 300, 50], 'fd.cucumber_raw', 'intrinsic'],
  ['G582100', 'fd.de_zucchini', 'Zucchini (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], 'fd.zucchini_raw', 'intrinsic'],
  ['G480100', 'fd.de_zwiebel', 'Speisezwiebel (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [20, 150, 10], 'fd.onion_raw', 'intrinsic'],
  ['G311100', 'fd.de_blumenkohl', 'Blumenkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], 'fd.cauliflower_raw', 'intrinsic'],
  ['G105100', 'fd.de_kopfsalat', 'Kopfsalat (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [30, 200, 10], null, 'intrinsic'],
  ['G104100', 'fd.de_feldsalat', 'Feldsalat (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [30, 150, 10], null, 'intrinsic'],
  ['G322100', 'fd.de_gruenkohl', 'Grünkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [30, 200, 10], 'fd.kale_raw', 'intrinsic'],
  ['K701100', 'fd.de_champignons', 'Champignons (roh)', 'vegetable', ['veg'], BLD, [], true, [], 'none', false, [50, 250, 50], 'fd.mushrooms_white_raw', 'intrinsic'],
  ['G710100', 'fd.de_bohnen_gruen', 'Grüne Bohnen (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 250, 50], 'fd.green_beans_raw', 'intrinsic'],
  ['G450100', 'fd.de_spargel', 'Spargel (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], null, 'intrinsic'],
  ['G342100', 'fd.de_weisskohl', 'Weißkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], 'fd.cabbage_raw', 'intrinsic'],
  ['G341100', 'fd.de_rotkohl', 'Rotkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], null, 'intrinsic'],
  ['G332100', 'fd.de_rosenkohl', 'Rosenkohl (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 250, 50], 'fd.brussels_sprouts_raw', 'intrinsic'],
  ['G331100', 'fd.de_kohlrabi', 'Kohlrabi (roh)', 'vegetable', ['veg'], [...L, ...D, ...S], [], true, [], 'none', false, [50, 300, 50], null, 'intrinsic'],
  ['G470100', 'fd.de_lauch', 'Lauch/Porree (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 250, 50], null, 'intrinsic'],
  ['G510100', 'fd.de_aubergine', 'Aubergine (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], 'fd.eggplant_raw', 'intrinsic'],
  ['G613100', 'fd.de_rote_bete', 'Rote Bete (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 250, 50], 'fd.beets_raw', 'intrinsic'],
  ['G581000', 'fd.de_hokkaido', 'Hokkaido-Kürbis (roh)', 'vegetable', ['veg'], LD, [], true, [], 'none', false, [50, 300, 50], null, 'intrinsic'],
  ['G691100', 'fd.de_radieschen', 'Radieschen (roh)', 'vegetable', ['veg'], [...B, ...L, ...S], [], true, [], 'none', false, [30, 200, 10], null, 'intrinsic'],
  ['G345902', 'fd.de_sauerkraut', 'Sauerkraut (Konserve, abgetropft)', 'vegetable', ['veg'], LD, [], false, [], 'none', false, [50, 250, 50], null, null],
  // Obst (roh)
  ['F110100', 'fd.de_apfel', 'Apfel (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50], 'fd.apple_raw', 'intrinsic'],
  ['F130100', 'fd.de_birne', 'Birne (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [100, 300, 50], 'fd.pear_raw', 'intrinsic'],
  ['F503100', 'fd.de_banane', 'Banane (roh)', 'fruit', ['fruit', 'carb'], BS, [], true, [], 'none', false, [50, 250, 50], 'fd.banana_raw', 'intrinsic'],
  ['F301100', 'fd.de_erdbeeren', 'Erdbeeren (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50], 'fd.strawberries_raw', 'intrinsic'],
  ['F302100', 'fd.de_himbeeren', 'Himbeeren (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25], 'fd.raspberries_raw', 'intrinsic'],
  ['F304100', 'fd.de_heidelbeeren', 'Heidelbeeren (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25], 'fd.blueberries_raw', 'intrinsic'],
  ['F321100', 'fd.de_johannisbeeren_rot', 'Johannisbeeren, rot (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25], null, 'intrinsic'],
  ['F211100', 'fd.de_suesskirschen', 'Süßkirschen (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25], null, 'intrinsic'],
  ['F220100', 'fd.de_pflaumen', 'Pflaumen (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 50], null, 'intrinsic'],
  ['F603100', 'fd.de_orange', 'Orange (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [100, 300, 50], 'fd.orange_raw', 'intrinsic'],
  ['F606100', 'fd.de_mandarine', 'Mandarine (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 50], null, 'intrinsic'],
  ['F514100', 'fd.de_kiwi', 'Kiwi (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25], 'fd.kiwi_green_raw', 'intrinsic'],
  ['F310100', 'fd.de_weintrauben', 'Weintrauben (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 250, 25], 'fd.grapes_raw', 'intrinsic'],
  ['F501100', 'fd.de_ananas', 'Ananas (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50], 'fd.pineapple_raw', 'intrinsic'],
  ['F516100', 'fd.de_mango', 'Mango (roh)', 'fruit', ['fruit'], BS, [], true, [], 'none', false, [50, 300, 50], 'fd.mango_raw', 'intrinsic'],
  ['F502100', 'fd.de_avocado', 'Avocado (roh)', 'fruit', ['fat', 'veg'], BLD, [], true, [], 'none', false, [30, 150, 10], 'fd.avocado_raw', 'intrinsic'],
  // Süßes
  ['S120000', 'fd.de_honig', 'Honig', 'sweet', ['carb'], B, [], true, [], 'bee_product', false, [5, 30, 5], 'fd.honey', 'honey'],
];

const sha = (/** @type {string|Buffer} */ s) => createHash('sha256').update(s).digest('hex');

/**
 * Minimaler ZIP-Leser (nur „stored“/„deflate“, Zentralverzeichnis). Liest Bytes, führt nichts aus.
 * @param {Buffer} buf @returns {Map<string, Buffer>}
 */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('ZIP: Endsatz fehlt');
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  /** @type {Map<string, Buffer>} */ const out = new Map();
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP: Zentralverzeichnis defekt');
    const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20); const usize = buf.readUInt32LE(p + 24);
    const fnl = buf.readUInt16LE(p + 28); const exl = buf.readUInt16LE(p + 30); const cml = buf.readUInt16LE(p + 32); const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + fnl);
    const lfnl = buf.readUInt16LE(lho + 26); const lexl = buf.readUInt16LE(lho + 28);
    const data = buf.subarray(lho + 30 + lfnl + lexl, lho + 30 + lfnl + lexl + csize);
    const raw = method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : null;
    if (!raw || raw.length !== usize) throw new Error('ZIP: Eintrag nicht lesbar ' + name);
    out.set(name, raw);
    p += 46 + fnl + exl + cml;
  }
  return out;
}

const unxml = (/** @type {string} */ s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const colOf = (/** @type {string} */ ref) => ref.replace(/\d+$/, '');

/**
 * XLSX-Tabelle als Zellen-Text lesen (wörtlich wie gespeichert; gemeinsame Zeichenketten aufgelöst). Nur Zeilen, deren Spalte A
 * in `want` steht, plus Kopfzeile.
 * @param {string} file @param {Set<string>} want
 */
export function readBlsSheet(file, want) {
  const buf = readFileSync(file);
  const z = readZip(buf);
  const sstXml = /** @type {Buffer} */ (z.get('xl/sharedStrings.xml')).toString('utf8');
  /** @type {string[]} */ const sst = [];
  for (const m of sstXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) sst.push(unxml([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const sheet = /** @type {Buffer} */ (z.get('xl/worksheets/sheet1.xml')).toString('utf8');
  /** @type {Record<string, string>} */ let header = {};
  /** @type {Record<string, {row: number, cells: Record<string, string>}>} */ const rows = {};
  for (const rm of sheet.matchAll(/<row r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const r = Number(rm[1]);
    /** @type {Record<string, string>} */ const cells = {};
    for (const cm of rm[2].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const t = /t="(\w+)"/.exec(cm[2]); const body = cm[3] || '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(body); const is = /<is>([\s\S]*?)<\/is>/.exec(body);
      let val = '';
      if (t && t[1] === 's' && v) val = sst[Number(v[1])];
      else if (t && t[1] === 'inlineStr' && is) val = unxml(is[1].replace(/<[^>]+>/g, ''));
      else if (v) val = unxml(v[1]);
      cells[colOf(cm[1])] = val;
    }
    if (r === 1) { header = cells; continue; }
    if (want.has(cells.A)) rows[cells.A] = { row: r, cells };
  }
  return { header, rows, sha256: sha(buf) };
}

/** Spaltenbuchstaben je Komponente (Wert, Datenherkunft, Referenz) aus der Kopfzeile. @param {Record<string, string>} header */
export function blsColumns(header) {
  /** @type {Record<string, {value: string, origin: string, ref: string}>} */ const cols = {};
  const byHead = new Map(Object.entries(header).map(([c, h]) => [h, c]));
  for (const comp of [...Object.keys(BLS_COMPONENTS), ...BLS_ENERGY_EXTRA]) {
    const head = BLS_HEADER_PREFIX[/** @type {keyof typeof BLS_HEADER_PREFIX} */ (comp)];
    const v = byHead.get(head); const o = byHead.get(`${comp} Datenherkunft`); const r = byHead.get(`${comp} Referenz`);
    if (!v || !o || !r) throw new Error('BLS-Spalte fehlt: ' + comp);
    cols[comp] = { value: v, origin: o, ref: r };
  }
  if (header.A !== 'BLS Code' || header.B !== 'Lebensmittelbezeichnung' || header.C !== 'Food name') throw new Error('BLS-Kopfzeile unerwartet');
  return cols;
}

/** Auszug aus der Rohdatei (nur ausgewählte Zeilen/Spalten, wörtlich). @param {string} rawDir */
export function extractBls(rawDir) {
  const want = new Set(BLS_SELECTION.map((s) => s[0]));
  const { header, rows, sha256 } = readBlsSheet(join(rawDir, BLS_RAW_FILE), want);
  const cols = blsColumns(header);
  const keep = ['A', 'B', 'C', ...Object.values(cols).flatMap((c) => [c.value, c.origin, c.ref])];
  const missing = [...want].filter((c) => !rows[c]);
  if (missing.length) throw new Error('BLS-Codes nicht gefunden: ' + missing.join(', '));
  /** @type {Record<string, {row: number, cells: Record<string, string>}>} */ const foods = {};
  for (const code of [...want].sort()) foods[code] = { row: rows[code].row, cells: Object.fromEntries(keep.map((c) => [c, rows[code].cells[c] ?? ''])) };
  return { source: BLS_SOURCE, rawSha256: { [BLS_RAW_FILE]: sha256 }, columns: cols, header: Object.fromEntries(keep.map((c) => [c, header[c]])), foods };
}

/** Wörtliche Prüfung gegen die Rohdatei. @param {any} ex @param {string} rawDir */
export function verifyBlsAgainstRaw(ex, rawDir) {
  const errs = [];
  const have = sha(readFileSync(join(rawDir, BLS_RAW_FILE)));
  if (have !== ex.rawSha256[BLS_RAW_FILE]) errs.push(`${BLS_RAW_FILE}: sha256 abweichend`);
  const fresh = extractBls(rawDir);
  if (JSON.stringify(fresh.foods) !== JSON.stringify(ex.foods) || JSON.stringify(fresh.header) !== JSON.stringify(ex.header)) errs.push('BLS-Auszug weicht von der Rohdatei ab');
  return errs;
}

/**
 * Zellwert → Zahl | null mit Kennzeichen. '-' = kein Wert; '<LOD' usw. = unter Grenze → null + marker. Sonst Zahl (Zelltext wie
 * gespeichert, z. B. „9.3000000000000007“ → 9.3; Binär-Gleitkomma aus Excel, keine Rundung durch uns).
 * @param {string} s @returns {{ value: number|null, marker: string|null }}
 */
export function blsValue(s) {
  const t = String(s ?? '').trim();
  if (t === '' || t === '-') return { value: null, marker: t === '-' ? 'NO_VALUE' : 'EMPTY' };
  if (BLS_MARKERS.includes(t)) return { value: null, marker: t };
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error('BLS: kein Zahlwert: ' + t);
  return { value: n, marker: null };
}
