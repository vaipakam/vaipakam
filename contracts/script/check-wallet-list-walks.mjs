#!/usr/bin/env node
/**
 * check-wallet-list-walks.mjs — no step that changes state walks a list kept
 * for a wallet, unless the site is LISTED below with what bounds the list.
 *
 * A list keyed by a wallet can often be made longer by somebody else: loans
 * are opened with a wallet, positions are handed to it. A liquidation, a
 * default or a repayment that walked such a list would cost as much as the
 * list is long, and could stop fitting into one transaction. So a step asks a
 * flag kept beside the list (`LibUserLoans`), or pages through it.
 *
 * The lists are read from the storage struct itself: every field of
 * `LibVaipakam.Storage` whose type maps an address to an array or to an
 * enumerable set, at any depth. A site is a function in src/ that names one of
 * them and either contains a loop or copies a whole set out (`values`).
 * External and public views are open: they are read off-chain. An internal
 * view is not, because a step may call it.
 *
 * Limits: a list handed to another function as a storage reference is seen at
 * the function that names it, not at the one that loops over it; the listed
 * reason must then say so. Inline assembly is outside what the AST shows.
 *
 * It reads the compiler's AST from the artifacts the measured-delivery guard
 * builds (`out-measured-delivery/`), like the loan-terms writer check.
 *
 * CLI: node contracts/script/check-wallet-list-walks.mjs [--out <dir>]
 */
import { fileURLToPath } from 'node:url';
import { loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk } from './check-loan-terms-writer.mjs';

const STORAGE_FILE = 'src/libraries/LibVaipakam.sol';
const LOOPS = new Set(['ForStatement', 'WhileStatement', 'DoWhileStatement']);

/** Sites that may walk a wallet's list, with what bounds it. */
export const ALLOWED = [
  {
    site: 'src/facets/BasketSlotFacet.sol:BasketSlotFacet._writeLegs',
    reason: "a basket slot's own legs, at most three",
  },
  {
    site: 'src/facets/ProfileFacet.sol:ProfileFacet.approveKeeper',
    reason: "the caller's own list, at most MAX_KEEPER_LIST_ENTRIES",
  },
  {
    site: 'src/facets/ProfileFacet.sol:ProfileFacet.revokeKeeper',
    reason: "the caller's own list, at most MAX_KEEPER_LIST_ENTRIES",
  },
  {
    site: 'src/facets/ProfileFacet.sol:ProfileFacet.latchOfferKeepersToLoan',
    reason: "the offer creator's own list, at most MAX_KEEPER_LIST_ENTRIES",
  },
  {
    site: 'src/libraries/LibBorrowing.sol:LibBorrowing.cancelPendingGathers',
    reason: "at most MAX_PENDING_PER_OWNER, and only the owner's side queues one",
  },
  {
    site: 'src/libraries/LibStandingInstructions.sol:LibStandingInstructions.cancelExitChangesOnLock',
    reason: "at most MAX_PENDING_PER_OWNER, and only the owner's side queues one",
  },
  {
    site: 'src/libraries/LibProtectedAccount.sol:LibProtectedAccount.cancelAllRows',
    reason: "the account's own queued payouts, at most MAX_OPEN_ROWS",
  },
  {
    site: 'src/libraries/LibProtectedAccount.sol:LibProtectedAccount.cancelRowsBeforeLock',
    reason: "the account's own queued payouts, at most MAX_OPEN_ROWS",
  },
  {
    site: 'src/libraries/LibDepositoryLedger.sol:LibDepositoryLedger.assets',
    reason: "a page of `limit` rows, for the depository view",
  },
  {
    site: 'src/libraries/LibLendingBalance.sol:LibLendingBalance.requireRoomForSlot',
    reason: "the owner's own active slots on one asset, at most maxSlotsPerAsset",
  },
  {
    site: 'src/libraries/LibLendingBalance.sol:LibLendingBalance.syncSlot',
    reason: "the owner's own active slots on one asset, at most maxSlotsPerAsset",
  },
  {
    site: 'src/libraries/LibRewardSanctions.sol:LibRewardSanctions.dayForfeitedFull',
    reason: "a binary search over windows only the sanctions record writes",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards.legacyWindowShareFull',
    reason: "a binary search, then only the windows the slice meets; only the sanctions record writes them",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards._retireSettledFrom',
    reason: "at most `maxSteps` rows",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards.settleLegacySlices',
    reason: "reads only the claim window (`claimWindow`, at most CLAIM_WINDOW_ENTRIES), and only the wallet's own claim runs it",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards._shareOfPoolWorklist',
    reason: "reads only the claim window (`claimWindow`, at most CLAIM_WINDOW_ENTRIES), and only the wallet's own claim runs it",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards._advanceUserCursors',
    reason: "reads only the claim window (`claimWindow`, at most CLAIM_WINDOW_ENTRIES), and only the wallet's own claim runs it",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards._userForfeitFresh',
    reason: "reads only the claim window (`claimWindow`, at most CLAIM_WINDOW_ENTRIES), and only the wallet's own claim runs it",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards._userEntriesUpperBound',
    reason: "reads only the claim window (`claimWindow`, at most CLAIM_WINDOW_ENTRIES), and only the wallet's own claim runs it",
  },
  {
    site: 'src/libraries/LibInteractionRewards.sol:LibInteractionRewards.previewForUserEntriesLegacyOnly',
    reason: "reads only the claim window (`claimWindow`, at most CLAIM_WINDOW_ENTRIES), and only the wallet's own claim runs it",
  },
];

