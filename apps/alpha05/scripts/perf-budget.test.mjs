import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { BUDGETS_PATH, checkFigures, checkRaises, figuresFromBuild, limitOf } from './perf-budget.mjs';
import { inlineAbiText, isAbiChunk } from './measure-first-load.mjs';

const committed = JSON.parse(fs.readFileSync(BUDGETS_PATH, 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));

/** A build report shaped as measure-first-load.mjs --json prints it. */
function report({ gzip, brotli, abiGzip }) {
  return {
    firstLoad: { files: [], total: { raw: gzip * 4, gzip, brotli } },
    abiChunks: [
      { file: 'assets/abi-a.js', firstLoad: true, raw: 1, gzip: abiGzip, brotli: 1 },
      { file: 'assets/abi-lazy.js', firstLoad: false, raw: 1, gzip: 999999, brotli: 1 },
    ],
  };
}

const atBudget = () =>
  figuresFromBuild(
    report({
      gzip: committed.measures['firstLoad.gzip'].budget,
      brotli: committed.measures['firstLoad.brotli'].budget,
      abiGzip: committed.measures['firstLoad.abiGzip'].budget,
    }),
  );

describe('speed budget check', () => {
  it('the committed file is consistent with itself and with no base', () => {
    expect(checkRaises(undefined, committed)).toEqual([]);
    expect(checkRaises(committed, committed)).toEqual([]);
  });

  it('counts only the ABI chunks on the first screen', () => {
    expect(figuresFromBuild(report({ gzip: 10, brotli: 5, abiGzip: 3 }))['firstLoad.abiGzip']).toBe(3);
  });

  it('adds the ABI literals found inside other first-screen chunks', () => {
    const r = { ...report({ gzip: 10, brotli: 5, abiGzip: 3 }), inlineAbi: [{ file: 'assets/main.js', raw: 9, gzip: 4, brotli: 2 }] };
    expect(figuresFromBuild(r)['firstLoad.abiGzip']).toBe(7);
  });

  it('finds the ABI literals a facet module compiles to, and nothing else', () => {
    const code =
      'var a=JSON.parse(`[{"type":"function","name":"f","inputs":[]}]`),b=JSON.parse(`{"x":1}`),' +
      'c=JSON.parse(`[{"type":"error","name":"E","inputs":[]}]`);';
    expect(inlineAbiText(code)).toBe('[{"type":"function","name":"f","inputs":[]}][{"type":"error","name":"E","inputs":[]}]');
    expect(inlineAbiText('var x=JSON.parse(`[1,2]`);')).toBeNull();
  });

  it('names an ABI chunk by the word "abi", never by letters inside another word', () => {
    expect(isAbiChunk('abi-shared-DumPiX2J.js')).toBe(true);
    expect(isAbiChunk('assets/abi-diamond-ClqFXIui.js')).toBe(true);
    expect(isAbiChunk('assets/CapabilityContext-D_o0YLgF.js')).toBe(false);
    expect(isAbiChunk('assets/Stability-x1.js')).toBe(false);
  });

  it('passes a run at its budgets', () => {
    expect(checkFigures(committed, atBudget(), 'build')).toEqual([]);
  });

  it('fails a planted regression: an extra ABI chunk on the first screen', () => {
    const figures = atBudget();
    figures['firstLoad.gzip'] += 60_000;
    figures['firstLoad.abiGzip'] += 60_000;
    const failures = checkFigures(committed, figures, 'build');
    expect(failures.map((f) => f.measure).sort()).toEqual(['firstLoad.abiGzip', 'firstLoad.gzip']);
    expect(failures.every((f) => f.problem === 'over budget')).toBe(true);
  });

  it('accepts noise inside the stated tolerance', () => {
    const figures = atBudget();
    figures['firstLoad.gzip'] = Math.floor(limitOf(committed.measures['firstLoad.gzip']));
    expect(checkFigures(committed, figures, 'build')).toEqual([]);
  });

  it('fails a measure the run did not report', () => {
    const figures = atBudget();
    delete figures['firstLoad.brotli'];
    expect(checkFigures(committed, figures, 'build')).toEqual([{ measure: 'firstLoad.brotli', problem: 'not measured' }]);
  });

  it('passes the regression once the same change raises the budget with a reason', () => {
    const figures = atBudget();
    figures['firstLoad.gzip'] += 60_000;
    const head = clone(committed);
    const m = head.measures['firstLoad.gzip'];
    m.budget += 60_000;
    m.history.push({ budget: m.budget, reason: 'The new page needs the price chart on the first screen.' });
    expect(checkFigures(head, figures, 'build')).toEqual([]);
    expect(checkRaises(committed, head)).toEqual([]);
  });

  it('fails a raised budget with no new history entry', () => {
    const head = clone(committed);
    const m = head.measures['firstLoad.gzip'];
    m.budget += 60_000;
    m.history[m.history.length - 1].budget = m.budget;
    expect(checkRaises(committed, head).map((f) => f.problem)).toEqual([
      'budget or tolerance raised without a new history entry',
    ]);
  });

  it('fails a raised budget whose entry gives no reason', () => {
    const head = clone(committed);
    const m = head.measures['firstLoad.gzip'];
    m.budget += 60_000;
    m.history.push({ budget: m.budget, reason: '  ' });
    expect(checkRaises(committed, head)).toHaveLength(1);
  });

  it('fails a widened tolerance with no new entry, and a dropped measure', () => {
    const head = clone(committed);
    head.measures['firstLoad.brotli'].tolerance = 0.5;
    delete head.measures['firstLoad.abiGzip'];
    expect(checkRaises(committed, head).map((f) => f.measure).sort()).toEqual(['firstLoad.abiGzip', 'firstLoad.brotli']);
  });

  it('lets a budget fall with a new entry', () => {
    const head = clone(committed);
    const m = head.measures['firstLoad.brotli'];
    m.budget -= 10_000;
    m.history.push({ budget: m.budget, reason: 'Lowered after the chart moved off the first screen.' });
    expect(checkRaises(committed, head)).toEqual([]);
  });
});
