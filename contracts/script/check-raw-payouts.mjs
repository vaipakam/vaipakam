#!/usr/bin/env node
/**
 * check-raw-payouts.mjs — the Diamond pays users only through the outflow
 * policy or the delivery helper (#3710 §3.8, #3568).
 *
 * The protected-payout rule: no route pays the wallet of a protected account
 * except through the outflow policy (`VaultOutflowFacet`, reached through
 * `LibVaultOutflow`) or `LibDelivery` (whose credit-if-protected step pays a
 * protected account into its vault). A token or native-value transfer written
 * anywhere else in the Diamond's code would skip both, so this check fails on
 * any such transfer in src/facets/ or src/libraries/ that is not LISTED below
 * with its reason. Every listed site goes to a protocol contract, the keeper,
 * or back to the caller as the refund of its own unspent fee.
 *
 * A transfer is, as the compiler resolved it:
 *   - a call of a member named transfer, safeTransfer, transferFrom,
 *     safeTransferFrom or safeBatchTransferFrom (an ERC-20, ERC-721 or
 *     ERC-1155 move, or a native `transfer`);
 *   - a call carrying a `value` option (a native payment); and
 *   - the `.selector` of such a member, or the member passed to
 *     `abi.encodeCall` (a transfer encoded for a low-level call).
 *
 * Each listed site is keyed by file, contract and function with its count, so
 * a second transfer added to a listed function fails as well, and a listed
 * site that no longer transfers fails too. It reads the same AST artifacts as
 * the loan-terms writer check.
 *
 * It also holds the one way home of a listed lot ({lotReturns}): the vault's
 * `bringBackLot` is called in one function, which settles what the vault's
 * owner is owed of the lot in the same step.
 *
 * CLI: node contracts/script/check-raw-payouts.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

/** The two places a user payout may be made, and the policy's library door. */
export const HOMES = new Set([
  'src/facets/VaultOutflowFacet.sol',
  'src/libraries/LibVaultOutflow.sol',
  'src/libraries/LibDelivery.sol',
]);

const SCOPE = /^src\/(facets|libraries)\//;
const NAMES = new Set(['transfer', 'safeTransfer', 'transferFrom', 'safeTransferFrom', 'safeBatchTransferFrom']);

const CALLER_REFUND = 'Refunds the caller its own unspent fee, sent with this call; not a payout of anything the protocol holds for anyone.';
const MESSENGER_FEE = 'Pays the cross-chain messenger (a protocol contract) its fee for a send.';

