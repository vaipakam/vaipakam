/**
 * LN-52 — what withdrawing a past seller's interest stands on, read in one go
 * through the wallet's connection, the receipt it is confirmed against, and
 * its outcome measured from the transaction's own record.
 *
 * `claimAsSeller` releases the interest held for the seller in their OWN
 * vault as free balance there (`OwnRelease`, the payout rule, owner decision
 * 2026-11-19): nothing reaches a wallet, and only the seller's own Withdraw
 * takes it out (RB-PAYOUT-ROUTE). On an ended loan it first splits what the
 * lender side recovered and nobody has split yet: the holder's principal,
 * then every open seller claim. A claim closes when it is paid or when
 * nothing more can arrive; the receipt states the seller's part and what
 * the claim is still owed after it.
 */
import type { PublicClient } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal, Verdict } from '../eligibility/types';
import { freedInVault, OWN_RELEASE, readProtection, type PayoutRoute, type Protection } from '../protection/payout';
import { freedLeg, routeChanged, routedDestination, routeNotes } from '../protection/payoutCopy';
import { frozenState, isFrozenRefusal, readSanctionsPosture, recordedRefusal, type FrozenState } from '../sanctions/posture';
import { figured, type Receipt, type ReceiptRow, type ReceiptText } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import { missing, type LegOutcome } from '../tx/outcome';
import {
  heldWaits,
  mineGross,
  mineNet,
  readPaused,
  readSellerRow,
  rowFeeBps,
  SELLER,
  sellerLogs,
  sellerRowKey,
  sellerVerdict,
  splitFinal,
  splitPart,
  type SellerRow,
  type SplitPart,
} from './sellerClaim';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface SellerClaimReview {
  identity: string;
  loanId: bigint;
  row: SellerRow;
  paused: boolean | null;
  protection: Protection | null;
  route: PayoutRoute;
  /** The seller's standing with the sanctions screen at the review's block
   *  (RB-FROZEN). */
  frozen: FrozenState;
  /** The seller's part of an ended loan's split (see `splitPart`). */
  part: SplitPart;
  /** The protocol's dry run of this withdrawal now: null when it passes,
   *  its refusal when it refuses, 'unread' when it could not be run. Asked
   *  only when the app's own rule is open. */
  dryRun: Refusal | null | 'unread';
  verdict: Verdict;
  readAt: number;
}

export async function readSellerClaimReview(own: OwnStateClient, diamond: Hex, loanId: bigint, identity: string, copy: Pick<CopyAccess, 'text'>): Promise<SellerClaimReview> {
  const seller = own.account;
  const facts = await own
    .read(async (c: PublicClient) => {
      // One block for everything the review states.
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const [row, paused, protection, posture] = await Promise.all([
        readSellerRow(c, diamond, loanId, seller, block),
        readPaused(c, diamond, block),
        readProtection(c, diamond, seller, block),
        readSanctionsPosture(c, diamond, seller, block),
      ]);
      return { row, paused, protection, frozen: frozenState(posture) };
    })
    .then((x) => x.value);
  const readAt = Date.now();
  const verdict = sellerVerdict(facts.row, seller, facts.paused, copy, readAt, facts.frozen);
  let dryRun: SellerClaimReview['dryRun'] = null;
  if (verdict.state === 'open') {
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi: SELLER, functionName: 'claimAsSeller', args: [loanId], account: seller }));
    dryRun = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  }
  return {
    identity,
    loanId,
    row: facts.row,
    paused: facts.paused,
    protection: facts.protection,
    // Released as free balance in the seller's own vault, whatever the
    // account's protected mode; only the later Withdraw reaches the wallet.
    route: 'credit',
    frozen: facts.frozen,
    part: splitPart(facts.row, seller),
    dryRun,
    verdict,
    readAt,
  };
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function sellerClaimChanged(a: SellerClaimReview, b: SellerClaimReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (sellerRowKey(a.row) !== sellerRowKey(b.row)) return text('sellerClaim.changed');
  if (a.paused !== b.paused) return text('repay.changedHolders');
  if (a.frozen !== b.frozen) return text('repay.changedVerdict');
  if (routeChanged(a, b)) return text('payout.changed');
  if (a.verdict.state !== b.verdict.state || a.verdict.refusals[0]?.code !== b.verdict.refusals[0]?.code) return text('repay.changedVerdict');
  return null;
}

