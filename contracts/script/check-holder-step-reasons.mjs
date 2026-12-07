#!/usr/bin/env node
/**
 * check-holder-step-reasons.mjs — every route a loan's borrower side holder
 * chooses that pays the lender's side from a vault carries a guarded reason
 * (#4211).
 *
 * The rule: a step at the holder's own choice that pays the lender's side
 * from the holder's vault, from its free balance or by selling the loan's
 * collateral, waits out the newly-held period and is refused while the
 * account is locked. It is enforced in ONE place, the vault outflow policy
 * host (`VaultOutflowFacet`), for the outflow reasons `LibHolderStepGuard`
 * names (HOLDER_PAYMENT, HOLDER_SALE) and for the order-taker grant. A route
 * that moved the same money under another reason would skip the guard, so
 * this check holds, from the compiler's AST:
 *
 *   1. each ROUTE below names its guarded reason (or the order-taker grant)
 *      at least once, and names no other `OutflowReason` member;
 *   2. the policy host still asks the guard (`LibHolderStepGuard.enforce`)
 *      in its outflow body and in its grant.
 *
 * The exit instruction's runs reach the two swap-to-repay bodies through
 * their instruction entries, so the swap routes cover them. A reserve draw
 * (the renewal's reserve part, a standing instruction's legs) carries its own
 * reason on purpose: a reserve is wallet-funded and never waits.
 *
 * CLI: node contracts/script/check-holder-step-reasons.mjs [--out <dir>]
 * (reads the AST artifacts check-measured-delivery.mjs builds).
 */
import { fileURLToPath } from 'node:url';
import { loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName } from './check-loan-terms-writer.mjs';

export const GUARDED = new Set(['HOLDER_PAYMENT', 'HOLDER_SALE']);

/** The routes, by `<path>:<Contract>.<function>`, and what each must name. */
export const ROUTES = [
  { site: 'src/facets/VaultRepayFacet.sol:VaultRepayFacet.payRepaymentFromVault', needs: 'HOLDER_PAYMENT' },
  { site: 'src/facets/VaultRepayFacet.sol:VaultRepayFacet.payPartialFromVault', needs: 'HOLDER_PAYMENT' },
  { site: 'src/facets/AutoExtendChargeFacet.sol:AutoExtendChargeFacet._drawFromHolder', needs: 'HOLDER_PAYMENT' },
  { site: 'src/facets/SwapToRepayFacet.sol:SwapToRepayFacet._swapToRepayFull', needs: 'HOLDER_SALE' },
  { site: 'src/facets/SwapToRepayPartialFacet.sol:SwapToRepayPartialFacet._swapToRepayPartial', needs: 'HOLDER_SALE' },
  {
    site: 'src/libraries/LibSwapToRepayIntentSettlement.sol:LibSwapToRepayIntentSettlement.preInteractionImpl',
    needs: 'OrderTaker',
  },
];

/** Where the policy host must ask the guard. */
export const ENFORCERS = [
  'src/facets/VaultOutflowFacet.sol:VaultOutflowFacet._outflow',
  'src/facets/VaultOutflowFacet.sol:VaultOutflowFacet.vaultGrant',
];

/** Per site: the OutflowReason members, order-taker grants and guard calls it names. Pure. */
export function scan(units) {
  const sites = new Map();
  const at = (key) => {
    if (!sites.has(key)) sites.set(key, { reasons: [], orderTaker: 0, enforce: 0 });
    return sites.get(key);
  };
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    walk(unit, (node, ancestors) => {
      if (node.nodeType === 'FunctionDefinition') {
        at(`${path}:${enclosingName([...ancestors, node])}`);
        return;
      }
      if (node.nodeType !== 'MemberAccess') return;
      const e = node.expression;
      const key = `${path}:${enclosingName(ancestors)}`;
      if (e?.nodeType === 'Identifier' && e.name === 'OutflowReason') at(key).reasons.push(node.memberName);
      else if (node.memberName === 'OrderTaker' && e?.nodeType === 'MemberAccess' && e.memberName === 'GrantClass') {
        at(key).orderTaker += 1;
      } else if (node.memberName === 'enforce' && e?.nodeType === 'Identifier' && e.name === 'LibHolderStepGuard') {
        at(key).enforce += 1;
      }
    });
  }
  return sites;
}

/** Problems with `sites`. Pure. */
export function verdict(sites, routes = ROUTES, enforcers = ENFORCERS) {
  const problems = [];
  for (const r of routes) {
    const s = sites.get(r.site);
    if (!s) {
      problems.push(`${r.site}: route not found — renamed or moved? Update ROUTES with the route's new home`);
      continue;
    }
    if (r.needs === 'OrderTaker') {
      if (s.orderTaker === 0) problems.push(`${r.site}: no order-taker grant any more — the limit-order lot must leave by the guarded grant`);
    } else if (!s.reasons.includes(r.needs)) {
      problems.push(`${r.site}: never names OutflowReason.${r.needs} — its outflow would skip the holder-step guard`);
    }
    for (const m of s.reasons) {
      if (!GUARDED.has(m)) problems.push(`${r.site}: names OutflowReason.${m} — a holder-chosen route pays only under a guarded reason`);
    }
  }
  for (const e of enforcers) {
    if (!(sites.get(e)?.enforce > 0)) problems.push(`${e}: no longer asks LibHolderStepGuard.enforce — the guard has no host`);
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-holder-step-reasons: unknown argument ${argv[i]}`);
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
  const problems = verdict(scan([...build.units.values()]));
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(`  ✓ every holder-chosen route pays under a guarded reason (${ROUTES.length} routes), and the policy asks the guard`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
