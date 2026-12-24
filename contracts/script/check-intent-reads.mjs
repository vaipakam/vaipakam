#!/usr/bin/env node
/**
 * check-intent-reads.mjs — an Auto-lend slot's terms are read through one
 * route, and a basket slot's key never reaches a pair slot's read (#4537).
 *
 * The slot lists (`ownerIntentKeys`, `assetSlotKeys`, `intentKeyTuple`) hold
 * two kinds of key: a pair slot's (owner, lendingAsset, collateralAsset, slot),
 * whose terms are in `Storage.lenderIntent`, and a basket slot's
 * (owner, lendingAsset, address(0), slot), whose terms are in
 * `Storage.basketIntent`. A walk over those lists that read `lenderIntent`
 * directly would read a basket slot as an empty, inactive pair slot: it would
 * leave the basket slot's room out of the owner's floor, the closing-day limit
 * and the ledger. So:
 *
 * - `lenderIntent` is read only in `LibVaipakam.intentAt` (the one route,
 *   which reads `basketIntent` for a basket key) and in the LISTED pair-entry
 *   sites below. A listed site either refuses the basket key by name first
 *   (`LibBasketSlot.requirePairKey`, checked here when the entry says
 *   `refuses`), or takes its collateral from a place that can never be a
 *   basket key, which its reason states.
 * - `basketIntent` and `basketIntentLegs` are named only in
 *   `LibVaipakam.intentAt` and `BasketSlotFacet`.
 *
 * The rule keys on the compiler's syntax tree (a member access of the field on
 * the `Storage` struct), never on the text. A count change at a listed site is
 * a new read to justify.
 *
 * CLI: node contracts/script/check-intent-reads.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

/** The one route every walk reads a slot's terms through. */
export const ROUTE = 'src/libraries/LibVaipakam.sol:LibVaipakam.intentAt';

/** The one writer and reader of a basket slot's own records, besides {ROUTE}. */
export const BASKET_HOME = 'src/facets/BasketSlotFacet.sol';

const STORAGE = /^struct LibVaipakam\.Storage (storage|memory)\b/;
const PAIR_FIELD = 'lenderIntent';
const BASKET_FIELDS = new Set(['basketIntent', 'basketIntentLegs']);

const REFUSES = 'refuses the basket key by name first (LibBasketSlot.requirePairKey)';
const FROM_LOAN = "collateral read from a single-collateral loan through LibLoanCollateral, which refuses a basket";
const AFTER_ENTRY = 'reached only from a pair entry that refused the basket key first';

/**
 * Sites outside {ROUTE} that read `lenderIntent`, with the count and why.
 * `refuses: true` means the function itself must call `requirePairKey`.
 */
