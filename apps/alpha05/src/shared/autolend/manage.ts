/**
 * #3624 part 2 — managing one Auto-lend: add money, take back money that is
 * not lent, and stop. Everything here is pure or a read; the panel's review
 * and flow build on it.
 *
 * The protocol's rule, which each review states before anything is signed:
 * - adding money (`addLendingBalance`, #3811) sets it aside in the account's
 *   one lending balance for the lending asset, which every Auto-lend offer
 *   on that asset lends from. Money already free in the vault is taken
 *   first, then the rest from the wallet. This screen offers it on a running
 *   instruction, with both assets and the protocol not paused, states the
 *   two parts, and asks an approval of exactly the wallet's part;
 * - taking money back (`withdrawLendingBalance`) reaches only the money set
 *   aside and not lent, for the whole lending asset: it leaves every offer on
 *   the asset less to lend. Money lent out comes back when each loan is
 *   repaid, as a claim or lent again. A paused asset does not stop it; a
 *   paused protocol does, until the pause's escape route opens. The money
 *   then goes through the protocol's one Withdraw, exactly as a vault
 *   withdrawal does (`ownWithdrawal.ts`): paid at once, or queued for a
 *   protected account's delay or the platform's withdrawal limit. A locked
 *   account's stays in its vault, free;
 * - stopping (`cancelLenderIntent`) ends new loans at once. Open loans run
 *   to their end and are paid as usual. The money not lent stays set aside
 *   and can be taken back at any time; the stop can take it back in the same
 *   transaction, through the protocol's batch entry. A paused protocol stops
 *   only the take-back, and never the stop.
 */
import { erc20Abi, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { VaultPayoutFacetABI } from '@vaipakam/contracts/abis';
import { readIntentGates } from '../offers/intents';
import { readWithdrawExit, type WithdrawExit } from '../protection/ownWithdrawal';
import { readProtection, type Protection } from '../protection/payout';
import { batchCall } from '../tx/batch';
import { addSplit, readVaultSpendable } from '../vault/spendable';
import { lendingBalanceArgs } from '@vaipakam/lib/vaultFundingCommitment';
import type { VaultProof } from '../post/vaultCommit';
import { readAssetPause, type AssetPause } from '../governance/assetPause';
import { BALANCE, INTENT, INTENT_VIEW, readIntent, type IntentRecord } from './autoLend';
import type { RenewalTerms } from './renewal';

type Hex = `0x${string}`;

const PAYOUT = VaultPayoutFacetABI as Abi;
const DAY = 86_400n;

export type ManageKind = 'add' | 'takeBack' | 'stop';

/** One Auto-lend setting: the pair and its slot (#3626). */
export interface ManagePair {
  collateral: Hex;
  slot: number;
}

/** One management step as confirmed: the lending asset, the setting it acts
 *  on, and the amount added or taken back (for a stop, what it takes back
 *  with it: 0 leaves the money set aside). Stopping acts on a setting. Adding
 *  and taking back act on the asset's one lending balance, so they also run
 *  with no setting: money left set aside after the last setting on the asset
 *  was stopped is never out of reach (#4096), and an asset's card adds for
 *  every setting that lends it (#4102). `least` is the least of a take-back
 *  that must arrive, once the owner agreed to less than all of it. */
export type ManageDraft =
  | { kind: 'add'; lending: Hex; pair: ManagePair | null; amount: bigint; renewal: RenewalTerms }
  | { kind: 'stop'; lending: Hex; pair: ManagePair; amount: bigint; least?: bigint }
  | { kind: 'takeBack'; lending: Hex; pair: ManagePair | null; amount: bigint; least?: bigint };

/** Everything a management review stands on, read at one block. */
export interface ManageFacts {
  blockNumber: bigint;
  chainNow: bigint;
  /** The setting acted on; null for a take-back with no setting. */
  intent: IntentRecord | null;
  /** Set aside and not lent: the most a take-back can return. */
  unlent: bigint;
  /** Lent out now from the setting, counted against its most at once until
   *  each loan ends; null when the step names no setting. */
  lent: bigint | null;
  /** The whole protocol paused; null when unread. */
  protocolPaused: boolean | null;
  /** Whether the pause's escape route is open, so money can still be taken
   *  back under it; null when unread. */
  escapeOpen: boolean | null;
  /** Each asset's own pause; null when unread, or (collateral) when the
   *  step names no setting. */
  lendingPaused: boolean | null;
  collateralPaused: boolean | null;
  /** Each paused asset's stated ground and notice (#3978); absent when
   *  not read. */
  pauses?: readonly AssetPause[];
  /** The wallet's balance and allowance to the protocol, for adding. */
  balance: bigint;
  allowance: bigint;
  /** What the vault can spend of the lending asset now: an addition takes
   *  this first, and only the rest from the wallet (#3811). */
  vaultSpendable: bigint;
  /** The account's protected mode, for a payment back; null when unread. */
  protection: Protection | null;
  /** What else decides where money taken back goes; null when nothing is
   *  taken back. */
  exit: WithdrawExit | null;
}

const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

/** `takeBack`: the amount the step takes back (0 when it takes none). */
export async function readManageFacts(c: PublicClient, diamond: Hex, account: Hex, lending: Hex, pair: ManagePair | null, takeBack = 0n): Promise<ManageFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const blockNumber = block.number;
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) => c.readContract({ address: diamond, abi, functionName, args, blockNumber }) as Promise<T>;
  const [intent, unlent, lent, gates, lendingPause, collateralPause, balance, allowance, protection, vaultSpendable, escapeOpen] = await Promise.all([
    pair === null ? null : readIntent(c, diamond, account, lending, pair.collateral, pair.slot, blockNumber),
    read<bigint>(BALANCE, 'getLendingBalance', [account, lending]),
    pair === null ? null : read<bigint>(INTENT_VIEW, 'getLenderIntentLivePrincipal', [account, lending, pair.collateral, pair.slot]),
    readIntentGates(c, diamond, blockNumber),
    orNull(readAssetPause(c, diamond, lending, blockNumber)),
    pair === null ? null : orNull(readAssetPause(c, diamond, pair.collateral, blockNumber)),
    c.readContract({ address: lending, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber }),
    c.readContract({ address: lending, abi: erc20Abi, functionName: 'allowance', args: [account, diamond], blockNumber }),
    orNull(readProtection(c, diamond, account, blockNumber)),
    readVaultSpendable(c, diamond, account, lending, blockNumber),
    orNull(read<boolean>(PAYOUT, 'isEscapeOpen')),
  ]);
  const exit = takeBack > 0n ? await readWithdrawExit(c, diamond, account, { kind: 0, asset: lending, amount: takeBack }, { paused: gates.protocolPaused, escapeOpen }, blockNumber) : null;
  return {
    blockNumber,
    chainNow: block.timestamp,
    intent,
    unlent,
    lent,
    protocolPaused: gates.protocolPaused,
    escapeOpen,
    lendingPaused: lendingPause === null ? null : lendingPause.paused,
    collateralPaused: collateralPause === null ? null : collateralPause.paused,
    pauses: [lendingPause, collateralPause].filter((p): p is AssetPause => p !== null && p.paused),
    balance,
    allowance,
    vaultSpendable,
    protection,
    exit,
  };
}

