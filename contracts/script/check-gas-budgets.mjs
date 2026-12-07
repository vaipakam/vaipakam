#!/usr/bin/env node
/**
 * The gas suite's budget check (#3915, RefactorRulesDesign §5.1).
 *
 * `forge test --match-path "test/gas/*"` measures one isolated transaction per
 * user action and writes `out-gas-suite/<action>.json` (gas, slots written,
 * slots read, facet calls, events). This compares each with its row in
 * `contracts/gas-suite/budgets.json`:
 *
 *   - above its budget: a finding. A warning until the refactor pass ends
 *     (budgets.json `"blocking": false`), a failure after;
 *   - well below its budget (under `lowerAt` of it, default 80%): a note
 *     asking for a lower budget, so a budget tracks the code and does not
 *     leave room for a regression to hide in;
 *   - an action with no budget, or a budget with no measurement: a finding.
 *
 * Against `--base <budgets.json of the base commit>` it also refuses, always,
 * a budget RAISED without a changed reason: a raise is a decision, and the
 * row says why it was taken.
 *
 * Instant borrow is measured with 1, 2 and 3 sources (8 is listed, never measured), and with one
 * skipped source before one fill (a skip refused early and one refused
 * late). The suite's guard reads feeds the suite sets up, so every
 * instant-borrow figure here lifts each price-guard read to the worst cost of
 * one read against a fully set-up mainnet-shaped guard, adding only the part
 * above the suite guard's own cheapest read (already in the measured gas): every source the mainnet guard reads, set and
 * live (test/gas/GasSuiteGuardRig.t.sol), plus each source call at its cold
 * cost measured on a live network (`instantBorrow.guardSourceCosts`, from
 * test/fork/GuardSourceReadCostFork.t.sol). The read
 * BUDGET (`instantBorrow.guardReadBudget`) is what a read is handed, not what
 * it spends; the transaction needs it in hand once more, so the last read can
 * still be handed its share, and it is added once per transaction (design
 * re-ruling 2026-11-22). The largest count whose gas stays within
 * `instantBorrow.headroom` (80%) of the smallest transaction gas limit among
 * the networks listed is computed here, and must equal the file's
 * `instantBorrow.maxSources`.
 *
 * The source rule (design ruling 2026-11-22, instant borrow source cap): for
 * a fill bound b, the first fill, plus (b - 1) further fills, plus
 * `instantBorrow.skipAllowance` skips each at the dearest measured skip (a
 * late skip at its own cost), plus the one budget in hand, must stay within
 * the headroom of the smallest network limit. It is checked for the bound the
 * deploy sets (`instantBorrow.deployBound`), the code's default and the top
 * of the range governance may set, as the suite reads them from the code
 * (`out-gas-suite/config/instant.json`). A bound that breaks it is a finding,
 * and so is a code list cap above the bound plus the skip allowance.
 *
 * Measurements whose action starts with `_` are the suite's own probes (the
 * isolation demonstration) and are ignored.
 *
 * The meter is pinned. Gas figures differ between forge versions (the same
 * internal match read 1.57M on forge 1.5.1 and 2.25M on 1.8.6, every count of
 * facet calls and slots identical), so budgets.json names the forge the
 * budgets were measured on (`forge.version`, `forge.commit`), every file the
 * suite writes names the forge that wrote it (`forge`, from the
 * `getFoundryVersion` cheatcode), and a measurement taken on any other
 * version, or naming none, is refused: never compared with a budget set on a
 * different meter.
 *
 * CLI: node contracts/script/check-gas-budgets.mjs [--dir out-gas-suite] [--budgets <file>] [--base <file>]
 *      node contracts/script/check-gas-budgets.mjs --raises-only --base <file> [--budgets <file>]
 *      (the raise rule alone, no measurements: CI runs it on every pull request)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTRACTS_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const BUDGETS_FILE = join(CONTRACTS_DIR, 'gas-suite', 'budgets.json');
export const MEASURE_DIR = join(CONTRACTS_DIR, 'out-gas-suite');
const MIN_REASON = 20;

/** Every measurement in `dir`, by action, probes left out. */
export function readMeasurements(dir) {
  const out = {};
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const m = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    out[m.action ?? f.slice(0, -5)] = m;
  }
  const cfg = join(dir, 'config', 'instant.json');
  // Not an action: kept under a key no action can take.
  if (existsSync(cfg)) Object.defineProperty(out, '__instantConfig', { value: JSON.parse(readFileSync(cfg, 'utf8')), enumerable: false });
  const rigDir = join(dir, 'config', 'guard-rig');
  if (existsSync(rigDir)) {
    const reads = readdirSync(rigDir).filter((f) => f.endsWith('.json')).sort().map((f) => {
      const r = JSON.parse(readFileSync(join(rigDir, f), 'utf8'));
      if (typeof r.sourceCalls === 'string') r.sourceCalls = JSON.parse(r.sourceCalls);
      return r;
    });
    Object.defineProperty(out, '__guardRig', { value: { reads }, enumerable: false });
  }
  const suiteRead = join(dir, 'config', 'guard-suite-read.json');
  if (existsSync(suiteRead)) Object.defineProperty(out, '__guardSuiteRead', { value: JSON.parse(readFileSync(suiteRead, 'utf8')), enumerable: false });
  return out;
}

