#!/usr/bin/env node
/**
 * check-holder-step-reasons.mjs — the exempt outflow reasons stay with the
 * steps the platform forces (#4211).
 *
 * The rule lives in ONE place, `LibHolderStepGuard`, asked by the vault
 * outflow policy host for every outflow and every grant: a movement that
 * leaves a vault and names a loan whose borrower side that vault's owner
 * holds waits out the newly-held period and is refused while the account is
 * locked, unless its class returns the value to the owner's own side or its
 * reason is on the guard's ONE closed list of exempt reasons. The shape
 * covers every route, new ones included, so this check does not list the
 * holder's routes. It holds the exemptions instead, from the compiler's AST:
 *
 *   1. each exempt reason is named only in the files of the forced steps
 *      allowed to carry it (EXEMPT below; a library's helper that bakes an
 *      exempt reason in counts at the file that calls the helper);
 *   2. the guard's lists (`isForced`, `isLienDraw`, `isNoLoan`, and the one
 *      reason `_namesOffer` reads) are exactly this check's sets, so a reason
 *      added to the guard without a line here fails, and the reverse;
 *   3. a lien-release credit (`LibLienDraw.credit`), which lets a reserve
 *      draw, a parked leg's release or a rental's return pass, is written
 *      only by the hosts that release such a lien or settle the return in
 *      the same step;
 *   4. a movement into the Diamond with a literal zero `ref` appears only in
 *      the no-loan sites (the perk), and no grant passes a literal zero `ref`;
 *   5. the policy host still asks the guard: `checkOutflow` in its outflow
 *      body, `checkGrant` in its grant;
 *   6. a step that acts for a party other than its caller
 *      (`LibReentrancyGuard.actFor`, #4973) is one of the named entries, each
 *      of which has checked that party's authority first;
 *   7. a balance already in a vault is taken (a lien or reserve opened or
 *      raised, an outflow to the platform) only at a place that names its
 *      step, which then draws on the owner's own balance, or the reason it is
 *      not free vault money (`lib/vault-takings.mjs`, where the places are).
 *
 * A reason not on the lists (HOLDER_PAYMENT, HOLDER_SALE, REPAYMENT without a
 * credit, ...) needs nothing here: the guard judges it by shape.
 *
 * CLI: node contracts/script/check-holder-step-reasons.mjs [--out <dir>]
 * (reads the AST artifacts check-measured-delivery.mjs builds).
 */
import { fileURLToPath } from 'node:url';
import { basename } from 'node:path';
import { loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName } from './check-loan-terms-writer.mjs';
import { ANSWERS, scanTakings, takingProblems } from './lib/vault-takings.mjs';

/**
 * Each reason the guard exempts, and the files allowed to name it: the steps
 * the platform forces (or that pay no party of the loan), and INCENTIVE, the
 * accept's matcher cut, whose `ref` names an offer, not a loan.
 */
export const EXEMPT = {
  LIQUIDATION: [
    'RiskDiscountedLiquidationFacet.sol',
    'RiskMatchLiquidationFacet.sol',
    'FallbackMatchLegFacet.sol',
    'DefaultedFacet.sol',
    'ForcedSaleFacet.sol',
    // #4537 C1 — a basket loan's close-out sale (closing kinds only).
    'BasketSaleFacet.sol',
    'BasketReduceSaleFacet.sol',
    // #4537 C3 — a basket loan's periodic interest sale (forced, keeper-run).
    'BasketOpenSaleFacet.sol',
    // #3640 — the last sale of a loan whose price source ended: past the
    // grace period, at the platform's own price, open to anyone.
    'LastSaleFacet.sol',
    // #3334 — the falling-price sale of an overdue loan's NFT: in the grace
    // period, at the platform's own price, open to anyone once it has started.
    'GraceNftSaleFacet.sol',
    // #3268 — the internal match's principal leg (payMatchedLeg) moved here.
    'SettlementLegFacet.sol',
  ],
  DEFAULT_TRANSFER: [
    'FallbackCustodyFacet.sol',
    'SettlementLegFacet.sol',
    // #4537 C4 — a basket loan's in-kind close-out: the lender's slice of a
    // leg moves out of the borrower vault, as the single-asset fallback slice
    // does (SettlementLegFacet.fallbackSliceMove).
    'BasketInKindFacet.sol',
  ],
  SWAP: ['FallbackCustodyFacet.sol'],
  CLAIM: [
    'ClaimFacet.sol',
    // The two terminal claims' payouts, one part at a time, reached only from
    // ClaimFacet's screened entries (self-only).
    'ClaimPartsFacet.sol',
  ],
  SELLER_CLAIM: ['SellerClaimFacet.sol'],
  RENTAL: [
    'RepayPeriodicFacet.sol',
    // A rental's default moves its rent there (payDefaultedRentOrPark, self-only).
    'SettlementLegFacet.sol',
  ],
  CLAWBACK: ['RecoveryClawbackFacet.sol'],
  RECOVERY_SWEEP: ['RecoveryClawbackFacet.sol'],
  CONSOLIDATION: [
    'LibConsolidation.sol',
    // #4537 part B — a basket loan's part of that consolidation: each leg
    // follows the borrower position under its lien, moved by the lien host,
    // which only LibConsolidation's collateral step self-calls.
    'CollateralLienFacet.sol',
  ],
  RECYCLE: ['LibFeeEntitlement.sol', 'LibNotificationFee.sol', 'PerkFacet.sol'],
  INCENTIVE: ['OfferAcceptFeeFacet.sol'],
  // The treasury's share of a step, paid only to the treasury: the step's own
  // payment is what the guard judges.
  FEE: ['TreasuryFeeFacet.sol'],
};