/** Whether the instruction's end date leaves no day-long loan: it lends
 *  nothing more, the same rule Positions and the protocol's feed apply. */
export function hasEnded(intent: IntentRecord, chainNow: bigint): boolean {
  return intent.lendUntil !== 0n && intent.lendUntil < chainNow + DAY;
}

/** Why a management step cannot be sent as it stands, before any dry run:
 *  each a fact the reader can act on. */
export type ManageBlock =
  | { kind: 'stopped' }
  | { kind: 'ended' }
  | { kind: 'zero' }
  | { kind: 'balance'; balance: bigint }
  | { kind: 'aboveUnlent'; unlent: bigint }
  | { kind: 'assetPaused'; pauses: readonly AssetPause[] }
  | { kind: 'protocolPaused' }
  | { kind: 'unread' };

export function manageBlocks(d: ManageDraft, f: ManageFacts): ManageBlock[] {
  const out: ManageBlock[] = [];
  const running = f.intent?.active === true;
  if (d.kind === 'add') {
    if (d.pair !== null && (!running || f.intent === null)) out.push({ kind: 'stopped' });
    else if (f.intent !== null && hasEnded(f.intent, f.chainNow)) out.push({ kind: 'ended' });
    if (d.amount === 0n) out.push({ kind: 'zero' });
    // Only the wallet's part must be in the wallet: the vault pays first.
    if (f.balance < addSplit(d.amount, f.vaultSpendable).fromWallet) out.push({ kind: 'balance', balance: f.balance });
    if (f.lendingPaused === true || f.collateralPaused === true) out.push({ kind: 'assetPaused', pauses: f.pauses ?? [] });
    if (f.protocolPaused === true) out.push({ kind: 'protocolPaused' });
    if (f.protocolPaused === null || f.lendingPaused === null || (d.pair !== null && f.collateralPaused === null)) out.push({ kind: 'unread' });
    return out;
  }
  if (d.kind === 'stop' && !running) out.push({ kind: 'stopped' });
  if (d.kind === 'takeBack' && d.amount === 0n) out.push({ kind: 'zero' });
  if (d.amount > f.unlent) out.push({ kind: 'aboveUnlent', unlent: f.unlent });
  // Only the take-back is closed by a pause, and only until its escape
  // route opens; a stop alone moves no money.
  if (d.amount > 0n) {
    if (f.protocolPaused === true && f.escapeOpen === false) out.push({ kind: 'protocolPaused' });
    else if (f.protocolPaused === null || (f.protocolPaused && f.escapeOpen === null)) out.push({ kind: 'unread' });
  }
  return out;
}

