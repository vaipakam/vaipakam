#!/usr/bin/env node
/**
 * check-grace-schedule.mjs — an open loan's dates are looked up in the grace
 * schedule it opened with, never in the one in force now.
 *
 * A loan records the number of its schedule once, when it opens
 * (`Loan.graceSchedule`), and `src/libraries/LibGraceSchedule.sol` answers
 * for a number. So in src/, outside that library:
 *   - a call of `LibGraceSchedule.period` passes a loan's own number
 *     (`<loan>.graceSchedule`), unless its site is LISTED below with why the
 *     schedule in force now is the right one there;
 *   - the schedule in force is asked (`LibGraceSchedule.current`, or its
 *     storage field) only at a listed site;
 *   - a stored loan's number is written only at its opening.
 *
 * It uses the loan-terms writer check's AST walk and artifacts.
 *
 * CLI: node contracts/script/check-grace-schedule.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { enclosingName, lineOf, termWriteSites, walk } from './check-loan-terms-writer.mjs';

/** The library that holds the schedules; it must be among the compiled sources. */
export const HOME = 'src/libraries/LibGraceSchedule.sol';

/** Where a loan's number is written: its opening, once. */
export const WRITER = 'src/facets/LoanFacet.sol:LoanFacet._copyPrincipalAssetFields';

/** The sites that may ask for the schedule in force now, and why. */
export const ALLOWED = new Map([
  [WRITER, 'The opening: the schedule in force now becomes this loan\'s.'],
  [
    'src/facets/CollateralConcentrationFacet.sol:CollateralConcentrationFacet.requireHandoverAdmitted',
    'Compares what the loan\'s schedule gives the incoming borrower with what a loan opened now would.',
  ],
  [
    'src/facets/LoanClockFacet.sol:LoanClockFacet.standingBuyerEnd',
    'The longest loan the buyer\'s terms would open now; the loan\'s own end comes from the loan clock.',
  ],
  [
    'src/facets/OfferParallelSaleFacet.sol:OfferParallelSaleFacet._validatePostParallelSale',
    'A sale order posted before its loan exists; the floor asked at the fill reads the loan\'s own.',
  ],
  ['src/facets/ConfigFacet.sol:ConfigFacet.getGraceBuckets', 'Reports the schedule in force.'],
  ['src/facets/ConfigFacet.sol:ConfigFacet.getOpeningGrace', 'Answers for a loan opened now.'],
  ['src/facets/ConfigFacet.sol:ConfigFacet.getEffectiveGraceSeconds', 'Answers for a loan opened now.'],
]);

const isLibraryCall = (node, name) =>
  node?.nodeType === 'MemberAccess' && node.memberName === name && node.expression?.name === 'LibGraceSchedule';

/**
 * Every place in src/ outside {HOME} that reads another schedule than a
 * loan's own. Pure; `sourceText(path)` is used only for line numbers.
 * @returns {{site: string, what: string, line: number}[]}
 */
export function currentSites(units, { sourceText = () => undefined } = {}) {
  const found = [];
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/') || path === HOME) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      let what;
      if (isLibraryCall(node, 'current')) what = 'asks for the schedule in force now';
      else if (node.nodeType === 'MemberAccess' && node.memberName === 'graceScheduleCurrent') {
        what = 'reads the schedule in force now';
      } else if (node.nodeType === 'FunctionCall' && isLibraryCall(node.expression, 'period')) {
        const number = node.arguments?.[1];
        if (!(number?.nodeType === 'MemberAccess' && number.memberName === 'graceSchedule')) {
          what = "looks a grace up in another schedule than a loan's own";
        }
      }
      if (what) found.push({ site: `${path}:${enclosingName(ancestors)}`, what, line: lineOf(node.src, text) });
    });
  }
  return found;
}

/** Every write to a stored loan's schedule number in src/. Pure. */
export function numberWriteSites(units) {
  return termWriteSites(units, { home: '', fields: new Set(['graceSchedule']), wholeRecord: false });
}

/** Problems with what {currentSites} and {numberWriteSites} found. Pure. */
export function verdict(sites, writes, allowed = ALLOWED) {
  const problems = sites
    .filter((s) => !allowed.has(s.site))
    .map(
      (s) =>
        `${s.site}: ${s.what}${s.line ? ` @${s.line}` : ''} — pass the loan's own number (loan.graceSchedule), or list the site with its reason`,
    );
  const seen = new Set(sites.map((s) => s.site));
  for (const site of allowed.keys()) {
    if (!seen.has(site)) problems.push(`${site}: listed, but asks for no schedule any more — remove the entry`);
  }
  for (const [site, s] of writes) {
    if (site !== WRITER || s.writes !== 1) {
      problems.push(`${site}: ${s.writes} write(s) to a loan's grace schedule — it is written once, at the opening`);
    }
  }
  if (!writes.has(WRITER)) problems.push(`${WRITER}: does not record the loan's grace schedule`);
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-grace-schedule: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  let build;
  try {
    build = loadBuild(outDir);
  } catch (e) {
    console.error(`  ✗ cannot read ${outDir}: ${e.message} — run check-measured-delivery.mjs first, or pass --out`);
    return 1;
  }
  if (build.problems.length) {
    for (const p of build.problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const units = [...build.units.values()];
  if (!units.some((u) => u.absolutePath === HOME)) {
    console.error(`  ✗ ${HOME} is not among the compiled sources — the check would see nothing`);
    return 1;
  }
  const sites = currentSites(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  const problems = verdict(sites, numberWriteSites(units));
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(`  ✓ every open loan's dates read its own grace schedule (${ALLOWED.size} sites may ask for the one in force now)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
