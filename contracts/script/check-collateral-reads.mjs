#!/usr/bin/env node
/**
 * check-collateral-reads.mjs — a loan's or an offer's collateral is read only
 * through `LibLoanCollateral` (#4537).
 *
 * A loan or offer may carry a basket of collateral legs, kept in its own leg
 * record beside the record's five single-collateral fields (`collateralAsset`,
 * `collateralAmount`, `collateralAssetType`, `collateralTokenId`,
 * `collateralQuantity`). For a basket those fields describe no collateral at
 * all, so a path that read them directly would act on a basket as if its
 * collateral were whatever the fields hold. Every read therefore goes through
 * `src/libraries/LibLoanCollateral.sol`, which answers for a record with one
 * collateral and refuses one with a basket (`BasketNotSupported(route)`), and
 * this check fails on any read of those fields in src/ outside that library,
 * whether the record is in storage, in memory or in calldata.
 *
 * What a read is: a member access of one of the five fields on an expression
 * whose type is the `Loan` or `Offer` struct, that is not the target of a
 * plain assignment or a `delete`. A compound assignment (`+=`) or an increment
 * uses the value it replaces, so it is a read as well as a write. Writes are the writer checks' to
 * hold (check-loan-collateral-writer.mjs). The rule keys on the struct type
 * and the member name from the compiler's syntax tree, never on the text, so
 * a renamed variable or a copy into memory is still seen.
 *
 * A site outside the library may read the fields only if it is LISTED below
 * with its reason. There are none today.
 *
 * CLI: node contracts/script/check-collateral-reads.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

/** The one library that reads the collateral fields. */
export const HOME = 'src/libraries/LibLoanCollateral.sol';

/** The single-collateral fields of a loan and of an offer. */
export const FIELDS = new Set([
  'collateralAsset',
  'collateralAmount',
  'collateralAssetType',
  'collateralTokenId',
  'collateralQuantity',
]);

/** A `Loan` or `Offer` record, wherever it lives. */
export const RECORD = /^struct LibVaipakam\.(Loan|Offer) (storage|memory|calldata)\b/;

/** Sites outside {HOME} that may read the fields, with why. None today. */
export const ALLOWED = [];

const typeOf = (n) => n?.typeDescriptions?.typeString ?? '';

/** Whether its parent only writes `node`, never using the value it held (`ancestors` ends at the parent). */
function isPureWrite(node, ancestors) {
  const parent = ancestors[ancestors.length - 1];
  if (!parent) return false;
  if (parent.nodeType === 'Assignment' && parent.leftHandSide === node) return parent.operator === '=';
  if (parent.nodeType === 'UnaryOperation' && parent.subExpression === node && parent.operator === 'delete') {
    return true;
  }
  if (parent.nodeType === 'TupleExpression') {
    const grand = ancestors[ancestors.length - 2];
    return grand?.nodeType === 'Assignment' && grand.leftHandSide === parent && grand.operator === '=';
  }
  return false;
}

/**
 * Every read of a loan's or offer's collateral fields in src/ outside {HOME}.
 * Pure over the ASTs; `sourceText(path)` is used only for line numbers.
 *
 * @returns {Map<string, {reads: number, refs: {label: string, line: number}[]}>}
 */
export function collateralReadSites(units, { home = HOME, sourceText = () => undefined } = {}) {
  const sites = new Map();
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/') || path === home) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      if (node.nodeType !== 'MemberAccess' || !FIELDS.has(node.memberName)) return;
      const m = typeOf(node.expression).match(RECORD);
      if (!m || isPureWrite(node, ancestors)) return;
      const key = `${path}:${enclosingName(ancestors)}`;
      const site = sites.get(key) ?? { reads: 0, refs: [] };
      site.reads += 1;
      site.refs.push({ label: `${m[1]}.${node.memberName} (${m[2]})`, line: lineOf(node.src, text) });
      sites.set(key, site);
    });
  }
  return sites;
}

/** Problems with `sites` against `allowed`. Pure. */
export function verdict(sites, allowed = ALLOWED) {
  const problems = [];
  const listed = new Map(allowed.map((e) => [e.site, e]));
  for (const [key, site] of [...sites].sort(([a], [b]) => a.localeCompare(b))) {
    const where = site.refs.map((r) => `${r.label}${r.line ? ` @${r.line}` : ''}`).join(', ');
    const entry = listed.get(key);
    if (!entry) {
      problems.push(
        `${key}: ${site.reads} read(s) of a loan's or offer's collateral outside LibLoanCollateral (${where}) — read it through LibLoanCollateral, which refuses a basket`,
      );
    } else if (entry.reads !== site.reads) {
      problems.push(`${key}: listed with ${entry.reads} read(s), found ${site.reads} (${where}) — a changed count is a new read to justify`);
    }
  }
  for (const e of allowed) {
    if (!sites.has(e.site)) problems.push(`${e.site}: listed, but no longer reads the collateral fields — remove the entry`);
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-collateral-reads: unknown argument ${argv[i]}`);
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
  const sites = collateralReadSites(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  const problems = verdict(sites);
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(`  ✓ a loan's or offer's collateral is read only through LibLoanCollateral (${sites.size} listed sites)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
