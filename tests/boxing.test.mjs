// Boxtraining: reine Logik (js/boxing-core.js) – Einheit nach Ausrüstung, Runden-Uhr, Verbrauch, Belastung Schultern/Arme.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../js/boxing-core.js';

const kinds = (o) => B.countSources(B.buildPlan({ gear: [], level: 'some', program: 'cond', ...o }).phases);

test('BOX-01 Ausrüstung bestimmt die Runden; ohne Handschuhe nie Sandsack oder Pratzen', () => {
  assert.deepEqual(Object.keys(kinds({})).sort(), ['moves', 'shadow']);
  assert.equal(kinds({ gear: ['bag', 'partner'] }).bag, undefined);
  assert.equal(kinds({ gear: ['bag', 'partner'] }).pads, undefined);
  assert.equal(B.buildPlan({ gear: ['bag'], level: 'some' }).noGloves, true);
  assert.ok(kinds({ gear: ['bag', 'gloves'] }).bag >= 3);
  const both = kinds({ gear: ['bag', 'gloves', 'partner', 'rope'] });
  assert.ok(both.bag && both.pads && both.rope);
  assert.equal(kinds({ gear: ['bag', 'gloves', 'partner'], partnerToday: false }).pads, undefined);
  assert.equal(kinds({ gear: ['rope'], noRope: true }).rope, undefined);
});

test('BOX-02 Programme: Anfänger 3×2, Kondition 6×3, HIIT kurz; Aufwärmen davor, Dehnen danach', () => {
  for (const [program, n, sec, rest] of [['begin', 3, 120, 60], ['cond', 6, 180, 60], ['hiit', 8, 60, 30]]) {
    const p = B.buildPlan({ gear: ['bag', 'gloves'], level: 'some', program });
    const rounds = p.phases.filter((x) => x.k === 'round');
    assert.equal(rounds.length, n); assert.ok(rounds.every((x) => x.sec === sec));
    assert.equal(p.phases.filter((x) => x.k === 'rest')[1].sec, rest);
    assert.equal(p.phases[1].k, 'warmup'); assert.equal(p.phases.at(-1).k, 'stretch');
    assert.equal(rounds[0].src, 'shadow');
  }
  const own = B.buildPlan({ gear: [], level: 'new', program: 'free', rounds: 10, roundSec: 60, restSec: 90 });
  assert.equal(own.rounds, 10);
  assert.equal(B.normalizeConfig({ level: 'pro' }).program, 'cond', 'HIIT wird nie vorgeschlagen');
  assert.deepEqual(B.normalizeConfig({ gear: ['x', 'bag'], rounds: 99, program: 'zz' }).gear, ['bag']);
});

test('BOX-03 Kürzlich trainierte Schultern/Arme: weniger Schlagrunden', () => {
  const hit = (k) => (k.bag || 0) + (k.shadow || 0);
  assert.ok(hit(kinds({ gear: ['bag', 'gloves'], easyArms: true })) < hit(kinds({ gear: ['bag', 'gloves'] })));
});

/** Uhr in 100-ms-Schritten laufen lassen. */
function runAll(plan, run, t, until = () => false) {
  const ev = [];
  while (!run.done && !until()) { t += 100; for (const e of B.tickRun(run, plan, t)) ev.push({ ...e, at: t }); }
  return { ev, t };
}
test('BOX-04 Uhr: jede Runde Start, Ende und genau eine Warnung 10 s vorher; 3-2-1 vor jeder Runde', () => {
  const plan = B.buildPlan({ gear: [], level: 'new', program: 'begin' });
  const run = B.newRun(plan); B.startRun(run, 1000);
  const { ev, t } = runAll(plan, run, 1000);
  const n = (k) => ev.filter((e) => e.t === k).length;
  assert.deepEqual([n('start'), n('end'), n('warn'), n('count'), n('finish'), n('gap')], [3, 3, 3, 9, 1, 0]);
  ev.filter((e) => e.t === 'warn').forEach((w, k) => assert.ok(Math.abs(ev.filter((e) => e.t === 'end')[k].at - w.at - 10000) <= 1000));
  assert.ok(Math.abs((t - 1000) / 1000 - B.planSec(plan)) < 1);
  const st = B.runStats(run, plan, t);
  assert.equal(st.rounds, 3); assert.equal(st.sec, B.planSec(plan));
});

