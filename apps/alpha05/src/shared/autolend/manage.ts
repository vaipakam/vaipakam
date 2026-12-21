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
 *   paused protocol does. With protected mode on, the payment waits out the
 *   account's delay (or stays in the vault while the account is locked or
 *   its queue is full), exactly as a vault withdrawal does;
 * - stopping (`cancelLenderIntent`) ends new loans at once. Open loans run
 *   to their end and are paid as usual. The money not lent stays set aside
 *   and can be taken back at any time; the stop can take it back in the same
 *   transaction, through the protocol's batch entry. A paused protocol stops
 *   only the take-back, never the stop.
 */
import { erc20Abi, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI } from '@vaipakam/contracts/abis';
import { readIntentGates } from '../offers/intents';
import { readProtection, type Protection } from '../protection/payout';
import { batchCall } from '../tx/batch';
import { addSplit, readVaultSpendable } from '../vault/spendable';
import { lendingBalanceArgs } from '@vaipakam/lib/vaultFundingCommitment';
import type { VaultProof } from '../post/vaultCommit';
import { BALANCE, INTENT, INTENT_VIEW, readIntent, type IntentRecord } from './autoLend';
import type { RenewalTerms } from './renewal';

type Hex = `0x${string}`;

const ADMIN = AdminFacetABI as Abi;
const DAY = 86_400n;

export type ManageKind = 'add' | 'takeBack' | 'stop';

/** One Auto-lend setting: the pair and its slot (#3626). */
export interface ManagePair {
  collateral: Hex;
  slot: number;
}

/** One management step as confirmed: the lending asset, the setting it acts
 *  on, and the amount added or taken back (for a stop, what it takes back
 *  with it: 0 leaves the money set aside). Adding and stopping act on a
 *  setting. Taking back acts on the asset's one lending balance, so it also
 *  runs with no setting: money left set aside after the last setting on the
 *  asset was stopped is never out of reach (#4096). */
export type ManageDraft =
  | { kind: 'add'; lending: Hex; pair: ManagePair; amount: bigint; renewal: RenewalTerms }
  | { kind: 'stop'; lending: Hex; pair: ManagePair; amount: bigint }
  | { kind: 'takeBack'; lending: Hex; pair: ManagePair | null; amount: bigint };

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
  /** Each asset's own pause; null when unread, or (collateral) when the
   *  step names no setting. */
  lendingPaused: boolean | null;
  collateralPaused: boolean | null;
  /** The wallet's balance and allowance to the protocol, for adding. */
  balance: bigint;
  allowance: bigint;
  /** What the vault can spend of the lending asset now: an addition takes
   *  this first, and only the rest from the wallet (#3811). */
  vaultSpendable: bigint;
  /** The account's protected mode, for a payment back; null when unread. */
  protection: Protection | null;
}

const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