/** The guard's lists, by function, as this check expects them. */
export const GUARD_LISTS = {
  isForced: [
    'LIQUIDATION',
    'DEFAULT_TRANSFER',
    'SWAP',
    'CLAIM',
    'SELLER_CLAIM',
    'RENTAL',
    'CLAWBACK',
    'RECOVERY_SWEEP',
    'CONSOLIDATION',
    'RECYCLE',
    'FEE',
  ],
  isLienDraw: ['STANDING_INSTRUCTION', 'REPAYMENT'],
  isNoLoan: ['RECYCLE'],
  _namesOffer: ['INCENTIVE'],
};

export const GUARD_FILE = 'src/libraries/LibHolderStepGuard.sol';

/** Files whose naming of a reason is a definition, not a movement. */
export const DEFINERS = new Set(['VaultOutflowTypes.sol', 'LibHolderStepGuard.sol', 'LibVaultOutflow.sol']);

/** LibVaultOutflow helpers that bake an exempt reason in. */
export const HELPERS = { toConsolidatedHolder: 'CONSOLIDATION', toSellerClaim: 'SELLER_CLAIM' };

/** Who may write a lien-release credit (a reserve or parked leg released, or a rental's return, #4211). */
export const CREDITORS = ['StandingInstructionFacet.sol', 'StandingInstructionStepFacet.sol', 'AutoExtendChargeFacet.sol', 'SettlementLegFacet.sol'];

/** The Diamond-bound helpers and the grant, and where their `ref` argument sits. */
export const REF_ARG = { toDiamond: 5, toDiamondERC20: 3, toDiamondExact: 3, tryToDiamond: 3, grant: 7 };
export const ZERO_REF_ALLOWED = {
  toDiamond: ['PerkFacet.sol'],
  toDiamondERC20: ['PerkFacet.sol'],
  toDiamondExact: [],
  tryToDiamond: [],
  grant: [],
};

export const ENFORCERS = [
  { site: 'src/facets/VaultOutflowFacet.sol:VaultOutflowFacet._outflow', call: 'checkOutflow' },
  { site: 'src/facets/VaultOutflowFacet.sol:VaultOutflowFacet.vaultGrant', call: 'checkGrant' },
];

/** The entries that may name the party a step acts for (#4973). */
export const ACTOR_NAMERS = [
  'src/facets/ClaimFacet.sol:ClaimFacet.runClaim',
  'src/facets/SafetyStepFacet.sol:SafetyStepFacet.runSafetyAddCollateral',
  'src/facets/SafetyStepFacet.sol:SafetyStepFacet.runSafetyClaim',
  'src/facets/SafetyStepFacet.sol:SafetyStepFacet.runSafetyCosignPayout',
  'src/facets/SafetyStepFacet.sol:SafetyStepFacet.runSafetyCancelPayout',
];

const isLib = (e, name) => e?.nodeType === 'Identifier' && e.name === name;

