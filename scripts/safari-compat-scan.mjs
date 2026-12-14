#!/usr/bin/env node
// AZM N2 – statischer Safari/iOS-Kompatibilitäts-Scan (R-03). Liest nur; ändert keine Datei.
// Parst alle Client-Module (Precache-Liste aus scripts/sw-manifest.mjs) mit dem TypeScript-Parser (global installiert)
// und meldet Syntax/APIs mit Safari-Mindestversion. Ordnet jede Fundstelle ein: Kernstart (statisch ab index.html)
// oder nur per import() (geschaltet/bei Bedarf). Ausgabe: Tabelle als Markdown (stdout) oder --json.
//   node scripts/safari-compat-scan.mjs [--json] [--min 15.4]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProposal } from './sw-manifest.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let ts;
try { ts = require('typescript'); } catch { ts = require(join(execSync('npm root -g').toString().trim(), 'typescript')); }

/** Safari-Mindestversionen (MDN/caniuse, Stand 2026). key → [Safari, Beschreibung] */
export const FEATURES = {
  'regex-lookbehind': [16.4, 'RegExp-Lookbehind (?<= / (?<! – Syntaxfehler beim Laden des GANZEN Moduls'],
  'regex-named-group': [11.1, 'RegExp benannte Gruppen (?<name>)'],
  'regex-unicode-prop': [11.1, 'RegExp \\p{…} (Unicode-Eigenschaften, Flag u)'],
  'regex-flag-d': [15, 'RegExp-Flag d (Indizes)'],
  'regex-flag-v': [17, 'RegExp-Flag v'],
  'regex-flag-s': [11.1, 'RegExp-Flag s (dotAll)'],
  'top-level-await': [15, 'Top-Level-await in Modulen'],
  'private-field': [14.1, 'private Klassenfelder #x'],
  'class-static-block': [16.4, 'static { } in Klassen'],
  'class-field': [14, 'öffentliche Klassenfelder'],
  'logical-assign': [14, 'Logische Zuweisung ??= ||= &&='],
  'optional-chaining': [13.1, 'Optional Chaining ?.'],
  'nullish': [13.1, 'Nullish ??'],
  'numeric-separator': [13, 'Zahltrenner 1_000'],
  'Array.at': [15.4, 'Array/String.prototype.at'],
  'findLast': [15.4, 'Array.prototype.findLast/findLastIndex'],
  'toSorted': [16, 'toSorted/toReversed/toSpliced/with'],
  'Object.hasOwn': [15.4, 'Object.hasOwn'],
  'Object.groupBy': [17.4, 'Object.groupBy/Map.groupBy'],
  'Promise.withResolvers': [17.4, 'Promise.withResolvers'],
  'structuredClone': [15.4, 'structuredClone'],
  'crypto.randomUUID': [15.4, 'crypto.randomUUID'],
  'AbortSignal.timeout': [16, 'AbortSignal.timeout'],
  'AbortSignal.any': [17.4, 'AbortSignal.any'],
  'navigator.locks': [15.4, 'Web Locks API'],
  'BroadcastChannel': [15.4, 'BroadcastChannel'],
  'requestIdleCallback': [99, 'requestIdleCallback (Safari: nicht standardmäßig)'],
  'Error.cause': [15, 'Error-Option { cause }'],
  'Notification': [16.4, 'Notification/Push (iOS nur Home-Bildschirm-App)'],
  'PushManager': [16.4, 'Push API (iOS nur Home-Bildschirm-App)'],
  'navigator.wakeLock': [16.4, 'Screen Wake Lock'],
  'navigator.vibrate': [99, 'Vibration API (Safari/iOS: nicht unterstützt)'],
  'navigator.share': [12.1, 'Web Share (iOS 12.2)'],
  'navigator.storage.persist': [15.2, 'StorageManager.persist'],
  'visualViewport': [13, 'VisualViewport'],
  'getUserMedia': [11, 'getUserMedia (iOS-PWA: ab 13.4 im Standalone-Modus)'],
  'BarcodeDetector': [99, 'BarcodeDetector (Safari: nicht verfügbar)'],
  'crypto.subtle': [11, 'WebCrypto subtle (nur sicherer Kontext)'],
  'Array.flat': [12, 'flat/flatMap'],
  'Object.fromEntries': [12.1, 'Object.fromEntries'],
  'globalThis': [12.1, 'globalThis'],
  'String.replaceAll': [13.1, 'String.prototype.replaceAll'],
  'Promise.allSettled': [13, 'Promise.allSettled'],
  'Promise.any': [14, 'Promise.any'],
  'Intl.Segmenter': [14.1, 'Intl.Segmenter'],
  'dialog.showModal': [15.4, '<dialog> showModal'],
  'requestSubmit': [16, 'HTMLFormElement.requestSubmit'],
  'showPicker': [16, 'HTMLInputElement.showPicker'],
};

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const CALLS = {
  at: 'Array.at', findLast: 'findLast', findLastIndex: 'findLast', toSorted: 'toSorted', toReversed: 'toSorted', toSpliced: 'toSorted',
  replaceAll: 'String.replaceAll', flat: 'Array.flat', flatMap: 'Array.flat', showModal: 'dialog.showModal', requestSubmit: 'requestSubmit', showPicker: 'showPicker',
};
const PATHS = {
  'Object.hasOwn': 'Object.hasOwn', 'Object.groupBy': 'Object.groupBy', 'Map.groupBy': 'Object.groupBy', 'Promise.withResolvers': 'Promise.withResolvers',
  'crypto.randomUUID': 'crypto.randomUUID', 'AbortSignal.timeout': 'AbortSignal.timeout', 'AbortSignal.any': 'AbortSignal.any', 'navigator.locks': 'navigator.locks',
  'navigator.wakeLock': 'navigator.wakeLock', 'navigator.vibrate': 'navigator.vibrate', 'navigator.share': 'navigator.share', 'navigator.storage': 'navigator.storage.persist',
  'window.visualViewport': 'visualViewport', 'navigator.mediaDevices': 'getUserMedia', 'crypto.subtle': 'crypto.subtle', 'Object.fromEntries': 'Object.fromEntries',
  'Promise.allSettled': 'Promise.allSettled', 'Promise.any': 'Promise.any', 'Intl.Segmenter': 'Intl.Segmenter',
};
const GLOBALS = { structuredClone: 'structuredClone', BroadcastChannel: 'BroadcastChannel', requestIdleCallback: 'requestIdleCallback', Notification: 'Notification',
  PushManager: 'PushManager', globalThis: 'globalThis', BarcodeDetector: 'BarcodeDetector' };

