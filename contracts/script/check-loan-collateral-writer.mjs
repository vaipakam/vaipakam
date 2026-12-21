#!/usr/bin/env node
/**
 * check-loan-collateral-writer.mjs — a loan's collateral amount and asset
 * have ONE writer after origination (#3710; the asset since #4191, the
 * collateral swap, `LibLoanCollateral.replaceAsset`).
 *
 * A lower collateral amount is value leaving the loan's positions, so every
 * change goes through `src/libraries/LibLoanCollateral.sol` (`reduce`, `add`,
 * `set`), which marks the loan's position tokens: their state number goes up,
 * they wait before they can move, and their metadata is flagged for refresh.
 * A write anywhere else would lower the collateral a buyer was shown without
 * that mark, so this check fails on any write to a stored loan's
 * `collateralAmount` in src/ outside that library, unless the site is LISTED
 * below with its reason.
 *
 * It uses the loan-terms writer check's AST walk (same artifacts, same rules
 * for what a write is), on this one field and without counting whole-record
 * writes, which that check already holds to origination.
 *
 * A basket's legs (#4537) are held to the same writer, more strictly: the two
 * leg records (`loanBasketLegs`, `offerBasketLegs` on the Diamond's storage)
 * may not be named at all outside the library or the storage declaration, so
 * a leg's amount can be neither read nor written around it. No site may be
 * listed for them.
 *
 * CLI: node contracts/script/check-loan-collateral-writer.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { termWriteSites, verdict as termsVerdict, walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

/** The library every collateral-amount write goes through. */
export const HOME = 'src/libraries/LibLoanCollateral.sol';
export const FIELDS = new Set(['collateralAmount', 'collateralAsset']);

/**
 * The sites outside {HOME} that may write the field, with why. Origination is
 * the only one: the loan record is written before anyone holds a token for it.
 */
export const ALLOWED = [
  {
    site: 'src/facets/LoanFacet.sol:LoanFacet._copyFinancialFields',
    writes: 2,
    reason:
      'Origination writes the loan record before its position tokens exist, so there is no holder or buyer to mark for.',
  },
  {
    site: 'src/facets/LoanFacet.sol:LoanFacet._copyPrincipalAssetFields',
    writes: 1,
    reason:
      'Origination names the collateral asset before its position tokens exist; afterwards only the collateral swap changes it, through replaceAsset.',
  },
];

/** Every write to a stored loan's collateral amount in src/ outside {HOME}. Pure. */
export function collateralWriteSites(units, { sourceText = () => undefined } = {}) {
  return termWriteSites(units, { home: HOME, sourceText, fields: FIELDS, wholeRecord: false });
}

/** The basket leg records on the Diamond's storage (#4537). */
export const LEG_RECORDS = new Set(['loanBasketLegs', 'offerBasketLegs']);

/** The files that may name a leg record: the library and the declaration. */
export const LEG_HOMES = new Set([HOME, 'src/libraries/LibVaipakam.sol']);

/**
 * Every place in src/ outside {LEG_HOMES} that names a basket leg record
 * (read or write). Pure; `sourceText(path)` is used only for line numbers.
 * @returns {string[]} one problem per site
 */
export function legRecordProblems(units, { sourceText = () => undefined } = {}) {
  const problems = [];
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/') || LEG_HOMES.has(path)) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      if (node.nodeType !== 'MemberAccess' || !LEG_RECORDS.has(node.memberName)) return;
      if (!/^struct LibVaipakam\.Storage storage\b/.test(node.expression?.typeDescriptions?.typeString ?? '')) return;
      const line = lineOf(node.src, text);
      problems.push(
        `${path}:${enclosingName(ancestors)}: names the basket leg record ${node.memberName}${line ? ` @${line}` : ''} — read and change legs only through LibLoanCollateral`,
      );
    });
  }
  return problems;
}

/** Problems with `sites` against `allowed`. Pure. */
export function verdict(sites, allowed = ALLOWED) {
  return termsVerdict(sites, allowed).map((p) =>
    p
      .replace("to a loan's principal or rate outside LibInterestLedger", "to a loan's collateral amount or asset outside LibLoanCollateral")
      .replace('use reducePrincipal / writeOffPrincipal / setRate', 'use LibLoanCollateral.reduce / add / set / replaceAsset')
      .replace('writes neither field any more', 'no longer writes the collateral amount'),
  );
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-loan-collateral-writer: unknown argument ${argv[i]}`);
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
  const sites = collateralWriteSites(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  const problems = [
    ...verdict(sites),
    ...legRecordProblems(units, {
      sourceText: (p) => {
        try {
          return readFileSync(join(CONTRACTS_DIR, p));
        } catch {
          return undefined;
        }
      },
    }),
  ];
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const total = [...sites.values()].reduce((n, s) => n + s.writes, 0);
  console.log(`  ✓ a loan's collateral amount is written only through LibLoanCollateral, or at a listed site (${sites.size} listed, ${total} writes); the basket leg records are named only there`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
