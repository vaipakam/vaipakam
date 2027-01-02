/**
 * RW-24, RW-25, RW-27, RW-33, RW-36 — the interaction-reward reads and the
 * reward legs of the shared claim flow (RB-CLAIM).
 *
 * The headline is the claim ITSELF, run as a preview: the protocol's
 * simulation entry performs the claim and always reverts, carrying what it
 * would pay in its revert data, so the figure cannot drift from what a claim
 * pays. Any other revert is the claim's own refusal, which is the preview's
 * answer too (nothing to claim, a day still waiting, the pause, the
 * sanctions screen). Only when no source can run the preview at all does the
 * page fall back to the protocol's conservative lower bound, labelled as
 * such. Rewards are usage rebates paid in VPFI; nothing here frames them as
 * yield (RL-6).
 */
import { parseAbi, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { InteractionRewardsLensFacetABI, RewardClaimFacetABI, VPFIDiscountFacetABI, VPFITokenFacetABI, ConfigFacetABI, VaultFactoryFacetABI } from '@vaipakam/contracts/abis';
import { onlyMovesOn, readPendingRewards as readPreview, type PendingRewards } from '@vaipakam/lib/rewardClaimPreview';
import type { CopyKey } from '../copy/useCopy';
import type { AtBlock } from '../tx/anchored';

type Hex = `0x${string}`;

export const REWARD_CLAIM_ABI = RewardClaimFacetABI as Abi;
const LENS = InteractionRewardsLensFacetABI as Abi;
const CONFIG = ConfigFacetABI as Abi;
const DISCOUNT = VPFIDiscountFacetABI as Abi;
const VPFI_TOKEN = VPFITokenFacetABI as Abi;
const VAULT_FACTORY = VaultFactoryFacetABI as Abi;

/** The protocol's delivery venue argument for every reward claim: Vault.
 *  The payout rule (owner decision 2026-11-19, #3805) pays every reward into
 *  the claimant's vault as free balance, whoever the claimant is; the
 *  contracts refuse the Wallet venue, open a vault for a claimant who has
 *  none, and revert a credit that cannot complete, so the reward stays
 *  claimable. Only the owner's own Withdraw reaches a wallet. The preview,
 *  the re-check and the claim all pass this (#3807). */
export const VENUE_VAULT = 2;

/** `LibAccountShape.isEoaStyle` read from an account's code: no code, or
 *  exactly an EIP-7702 delegation designator (`0xef0100` and a 20-byte
 *  address), is a person's own account; any other code is a contract. */
export function isEoaStyle(code: string | undefined): boolean {
  if (code === undefined || code === '0x' || code === '') return true;
  return code.length === 2 + 23 * 2 && code.toLowerCase().startsWith('0xef0100');
}

/** The receipt's destination line under the account's protected mode:
 *  the vault in every case; what differs is whether a later Withdraw waits
 *  the protected delay, which is stated as unknown while the mode is unread. */
export function venueLine(protectedOn: boolean | null): CopyKey {
  return protectedOn === true ? 'claim.toProtected' : protectedOn === false ? 'claim.to' : 'claim.toUnread';
}

/** The days the protocol counts from when it ends the final notice. */
export const FINAL_NOTICE_DAYS = 90;

export { onlyMovesOn, pendingFromRevert, readsPartOfEntries, revertOf } from '@vaipakam/lib/rewardClaimPreview';
export type { ClaimWindow, PendingRewards, Reverted } from '@vaipakam/lib/rewardClaimPreview';

/** The claim's preview for this app's delivery, the vault. When no source can
 *  run it the page falls back to the labelled lower bound below. */
export function readPendingRewards(client: PublicClient, diamond: Hex, account: Hex): Promise<PendingRewards> {
  return readPreview(client, diamond, account, VENUE_VAULT);
}

/** The protocol's on-chain LOWER bound (it may understate, never overstate). */
export interface LowerBound {
  amount: bigint;
  fromDay: bigint;
  toDay: bigint;
}

export async function readRewardLowerBound(client: PublicClient, diamond: Hex, account: Hex): Promise<LowerBound> {
  const [amount, fromDay, toDay] = (await client.readContract({ address: diamond, abi: LENS, functionName: 'previewInteractionRewards', args: [account] })) as readonly [
    bigint,
    bigint,
    bigint,
  ];
  return { amount, fromDay, toDay };
}

/** Reward set apart for this wallet under the sanctions rule, and whether it
 *  can be taken now. */
export interface HeldRewards {
  held: bigint;
  /** The screen's verdict: deliver (not barred: the held balance is ready),
   *  hold (a flag under observation) or confirmed (a confirmed flag). */
  decision: 'deliver' | 'hold' | 'confirmed';
}

const DECISIONS = ['deliver', 'hold', 'confirmed'] as const;

export async function readHeldRewards(client: PublicClient, diamond: Hex, account: Hex): Promise<HeldRewards> {
  const [held, status] = await Promise.all([
    client.readContract({ address: diamond, abi: LENS, functionName: 'getSanctionsHeldReward', args: [account] }) as Promise<readonly [bigint, bigint]>,
    client.readContract({ address: diamond, abi: LENS, functionName: 'getRewardSanctionsStatus', args: [account] }) as Promise<readonly [number, ...unknown[]]>,
  ]);
  const decision = DECISIONS[Number(status[0])];
  if (!decision) throw new Error(`unrecognised sanctions decision ${String(status[0])}`);
  return { held: held[0], decision };
}

/** The soonest removal estimate across the wallet's live rewards (RW-33). */
export type SoonestExpiry =
  /** The claim window is off on this chain: no date exists. */
  | { kind: 'dark' }
  /** Every live reward read; none has a removal estimate. */
  | { kind: 'none' }
  /** The earliest estimate, unix seconds; `complete` false when not every
   *  reward could be read, so a later date must not be trusted as the
   *  soonest. */
  | { kind: 'date'; at: number; complete: boolean }
  /** Not every reward could be read and none read had a date. */
  | { kind: 'incomplete' };

/** Index positions and live rewards one page reads, and the pages read at
 *  most; beyond that the check says it is incomplete. */
const PAGE_POSITIONS = 200n;
const PAGE_LIVE = 50n;
const MAX_PAGES = 10;

/** One page's answer: (soonestId, soonestExpiresAt, nextOffset, total). */
export type ExpiryPage = readonly [bigint, bigint, bigint, bigint];

/** Fold the pages read into the answer. Pure, so the rule is tested once. */
export function soonestFrom(pages: readonly ExpiryPage[], finished: boolean): SoonestExpiry {
  let at = 0n;
  for (const [, expiresAt] of pages) if (expiresAt !== 0n && (at === 0n || expiresAt < at)) at = expiresAt;
  if (at !== 0n) return { kind: 'date', at: Number(at), complete: finished };
  return finished ? { kind: 'none' } : { kind: 'incomplete' };
}

/** Every page read at ONE block, so the answer is as of one moment. */
export async function readSoonestExpiry(client: PublicClient, diamond: Hex, account: Hex): Promise<SoonestExpiry> {
  // Uncached: a refresh right after a claim must not reuse a block number
  // read before it.
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const horizon = (await client.readContract({ address: diamond, abi: CONFIG, functionName: 'getRewardClaimHorizonDays', blockNumber })) as number;
  if (Number(horizon) === 0) return { kind: 'dark' };
  const pages: ExpiryPage[] = [];
  let offset = 0n;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = (await client.readContract({
      address: diamond,
      abi: LENS,
      functionName: 'getUserSoonestRewardExpiry',
      args: [account, offset, PAGE_POSITIONS, PAGE_LIVE],
      blockNumber,
    })) as ExpiryPage;
    pages.push(page);
    const [, , next, total] = page;
    if (next >= total) return soonestFrom(pages, true);
    if (next <= offset) break;
    offset = next;
  }
  return soonestFrom(pages, false);
}