/**
 * What one guard read costs on mainnet ABOVE what the suite already charged
 * for it. The mainnet-shaped worst read is each read the rig measured (the
 * guard's own code, cold, with every source answered by a mock) plus each
 * call it made to an outside source at that source's cold cost measured on a
 * live network (`instantBorrow.guardSourceCosts`). Each instant-borrow figure
 * already holds every price read at no less than the suite guard's cheapest
 * warm read (`suiteRead`, out-gas-suite/config/guard-suite-read.json), so
 * that much is taken off: the remainder is added per read, and the read is
 * counted once, at its worst. Returns `{ cost, read, worst, suite }`, or
 * `{ problem }` when the rig or the suite read is missing, or the rig names a
 * source with no cost.
 */
export function guardReadCost(ib, rig, suiteRead) {
  if (!rig || !Array.isArray(rig.reads) || !rig.reads.length) return { problem: 'the mainnet-shaped guard rig was not run (out-gas-suite/config/guard-rig/)' };
  if (!suiteRead || !Number.isInteger(suiteRead.gas) || suiteRead.gas <= 0) return { problem: "the suite guard's own read was not measured (out-gas-suite/config/guard-suite-read.json)" };
  const costs = ib.guardSourceCosts ?? {};
  let worst = { cost: 0, read: '' };
  for (const r of rig.reads) {
    let cost = r.gas;
    for (const [kind, n] of Object.entries(r.sourceCalls ?? {})) {
      if (!n) continue;
      const c = costs[kind]?.gas;
      if (!Number.isInteger(c)) return { problem: `the guard rig's ${r.read} calls ${kind}, which has no measured cost in guardSourceCosts` };
      cost += n * c;
    }
    if (cost > worst.cost) worst = { cost, read: r.read };
  }
  return { cost: Math.max(0, worst.cost - suiteRead.gas), read: worst.read, worst: worst.cost, suite: suiteRead.gas };
}

/**
 * An instant-borrow figure with every guard read at its measured
 * mainnet-shaped worst cost: the measured gas already holds each read at the
 * suite guard's cost, and `guardReadCost` is only the cost above that.
 */
export function fullGas(ib, m) {
  // Only the calls that price an asset run the guard's sources; its other
  // views (the numeraire symbol, WETH, the price version) are already in
  // the measured gas, on the real guard.
  return m.gas + (m.guardPriceReads ?? m.guardReads ?? 0) * (ib.guardReadCost ?? 0);
}

/** The read budget the transaction must still hold for its last read, once. */
export function budgetInHand(ib) {
  return ib.guardReadBudget ?? 0;
}

/** `budgets` with `instantBorrow.guardReadCost` taken from the rig. */
export function withGuardReadCost(budgets, measured, refusals = []) {
  const ib = budgets.instantBorrow;
  if (!ib) return budgets;
  const r = guardReadCost(ib, measured.__guardRig, measured.__guardSuiteRead);
  if (r.problem) {
    refusals.push(`instantBorrow: ${r.problem}`);
    // Never a figure from the budgets file in place of the measurement.
    return { ...budgets, instantBorrow: { ...ib, guardReadCost: undefined } };
  }
  return { ...budgets, instantBorrow: { ...ib, guardReadCost: r.cost, guardReadWorst: r.read, guardReadFull: r.worst, guardReadSuite: r.suite } };
}

