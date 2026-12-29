/**
 * LN-62 — what withdrawing an unused extension reserve stands on, read in one
 * go through the wallet's connection, the receipt it is confirmed against,
 * and its outcome measured from the transaction's own record.
 *
 * `withdrawBorrowingReserve` (kind 0, the payment reserve, or kind 1, the
 * collateral reserve) takes the whole reserve of that kind the review read
 * for one borrowing and releases it as free balance
 * in the wallet's OWN vault (`OwnRelease`, the payout rule, owner decision
 * 2026-11-19): nothing reaches a wallet, and only the account's own Withdraw
 * takes it out (RB-PAYOUT-ROUTE). An extension that
 * draws on the reserve before the withdrawal confirms makes the amount too
 * large (a collateral top-up does the same to the collateral reserve); the
 * protocol then refuses it and nothing moves.
 */
import type { PublicClient } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal, Verdict } from '../eligibility/types';
import { freedInVault, OWN_RELEASE, readProtection, type PayoutRoute, type Protection } from '../protection/payout';
import { forReader } from '../protection/managedCopy';
import { actingFor, readManagerOf } from '../protection/manager';
import { creditLeg, freedLeg, routeChanged, routedDestination, routeNotes } from '../protection/payoutCopy';
import { frozenState, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import type { Receipt, ReceiptRow, ReceiptText } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import { missing, type LegOutcome } from '../tx/outcome';
import { readPaused } from './sellerClaim';
import { readReserveRow, RESERVE_COLLATERAL, STANDING, reserveDrawable, reserveLogs, reserveRowKey, reserveVerdict, type ReserveKind, type ReserveRow } from './reserve';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface ReserveReview {
  identity: string;
  borrowingId: bigint;
  kind: ReserveKind;
  /** The account the reserve belongs to and is released to. */
  account: Hex;
  /** That account when it is not the reader's own (they manage it), else null. */
  managed: Hex | null;
  /** The wallet that manages the account now; null when unread. */
  manager: Hex | null;
  row: ReserveRow;
  paused: boolean | null;
  /** The account's protected mode. */
  protection: Protection | null;
  route: PayoutRoute;
  /** The wallet's standing with the sanctions screen at the review's block. */
  frozen: FrozenState;
  /** The protocol's dry run of withdrawing the whole reserve now: null when
   *  it passes, its refusal when it refuses, 'unread' when it could not be
   *  run. Asked only when the app's own rule is open. */
  dryRun: Refusal | null | 'unread';
  verdict: Verdict;
  readAt: number;
}

/** The call the review stands for: `account`'s reserve of `kind` for the
 *  borrowing, all of it. */
export function reserveCall(borrowingId: bigint, account: Hex, kind: ReserveKind, amount: bigint) {
  return { abi: STANDING, functionName: 'withdrawBorrowingReserve' as const, args: [account, borrowingId, kind, amount] as const };
}

/** The copy key for `key` on a reserve of `kind`: the collateral reserve has
 *  its own words where the payment reserve's name an extension. */
type ReserveCopyPart = 'title' | 'drawable' | 'notDrawable' | 'drawUnread' | 'afterDrawable' | 'kind';
const PAYMENT_COPY: Record<ReserveCopyPart, CopyKey> = {
  title: 'reserve.title',
  drawable: 'reserve.drawable',
  notDrawable: 'reserve.notDrawable',
  drawUnread: 'reserve.drawUnread',
  afterDrawable: 'reserve.afterDrawable',
  kind: 'reserve.paymentKind',
};
const COLLATERAL_COPY: Record<ReserveCopyPart, CopyKey> = {
  title: 'reserve.collateralTitle',
  drawable: 'reserve.collateralDrawable',
  notDrawable: 'reserve.collateralNotDrawable',
  drawUnread: 'reserve.collateralDrawUnread',
  afterDrawable: 'reserve.collateralAfterDrawable',
  kind: 'reserve.collateralKind',
};
export function reserveCopyKey(kind: ReserveKind, part: ReserveCopyPart): CopyKey {
  return (kind === RESERVE_COLLATERAL ? COLLATERAL_COPY : PAYMENT_COPY)[part];
}

export async function readReserveReview(
  own: OwnStateClient,
  diamond: Hex,
  borrowingId: bigint,
  kind: ReserveKind,
  account: Hex,
  identity: string,
  copy: Pick<CopyAccess, 'text'>,
): Promise<ReserveReview> {
  const reader = own.account;
  const managed = account.toLowerCase() === reader.toLowerCase() ? null : account;
  const facts = await own
    .read(async (c: PublicClient) => {
      // One block for everything the review states.
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const [row, paused, protection, manager, posture] = await Promise.all([
        readReserveRow(c, diamond, borrowingId, account, kind, block),
        readPaused(c, diamond, block),
        readProtection(c, diamond, account, block),
        readManagerOf(c, diamond, account, block),
        // The protocol screens the wallet that sends the withdrawal.
        readSanctionsPosture(c, diamond, reader, block),
      ]);
      return { row, paused, protection, manager, frozen: frozenState(posture) };
    })
    .then((x) => x.value);
  const readAt = Date.now();
  const verdict = reserveVerdict(facts.row, facts.paused, actingFor(account, facts.manager, reader), copy, readAt, facts.frozen, managed);
  let dryRun: ReserveReview['dryRun'] = null;
  if (verdict.state === 'open' && facts.row.reserve) {
    const call = reserveCall(borrowingId, account, kind, facts.row.reserve.reserved);
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account: reader }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return {
    identity,
    borrowingId,
    kind,
    account,
    managed,
    manager: facts.manager,
    row: facts.row,
    paused: facts.paused,
    protection: facts.protection,
    // Released as free balance in the account's own vault, whatever its
    // protected mode; only the later Withdraw reaches the wallet.
    route: 'credit',
    frozen: facts.frozen,
    dryRun,
    verdict,
    readAt,
  };
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function reserveChanged(a: ReserveReview, b: ReserveReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (reserveRowKey(a.row) !== reserveRowKey(b.row)) return text(forReader('reserve.changed', b.managed));
  if (a.paused !== b.paused || a.manager !== b.manager) return text('repay.changedHolders');
  if (a.frozen !== b.frozen) return text('repay.changedVerdict');
  if (routeChanged(a, b)) return text('payout.changed');
  if (a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does). */
export function reserveBlockers(r: ReserveReview, copy: Copy): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (r.dryRun === 'unread') return [copy.text('reserve.dryRunUnread')];
  if (r.dryRun !== null && r.dryRun.code === 'NotAccountManager') return [copy.text('reserve.notManager')];
  if (r.dryRun !== null) return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** Amounts in words, short and exact. */
export interface ReserveWords {
  amount: (asset: Hex, v: bigint, exact: boolean) => string;
}

export function reserveReceipt(r: ReserveReview, copy: Copy): Receipt {
  const text = (k: CopyKey) => copy.text(forReader(k, r.managed));
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const rows: ReceiptRow[] = [];
  const f = r.row.reserve;
  rows.push({ label: text('reserve.rowReserved'), value: f === null ? unknown : { kind: 'amount', asset: f.asset, amount: f.reserved }, binding: true });
  const to = r.route === 'wallet' ? text('loanClaim.toWallet') : routedDestination(r.route, r.protection, copy, { managed: r.managed });
  rows.push({ label: text('takeBack.rowTo'), value: to === null ? unknown : { kind: 'text', text: to }, binding: true });

  const consequences: ReceiptText[] = [];
  const drawable = reserveDrawable(r.row, r.account);
  if (drawable === true) consequences.push(text(reserveCopyKey(r.kind, 'afterDrawable')));
  else if (drawable === null) consequences.push(text(reserveCopyKey(r.kind, 'drawUnread')));
  consequences.push(...routeNotes(r.route, r.protection, copy, { managed: r.managed }), text('loanClaim.pauseHolds'));
  return { title: copy.format(forReader(reserveCopyKey(r.kind, 'title'), r.managed), { id: r.borrowingId.toString() }), rows, consequences, prompts: 1, readAt: r.readAt };
}

/** RB-CONFIDENCE — the finish card: what left the reserve, released as free
 *  balance in the account's own vault, from the protocol's own record of the
 *  release (`OwnRelease`, ref = the borrowing). */
export function measureReserve(r: ReserveReview, logs: Parameters<typeof reserveLogs>[0], diamond: Hex, w: ReserveWords, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const withdrawn = reserveLogs(logs, diamond, r.borrowingId, r.account, r.kind);
  if (withdrawn.length === 0) return [missing(format(forReader(reserveCopyKey(r.kind, 'title'), r.managed), { id: r.borrowingId.toString() }), text(forReader('reserve.notWithdrawn', r.managed)))];
  const legs: LegOutcome[] = [];
  for (const wd of withdrawn) {
    const want = r.row.reserve?.reserved ?? wd.amount;
    legs.push(
      freedLeg(
        {
          freed: freedInVault(logs, diamond, r.account, wd.asset, [OWN_RELEASE], { ref: r.borrowingId }),
          expected: want,
          what: (v) => w.amount(wd.asset, v, false),
          exact: (v) => w.amount(wd.asset, v, true),
          label: (what) => creditLeg(what, copy, r.managed),
        },
        copy,
      ),
    );
    // Funded again after the review: what stays reserved is said, never hidden.
    if (wd.reserved > 0n) legs.push({ status: 'done', label: format('reserve.legLeft', { amount: w.amount(wd.asset, wd.reserved, false) }) });
  }
  return legs;
}
