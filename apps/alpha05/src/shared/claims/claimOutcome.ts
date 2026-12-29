/**
 * RB-CONFIDENCE — a loan claim's measured outcome, one leg per thing the
 * review promised: the claim record itself, each token the claim paid
 * (grouped by token, since the claim row and funds held for the lender can be
 * the same token), each NFT, and whether the loan settled.
 *
 * A claim pays the current holder's VAULT, credited as the holder's own free
 * funds, which the holder then withdraws: measured from the Diamond's own
 * record of that movement into the claimant's vault (`vaultCredit`). A
 * matching reward a claim-time match pays the claimant goes to the wallet,
 * or, under protected mode, is queued, kept in the vault or paid into it (the
 * Diamond's own payout records say which), and is measured with the rest.
 * A figure that differs from the review is stated beside it, never hidden;
 * on a loan in fallback a match at claim time can change what the claim row
 * pays in ways the protocol records only in part, so when the logs show a
 * match the card says so and states what each token delivered instead of a
 * comparison with the review; the claimant, as that match's matcher, is paid
 * a reward in the principal token of each loan the match paid, stated and
 * measured with the rest.
 *
 * #4537 C4 — a basket closed in kind: the lender's shares are measured from
 * what the claim recorded handing over
 * (`BasketSliceHandedOver`), each share a token refused is stated as still
 * recorded (`BasketSliceKept`) with where to collect it, and the rest held
 * for the borrower's side from what the borrower's claim released
 * (`BasketRestReleased`). The borrower's claim leaves a rest whose token
 * refuses the move recorded, and keeps the position token, so its claim
 * record says what was paid, never that nothing is left: a reviewed share the
 * transaction recorded nothing for is stated as not moved, with where to
 * collect it.
 *
 * Any other payout whose token refused the move (`ClaimPartKept`) is stated as
 * still recorded, and is left out of what the claim should have delivered.
 */
import type { Log } from 'viem';
import type { CopyAccess } from '../copy/useCopy';
import { moved } from '../offers/acceptOutcome';
import { readVault } from '../offers/reads';
import type { AnchoredReader } from '../tx/anchored';
import { payoutOutcomes, vaultCredit, type PayoutOutcome, type Protection } from '../protection/payout';
import { forReader } from '../protection/managedCopy';
import { creditLeg, payoutLegs, routedLeg } from '../protection/payoutCopy';
import { missing, type LegOutcome } from '../tx/outcome';
import { shortAddress } from '../ui/format';
import { basketRestReleased, basketSliceOutcome, claimRecorded, loanSettled, matchedInTx, nftArrived, partsKept, surplusPaid, type KeptPart } from './claimLog';
import { ASSET_ERC20, type ClaimLane } from './loanClaim';
import { laneLabel } from './loanClaimReceipt';
import type { LoanClaimReview } from './loanClaimReview';

type Hex = `0x${string}`;

export interface OutcomeText {
  copy: Pick<CopyAccess, 'text' | 'format'>;
  /** A token amount in short and in exact figures. */
  amount: (asset: Hex, v: bigint) => string;
  exact: (asset: Hex, v: bigint) => string;
  /** An NFT payout in words. */
  nft: (lane: ClaimLane) => string;
}

/** A matching reward this claim's transaction paid the claimant, with its
 *  token resolved from the leg's loan (null when that read failed). */
export interface PaidIncentive {
  loanId: bigint;
  asset: Hex | null;
  amount: bigint;
}

/** The claimant's vault as read at the transaction's block, or null when it
 *  could not be read (a credit there is then stated as unmeasured). */
export type ClaimantVault = Hex | null;

const ZERO = '0x0000000000000000000000000000000000000000';

/** The claimant's vault at the claim's own block (the claim creates one for
 *  a holder that had none), or null when it could not be read. */
export async function readClaimantVault(at: AnchoredReader, diamond: Hex, account: Hex): Promise<ClaimantVault> {
  try {
    const vault = await at.read((c, b) => readVault(c, diamond, account, b));
    return vault.toLowerCase() === ZERO ? null : vault;
  } catch {
    return null;
  }
}

/** Where the transaction put a payout of `asset` to the claimant: what the
 *  claims of `refs` credited to its vault, then every place the payout
 *  records routed it (a matching reward under protected mode). */