/** The largest measured source count within the headroom of the smallest network limit. */
export function largestInstantCount(budgets, measured) {
  const ib = budgets.instantBorrow;
  if (!ib) return undefined;
  const limit = Math.min(...Object.values(ib.networkTxGasLimits ?? {}).map((x) => x.gas));
  const cap = Math.floor(limit * (ib.headroom ?? 0.8));
  let best = 0;
  for (const n of ib.sources ?? []) {
    const m = measured[`${ib.actionPrefix}${n}`];
    if (m && fullGas(ib, m) + budgetInHand(ib) <= cap && n > best) best = n;
  }
  return { limit, cap, best };
}

/**
 * The source rule's terms from the measurements: the first fill, the dearest
 * further fill between two measured counts, and the dearest skip. Undefined
 * when a measurement it needs is missing.
 */
export function instantCosts(ib, measured) {
  const at = (n) => measured[`${ib.actionPrefix}${n}`];
  const counts = (ib.sources ?? []).filter((n) => at(n)).sort((a, b) => a - b);
  if (!counts.length || counts[0] !== 1 || counts.length < 2) return undefined;
  const first = fullGas(ib, at(1));
  let perFill = 0;
  for (let i = 1; i < counts.length; i++) {
    const [a, b] = [counts[i - 1], counts[i]];
    perFill = Math.max(perFill, Math.ceil((fullGas(ib, at(b)) - fullGas(ib, at(a))) / (b - a)));
  }
  const skips = (ib.skipActions ?? []).map((k) => measured[k]);
  if (!skips.length || skips.some((m) => !m)) return undefined;
  const skip = Math.max(0, ...skips.map((m) => fullGas(ib, m) - first));
  return { first, perFill, skip };
}

/** The source rule for a bound `b`, `skips` skips and `inHand` gas held for the last read. */
export function sourceRuleCost(costs, b, skips, inHand = 0) {
  return costs.first + (b - 1) * costs.perFill + Math.max(0, skips) * costs.skip + inHand;
}

/**
 * Every budget raised above its row in `base` (the budgets file of the base
 * commit) whose reason did not change. Needs no measurement, so CI checks it
 * on every pull request and the pre-deploy gate against the base branch.
 */
export function budgetRaises(budgets, base) {
  const out = [];
  for (const [action, row] of Object.entries(budgets.actions ?? {})) {
    const b = base?.actions?.[action];
    if (b && Number.isInteger(row.gas) && row.gas > b.gas && row.reason === b.reason) {
      out.push(`${action}: budget raised from ${b.gas} to ${row.gas} without a changed reason`);
    }
  }
  return out;
}

/** The release and commit a `getFoundryVersion` string names. */
export function parseForgeVersion(v) {
  if (typeof v !== 'string') return undefined;
  const version = v.match(/^v?(\d+\.\d+\.\d+)/)?.[1];
  const commit = v.match(/\+([0-9a-f]{7,40})(?![0-9a-f])/i)?.[1]?.toLowerCase();
  return version ? { version, commit } : undefined;
}

/**
 * Refusals for a meter that is not the pinned one: a budgets file that pins
 * no forge, and every measurement file taken on another forge or naming
 * none (grouped by what it names, so a whole stale run is one line).
 */
export function forgeRefusals(budgets, measured) {
  const pin = budgets.forge;
  const pinCommit = typeof pin?.commit === 'string' ? pin.commit.toLowerCase() : '';
  if (typeof pin?.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.version) || !/^[0-9a-f]{7,40}$/.test(pinCommit)) {
    return ['gas-suite/budgets.json must pin the forge the budgets were measured on: "forge": { "version": "x.y.z", "commit": "<at least 7 hex>", "reason": "..." }'];
  }
  if (typeof pin.reason !== 'string' || pin.reason.trim().length < MIN_REASON) {
    return [`gas-suite/budgets.json: the forge pin needs a reason of at least ${MIN_REASON} characters`];
  }
  const files = Object.entries(measured).map(([a, m]) => [a, m?.forge]);
  if (measured.__instantConfig) files.push(['config/instant.json', measured.__instantConfig.forge]);
  if (measured.__guardSuiteRead) files.push(['config/guard-suite-read.json', measured.__guardSuiteRead.forge]);
  for (const r of measured.__guardRig?.reads ?? []) files.push([`config/guard-rig/${r.read}`, r.forge]);
  const bad = new Map();
  for (const [name, v] of files) {
    const got = parseForgeVersion(v);
    const ok = got && got.version === pin.version && got.commit
      && (got.commit.startsWith(pinCommit) || pinCommit.startsWith(got.commit));
    if (ok) continue;
    const key = typeof v === 'string' ? v : '(none)';
    if (!bad.has(key)) bad.set(key, []);
    bad.get(key).push(name);
  }
  const out = [];
  for (const [v, names] of bad) {
    const which = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    out.push(v === '(none)'
      ? `${which}: measured with no forge version (an older suite run?); measure again on forge ${pin.version} (${pinCommit})`
      : `${which}: measured on forge ${v}, but the budgets are set on forge ${pin.version} (${pinCommit}); measure again on that version`);
  }
  return out;
}