/** The least of a take-back that must arrive: all of it unless the owner
 *  agreed to less. */
export const takeBackLeast = (d: ManageDraft): bigint => (d.kind === 'add' ? d.amount : (d.least ?? d.amount));

/** The step as one contract call: the stop and its take-back go in one
 *  transaction, so the instruction is never stopped with the take-back
 *  failing silently, nor the money taken back with the instruction left
 *  running. Adding money carries the owner's signed LendingBalance
 *  commitment (`proof`), required for that kind only. A take-back names who
 *  is paid (`payee`, from `withdrawPayee`). */
export function manageCall(d: ManageDraft, account: Hex, proof: VaultProof | null = null, payee: Hex = account) {
  const withdraw = { abi: BALANCE, functionName: 'withdrawLendingBalance', args: [account, d.lending, d.amount, payee, takeBackLeast(d)] as const };
  switch (d.kind) {
    case 'add': {
      // The vault's LendingBalance commitment (#3379 B3): the owner signs the
      // amount and the renewal terms they typed; the review assumes it.
      if (proof === null) throw new Error('addLendingBalance needs the signed LendingBalance commitment');
      return { abi: BALANCE, functionName: 'addLendingBalance', args: [...lendingBalanceArgs({ lendingAsset: d.lending, amount: d.amount, renewal: d.renewal }), proof] as const };
    }
    case 'takeBack':
      return withdraw;
    case 'stop': {
      const { collateral, slot } = d.pair;
      if (d.amount === 0n) return { abi: INTENT, functionName: 'cancelLenderIntent', args: [d.lending, collateral, slot] as const };
      return batchCall([{ abi: INTENT, functionName: 'cancelLenderIntent', args: [d.lending, collateral, slot] }, withdraw]);
    }
  }
}

/** What the protocol did with money taken back
 *  (`LendingBalanceFacet.LendingWithdrawal`): paid at once, waiting as a
 *  queued payout, or left free in the account's own vault. */
export const WITHDRAWAL_PAID = 0;
export const WITHDRAWAL_QUEUED = 1;
export const WITHDRAWAL_KEPT = 2;

/** What a management step's own logs record for this wallet: the amount
 *  added to and taken from its lending balance in the asset (#3811), and
 *  whether this pair and slot was stopped (never, when no setting is named). */
export interface ManageLogs {
  funded: bigint | null;
  /** The part of `funded` that came from the wallet (the rest was already
   *  free in the vault). */
  fromWallet: bigint | null;
  withdrawn: bigint | null;
  /** The part of `withdrawn` the protocol kept free in the vault instead of
   *  paying or queueing it (a locked account). */
  kept: bigint;
  stopped: boolean;
}

export function manageLogs(logs: readonly Log[], diamond: Hex, account: Hex, lending: Hex, pair: ManagePair | null): ManageLogs {
  const same = (a: unknown, b: Hex) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
  const mine = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: [...INTENT, ...BALANCE], logs: mine as Log[], strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  const out: ManageLogs = { funded: null, fromWallet: null, withdrawn: null, kept: 0n, stopped: false };
  for (const e of events) {
    const a = e.args;
    if (!same(a.owner, account) || !same(a.lendingAsset, lending)) continue;
    if (e.eventName === 'LendingBalanceAdded' && typeof a.amount === 'bigint') {
      out.funded = (out.funded ?? 0n) + a.amount;
      if (typeof a.fromWallet === 'bigint') out.fromWallet = (out.fromWallet ?? 0n) + a.fromWallet;
    }
    if (e.eventName === 'LendingBalanceWithdrawn' && typeof a.amount === 'bigint') {
      out.withdrawn = (out.withdrawn ?? 0n) + a.amount;
      if (Number(a.outcome) === WITHDRAWAL_KEPT) out.kept += a.amount;
    }
    if (e.eventName === 'LenderIntentCancelled' && pair !== null && same(a.collateralAsset, pair.collateral) && Number(a.slot) === pair.slot) out.stopped = true;
  }
  return out;
}

/** The management steps a card offers, by where the instruction stands:
 *  adding only while it can still lend; taking back while money waits;
 *  stopping while it runs. */
export function manageOffers(active: boolean, ended: boolean, unlent: bigint): ManageKind[] {
  const out: ManageKind[] = [];
  if (active && !ended) out.push('add');
  if (unlent > 0n) out.push('takeBack');
  if (active) out.push('stop');
  return out;
}