/** RW-27: whether a claim is still available after a finished claim that
 *  mined in `claimBlock`, so the remainder is offered as "claim again". Only
 *  a preview taken at that block or later counts: it describes the chain
 *  with the claim applied, so any exact answer there is a further claim.
 *  The day range is not used for this: a claim that pays from its reward
 *  entries alone names no days (0 to 0), and the entries' shared day budget
 *  can still leave a remainder. An exact zero counts too: the protocol
 *  answers zero only for a claim that makes progress (it moves past reward
 *  days that paid nothing), and refuses otherwise. The one exception is a
 *  zero that only moves the claim on to the next part of a large wallet's
 *  entries (#1787, {onlyMovesOn}): a wallet with nothing claimable anywhere
 *  would get it after every claim, so it is not offered as more remaining.
 *  Pure, so the rule is tested once. */
export function moreRemains(now: PendingRewards | null, claimBlock: bigint): boolean {
  return now?.kind === 'exact' && now.atBlock >= claimBlock && !onlyMovesOn(now);
}

/** After a claim at `claimBlock`, whether more rewards remain: true for a
 *  preview with a figure read at or after that block, false when the
 *  protocol answers that nothing is left (it cannot answer so before the
 *  claim, which had something to pay), and null when that is not known (no
 *  read, a figure read before the claim, or any other answer). */