/**
 * Compare. Returns `{ findings, notes, refusals }`: findings warn or fail by
 * `blocking`; refusals always fail; notes never do.
 */
export function compareBudgets(budgets, measured, base) {
  const findings = [];
  const notes = [];
  const refusals = forgeRefusals(budgets, measured);
  // On another meter every figure below is meaningless: refuse, compare nothing.
  if (refusals.length) return { findings, notes, refusals };
  budgets = withGuardReadCost(budgets, measured, refusals);
  const rows = budgets.actions ?? {};
  const lowerAt = budgets.lowerAt ?? 0.8;
  refusals.push(...budgetRaises(budgets, base));
  for (const [action, row] of Object.entries(rows)) {
    if (!Number.isInteger(row.gas) || row.gas <= 0) refusals.push(`${action}: budget gas must be a positive whole number`);
    if (typeof row.reason !== 'string' || row.reason.trim().length < MIN_REASON) refusals.push(`${action}: budget needs a reason of at least ${MIN_REASON} characters`);
    const m = measured[action];
    if (!m) {
      findings.push(`${action}: has a budget but no measurement (renamed or no longer measured?)`);
      continue;
    }
    if (m.gas > row.gas) findings.push(`${action}: ${m.gas} gas, over its budget of ${row.gas} by ${m.gas - row.gas}`);
    else if (m.gas < row.gas * lowerAt) notes.push(`${action}: ${m.gas} gas, under ${Math.round(lowerAt * 100)}% of its budget of ${row.gas}: lower the budget`);
  }
  for (const action of Object.keys(measured)) if (!rows[action]) findings.push(`${action}: measured but has no budget`);
  const ib = largestInstantCount(budgets, measured);
  if (ib) {
    if (!Number.isFinite(ib.limit)) refusals.push('instantBorrow: networkTxGasLimits lists no network');
    else if (ib.best !== budgets.instantBorrow.maxSources) {
      findings.push(`instantBorrow: the largest source count within ${ib.cap} gas (${Math.round((budgets.instantBorrow.headroom ?? 0.8) * 100)}% of ${ib.limit}) is ${ib.best}, but maxSources says ${budgets.instantBorrow.maxSources}`);
    }
  }
  if (ib && Number.isFinite(ib.limit)) {
    const ibCfg = budgets.instantBorrow;
    const costs = instantCosts(ibCfg, measured);
    const cfg = measured.__instantConfig;
    if (!costs) findings.push('instantBorrow: the source rule needs instant borrow at 1 and at least one more count, and every skip in skipActions');
    else if (!cfg) findings.push('instantBorrow: the source rule needs the code\'s fill bounds (out-gas-suite/config/instant.json)');
    else if (!Number.isInteger(ibCfg.skipAllowance) || ibCfg.skipAllowance < 0) refusals.push('instantBorrow: skipAllowance must be a whole number, 0 or more');
    else if (!Number.isInteger(ibCfg.guardReadCost) || ibCfg.guardReadCost <= 0) refusals.push('instantBorrow: no measured cost of one mainnet-shaped guard read');
    else {
      const allow = ibCfg.skipAllowance;
      const inHand = budgetInHand(ibCfg);
      const bounds = [['the deploy setting', ibCfg.deployBound], ['the code default', cfg.defaultBound], ['the top of the governance range', cfg.topBound]];
      for (const [what, b] of bounds) {
        if (!Number.isInteger(b)) {
          refusals.push(`instantBorrow: ${what} is not a whole number`);
          continue;
        }
        const cost = sourceRuleCost(costs, b, allow, inHand);
        if (cost > ib.cap) {
          findings.push(`instantBorrow: a bound of ${b} (${what}) with ${allow} skip(s) needs ${cost} gas (first ${costs.first}, ${b - 1} more at ${costs.perFill}, ${allow} skips at ${costs.skip}, ${inHand} in hand for the last read), over ${ib.cap}`);
        }
      }
      if (Number.isInteger(cfg.maxSources) && Number.isInteger(ibCfg.deployBound) && cfg.maxSources > ibCfg.deployBound + allow) {
        findings.push(`instantBorrow: the code accepts a list of ${cfg.maxSources} sources, over the bound ${ibCfg.deployBound} plus the skip allowance ${allow}`);
      }
    }
  }
  return { findings, notes, refusals };
}