/** Statischer Graph (ohne import()) ab index.html. */
function staticGraph() {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const stack = [...html.matchAll(/<script[^>]*\ssrc="([^"?]+)/g)].map((m) => m[1]);
  const seen = new Set();
  while (stack.length) {
    const rel = stack.pop(); if (seen.has(rel)) continue; seen.add(rel);
    let src; try { src = readFileSync(join(ROOT, rel), 'utf8'); } catch { continue; }
    const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    for (const st of sf.statements) {
      const spec = (ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null;
      if (spec && spec.startsWith('.')) stack.push(relative(ROOT, normalize(join(dirname(join(ROOT, rel)), spec))).split('\\').join('/'));
    }
  }
  return seen;
}

/** Fundstellen einer Datei. @param {string} rel */
export function scanFile(rel, src = readFileSync(join(ROOT, rel), 'utf8')) {
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const hits = [];
  const add = (key, node) => hits.push({ key, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: src.slice(node.getStart(sf), Math.min(node.getEnd(), node.getStart(sf) + 90)).split('\n')[0] });
  const exprText = (n) => (ts.isPropertyAccessExpression(n) ? `${exprText(n.expression)}.${n.name.text}` : ts.isIdentifier(n) ? n.text : '?');
  const inFunc = (n) => { for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return true; return false; };
  const visit = (n) => {
    if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const t = n.text; const body = t.slice(1, t.lastIndexOf('/')); const flags = t.slice(t.lastIndexOf('/') + 1);
      if (/\(\?<[=!]/.test(body)) add('regex-lookbehind', n);
      if (/\(\?<[A-Za-z_$]/.test(body)) add('regex-named-group', n);
      if (/\\[pP]\{/.test(body)) add('regex-unicode-prop', n);
      if (flags.includes('d')) add('regex-flag-d', n);
      if (flags.includes('v')) add('regex-flag-v', n);
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'RegExp' && n.arguments && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && /\(\?<[=!]/.test(n.arguments[0].text)) add('regex-lookbehind', n);
    if (ts.isAwaitExpression(n) && !inFunc(n)) add('top-level-await', n);
    if (ts.isPrivateIdentifier && ts.isPrivateIdentifier(n)) add('private-field', n);
    if (ts.isClassStaticBlockDeclaration && ts.isClassStaticBlockDeclaration(n)) add('class-static-block', n);
    if (ts.isPropertyDeclaration(n) && ts.isClassLike(n.parent)) add('class-field', n);
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken].includes(n.operatorToken.kind)) add('logical-assign', n);
    if (ts.isNumericLiteral(n) && n.getText(sf).includes('_')) add('numeric-separator', n);
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && /Error$/.test(n.expression.text) && n.arguments && n.arguments[1] && ts.isObjectLiteralExpression(n.arguments[1])
      && n.arguments[1].properties.some((p) => p.name && p.name.getText(sf) === 'cause')) add('Error.cause', n);
    if (ts.isPropertyAccessExpression(n)) {
      const full = exprText(n);
      const tail = full.replace(/^(window|self|globalThis)\./, '');
      for (const [p, key] of Object.entries(PATHS)) if (full === p || tail === p) add(key, n);
      if (ts.isCallExpression(n.parent) && n.parent.expression === n && own(CALLS, n.name.text)) add(CALLS[n.name.text], n);
      if ((n.expression.kind === ts.SyntaxKind.Identifier) && ['window', 'self', 'globalThis'].includes(n.expression.text) && own(GLOBALS, n.name.text)) add(GLOBALS[n.name.text], n);
    }
    if (ts.isIdentifier(n) && own(GLOBALS, n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !ts.isPropertyAssignment(n.parent) && !ts.isStringLiteral(n)) add(GLOBALS[n.text], n);
    if (ts.isStringLiteral(n) && ['Notification', 'PushManager', 'BarcodeDetector', 'BroadcastChannel', 'structuredClone', 'requestIdleCallback'].includes(n.text) && ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind === ts.SyntaxKind.InKeyword) add(n.text, n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // Optional Chaining/Nullish nur zählen (Safari 13.1+, unkritisch)
  return hits;
}

/** Wächter in der Nähe (gleiche/vorige 3 Zeilen): typeof/in/?.-Prüfung oder try. */
function guarded(src, line, key) {
  const lines = src.split('\n'); const ctx = lines.slice(Math.max(0, line - 4), line).join('\n');
  const word = key.split('.').pop().replace(/^Array\.|^String\./, '');
  return new RegExp(`typeof[^;]*${word}|['"]${word}['"]\\s+in\\b|${word}\\s*\\?\\.|\\?\\.\\s*${word}|&&[^;]*${word}|try\\s*\\{|\\.catch\\(|if \\(!?[^)]*${word}`).test(ctx);
}

export function scanAll() {
  const files = buildProposal().files.filter((f) => f.endsWith('.js') && !f.startsWith('js/vendor/'));
  const core = staticGraph();
  const rows = [];
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    const seen = new Set();
    for (const h of scanFile(f, src)) {
      if (seen.has(`${h.line}:${h.key}`)) continue; seen.add(`${h.line}:${h.key}`);
      const [safari, desc] = FEATURES[h.key] || [0, h.key];
      rows.push({ file: f, line: h.line, feature: h.key, desc, safari, load: core.has(f) ? 'Kernstart' : 'import()/geschaltet', guarded: guarded(src, h.line, h.key), text: h.text });
    }
  }
  return rows;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const minIdx = process.argv.indexOf('--min');
  const min = minIdx > 0 ? Number(process.argv[minIdx + 1]) : 15;
  const rows = scanAll().filter((r) => r.safari > min);
  if (process.argv.includes('--json')) { console.log(JSON.stringify(rows, null, 2)); process.exit(0); }
  console.log('| Datei:Zeile | Feature | min. Safari | Laden | Wächter/Fallback (heuristisch) |');
  console.log('|---|---|---|---|---|');
  for (const r of rows.sort((a, b) => b.safari - a.safari || a.file.localeCompare(b.file) || a.line - b.line))
    console.log(`| ${r.file}:${r.line} | ${r.desc} | ${r.safari === 99 ? 'nicht unterstützt' : r.safari} | ${r.load} | ${r.guarded ? 'ja' : 'nein'} |`);
}