export function claimOutcomes(logs: readonly Log[], diamond: Hex, account: Hex, vault: Hex, asset: Hex, refs: readonly bigint[], tokenId?: bigint): PayoutOutcome[] {
  const credit = vaultCredit(logs, diamond, vault, asset, { ref: refs, tokenId });
  return [...(credit ? [credit] : []), ...payoutOutcomes(logs, diamond, account, asset, tokenId)];
}

/** Token totals a claim should have paid, keyed by token. */
type TokenTotals = Map<string, { asset: Hex; amount: bigint }>;

function addToken(byToken: TokenTotals, asset: Hex, amount: bigint): void {
  const k = asset.toLowerCase();
  byToken.set(k, { asset: byToken.get(k)?.asset ?? asset, amount: (byToken.get(k)?.amount ?? 0n) + amount });
}

/**
 * #4537 C4 — the basket payouts of this transaction: each lender share handed
 * over and each rest released is added to the token totals at the amount the
 * record moved (the vault credit is then measured against it), each share a
 * token refused is a leg saying it stays recorded, and a reviewed basket
 * payout the transaction recorded nothing for is a leg saying so.
 */
function basketLegs(r: LoanClaimReview, logs: readonly Log[], diamond: Hex, byToken: TokenTotals, t: OutcomeText): LegOutcome[] {
  const { text, format } = t.copy;
  const legs: LegOutcome[] = [];
  const slicesReviewed = r.lanes.some((l) => l.kind === 'basketSlice');
  if (r.side === 'lender' && slicesReviewed) {
    const { handedOver, kept } = basketSliceOutcome(logs, diamond, r.loanId);
    if (handedOver.length === 0 && kept.length === 0)
      legs.push(missing(text(forReader('loanClaim.legSlices', r.managed)), text('loanClaim.slicesNone')));
    for (const h of handedOver) addToken(byToken, h.asset, h.amount);
    for (const k of kept)
      legs.push({ status: 'not-done', label: format('loanClaim.legPartKept', { part: laneLabel('basketSlice', r.side, t.copy, r.managed), amount: t.amount(k.asset, k.amount) }), reason: text(forReader('loanClaim.partKept', r.managed)), proof: 'stated' });
  }
  const rest = r.lanes.filter((l) => l.kind === 'basketRest');
  if (r.side === 'borrower' && rest.length > 0) {
    const released = basketRestReleased(logs, diamond, r.loanId);
    for (const m of released) addToken(byToken, m.asset, m.amount);
    for (const l of rest)
      if (!released.some((m) => m.asset.toLowerCase() === l.asset.toLowerCase()))
        legs.push(missing(format('loanClaim.legRestLeft', { amount: t.amount(l.asset, l.amount) }), text(forReader('loanClaim.restNotReleased', r.managed))));
  }
  return legs;
}

/** Each token's measured delivery against what it should have come to. */
function tokenLegs(
  r: LoanClaimReview,
  logs: readonly Log[],
  diamond: Hex,
  account: Hex,
  vault: ClaimantVault,
  byToken: TokenTotals,
  matched: boolean,
  t: OutcomeText,
): LegOutcome[] {
  const { text, format } = t.copy;
  const legs: LegOutcome[] = [];
  for (const { asset, amount: reviewed } of byToken.values()) {
    if (vault === null) {
      if (reviewed > 0n) legs.push({ status: 'unknown', label: creditLeg(t.amount(asset, reviewed), t.copy, r.managed), reason: text('payout.vaultUnread') });
      continue;
    }
    const outcomes = claimOutcomes(logs, diamond, account, vault, asset, [r.loanId]);
    const wallet = moved(logs, asset, null, account);
    const delivered = outcomes.reduce((total, o) => total + o.amount, wallet);
    if (reviewed === 0n && delivered === 0n) continue;
    legs.push(
      ...payoutLegs(
        {
          outcomes,
          wallet,
          expected: matched && delivered > 0n ? delivered : reviewed,
          protection: r.protection,
          what: (v) => t.amount(asset, v),
          exact: (v) => t.exact(asset, v),
          walletLeg: (what) => (r.managed === null ? format('loanClaim.legArrived', { amount: what }) : format('loanClaim.mLegArrived', { amount: what, address: shortAddress(r.managed) })),
          routed: (o, what) => routedLeg(o, what, r.protection, t.copy, r.managed),
          walletOther: (got, want) => format('loanClaim.arrivedOther', { amount: got, expected: want }),
          none: (what) => creditLeg(what, t.copy, r.managed),
        },
        t.copy,
      ),
    );
  }
  return legs;
}