export function main(argv = process.argv.slice(2)) {
  let dir = MEASURE_DIR;
  let budgetsPath = BUDGETS_FILE;
  let basePath;
  let raisesOnly = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--raises-only') raisesOnly = true;
    else if (argv[i] === '--dir' && argv[i + 1]) dir = argv[++i];
    else if (argv[i] === '--budgets' && argv[i + 1]) budgetsPath = argv[++i];
    else if (argv[i] === '--base' && argv[i + 1]) basePath = argv[++i];
    else {
      console.error(`check-gas-budgets: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  let budgets = JSON.parse(readFileSync(budgetsPath, 'utf8'));
  if (basePath && !existsSync(basePath)) {
    // Named and missing: never a silent pass of the raise rule.
    console.error(`  ✗ the base budgets file ${basePath} does not exist`);
    return 1;
  }
  const base = basePath ? JSON.parse(readFileSync(basePath, 'utf8')) : undefined;
  if (raisesOnly) {
    if (!base) {
      console.error('  ✗ --raises-only needs --base <budgets.json of the base commit>');
      return 2;
    }
    const raised = budgetRaises(budgets, base);
    for (const r of raised) console.error(`  ✗ ${r}`);
    if (raised.length) return 1;
    console.log('  ✓ gas budgets: no budget raised without a changed reason');
    return 0;
  }
  if (!base) console.log('  · no --base: a budget raised without a changed reason is not checked in this run');
  const measured = readMeasurements(dir);
  if (!Object.keys(measured).length) {
    console.error(`  ✗ no measurements in ${relative(process.cwd(), dir)}: run forge test --match-path "test/gas/*" first`);
    return 1;
  }
  const { findings, notes, refusals } = compareBudgets(budgets, measured, base);
  budgets = withGuardReadCost(budgets, measured);
  for (const [a, m] of Object.entries(measured).sort()) {
    console.log(`  ${a.padEnd(34)} ${String(m.gas).padStart(9)} gas  ${String(m.slotsWritten).padStart(3)} written  ${String(m.slotsRead).padStart(3)} read  ${String(m.facetCalls).padStart(2)} facet calls  ${String(m.events).padStart(2)} events  (budget ${budgets.actions?.[a]?.gas ?? '—'})`);
  }
  const ib = largestInstantCount(budgets, measured);
  if (ib && Number.isFinite(ib.limit)) {
    console.log(`  instant borrow: up to ${ib.best} sources within ${ib.cap} gas, guard reads at ${budgets.instantBorrow.guardReadFull} each (worst: ${budgets.instantBorrow.guardReadWorst}; ${budgets.instantBorrow.guardReadCost} added per read above the ${budgets.instantBorrow.guardReadSuite} the suite charged) plus ${budgetInHand(budgets.instantBorrow)} in hand`);
    const c = instantCosts(budgets.instantBorrow, measured);
    if (c) console.log(`  instant borrow: first fill ${c.first}, each further fill ${c.perFill}, each skip ${c.skip}`);
  }
  for (const n of notes) console.log(`  · ${n}`);
  for (const r of refusals) console.error(`  ✗ ${r}`);
  const mark = budgets.blocking ? '✗' : '⚠';
  for (const f of findings) (budgets.blocking ? console.error : console.log)(`  ${mark} ${f}`);
  if (refusals.length || (budgets.blocking && findings.length)) return 1;
  if (findings.length) console.log(`  ⚠ ${findings.length} gas finding(s): a warning until the refactor pass ends (gas-suite/budgets.json "blocking": false)`);
  else console.log('  ✓ gas budgets: every action within its budget');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