/** What the units name, per file and per guard function. Pure. */
export function scan(units) {
  const out = {
    reasons: [], // { file, member, at }
    credits: [], // { file, at }
    zeroRefs: [], // { file, helper, at }
    actorNamers: [], // at
    guard: {}, // fn -> Set(member)
    guardCalls: new Map(), // site -> Set(member)
  };
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    const file = basename(path);
    walk(unit, (node, ancestors) => {
      const at = `${path}:${enclosingName(ancestors)}`;
      if (node.nodeType === 'MemberAccess') {
        const e = node.expression;
        if (isLib(e, 'OutflowReason')) {
          if (path === GUARD_FILE) {
            const fn = enclosingName(ancestors).split('.')[1];
            (out.guard[fn] ??= new Set()).add(node.memberName);
          } else if (!DEFINERS.has(file)) {
            out.reasons.push({ file, member: node.memberName, at });
          }
        } else if (isLib(e, 'LibVaultOutflow') && HELPERS[node.memberName] && !DEFINERS.has(file)) {
          out.reasons.push({ file, member: HELPERS[node.memberName], at: `${at} (via ${node.memberName})` });
        } else if (isLib(e, 'LibLienDraw') && node.memberName === 'credit') {
          out.credits.push({ file, at });
        } else if (isLib(e, 'LibReentrancyGuard') && node.memberName === 'actFor') {
          out.actorNamers.push(at);
        } else if (isLib(e, 'LibHolderStepGuard')) {
          if (!out.guardCalls.has(at)) out.guardCalls.set(at, new Set());
          out.guardCalls.get(at).add(node.memberName);
        }
        return;
      }
      if (node.nodeType === 'FunctionCall') {
        const callee = node.expression;
        if (callee?.nodeType !== 'MemberAccess' || !isLib(callee.expression, 'LibVaultOutflow')) return;
        const idx = REF_ARG[callee.memberName];
        if (idx === undefined) return;
        const arg = node.arguments?.[idx];
        if (arg?.nodeType === 'Literal' && arg.kind === 'number' && Number(arg.value) === 0) {
          out.zeroRefs.push({ file, helper: callee.memberName, at });
        }
      }
    });
  }
  return out;
}

const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** Problems with `found`. Pure. */
export function verdict(found) {
  const problems = [];
  for (const r of found.reasons) {
    const allowed = EXEMPT[r.member];
    if (allowed && !allowed.includes(r.file)) {
      problems.push(
        `${r.at}: names OutflowReason.${r.member}, which the holder-step guard exempts; only ${allowed.join(', ')} may — a route the holder chooses must move under a reason the guard judges`,
      );
    }
  }
  for (const [fn, want] of Object.entries(GUARD_LISTS)) {
    const got = [...(found.guard[fn] ?? [])];
    if (!same(got, want)) {
      problems.push(
        `${GUARD_FILE}: ${fn} names {${got.sort().join(', ')}}, this check expects {${[...want].sort().join(', ')}} — change both together, with the files allowed`,
      );
    }
  }
  for (const c of found.credits) {
    if (!CREDITORS.includes(c.file)) {
      problems.push(`${c.at}: writes a lien-release credit — only ${CREDITORS.join(', ')} release a lien or settle a rental return in the same step`);
    }
  }
  for (const at of found.actorNamers) {
    if (!ACTOR_NAMERS.includes(at)) {
      problems.push(`${at}: names the party a step acts for — only ${ACTOR_NAMERS.join(', ')} do, after checking that party's authority`);
    }
  }
  for (const z of found.zeroRefs) {
    if (!ZERO_REF_ALLOWED[z.helper].includes(z.file)) {
      problems.push(`${z.at}: LibVaultOutflow.${z.helper} with ref 0 — a movement that concerns a loan must name it`);
    }
  }
  for (const e of ENFORCERS) {
    if (!found.guardCalls.get(e.site)?.has(e.call)) {
      problems.push(`${e.site}: no longer asks LibHolderStepGuard.${e.call} — the guard has no host`);
    }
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
  const units = [...build.units.values()];
  const problems = [...verdict(scan(units)), ...takingProblems(scanTakings(units))];
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(
    `  ✓ the ${Object.keys(EXEMPT).length} exempt reasons stay with their forced steps, the guard's lists match, and the policy asks the guard; ${Object.keys(ANSWERS).length} places that take vault money each name their step or their reason`,
  );
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