/** What stops the review here, in words (empty when nothing does). */
export function sellerClaimBlockers(r: SellerClaimReview, copy: Copy): string[] {
  if (r.verdict.state !== 'open') return [r.verdict.refusals[0]?.reason ?? ''];
  if (r.dryRun === 'unread') return [copy.text('sellerClaim.dryRunUnread')];
  // A sanctions refusal is said in the frozen-proceeds words (RB-FROZEN).
  if (r.dryRun !== null && isFrozenRefusal(r.dryRun)) return [recordedRefusal(r.dryRun, copy).reason];
  if (r.dryRun !== null) return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

/** Amounts in words, short and exact. */
export interface SellerWords {
  amount: (asset: Hex, v: bigint, exact: boolean) => string;
}

/** What the withdrawal pays now, per asset: the vault's balance for the
 *  seller plus, on an ended loan in the principal asset, the split's part.
 *  Null when a figure is not known before it runs (an in-kind split, or an
 *  unread input). */
export function sellerPays(r: Pick<SellerClaimReview, 'row' | 'part'>): { asset: Hex; amount: bigint }[] | null {
  if (r.row.held === null || r.row.loan === null || r.part?.kind === 'unknown' || r.part?.kind === 'inKind') return null;
  const out = r.row.held.map(({ asset, amount }) => ({ asset, amount }));
  if (r.part?.kind === 'exact' && r.part.amount > 0n) {
    const p = r.row.loan.principalAsset.toLowerCase();
    const at = out.find((h) => h.asset.toLowerCase() === p);
    if (at) at.amount += r.part.amount;
    else out.push({ asset: r.row.loan.principalAsset, amount: r.part.amount });
  }
  return out.filter((h) => h.amount > 0n);
}

export function sellerClaimReceipt(r: SellerClaimReview, account: Hex, w: SellerWords, copy: Copy): Receipt {
  const { text, format } = copy;
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  const rows: ReceiptRow[] = [];
  const loan = r.row.loan;
  const mine = mineGross(r.row, account);
  const owed = mineNet(r.row, account);
  const fee = rowFeeBps(r.row);
  const final = loan !== null && splitFinal(Number(loan.status));
  if (loan && mine !== null && mine > 0n && owed !== null && fee !== null) {
    rows.push({
      label: format('sellerClaim.rowOwed', { pct: (fee / 100).toString() }),
      value: { kind: 'amount', asset: loan.principalAsset, amount: owed },
      binding: false,
    });
  }
  if (r.row.held === null) rows.push({ label: text('sellerClaim.rowHeld'), value: unknown, binding: true });
  else for (const h of r.row.held) if (h.amount > 0n) rows.push({ label: text('sellerClaim.rowHeld'), value: { kind: 'amount', asset: h.asset, amount: h.amount }, binding: true });
  for (const h of r.row.held ?? []) if (h.waiting > 0n) rows.push({ label: text('sellerClaim.rowWaiting'), value: { kind: 'amount', asset: h.asset, amount: h.waiting }, binding: true });
  if (r.part?.kind === 'exact') {
    rows.push({ label: text('sellerClaim.rowSplit'), value: { kind: 'amount', asset: loan!.principalAsset, amount: r.part.amount }, binding: true });
    if (r.part.unpaid > 0n) rows.push({ label: text('sellerClaim.rowUnpaid'), value: { kind: 'amount', asset: loan!.principalAsset, amount: r.part.unpaid }, binding: true });
  } else if (r.part?.kind === 'inKind') rows.push({ label: text('sellerClaim.rowSplit'), value: { kind: 'text', text: text('sellerClaim.splitInKind') }, binding: true });
  else if (r.part?.kind === 'unknown') rows.push({ label: text('sellerClaim.rowSplit'), value: unknown, binding: true });
  const to = r.route === 'wallet' ? text('loanClaim.toWallet') : routedDestination(r.route, r.protection, copy);
  rows.push({ label: text('takeBack.rowTo'), value: to === null ? unknown : { kind: 'text', text: to }, binding: true });

  const consequences: ReceiptText[] = [];
  if (final && mine !== null && mine > 0n) consequences.push(text('sellerClaim.splitNote'));
  if (!final && mine !== null && mine > 0n && owed !== null)
    consequences.push(figured((exact) => format('sellerClaim.restLater', { amount: w.amount(loan!.principalAsset, owed, exact) })));
  if (heldWaits(r.row)) consequences.push(text('sellerClaim.waitingNote'));
  consequences.push(...routeNotes(r.route, r.protection, copy), text('loanClaim.pauseHolds'));
  return { title: format('sellerClaim.title', { id: r.loanId.toString() }), rows, consequences, prompts: 1, readAt: r.readAt };
}

/** RB-CONFIDENCE — the finish card: each claim the split closed for the
 *  seller (what it paid, against what the review said), and each asset the
 *  withdrawal released as free balance in the seller's own vault, from the
 *  protocol's own record of the release (`OwnRelease`, ref = the loan). */
export function measureSellerClaim(r: SellerClaimReview, logs: Parameters<typeof sellerLogs>[0], diamond: Hex, account: Hex, w: SellerWords, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const legs: LegOutcome[] = [];
  const { closed, paidOpen, withdrawn } = sellerLogs(logs, diamond, r.loanId, account);
  if (withdrawn.length === 0) return [missing(format('sellerClaim.title', { id: r.loanId.toString() }), text('sellerClaim.notWithdrawn'))];
  for (const c of closed) {
    const label = c.fullyPaid
      ? format('sellerClaim.legClosedPaid', { amount: w.amount(c.asset, c.credited, false) })
      : format('sellerClaim.legClosedShort', { amount: w.amount(c.asset, c.credited, false), owed: w.amount(r.row.loan?.principalAsset ?? c.asset, c.netOwed, false) });
    // In the principal asset the review stated the part exactly; a
    // different figure is said beside it.
    if (r.part?.kind === 'exact' && closed.length === 1 && c.paid !== r.part.amount)
      legs.push({
        status: 'unknown',
        label,
        reason: format('sellerClaim.splitOther', { amount: w.amount(c.asset, c.paid, true), expected: w.amount(c.asset, r.part.amount, true) }),
      });
    else legs.push({ status: 'done', label });
  }
  for (const p of paidOpen) legs.push({ status: 'done', label: format('sellerClaim.legPaidOpen', { amount: w.amount(p.asset, p.amount, false) }) });
  if (closed.length + paidOpen.length === 0 && r.part !== null && r.part.kind !== 'unknown')
    legs.push({ status: 'unknown', label: text('sellerClaim.legNoSplit'), reason: text('sellerClaim.noSplit') });
  const expected = sellerPays(r);
  for (const wd of withdrawn) {
    const want = expected?.find((e) => e.asset.toLowerCase() === wd.asset.toLowerCase())?.amount ?? wd.amount;
    legs.push(
      freedLeg(
        {
          freed: freedInVault(logs, diamond, account, wd.asset, [OWN_RELEASE], { ref: r.loanId }),
          expected: want,
          what: (v) => w.amount(wd.asset, v, false),
          exact: (v) => w.amount(wd.asset, v, true),
          label: (what) => format('payout.legCredit', { what }),
        },
        copy,
      ),
    );
  }
  // A reviewed asset the withdrawal did not move at all is flagged.
  for (const e of expected ?? [])
    if (!withdrawn.some((wd) => wd.asset.toLowerCase() === e.asset.toLowerCase()))
      legs.push(missing(format('payout.legCredit', { what: w.amount(e.asset, e.amount, false) }), text('sellerClaim.notWithdrawn')));
  return legs;
}