/** Whether this claim was the last thing the loan waited for. */
function settledLegs(r: LoanClaimReview, logs: readonly Log[], diamond: Hex, t: OutcomeText): LegOutcome[] {
  return loanSettled(logs, diamond, r.loanId) ? [{ status: 'done', label: t.copy.text('loanClaim.legSettled') }] : [];
}

/** What was kept, in words: an amount, or the NFT the review named. */
function keptAmount(k: KeptPart, lanes: readonly ClaimLane[], t: OutcomeText): string {
  const nft = lanes.find((l) => l.kind === k.kind && l.assetType !== ASSET_ERC20 && l.asset.toLowerCase() === k.asset.toLowerCase());
  return nft ? t.nft({ ...nft, amount: k.amount }) : t.amount(k.asset, k.amount);
}

/**
 * The finish card's legs. `account` is whose payout it is: the reader, or the
 * holder they collect for (`r.managed`), with that holder's `vault`. A
 * matching reward is the collecting wallet's own, so one paid while collecting
 * for another account is stated from the protocol's record and never counted
 * in what that account's vault received.
 */
export function measureLoanClaim(
  r: LoanClaimReview,
  logs: readonly Log[],
  diamond: Hex,
  account: Hex,
  vault: ClaimantVault,
  t: OutcomeText,
  incentives: readonly PaidIncentive[] = [],
): LegOutcome[] {
  const { text, format } = t.copy;
  const legs: LegOutcome[] = [];
  const record = claimRecorded(logs, diamond, r.loanId, r.side);
  if (record === null) {
    legs.push(missing(format(r.side === 'lender' ? 'loanClaim.titleLender' : 'loanClaim.titleBorrower', { id: r.loanId.toString() }), text('loanClaim.notClaimed')));
    return legs;
  }
  legs.push({ status: 'done', label: format('loanClaim.legRecorded', { id: r.loanId.toString() }) });

  // What each payout should come to: the claim row as the protocol recorded
  // paying it (a claim-time match can rewrite it), the rest as reviewed.
  // A payout the protocol recorded keeping is said, and nothing is expected of it.
  const kept = partsKept(logs, diamond, r.loanId, r.side);
  const isKept = (l: ClaimLane) => kept.some((k) => k.kind === l.kind && k.asset.toLowerCase() === l.asset.toLowerCase() && (k.kind !== 'surplus' || k.amount === l.amount));
  for (const k of kept)
    legs.push({
      status: 'not-done',
      label: format('loanClaim.legPartKept', { part: laneLabel(k.kind, r.side, t.copy, r.managed), amount: keptAmount(k, r.lanes, t) }),
      reason: text(forReader('loanClaim.partKept', r.managed)), proof: 'stated',
    });
  const reviewed = r.lanes.filter((l) => !isKept(l));
  const lanes = reviewed.map((l): ClaimLane => (l.kind === 'row' && l.assetType === ASSET_ERC20 ? { ...l, asset: record.asset, amount: record.amount } : l));
  const reviewedRow = reviewed.find((l) => l.kind === 'row' && l.assetType === ASSET_ERC20);
  const nftRow = reviewed.some((l) => l.kind === 'row' && l.assetType !== ASSET_ERC20);
  // A row the review found empty that the protocol paid all the same (a
  // claim-time match recorded one) is measured too.
  if (!reviewedRow && !nftRow && record.amount > 0n) lanes.unshift({ kind: 'row', asset: record.asset, assetType: ASSET_ERC20, tokenId: 0n, amount: record.amount });
  const rowMoved = reviewedRow ? reviewedRow.amount !== record.amount || reviewedRow.asset.toLowerCase() !== record.asset.toLowerCase() : !nftRow && record.amount > 0n;
  // On a loan in fallback the claim runs the protocol's match first. A match
  // rewrites what the claim pays in more than one place (a full match the
  // row, a partial one the funds held for the lender, which the protocol
  // pays with no record of its own), so when the logs show one, the review's
  // figures no longer describe this claim: that is said, and each token is
  // measured from what the transaction delivered rather than compared with
  // the review. A token of the review that delivered nothing is still flagged.
  const matched = matchedInTx(logs, diamond, r.loanId);
  if (matched) legs.push({ status: 'done', label: format('loanClaim.legRowMatched', { amount: t.amount(record.asset, record.amount) }) });
  else if (rowMoved)
    legs.push({
      status: 'unknown',
      label: format('loanClaim.legRowPaid', { amount: t.amount(record.asset, record.amount) }),
      reason: format('loanClaim.rowOther', {
        amount: t.exact(record.asset, record.amount),
        expected: reviewedRow ? t.exact(reviewedRow.asset, reviewedRow.amount) : t.exact(record.asset, 0n),
      }),
    });
  const surplus = reviewed.find((l) => l.kind === 'surplus');
  if (surplus && !surplusPaid(logs, diamond, r.loanId))
    legs.push(missing(laneLabel('surplus', r.side, t.copy, r.managed), text('loanClaim.surplusNotPaid')));

  // Tokens, grouped: the claim row and held funds can share one. A basket's
  // shares and rest are added at what the transaction recorded moving.
  const byToken: TokenTotals = new Map();
  for (const l of lanes) {
    if (l.assetType !== ASSET_ERC20 || l.amount === 0n || l.kind === 'basketSlice' || l.kind === 'basketRest') continue;
    addToken(byToken, l.asset, l.amount);
  }
  legs.push(...basketLegs(r, logs, diamond, byToken, t));
  // The matcher's reward a claim-time match paid the claimant: stated, and
  // its token measured with the rest (the collateral token's too), so it is
  // never dropped.
  for (const i of incentives) {
    if (i.asset === null) {
      legs.push({ status: 'unknown', label: text('loanClaim.legIncentiveUnread'), reason: format('loanClaim.incentiveUnread', { id: i.loanId.toString() }) });
      continue;
    }
    legs.push({ status: 'done', label: format('loanClaim.legIncentive', { amount: t.amount(i.asset, i.amount) }) });
    if (r.managed === null) addToken(byToken, i.asset, i.amount);
  }
  // A match can pay the loan's own tokens whatever the review named (the
  // match's proceeds come in the principal token through the funds held for
  // the lender, rewards can round to nothing), so after a match both are
  // measured too; a token that delivered nothing and was owed nothing is
  // left out.
  if (matched && Number(r.loan.assetType) === ASSET_ERC20)
    for (const asset of [r.loan.principalAsset, r.loan.collateralAsset]) if (!byToken.has(asset.toLowerCase())) byToken.set(asset.toLowerCase(), { asset, amount: 0n });
  legs.push(...tokenLegs(r, logs, diamond, account, vault, byToken, matched, t));

  for (const l of lanes) {
    if (l.assetType === ASSET_ERC20) continue;
    legs.push(...nftLegs(logs, diamond, account, vault, [r.loanId], l, (n) => t.nft({ ...l, amount: n }), r.protection, t.copy, r.managed));
  }

  legs.push(...settledLegs(r, logs, diamond, t));
  return legs;
}

