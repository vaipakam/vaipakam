/**
 * The Claims page's loan payout cards: one payout with its claim, and a claim
 * still held after its row left the list. Shared by the wallet's own list and
 * the lists of the accounts it manages.
 */
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { ClaimChoice, ManagedClaimStart } from '../../shared/claims/ClaimWithdraw';
import { LoanClaim, parseLoanClaimKey, useLoanClaimHeld } from '../../shared/claims/LoanClaim';
import { ASSET_ERC20, slicesUnread, type ClaimSide } from '../../shared/claims/loanClaim';
import { laneLabel } from '../../shared/claims/loanClaimReceipt';
import type { LoanClaimReview } from '../../shared/claims/loanClaimReview';
import type { LoanClaimRow } from '../../shared/claims/loanClaimRows';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { claimVerdict } from '../../shared/eligibility/claim';
import { assetAmount } from '../../shared/positions/assetAmount';
import { forReader } from '../../shared/protection/managedCopy';
import { managedBy } from '../../shared/protection/manager';
import type { TokenMetaMap } from '../../shared/reads/tokens';
import type { FrozenState } from '../../shared/sanctions/posture';
import { useTxEntries, useTxStore } from '../../shared/tx/txStore';
import { useNow } from '../../shared/ui/useNow';

type Hex = `0x${string}`;

/** One loan payout: what it pays, and its claim, offered by its rule. */
export function ClaimCard({
  row: r,
  paused,
  frozen,
  own,
  chain,
  meta,
}: {
  row: LoanClaimRow;
  paused: boolean | null;
  frozen: FrozenState | undefined;
  own: OwnStateClient;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
}) {
  const copy = useCopy();
  const { format } = copy;
  // A payout of an account the reader manages is named as that account's.
  const managed = managedBy(r.holder, r.manager, own.account);
  const text = (k: CopyKey) => copy.text(forReader(k, managed));
  const nowMs = useNow();
  const flow = useLoanClaimHeld(r.loanId, r.side);
  const verdict = r.loan
    ? claimVerdict(
        { side: r.side, status: Number(r.loan.status), loanAssetType: Number(r.loan.assetType), paused, holder: r.holder, manager: r.manager, claim: r.claim, frozen },
        own.account,
        copy,
        nowMs,
      )
    : null;
  const payouts = r.lanes.map((l) => ({
    label: laneLabel(l.kind, r.side, copy, managed),
    value:
      l.assetType === ASSET_ERC20
        ? assetAmount({ asset: l.asset, assetType: l.assetType, amount: l.amount, tokenId: 0n, quantity: 0n }, meta, format)
        : assetAmount({ asset: l.asset, assetType: l.assetType, amount: 0n, tokenId: l.tokenId, quantity: l.amount }, meta, format),
  }));
  return (
    <li className="card" data-claim={`${r.side}:${r.loanId}`}>
      <p className="row-head">
        <Link to={`/positions/${r.loanId.toString()}`}>
          {format('positions.payoutRow', { id: r.loanId.toString(), side: text(r.side === 'lender' ? 'positions.sideLender' : 'positions.sideBorrower') })}
        </Link>
      </p>
      {r.claim === null ? (
        <p className="tier-a">{text('claims.rowUnread')}</p>
      ) : slicesUnread(r.side, r.claim) && payouts.length === 0 ? (
        <p className="tier-a">{text('loanClaim.slicesUnread')}</p>
      ) : payouts.length === 0 ? (
        <p className="tier-b">{text('loanClaim.zeroClaim')}</p>
      ) : (
        <dl className="facts">
          {payouts.map((p) => (
            <Fragment key={p.label}>
              <dt className="tier-b">{p.label}</dt>
              <dd>{p.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {r.claim !== null && payouts.length > 0 && slicesUnread(r.side, r.claim) ? <p className="tier-a">{text('loanClaim.slicesUnread')}</p> : null}
      {flow.held ? (
        <LoanClaim loanId={r.loanId} side={r.side} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
      ) : verdict?.state === 'open' && managed !== null ? (
        <ManagedClaimStart testId={`claims-open-${r.side}-${r.loanId}`} onStart={() => flow.start('keep')} />
      ) : verdict?.state === 'open' ? (
        <ClaimChoice testId={`claims-open-${r.side}-${r.loanId}`} onStart={flow.start} />
      ) : verdict ? (
        <p className={verdict.state === 'unknown' ? 'tier-a' : 'tier-b'} data-code={verdict.refusals[0]?.code}>
          {verdict.state === 'unknown' ? text('loanClaim.unknown') : verdict.refusals[0]?.reason}
        </p>
      ) : null}
    </li>
  );
}

/** The claim flows the store holds for `identity` (a wallet on a network):
 *  each one's loan and side, and the account it is for when that is not the
 *  wallet's own, from the review it stored. */
export function useHeldClaims(identity: string | null): { loanId: bigint; side: ClaimSide; managed: Hex | null }[] {
  const store = useTxStore();
  const entries = useTxEntries();
  if (identity === null) return [];
  return entries.flatMap(([key]) => {
    const claim = parseLoanClaimKey(key);
    if (claim === null) return [];
    const review = store.value<LoanClaimReview>(`${key}:review`);
    if (!review || review.identity !== identity || review.loanId !== claim.loanId || review.side !== claim.side) return [];
    return [{ ...claim, managed: review.managed ?? null }];
  });
}

/** A claim the list no longer shows (its position token burnt by the claim
 *  itself), drawn while its flow is held so the progress and the finish card
 *  stay reachable until the reader closes them. */
export function HeldClaimCard({ loanId, side, own, chain, meta }: { loanId: bigint; side: ClaimSide; own: OwnStateClient; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const flow = useLoanClaimHeld(loanId, side);
  if (!flow.held) return null;
  return (
    <li className="card" data-claim={`${side}:${loanId}`}>
      <p className="row-head">
        <Link to={`/positions/${loanId.toString()}`}>
          {format('positions.payoutRow', { id: loanId.toString(), side: text(side === 'lender' ? 'positions.sideLender' : 'positions.sideBorrower') })}
        </Link>
      </p>
      <LoanClaim loanId={loanId} side={side} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
    </li>
  );
}