/** The sites outside {HOMES} that may transfer, with why. */
export const ALLOWED = [
  { site: 'src/facets/RewardReporterFacet.sol:RewardReporterFacet.closeDay', count: 2, reason: `${MESSENGER_FEE} ${CALLER_REFUND}` },
  { site: 'src/facets/TreasuryFacet.sol:TreasuryFacet.remitBuyback', count: 2, reason: `${MESSENGER_FEE} ${CALLER_REFUND}` },
  { site: 'src/facets/ProtocolBroadcastFacet.sol:ProtocolBroadcastFacet.deliverTierPush', count: 1, reason: CALLER_REFUND },
  { site: 'src/facets/ProtocolBroadcastFacet.sol:ProtocolBroadcastFacet._deliverLane', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/ProtocolBroadcastFacet.sol:ProtocolBroadcastFacet.broadcastTierTableVersionTo', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/ProtocolBroadcastFacet.sol:ProtocolBroadcastFacet.withdrawBudget', count: 1, reason: 'Admin withdrawal of the protocol broadcast budget (native gas the protocol funded itself), to an address the admin names; no user funds.' },
  { site: 'src/facets/RewardBroadcastFacet.sol:RewardBroadcastFacet.broadcastGlobal', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RewardBroadcastFacet.sol:RewardBroadcastFacet.broadcastGlobalTo', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RewardRemittanceFacet.sol:RewardRemittanceFacet.remitRewardBudget', count: 1, reason: CALLER_REFUND },
  { site: 'src/facets/RewardRemittanceFacet.sol:RewardRemittanceFacet.sendRemitAck', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RepatriationFacet.sol:RepatriationFacet.sendStrandedReturn', count: 2, reason: `Returns stranded VPFI to the cross-chain return sender (a protocol contract on the reward mesh), not to a user wallet. ${MESSENGER_FEE}` },
  { site: 'src/facets/RepatriationFacet.sol:RepatriationFacet.sendRepatriationInstruction', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RepatriationFacet.sol:RepatriationFacet.requestRepatriationCancel', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RepatriationFacet.sol:RepatriationFacet.executeRepatriation', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RepatriationFacet.sol:RepatriationFacet.sendRepatriationCancelAck', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RepatriationFacet.sol:RepatriationFacet.sendRetiredSurplusReturn', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RepatriationFacet.sol:RepatriationFacet._dispatchUntypedReturn', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RewardCommitmentFacet.sol:RewardCommitmentFacet.sendCommitmentReport', count: 1, reason: MESSENGER_FEE },
  { site: 'src/facets/RewardCommitmentFacet.sol:RewardCommitmentFacet.quoteZeroedDayCompensation', count: 1, reason: MESSENGER_FEE },
  { site: 'src/libraries/LibKeeperReward.sol:LibKeeperReward._safeTransfer', count: 1, reason: 'The keeper reward, paid to the keeper that ran the step from the keeper budget; no user funds.' },
  { site: 'src/libraries/LibServiceCapacity.sol:LibServiceCapacity._chargeArmingFee', count: 1, reason: 'Pulls an operator\'s arming fee INTO the Diamond.' },
  { site: 'src/libraries/LibServiceCapacity.sol:LibServiceCapacity._pull', count: 1, reason: 'Moves an operator\'s own capacity deposit between the operator and its escrow; operator funds under the capacity rules, measured.' },
  { site: 'src/libraries/LibRewardCustody.sol:LibRewardCustody.relocateToHolderUncredited', count: 1, reason: 'To the reward custody holder (a protocol contract).' },
  { site: 'src/libraries/LibRewardCustody.sol:LibRewardCustody.pullFromCaller', count: 1, reason: 'Pulls a funder\'s VPFI INTO the reward custody holder.' },
  { site: 'src/libraries/LibRewardRemitDispatch.sol:LibRewardRemitDispatch.dispatchRemitTail', count: 2, reason: `${MESSENGER_FEE} ${CALLER_REFUND}` },
  { site: 'src/libraries/LibVaultArrival.sol:LibVaultArrival.heldNFT', count: 2, reason: 'An NFT the Diamond holds into its owner\'s own VAULT, checked to be that owner\'s vault and booked in the same step (#2624; the consolidation leg); never a wallet.' },
  { site: 'src/libraries/LibVpfiRecycle.sol:LibVpfiRecycle.debitRepatriationSurplus', count: 1, reason: 'Releases recycled VPFI to a protocol destination (the reward pool or the return transport), on the pre-custody path.' },
];

const typeOf = (n) => n?.typeDescriptions?.typeString ?? '';

/** What `node` is, when it is a transfer; undefined otherwise. */
export function transferKind(node) {
  if (node.nodeType === 'FunctionCall') {
    const e = node.expression;
    if (e?.nodeType === 'MemberAccess' && NAMES.has(e.memberName)) return `${e.memberName}()`;
    if (e?.nodeType === 'FunctionCallOptions' && (e.names ?? []).includes('value')) return 'native value';
    const first = node.arguments?.[0];
    if (
      e?.nodeType === 'MemberAccess' && e.memberName === 'encodeCall' && e.expression?.name === 'abi'
        && first?.nodeType === 'MemberAccess' && NAMES.has(first.memberName)
    ) return `encodeCall(${first.memberName})`;
    return undefined;
  }
  if (node.nodeType === 'MemberAccess' && node.memberName === 'selector') {
    const inner = node.expression;
    if (inner?.nodeType === 'MemberAccess' && NAMES.has(inner.memberName)) return `${inner.memberName}.selector`;
  }
  return undefined;
}

/** Every transfer in the Diamond's code outside {HOMES}. Pure. */
export function transferSites(units, { sourceText = () => undefined } = {}) {
  const sites = new Map();
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !SCOPE.test(path) || HOMES.has(path)) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      const label = transferKind(node);
      if (!label) return;
      // A member call nested in its own options node is counted once.
      const key = `${path}:${enclosingName(ancestors)}`;
      const site = sites.get(key) ?? { count: 0, refs: [] };
      site.count += 1;
      site.refs.push({ label, line: lineOf(node.src, text) });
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
      problems.push(`${key}: ${site.count} raw transfer(s) outside the outflow policy and LibDelivery (${where}) — pay through LibVaultOutflow or LibDelivery, or list the site with its reason`);
    } else if (entry.count !== site.count) {
      problems.push(`${key}: listed with ${entry.count} transfer(s), found ${site.count} (${where}) — a changed count is a new transfer to justify`);
    }
  }
  for (const e of allowed) {
    if (!sites.has(e.site)) problems.push(`${e.site}: listed, but transfers nothing any more — remove the entry`);
  }
  return problems;
}