test('BOX-05 Pause hält die Zeit an; App weg → angehalten ohne Gutschrift', () => {
  const plan = B.buildPlan({ gear: [], level: 'new' });
  const run = B.newRun(plan); B.startRun(run, 0);
  B.tickRun(run, plan, 4000); B.pauseRun(run, 4000);
  assert.equal(B.leftMs(run, 999999), 6000);
  B.startRun(run, 1e6); assert.equal(B.leftMs(run, 1e6 + 1000), 5000);
  B.tickRun(run, plan, 1e6 + 1000);
  assert.deepEqual(B.tickRun(run, plan, 1e6 + 600000), [{ t: 'gap' }]);
  assert.equal(run.i, 0); assert.equal(B.leftMs(run, 9e9), 5000); assert.equal(run.spent[0], 5000);
});

test('BOX-06 Übersprungene Runden zählen nicht; Vor/Zurück bleibt im Plan', () => {
  const plan = B.buildPlan({ gear: [], level: 'new' });
  const run = B.newRun(plan); B.startRun(run, 0);
  B.jump(run, plan, -1, 100); assert.equal(run.i, 0);
  for (let i = 1; i <= plan.phases.length; i++) B.jump(run, plan, i, 100 + i);
  assert.equal(run.done, true); assert.equal(B.runStats(run, plan, 500).rounds, 0);
});

test('BOX-07 Verbrauch: Netto-MET, auf 10 gerundet; ohne Gewicht null', () => {
  const plan = { program: 'cond', phases: [{ k: 'round', src: 'bag', sec: 1800 }] };
  assert.equal(B.boxKcal(plan, [1800e3], 80), Math.round(4.8 * 0.5 * 80 / 10) * 10);
  assert.equal(B.boxKcal(plan, [1800e3], null), null);
});

test('BOX-08 Belastung: Sandsackrunden wirken 48 h, wenig Schattenboxen 24 h, Beinarbeit/Seil gar nicht', () => {
  const H = 3600e3; const now = 1000 * H;
  const s = (k, h) => [{ start: now - h * H - 1800e3, end: now - h * H, entries: [{ exId: 'b', cardio: { min: 25, done: true }, box: { rounds: 6, kinds: k } }] }];
  const load = (k, h) => !!B.recentBoxLoad(s(k, h), (id) => id === 'b', now);
  assert.equal(load({ bag: 4 }, 40), true); assert.equal(load({ bag: 4 }, 50), false);
  assert.equal(load({ shadow: 3 }, 20), true); assert.equal(load({ shadow: 3 }, 30), false);
  assert.equal(load({ rope: 3, moves: 3 }, 1), false);
  const sets = Array.from({ length: 8 }, () => ({ done: true }));
  assert.equal(B.recentArmSets([{ end: now - H, entries: [{ exId: 'x', sets }] }], () => ['shoulders'], now), 8);
  assert.equal(B.recentArmSets([{ end: now - H, entries: [{ exId: 'x', sets }] }], () => ['quads'], now), 0);
});

test('BOX-10 Jeder Schlag in den Ansagen hat eine Erklärung; Pausentipp passt zur nächsten Schlagrunde', () => {
  for (const line of Object.values(B.COMBOS).flat()) for (const part of line.split(' – ')) {
    const rest = B.techIn([part]).reduce((x, t) => x.replace(t.match, ''), part).trim();
    assert.equal(rest, '', `ohne Erklärung: ${part}`);
  }
  for (const t of B.TECH) assert.ok(t.steps.length >= 3 && t.miss && t.short);
  const { phases } = B.buildPlan({ gear: ['bag', 'gloves', 'rope'], level: 'some', program: 'cond' });
  phases.forEach((p, i) => {
    if (p.k !== 'rest') return;
    const next = phases[i + 1]; const tip = B.restTip(next);
    if (next.src === 'rope' || next.src === 'moves') assert.equal(tip, null);
    else assert.ok(next.lines.some((l) => l.includes(B.TECH.find((t) => t.name === tip.name).match)));
  });
});
