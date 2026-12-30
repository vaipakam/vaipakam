#!/usr/bin/env node
/**
 * check-loan-fees-writer.mjs — an open loan's fees, and the fee levels in
 * force, each have ONE home (#4525, #4536).
 *
 * Two promises rest on where a fee is kept:
 *
 *  1. No later change of a fee touches an open loan. The figures a loan pays
 *     are its own record, written when it opens and lowered, never raised, at
 *     a sale. So the loan's fee fields are written only inside
 *     `src/libraries/LibLoanFees.sol`, and that library's writers are called
 *     only from the steps listed in {CALLERS}.
 *  2. A rise waits, and what is waiting is never read as what applies. So the
 *     stored levels (`feeLevels`, `assetRewardCap`, `discountTable`) are named
 *     only inside `src/libraries/LibFeeLevels.sol`, reads included: every
 *     reader asks that library, which resolves the date and the default.
 *
 * A listed caller that no longer calls fails too, so the list stays true.
 *
 * It uses the loan-terms writer check's AST walk (same artifacts, same rules
 * for what a write to a stored loan is). Whole-record writes are not counted
 * here: that check already holds them to origination.
 *
 * CLI: node contracts/script/check-loan-fees-writer.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { termWriteSites, walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

/** The one writer of an open loan's fee record. */
export const LOAN_HOME = 'src/libraries/LibLoanFees.sol';
/** The one reader and writer of the stored fee levels. */
export const LEVEL_HOME = 'src/libraries/LibFeeLevels.sol';

export const LOAN_FIELDS = new Set([
  'treasuryFeeBps',
  'liquidationHandlingFeeBps',
  'rewardBaseBps',
  'rewardMostBps',
  'rewardAssetCapBps',
  'matchFeeBpsPlusOne',
  'fallbackLenderBonusBpsAtInit',
  'fallbackTreasuryBpsAtInit',
]);

export const LEVEL_FIELDS = new Set(['feeLevels', 'assetRewardCap', 'discountTable']);

/** LibLoanFees' writers, and the only steps that may call each, with why. */
export const CALLERS = {
  recordAtOpening: [
    { site: 'src/facets/LoanOpenRecordFacet.sol', reason: 'a loan opens and takes the figures in force' },
  ],
  limitByLeg: [
    { site: 'src/facets/BasketLoanFacet.sol', reason: 'a basket loan opens: each asset may only lower the limit' },
  ],
  replaceAssetLimit: [
    { site: 'src/facets/CollateralSwapFacet.sol', reason: "the collateral asset changed, so the loan takes the new asset's limit" },
  ],
  lowerAtSale: [
    { site: 'src/libraries/LibLoan.sol', reason: 'the lender position moved to a buyer: each figure becomes the lower one' },
  ],
};

const STORAGE = /^struct LibVaipakam\.Storage storage\b/;
const typeOf = (n) => n?.typeDescriptions?.typeString ?? '';

/** Every problem in `units`. Pure over the ASTs; `sourceText` gives line numbers only. */
export function problemsIn(units, { sourceText = () => undefined, callers = CALLERS } = {}) {
  const problems = [];
  const writes = termWriteSites(units, { home: LOAN_HOME, sourceText, fields: LOAN_FIELDS, wholeRecord: false });
  for (const [key, site] of writes) {
    const where = site.refs.map((r) => `${r.label}${r.line ? ` @${r.line}` : ''}`).join(', ');
    problems.push(`${key}: writes an open loan's fee record outside LibLoanFees (${where}) — use one of its writers`);
  }
  const seen = new Set();
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    walk(unit, (node, ancestors) => {
      if (node.nodeType !== 'MemberAccess') return;
      const at = () => `${path}:${enclosingName(ancestors)} @${lineOf(node.src, sourceText(path))}`;
      if (path !== LEVEL_HOME && LEVEL_FIELDS.has(node.memberName) && STORAGE.test(typeOf(node.expression))) {
        problems.push(`${at()}: names the stored fee level \`${node.memberName}\` — ask LibFeeLevels, which resolves the date and the default`);
      }
      if (
        path !== LOAN_HOME &&
        Object.hasOwn(callers, node.memberName) &&
        node.expression?.nodeType === 'Identifier' &&
        node.expression.name === 'LibLoanFees'
      ) {
        const listed = callers[node.memberName].find((c) => c.site === path);
        if (listed) seen.add(listed);
        else problems.push(`${at()}: calls LibLoanFees.${node.memberName} but is not listed for it`);
      }
    });
  }
  for (const [name, list] of Object.entries(callers)) {
    for (const c of list) {
      if (!seen.has(c)) problems.push(`${c.site}: listed for LibLoanFees.${name}, but does not call it any more — remove the entry`);
    }
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-loan-fees-writer: unknown argument ${argv[i]}`);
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
  for (const home of [LOAN_HOME, LEVEL_HOME]) {
    if (!units.some((u) => u.absolutePath === home)) {
      console.error(`  ✗ ${home} is not among the compiled sources — the check would see nothing`);
      return 1;
    }
  }
  const problems = problemsIn(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log("  ✓ an open loan's fee record is written only by LibLoanFees from its listed steps, and the stored fee levels are named only in LibFeeLevels");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
