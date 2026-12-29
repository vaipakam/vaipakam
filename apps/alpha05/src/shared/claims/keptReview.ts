/**
 * #3744 — what collecting an amount set apart for an offer's position token
 * stands on, read in one go through the wallet's connection, the receipt it
 * is confirmed against, and its outcome measured from the transaction's own
 * record. The amount moves from the offer creator's vault, where it is set
 * apart, into the vault of the token's holder as free balance; nothing
 * reaches a wallet, and only the account's own Withdraw takes it out
 * (RB-PAYOUT-ROUTE).
 */
import type { Log } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal, Verdict } from '../eligibility/types';
import { ASSET_ERC20 } from '../positions/model';
import { forReader } from '../protection/managedCopy';
import { actingFor, readManagerOf } from '../protection/manager';
import { readProtection, type Protection } from '../protection/payout';
import { creditLeg, freedLeg, routedDestination, routeNotes } from '../protection/payoutCopy';
import type { Receipt, ReceiptRow, ReceiptText } from '../receipt/types';
import { frozenRefusal, frozenState, isFrozenRefusal, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { collectedFrom, keptRowKey, keptVerdict, OFFER_CANCEL, readKeptRow, type KeptKind, type KeptLine, type KeptRow } from './keptAmounts';
import { readPaused } from './sellerClaim';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface KeptReview {
  identity: string;
  line: KeptLine;
  /** The account the position token is expected with, and paid to. */
  account: Hex;
  /** That account when it is not the reader's own (they manage it), else null. */
  managed: Hex | null;
  /** The wallet that manages the account now; null when unread. */
  manager: Hex | null;
  row: KeptRow;
  paused: boolean | null;
  /** The account's protected mode. */
  protection: Protection | null;
  /** The wallet's standing with the sanctions screen at the review's block. */
  frozen: FrozenState;
  /** The protocol's dry run: null when it passes, its refusal when it
   *  refuses, 'unread' when it could not be run. Asked only when the app's
   *  own rule is open. */
  dryRun: Refusal | null | 'unread';
  verdict: Verdict;
  readAt: number;
}

/** The call the review stands for. */
export function keptCall(line: KeptLine & { kind: KeptKind }) {
  return { abi: OFFER_CANCEL, functionName: 'collectOfferRefund' as const, args: [line.positionToken, line.kind, line.asset, line.tokenId] as const };
}

/** The line with its kind known, or null: only then is there a call. */
export function callable(line: KeptLine): (KeptLine & { kind: KeptKind }) | null {
  return line.kind === null ? null : { ...line, kind: line.kind };
}

export async function readKeptReview(own: OwnStateClient, diamond: Hex, line: KeptLine, account: Hex, identity: string, copy: Pick<CopyAccess, 'text'>): Promise<KeptReview> {
  const reader = own.account;
  const managed = account.toLowerCase() === reader.toLowerCase() ? null : account;
  const facts = await own
    .read(async (c) => {
      // One block for everything the review states.
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const [row, paused, protection, manager, posture] = await Promise.all([
        readKeptRow(c, diamond, line, block),
        readPaused(c, diamond, block),
        readProtection(c, diamond, account, block),
        readManagerOf(c, diamond, account, block),
        // The protocol screens the wallet that sends the collection.
        readSanctionsPosture(c, diamond, reader, block),
      ]);
      return { row, paused, protection, manager, frozen: frozenState(posture) };
    })
    .then((x) => x.value);
  const readAt = Date.now();
  const verdict = keptVerdict(facts.row, account, facts.paused, actingFor(account, facts.manager, reader), copy, readAt, facts.frozen, managed);
  let dryRun: KeptReview['dryRun'] = null;
  const known = callable(line);
  if (verdict.state === 'open' && known) {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...keptCall(known), account: reader }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return { identity, line, account, managed, ...facts, dryRun, verdict, readAt };
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function keptChanged(a: KeptReview, b: KeptReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (keptRowKey(a.row) !== keptRowKey(b.row)) return text('kept.changed');
  if (a.paused !== b.paused || a.manager?.toLowerCase() !== b.manager?.toLowerCase()) return text('repay.changedHolders');
  if (a.frozen !== b.frozen) return text('repay.changedVerdict');
  if (a.protection?.enabled !== b.protection?.enabled || a.protection?.delaySeconds !== b.protection?.delaySeconds) return text('payout.changed');
  if (a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does). */
export function keptBlockers(r: KeptReview, copy: Copy): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (r.dryRun === 'unread') return [copy.text('kept.dryRunUnread')];
  if (r.dryRun === null) return [];
  // A sanctions refusal is said in the frozen-proceeds words (RB-FROZEN).
  if (isFrozenRefusal(r.dryRun)) return [frozenRefusal(r.dryRun.code === 'SanctionsOracleUnavailable' ? 'outage' : 'flagged', copy).reason];
  return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
}

/** What the line holds, in words: `amount` of the token, or the NFT. */
export interface KeptWords {
  what: (line: KeptLine, amount: bigint, exact: boolean) => string;
}

export function keptReceipt(r: KeptReview, w: KeptWords, copy: Copy): Receipt {
  const text = (k: CopyKey) => copy.text(forReader(k, r.managed));
  const { amount } = r.row;
  const what: ReceiptRow['value'] =
    amount === null
      ? { kind: 'unknown', why: text('receipt.unknown') }
      : r.line.kind === ASSET_ERC20
        ? { kind: 'amount', asset: r.line.asset, amount }
        : { kind: 'text', text: w.what(r.line, amount, true) };
  const rows: ReceiptRow[] = [
    { label: text('kept.rowWhat'), value: what, binding: true },
    { label: text('kept.rowToken'), value: { kind: 'text', text: r.line.asset }, binding: true },
    { label: text('kept.rowFrom'), value: { kind: 'text', text: text('kept.from') }, binding: true },
    { label: text('takeBack.rowTo'), value: { kind: 'text', text: routedDestination('credit', r.protection, copy, { managed: r.managed }) ?? '' }, binding: true },
  ];
  const consequences: ReceiptText[] = [...routeNotes('credit', r.protection, copy, { managed: r.managed }), text('kept.tokenWaits'), text('loanClaim.pauseHolds')];
  return { title: copy.format('kept.title', { id: r.line.offerId.toString() }), rows, consequences, prompts: 1, readAt: r.readAt };
}

/** RB-CONFIDENCE — the finish card: what arrived in the holder's vault, from
 *  the protocol's own records. */
export function measureKept(r: KeptReview, logs: readonly Log[], diamond: Hex, w: KeptWords, copy: Copy): LegOutcome[] {
  const got = collectedFrom(logs, diamond, r.line, r.account);
  if (got === null) return [missing(copy.format('kept.title', { id: r.line.offerId.toString() }), copy.text('kept.notCollected'))];
  return [
    freedLeg(
      {
        freed: got.amount === null ? null : { amount: got.amount, ownVault: true },
        expected: r.row.amount ?? got.amount ?? 0n,
        what: (v) => w.what(r.line, v, false),
        exact: (v) => w.what(r.line, v, true),
        label: (what) => creditLeg(what, copy, r.managed),
      },
      copy,
    ),
  ];
}