/** An expression that reads `address(this)`. */
const isSelf = (n) =>
  n?.nodeType === 'FunctionCall' && n.kind === 'typeConversion' && typeOf(n) === 'address'
    && n.arguments?.[0]?.nodeType === 'Identifier' && n.arguments[0].name === 'this';

/**
 * The Diamond never takes an NFT from a wallet: its owner sends it to its own
 * vault (VLT-081). Every NFT transfer in the Diamond's code names
 * `address(this)` as the one it comes from, whatever the site. A transfer
 * built as calldata cannot be read here, so none may be built for an NFT.
 */
export function nftTakings(units, { sourceText = () => undefined } = {}) {
  const problems = [];
  const isNft = (n) => /contract IERC(721|1155)\b/.test(typeOf(n)) || /^type\(contract IERC(721|1155)\)/.test(typeOf(n));
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !SCOPE.test(path)) continue;
    walk(unit, (node, ancestors) => {
      if (!(node.nodeType === 'MemberAccess' && NAMES.has(node.memberName) && isNft(node.expression))) return;
      const call = ancestors.at(-1);
      const direct = call?.nodeType === 'FunctionCall' && call.expression === node;
      if (direct && isSelf(call.arguments?.[0])) return;
      const line = lineOf(node.src, sourceText(path));
      problems.push(
        `${path}:${enclosingName(ancestors)}${line ? ` @${line}` : ''}: an NFT transfer that does not come from the Diamond itself. No step takes an NFT from a wallet`,
      );
    });
  }
  return problems;
}

/** The one function that calls the vault's `bringBackLot`. */
export const LOT_HOME = 'src/facets/VaultDepositoryFacet.sol:VaultDepositoryFacet._bringLotHome';

/**
 * A listed lot its token kept comes home in one place, {LOT_HOME}, which also
 * credits the vault's owner the units whose lien had ended. A second caller
 * would bring the lot home and leave those units nobody's to withdraw. Any
 * mention of the member counts: a call, a selector, an encoded call. Reads the
 * Diamond's code (the vault's own is the function itself). Pure.
 */
export function lotReturns(units) {
  const problems = [];
  let home = 0;
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !SCOPE.test(path)) continue;
    walk(unit, (node, ancestors) => {
      if (node.nodeType !== 'MemberAccess' || node.memberName !== 'bringBackLot') return;
      const site = `${path}:${enclosingName(ancestors)}`;
      if (site === LOT_HOME) home += 1;
      else problems.push(`${site}: reaches the vault's bringBackLot. Ask LibListingEscrow, which goes through ${LOT_HOME}`);
    });
  }
  if (home !== 1) problems.push(`${LOT_HOME}: expected one call of the vault's bringBackLot, found ${home}`);
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-raw-payouts: unknown argument ${argv[i]}`);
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
  for (const h of HOMES) {
    if (!units.some((u) => u.absolutePath === h)) {
      console.error(`  ✗ ${h} is not among the compiled sources — the check would see nothing`);
      return 1;
    }
  }
  const sites = transferSites(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  const problems = [...verdict(sites), ...nftTakings(units), ...lotReturns(units)];
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const total = [...sites.values()].reduce((n, s) => n + s.count, 0);
  console.log(`  ✓ the Diamond moves value only through the outflow policy and LibDelivery, or at a listed site (${sites.size} listed, ${total} transfers), takes no NFT from a wallet, and brings a listed lot home in one place`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