/**
 * One NFT payout's finish-card legs: what the claims of `refs` credited of
 * THIS token (matched by collection and token id) to the claimant's vault,
 * each other place the routing records put it, and the wallet if it arrived
 * there, each named with the quantity that went there, done only when they
 * account for the whole amount promised; else one leg saying it did not
 * arrive. `label` names the NFT with a quantity.
 */
export function nftLegs(
  logs: readonly Log[],
  diamond: Hex,
  account: Hex,
  vault: ClaimantVault,
  refs: readonly bigint[],
  p: { asset: Hex; assetType: number; tokenId: bigint; amount: bigint },
  label: (amount: bigint) => string,
  protection: Protection | null,
  copy: Pick<CopyAccess, 'text' | 'format'>,
  managed: Hex | null = null,
): LegOutcome[] {
  if (vault === null) return [{ status: 'unknown', label: creditLeg(label(p.amount), copy, managed), reason: copy.text('payout.vaultUnread') }];
  const routed = claimOutcomes(logs, diamond, account, vault, p.asset, refs, p.tokenId);
  const arrived = nftArrived(logs, p.asset, p.assetType, p.tokenId, account);
  const total = routed.reduce((t, o) => t + o.amount, 0n) + arrived;
  if (total < p.amount) return [missing(creditLeg(label(p.amount), copy, managed), copy.text('loanClaim.nftNotArrived'))];
  const out: LegOutcome[] = routed.map((o) => ({ status: 'done', label: routedLeg(o, label(o.amount), protection, copy, managed) }));
  if (arrived > 0n) out.push({ status: 'done', label: managed === null ? copy.format('loanClaim.legNft', { nft: label(arrived) }) : copy.format('loanClaim.mLegArrived', { amount: label(arrived), address: shortAddress(managed) }) });
  return out;
}
