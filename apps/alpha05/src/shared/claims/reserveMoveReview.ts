/**
 * #4534 — what moving a collateral reserve between two of the owner's
 * borrowings stands on, read at one block through the wallet's connection,
 * the receipt it is confirmed against, and its outcome measured from the
 * transaction's own record (`./reserveMove` holds the rule and the steps).
 */
import type { PublicClient } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal, Verdict } from '../eligibility/types';
import { assumedProof, assumeSignedOverride } from '../post/vaultCommit';
import type { Receipt, ReceiptRow, ReceiptText } from '../receipt/types';
import { frozenRefusal, frozenState, isFrozenRefusal, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import { chainValidUntil } from '../tx/deadline';
import type { LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { readPaused } from './sellerClaim';
import { readReserveRow, type CollateralReserve } from './reserve';
import { moveCall, moveLogs, moveVerdict, readMoveTarget, type MoveTarget } from './reserveMove';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface MoveReview {
  identity: string;
  from: bigint;
  to: bigint;
  amount: bigint;
  source: CollateralReserve | null;
  target: MoveTarget | null;
  paused: boolean | null;
  frozen: FrozenState;
  /** The protocol's dry run of the batch with the signature assumed given:
   *  null when it passes, its refusal when it refuses, 'unread' when it
   *  could not be run. Asked only when the app's own rule is open. */
  dryRun: Refusal | null | 'unread';
  verdict: Verdict;
  readAt: number;
}

export async function readMoveReview(own: OwnStateClient, diamond: Hex, from: bigint, to: bigint, amount: bigint, identity: string, copy: Pick<CopyAccess, 'text'>): Promise<MoveReview> {
  const wallet = own.account;
  const facts = await own
    .read(async (c: PublicClient) => {
      // One block for everything the review states.
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const [row, target, paused, posture, deadline] = await Promise.all([
        readReserveRow(c, diamond, from, wallet, block),
        readMoveTarget(c, diamond, to, wallet, block),
        readPaused(c, diamond, block),
        readSanctionsPosture(c, diamond, wallet, block),
        chainValidUntil(c, 'reserveMove'),
      ]);
      return { source: row.collateral, target, paused, frozen: frozenState(posture), deadline };
    })
    .then((x) => x.value);
  const readAt = Date.now();
  const verdict = moveVerdict({ from, source: facts.source, target: facts.target, amount, paused: facts.paused, frozen: facts.frozen }, wallet, copy, readAt);
  let dryRun: MoveReview['dryRun'] = null;
  if (verdict.state === 'open') {
    const call = moveCall(wallet, from, to, amount, assumedProof(facts.deadline));
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account: wallet, stateOverride: assumeSignedOverride(wallet) }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return { identity, from, to, amount, source: facts.source, target: facts.target, paused: facts.paused, frozen: facts.frozen, dryRun, verdict, readAt };
}

function key(r: MoveReview): string {
  return [
    r.source ? `${r.source.asset.toLowerCase()}=${r.source.reserved}` : 'unread',
    r.target ? `${r.target.owner.toLowerCase()}:${r.target.asset.toLowerCase()}=${r.target.reserved}` : 'unread',
  ].join('|');
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function moveChanged(a: MoveReview, b: MoveReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (a.from !== b.from || a.to !== b.to || a.amount !== b.amount || key(a) !== key(b)) return text('reserveMove.changed');
  if (a.paused !== b.paused) return text('repay.changedHolders');
  if (a.frozen !== b.frozen) return text('repay.changedVerdict');
  if (a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does). */
export function moveBlockers(r: MoveReview, copy: Copy): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (r.dryRun === 'unread') return [copy.text('reserveMove.dryRunUnread')];
  if (r.dryRun !== null && isFrozenRefusal(r.dryRun)) return [frozenRefusal(r.dryRun.code === 'SanctionsOracleUnavailable' ? 'outage' : 'flagged', copy).reason];
  if (r.dryRun !== null && r.dryRun.code === 'NotAccountManager') return [copy.text('reserve.notManager')];
  if (r.dryRun !== null) return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** Amounts in words, short and exact. */
export interface MoveWords {
  amount: (asset: Hex, v: bigint, exact: boolean) => string;
}

export function moveReceipt(r: MoveReview, copy: Copy): Receipt {
  const { text, format } = copy;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const rows: ReceiptRow[] = [];
  const asset = r.source?.asset ?? null;
  rows.push({ label: format('reserveMove.rowFrom', { id: r.from.toString() }), value: r.source === null ? unknown : { kind: 'amount', asset: r.source.asset, amount: r.source.reserved }, binding: true });
  rows.push({ label: format('reserveMove.rowTo', { id: r.to.toString() }), value: r.target === null ? unknown : { kind: 'amount', asset: r.target.asset, amount: r.target.reserved }, binding: true });
  rows.push({ label: text('reserveMove.rowAmount'), value: asset === null ? unknown : { kind: 'amount', asset, amount: r.amount }, binding: true });
  const consequences: ReceiptText[] = [
    format('reserveMove.afterFrom', { from: r.from.toString() }),
    format('reserveMove.afterTo', { to: r.to.toString() }),
    text('reserveMove.staysInVault'),
    text('reserveMove.oneSignature'),
  ];
  return { title: format('reserveMove.title', { from: r.from.toString(), to: r.to.toString() }), rows, consequences, prompts: 2, readAt: r.readAt };
}

/** The finish card, from the protocol's own record of the two steps. */
export function measureMove(r: MoveReview, logs: Parameters<typeof moveLogs>[0], diamond: Hex, account: Hex, w: MoveWords, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const rec = moveLogs(logs, diamond, r.from, r.to, account);
  const legs: LegOutcome[] = [];
  const outLabel = format('reserveMove.legOut', { id: r.from.toString() });
  const inLabel = format('reserveMove.legIn', { id: r.to.toString() });
  if (rec.released === null) legs.push({ status: 'not-done', label: outLabel, reason: text('reserveMove.notReleased') });
  else {
    const { asset, amount, left } = rec.released;
    legs.push(
      amount === r.amount
        ? { status: 'done', label: format('reserveMove.legOutDone', { id: r.from.toString(), amount: w.amount(asset, amount, false), left: w.amount(asset, left, false) }) }
        : { status: 'unknown', label: outLabel, reason: format('reserveMove.amountDiffers', { recorded: w.amount(asset, amount, true), asked: w.amount(asset, r.amount, true) }) },
    );
  }
  if (rec.reserved === null) legs.push({ status: 'not-done', label: inLabel, reason: text('reserveMove.notReserved') });
  else {
    const { asset, amount, total } = rec.reserved;
    legs.push(
      amount === r.amount
        ? { status: 'done', label: format('reserveMove.legInDone', { id: r.to.toString(), amount: w.amount(asset, amount, false), total: w.amount(asset, total, false) }) }
        : { status: 'unknown', label: inLabel, reason: format('reserveMove.amountDiffers', { recorded: w.amount(asset, amount, true), asked: w.amount(asset, r.amount, true) }) },
    );
  }
  return legs;
}
