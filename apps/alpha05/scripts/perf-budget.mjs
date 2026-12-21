#!/usr/bin/env node
/**
 * The speed budget check for alpha05 (#4443 part 2).
 *
 * `perf/budgets.json` names each measure, its budget and its tolerance.
 * This script compares one run's figures with those budgets, and compares
 * the budgets file with the base branch's copy so a budget only rises with
 * a stated reason.
 *
 *   node scripts/perf-budget.mjs --source build --figures <file> [--base <file>]
 *
 * `--figures` is the JSON a measuring script printed: for `--source build`,
 * the output of `measure-first-load.mjs --json`; for `--source tasks`, an
 * object of measure name to number. `--base` is the budgets file as it is
 * on the base branch; a missing or empty file means there is none yet.
 * The exit status is 1 when any check fails, and every failure is printed.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUDGETS_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'perf', 'budgets.json');

/** The build measures, from `measure-first-load.mjs --json` output. */
export function figuresFromBuild(report) {
  const firstAbi = [...report.abiChunks.filter((c) => c.firstLoad), ...(report.inlineAbi ?? [])];
  return {
    'firstLoad.gzip': report.firstLoad.total.gzip,
    'firstLoad.brotli': report.firstLoad.total.brotli,
    'firstLoad.abiGzip': firstAbi.reduce((n, c) => n + c.gzip, 0),
  };
}

/** The most a measure may reach before it fails. */
export function limitOf(measure) {
  return measure.budget * (1 + (measure.tolerance ?? 0));
}

/**
 * Every measure of `source` checked against `figures`. A measure the run
 * did not report is a failure too: a budget nobody measures holds nothing.
 */
export function checkFigures(budgets, figures, source) {
  const failures = [];
  for (const [name, m] of Object.entries(budgets.measures)) {
    if (m.source !== source) continue;
    const value = figures[name];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      failures.push({ measure: name, problem: 'not measured' });
    } else if (value > limitOf(m)) {
      failures.push({ measure: name, problem: 'over budget', value, budget: m.budget, limit: limitOf(m) });
    }
  }
  return failures;
}

function lastEntry(m) {
  return Array.isArray(m.history) && m.history.length ? m.history[m.history.length - 1] : undefined;
}

function hasReason(entry, budget) {
  return entry && entry.budget === budget && typeof entry.reason === 'string' && entry.reason.trim().length > 0;
}

/**
 * The budgets file against the base branch's copy. A budget may fall
 * freely. It may rise, or a tolerance widen, only with a new history entry
 * that names the new budget and gives a reason. A new measure needs an
 * entry with a reason, and a measure may not be dropped. Every measure's
 * last history entry must name its current budget.
 */
export function checkRaises(base, head) {
  const failures = [];
  const baseMeasures = base?.measures ?? {};
  for (const [name, m] of Object.entries(head.measures)) {
    const last = lastEntry(m);
    if (!hasReason(last, m.budget)) {
      failures.push({ measure: name, problem: 'last history entry does not state the current budget with a reason' });
      continue;
    }
    const was = baseMeasures[name];
    if (!was) continue;
    const raised = m.budget > was.budget || (m.tolerance ?? 0) > (was.tolerance ?? 0);
    const grew = (m.history?.length ?? 0) > (was.history?.length ?? 0);
    if (raised && !grew) {
      failures.push({ measure: name, problem: 'budget or tolerance raised without a new history entry', was: was.budget, now: m.budget });
    }
  }
  for (const name of Object.keys(baseMeasures)) {
    if (!head.measures[name]) failures.push({ measure: name, problem: 'measure removed' });
  }
  return failures;
}

function readJson(path) {
  try {
    const text = readFileSync(path, 'utf8').trim();
    return text ? JSON.parse(text) : undefined;
  } catch (e) {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  }
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const source = arg('source');
  const figuresPath = arg('figures');
  if (!source || !figuresPath) {
    console.error('usage: perf-budget.mjs --source build|tasks --figures <file> [--base <file>] [--budgets <file>]');
    return 2;
  }
  const budgets = readJson(arg('budgets') ?? BUDGETS_PATH);
  const raw = readJson(figuresPath);
  if (!raw) {
    console.error(`no figures in ${figuresPath}`);
    return 2;
  }
  const figures = source === 'build' ? figuresFromBuild(raw) : raw;
  const failures = [
    ...checkFigures(budgets, figures, source),
    ...(arg('base') !== undefined ? checkRaises(readJson(arg('base')), budgets) : []),
  ];
  for (const [name, m] of Object.entries(budgets.measures)) {
    if (m.source !== source) continue;
    const v = figures[name];
    console.log(`${name.padEnd(28)} ${String(v ?? '-').padStart(12)} ${m.unit}  budget ${m.budget}, limit ${Math.floor(limitOf(m))}`);
  }
  // A figure the run measured that no budget covers yet is printed, not
  // checked: it is how a new measure's first figures reach the log.
  for (const [name, v] of Object.entries(figures)) {
    if (budgets.measures[name]) continue;
    console.log(`${name.padEnd(28)} ${String(v).padStart(12)}  (no budget yet, not checked)`);
  }
  for (const f of failures) console.error(`FAIL ${f.measure}: ${f.problem}${f.value !== undefined ? ` (${f.value} > ${Math.floor(f.limit)})` : ''}`);
  if (failures.length) {
    console.error('\nTo accept a larger figure, raise the budget in apps/alpha05/perf/budgets.json in this change and add a history entry giving the reason.');
    return 1;
  }
  console.log('speed budgets: all within limits');
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