export function remainderAfter(now: PendingRewards | null, claimBlock: bigint): boolean | null {
  if (now === null) return null;
  if (now.kind === 'none') return false;
  return moreRemains(now, claimBlock) ? true : null;
}

/** Within the final notice before the estimate (unix seconds). */
export function inFinalNotice(at: number, nowSeconds: number): boolean {
  return at - nowSeconds <= FINAL_NOTICE_DAYS * 86_400;
}

/** The fee-discount tier the protocol applies to this wallet's fees now:
 *  the public getter the fee path agrees with, so it is 0 while the wallet's
 *  fee-discount setting is off. */
export async function readEffectiveTier(client: PublicClient, diamond: Hex, account: Hex): Promise<number> {
  const [tier] = (await client.readContract({ address: diamond, abi: DISCOUNT, functionName: 'getEffectiveDiscount', args: [account] })) as readonly [number, number];
  return Number(tier);
}

export async function readVpfiToken(client: PublicClient, diamond: Hex): Promise<Hex> {
  return (await client.readContract({ address: diamond, abi: VPFI_TOKEN, functionName: 'getVPFIToken' })) as Hex;
}

/** What a reward claim's own logs record for `account`. */
export interface ClaimRecord {
  /** VPFI the claim paid (InteractionRewardsClaimed), null when no such log. */
  paid: bigint | null;
  /** Of it, VPFI credited to the vault (RewardDeliveredToVault). */
  toVault: bigint;
}

const CLAIM_EVENTS = parseAbi([
  'event InteractionRewardsClaimed(address indexed user, uint256 fromDay, uint256 toDay, uint256 amount)',
  'event RewardDeliveredToVault(address indexed user, uint256 amount, uint256 claimDayId)',
]);

export function claimRecord(logs: readonly Log[], diamond: Hex, account: Hex): ClaimRecord {
  let paid: bigint | null = null;
  let toVault = 0n;
  for (const l of parseEventLogs({ abi: CLAIM_EVENTS, logs: [...logs], strict: false })) {
    if (l.address.toLowerCase() !== diamond.toLowerCase()) continue;
    if (l.args.user?.toLowerCase() !== account.toLowerCase()) continue;
    if (l.eventName === 'InteractionRewardsClaimed') paid = (paid ?? 0n) + (l.args.amount ?? 0n);
    else toVault += l.args.amount ?? 0n;
  }
  return { paid, toVault };
}

const TRANSFER = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);

/** The wallet's and the vault's VPFI arrivals inside ONE transaction, from
 *  the token's own Transfer logs in its receipt. Transaction-local, so
 *  another transfer in the same block cannot be mistaken for the claim's.
 *  `vault` is the account's vault address (none: the zero address). */
export function vpfiArrivals(logs: readonly Log[], token: Hex, account: Hex, vault: Hex): { wallet: bigint; vault: bigint } {
  let wallet = 0n;
  let toVault = 0n;
  const zero = '0x0000000000000000000000000000000000000000';
  for (const l of parseEventLogs({ abi: TRANSFER, logs: [...logs], strict: false })) {
    if (l.address.toLowerCase() !== token.toLowerCase()) continue;
    const to = l.args.to?.toLowerCase();
    const value = l.args.value ?? 0n;
    if (to === account.toLowerCase()) wallet += value;
    else if (vault.toLowerCase() !== zero && to === vault.toLowerCase()) toVault += value;
  }
  return { wallet, vault: toVault };
}

/** The account's vault address at a block (the zero address: none). */
export async function readVaultAddress(client: PublicClient, diamond: Hex, account: Hex, at: AtBlock): Promise<Hex> {
  return (await client.readContract({ address: diamond, abi: VAULT_FACTORY, functionName: 'getUserVaultAddress', args: [account], ...at })) as Hex;
}

/** Where a claim's payment landed, from the VPFI the claim's own
 *  transaction delivered to the wallet and to the vault. `done` only when
 *  those arrivals add up to exactly what the claim logged it paid; any other
 *  total leaves the destination `unknown` rather than inferring one. The
 *  place is read from the arrivals rather than from the claim's own events,
 *  so a delivery the protocol redirects (a protected wallet credited in its
 *  vault) is described where the VPFI actually went. Pure, so the rule is
 *  tested once. */
export function deliveryOutcome(paid: bigint, toWallet: bigint, toVault: bigint): { where: 'vault' | 'wallet' | 'split' | 'unknown'; verdict: 'done' | 'unknown' } {
  if (toWallet + toVault !== paid) return { where: 'unknown', verdict: 'unknown' };
  return { where: toWallet === 0n ? 'vault' : toVault === 0n ? 'wallet' : 'split', verdict: 'done' };
}