/** Whether `type` maps an address, at any depth, to an array or a set. */
export function isWalletList(type) {
  let t = type;
  let byWallet = false;
  while (t?.nodeType === 'Mapping') {
    const key = t.keyType?.typeDescriptions?.typeString ?? t.keyType?.name;
    if (key === 'address') byWallet = true;
    t = t.valueType;
  }
  if (!byWallet || !t) return false;
  if (t.nodeType === 'ArrayTypeName') return !t.length;
  return /^struct EnumerableSet\.\w+Set$/.test(t.typeDescriptions?.typeString ?? '');
}

/** The names of the wallet lists in `LibVaipakam.Storage`. */
export function walletLists(units) {
  const names = new Set();
  for (const unit of units) {
    if (unit.absolutePath !== STORAGE_FILE) continue;
    walk(unit, (node) => {
      if (node.nodeType !== 'StructDefinition' || node.name !== 'Storage') return;
      for (const m of node.members) if (isWalletList(m.typeName)) names.add(m.name);
    });
  }
  return names;
}

/** Every walking site: `path:Contract.function` -> the lists it names. */
export function sites(units, lists = walletLists(units)) {
  const found = new Map();
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    walk(unit, (fn, ancestors) => {
      if (fn.nodeType !== 'FunctionDefinition' || !fn.body) return;
      const view = fn.stateMutability === 'view' || fn.stateMutability === 'pure';
      if (view && (fn.visibility === 'external' || fn.visibility === 'public')) return;
      const named = new Set();
      let walks = false;
      walk(fn.body, (n) => {
        if (LOOPS.has(n.nodeType)) walks = true;
        if (n.nodeType !== 'MemberAccess') return;
        if (n.memberName === 'values') walks = true;
        if (lists.has(n.memberName) && /^struct LibVaipakam\.Storage storage\b/.test(n.expression?.typeDescriptions?.typeString ?? '')) {
          named.add(n.memberName);
        }
      });
      if (!walks || named.size === 0) return;
      const contract = [...ancestors].reverse().find((a) => a.nodeType === 'ContractDefinition')?.name ?? '?';
      const site = `${path}:${contract}.${fn.name || fn.kind}`;
      found.set(site, new Set([...(found.get(site) ?? []), ...named]));
    });
  }
  return found;
}

/** Unlisted sites and listed ones that are gone. */
export function problems(units, allowed = ALLOWED) {
  const found = sites(units);
  const out = [];
  for (const [site, lists] of found) {
    if (!allowed.some((a) => a.site === site)) {
      out.push(`${site}: walks a wallet's list (${[...lists].join(', ')}) — ask a flag kept beside the list, page through it, or list the site here with what bounds it`);
    }
  }
  for (const a of allowed) {
    if (!found.has(a.site)) out.push(`${a.site}: listed, but walks no wallet's list any more — remove the entry`);
  }
  return out;
}

function main() {
  const i = process.argv.indexOf('--out');
  const outDir = i > 0 ? process.argv[i + 1] : BUILD_OUT_DIR;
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
  const lists = walletLists(units);
  if (lists.size === 0) {
    console.error(`  ✗ no wallet list found in ${STORAGE_FILE} — the check would see nothing`);
    return 1;
  }
  const bad = problems(units);
  if (bad.length) {
    for (const b of bad) console.error(`  ✗ ${b}`);
    return 1;
  }
  console.log(`  ✓ no step walks a wallet's list outside ${ALLOWED.length} listed sites (${lists.size} lists read from storage)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