export const ALLOWED = [
  { site: 'src/facets/LenderIntentFacet.sol:LenderIntentFacet.setLenderIntent', reads: 2, refuses: true, reason: REFUSES },
  { site: 'src/facets/LenderIntentFacet.sol:LenderIntentFacet.cancelLenderIntent', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/LenderIntentFacet.sol:LenderIntentFacet.setLenderIntentPriority', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/LenderIntentFacet.sol:LenderIntentFacet.rollIntentLoan', reads: 1, refuses: true, reason: `${REFUSES}, on the loan's origin` },
  { site: 'src/facets/LenderIntentFacet.sol:LenderIntentFacet.recommitHeldToIntent', reads: 1, refuses: true, reason: `${REFUSES}, on the loan's origin` },
  { site: 'src/facets/OfferMatchIntentFacet.sol:OfferMatchIntentFacet.matchIntent', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/InstantMarketFacet.sol:InstantMarketFacet.setInstantSlot', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/InstantFillFacet.sol:InstantFillFacet._sizeSlot', reads: 1, reason: 'reached only from borrowInstant, which refuses the basket key by name first' },
  { site: 'src/facets/LenderAdvanceFacet.sol:LenderAdvanceFacet.setAdvanceSlot', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/LenderAdvanceFacet.sol:LenderAdvanceFacet.requireAdvanceSlotLive', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/LenderAdvanceFacet.sol:LenderAdvanceFacet._classify', reads: 1, reason: FROM_LOAN },
  { site: 'src/facets/LenderCashOutFacet.sol:LenderCashOutFacet.setBuyingSlot', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/CollateralSwapCheckFacet.sol:CollateralSwapCheckFacet.setSwapInSlot', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/CollateralSwapCheckFacet.sol:CollateralSwapCheckFacet._requireSlotAgrees', reads: 1, reason: 'reached only from swapCollateral, which refuses the basket key by name first' },
  { site: 'src/facets/IntegratorFacet.sol:IntegratorFacet.nameLenderIntentIntegrator', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/LendingBalanceFacet.sol:LendingBalanceFacet.setRelendReturns', reads: 1, refuses: true, reason: REFUSES },
  { site: 'src/facets/InstantTakeoverFacet.sol:InstantTakeoverFacet._admitTakeover', reads: 1, reason: FROM_LOAN },
  { site: 'src/libraries/LibIntentFill.sol:LibIntentFill.slotLenderValue', reads: 1, reason: AFTER_ENTRY },
  { site: 'src/libraries/LibOfferMatch.sol:LibOfferMatch.previewIntent', reads: 1, reason: 'reached only from matchIntent and IntentPreviewFacet.previewIntent, which refuse the basket key by name first' },
];

const typeOf = (n) => n?.typeDescriptions?.typeString ?? '';

/**
 * Every site in src/ naming a slot record, split by field kind, and the
 * sites that call `requirePairKey`. Pure over the ASTs.
 */
export function intentReadSites(units, { sourceText = () => undefined } = {}) {
  const pair = new Map();
  const basket = new Map();
  const refusing = new Set();
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      if (
        node.nodeType === 'FunctionCall'
        && node.expression?.nodeType === 'MemberAccess'
        && node.expression.memberName === 'requirePairKey'
      ) {
        refusing.add(`${path}:${enclosingName(ancestors)}`);
        return;
      }
      if (node.nodeType !== 'MemberAccess' || !STORAGE.test(typeOf(node.expression))) return;
      const isPair = node.memberName === PAIR_FIELD;
      if (!isPair && !BASKET_FIELDS.has(node.memberName)) return;
      const key = `${path}:${enclosingName(ancestors)}`;
      const into = isPair ? pair : basket;
      const site = into.get(key) ?? { reads: 0, lines: [] };
      site.reads += 1;
      site.lines.push(`${node.memberName}${text ? ` @${lineOf(node.src, text)}` : ''}`);
      into.set(key, site);
    });
  }
  return { pair, basket, refusing };
}

/** Problems with the sites against `allowed`. Pure. */
export function verdict({ pair, basket, refusing }, allowed = ALLOWED) {
  const problems = [];
  const listed = new Map(allowed.map((e) => [e.site, e]));
  for (const [key, site] of [...pair].sort(([a], [b]) => a.localeCompare(b))) {
    if (key === ROUTE) continue;
    const entry = listed.get(key);
    const where = site.lines.join(', ');
    if (!entry) {
      problems.push(
        `${key}: ${site.reads} read(s) of lenderIntent (${where}) — read a slot's terms through LibVaipakam.intentAt, or list a pair entry that refuses the basket key first`,
      );
    } else if (entry.reads !== site.reads) {
      problems.push(`${key}: listed with ${entry.reads} read(s), found ${site.reads} (${where}) — a changed count is a new read to justify`);
    } else if (entry.refuses && !refusing.has(key)) {
      problems.push(`${key}: listed as refusing the basket key, but calls no LibBasketSlot.requirePairKey`);
    }
  }
  for (const e of allowed) {
    if (!pair.has(e.site)) problems.push(`${e.site}: listed, but no longer reads lenderIntent — remove the entry`);
  }
  for (const [key, site] of basket) {
    if (key === ROUTE || key.startsWith(`${BASKET_HOME}:`)) continue;
    problems.push(`${key}: names a basket slot's record (${site.lines.join(', ')}) outside LibVaipakam.intentAt and BasketSlotFacet`);
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-intent-reads: unknown argument ${argv[i]}`);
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
  const sites = intentReadSites(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  if (!sites.pair.has(ROUTE)) {
    console.error(`  ✗ ${ROUTE} reads no lenderIntent among the compiled sources — the check would see nothing`);
    return 1;
  }
  const problems = verdict(sites);
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(`  ✓ slot terms are read through LibVaipakam.intentAt (${ALLOWED.length} listed pair entries)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