export async function readManageFacts(c: PublicClient, diamond: Hex, account: Hex, lending: Hex, pair: ManagePair | null): Promise<ManageFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const blockNumber = block.number;
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) => c.readContract({ address: diamond, abi, functionName, args, blockNumber }) as Promise<T>;
  const [intent, unlent, lent, gates, lendingPaused, collateralPaused, balance, allowance, protection, vaultSpendable] = await Promise.all([
    pair === null ? null : readIntent(c, diamond, account, lending, pair.collateral, pair.slot, blockNumber),
    read<bigint>(BALANCE, 'getLendingBalance', [account, lending]),
    pair === null ? null : read<bigint>(INTENT_VIEW, 'getLenderIntentLivePrincipal', [account, lending, pair.collateral, pair.slot]),
    readIntentGates(c, diamond, blockNumber),
    orNull(read<boolean>(ADMIN, 'isAssetPaused', [lending])),
    pair === null ? null : orNull(read<boolean>(ADMIN, 'isAssetPaused', [pair.collateral])),
    c.readContract({ address: lending, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber }),
    c.readContract({ address: lending, abi: erc20Abi, functionName: 'allowance', args: [account, diamond], blockNumber }),
    orNull(readProtection(c, diamond, account, blockNumber)),
    readVaultSpendable(c, diamond, account, lending, blockNumber),
  ]);
  return {
    blockNumber,
    chainNow: block.timestamp,
    intent,
    unlent,
    lent,
    protocolPaused: gates.protocolPaused,
    lendingPaused,
    collateralPaused,
    balance,
    allowance,
    vaultSpendable,
    protection,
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
  | { kind: 'assetPaused' }
  | { kind: 'protocolPaused' }
  | { kind: 'unread' };

export function manageBlocks(d: ManageDraft, f: ManageFacts): ManageBlock[] {
  const out: ManageBlock[] = [];
  const running = f.intent?.active === true;
  if (d.kind === 'add') {
    if (!running || f.intent === null) out.push({ kind: 'stopped' });
    else if (hasEnded(f.intent, f.chainNow)) out.push({ kind: 'ended' });
    if (d.amount === 0n) out.push({ kind: 'zero' });
    // Only the wallet's part must be in the wallet: the vault pays first.
    if (f.balance < addSplit(d.amount, f.vaultSpendable).fromWallet) out.push({ kind: 'balance', balance: f.balance });
    if (f.lendingPaused === true || f.collateralPaused === true) out.push({ kind: 'assetPaused' });
    if (f.protocolPaused === true) out.push({ kind: 'protocolPaused' });
    if (f.protocolPaused === null || f.lendingPaused === null || f.collateralPaused === null) out.push({ kind: 'unread' });
    return out;
  }
  if (d.kind === 'stop' && !running) out.push({ kind: 'stopped' });
  if (d.kind === 'takeBack' && d.amount === 0n) out.push({ kind: 'zero' });
  if (d.amount > f.unlent) out.push({ kind: 'aboveUnlent', unlent: f.unlent });
  // Only the take-back is closed by a pause; a stop alone moves no money.
  if (d.amount > 0n) {
    if (f.protocolPaused === true) out.push({ kind: 'protocolPaused' });
    else if (f.protocolPaused === null) out.push({ kind: 'unread' });
  }
  return out;
}

/** The step as one contract call: the stop and its take-back go in one
 *  transaction, so the instruction is never stopped with the take-back
 *  failing silently, nor the money taken back with the instruction left
 *  running. Adding money carries the owner's signed LendingBalance
 *  commitment (`proof`), required for that kind only. */
export function manageCall(d: ManageDraft, account: Hex, proof: VaultProof | null = null) {
  const withdraw = { abi: BALANCE, functionName: 'withdrawLendingBalance', args: [account, d.lending, d.amount] as const };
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

/** What a management step's own logs record for this wallet: the amount
 *  added to and taken from its lending balance in the asset (#3811), and
 *  whether this pair and slot was stopped (never, when no setting is named). */
export interface ManageLogs {
  funded: bigint | null;
  /** The part of `funded` that came from the wallet (the rest was already
   *  free in the vault). */
  fromWallet: bigint | null;
  withdrawn: bigint | null;
  stopped: boolean;
}

export function manageLogs(logs: readonly Log[], diamond: Hex, account: Hex, lending: Hex, pair: ManagePair | null): ManageLogs {
  const same = (a: unknown, b: Hex) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
  const mine = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: [...INTENT, ...BALANCE], logs: mine as Log[], strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  const out: ManageLogs = { funded: null, fromWallet: null, withdrawn: null, stopped: false };
  for (const e of events) {
    const a = e.args;
    if (!same(a.owner, account) || !same(a.lendingAsset, lending)) continue;
    if (e.eventName === 'LendingBalanceAdded' && typeof a.amount === 'bigint') {
      out.funded = (out.funded ?? 0n) + a.amount;
      if (typeof a.fromWallet === 'bigint') out.fromWallet = (out.fromWallet ?? 0n) + a.fromWallet;
    }
    if (e.eventName === 'LendingBalanceWithdrawn' && typeof a.amount === 'bigint') out.withdrawn = (out.withdrawn ?? 0n) + a.amount;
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
