import { PlaceIcon } from '../../shared/ui/Icon';
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { useOwnStateClient, type OwnStateClient } from '../../chain/ownRail';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { LoanClaim, parseLoanClaimKey, useLoanClaimHeld } from '../../shared/claims/LoanClaim';
import type { ClaimSide } from '../../shared/claims/loanClaim';
import type { LoanClaimReview } from '../../shared/claims/loanClaimReview';
import type { LoanClaimRow } from '../../shared/claims/loanClaimRows';
import { useLoanClaims } from '../../shared/claims/useLoanClaims';
import { ReadyToClaim } from '../../shared/claims/ReadyToClaim';
import { laneLabel } from '../../shared/claims/loanClaimReceipt';
import { RewardsWidget } from '../../shared/claims/RewardsWidget';
import { ASSET_ERC20, slicesUnread } from '../../shared/claims/loanClaim';
import { useCopy } from '../../shared/copy/useCopy';
import { claimVerdict } from '../../shared/eligibility/claim';
import { WhyLink } from '../../shared/help/WhyLink';
import { assetAmount } from '../../shared/positions/assetAmount';
import { useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { useTxEntries, useTxStore } from '../../shared/tx/txStore';
import { reviewIdentity } from '../../shared/ui/ActionFlow';
import { PayoutQueue } from '../../shared/protection/PayoutQueue';
import { SellerClaims } from '../../shared/claims/SellerClaims';
import { Reserves } from '../../shared/claims/Reserves';
import { ClaimAll } from '../../shared/claims/ClaimAll';
import { ClaimChoice } from '../../shared/claims/ClaimWithdraw';
import { FrozenNotice, useFrozenState } from '../../shared/sanctions/FrozenNotice';
import type { FrozenState } from '../../shared/sanctions/posture';
import { OwnStamp } from '../../shared/ui/OwnStamp';
import { useNow } from '../../shared/ui/useNow';

type Hex = `0x${string}`;

/**
 * Claims (RB-CLAIM; LN-48, LN-49, LN-50, RW-71): the canonical list of what
 * the connected wallet can collect on its chain, each through the same flow
 * the loan page and Home open. Claim everything (LN-51) leads: every payout
 * ready now, each to include or leave out, collected in one transaction.
 * Loan payouts follow, found by the position
 * the wallet holds (a bought position pays its new holder), each row read
 * from the chain as its claim reads it, with every payout named and the
 * claim's rule deciding whether it is offered (RB-ELIG). Rewards follow, the
 * same section Home shows. Between them, the interest a position the wallet
 * sold still owes it (LN-52), the extension reserves it can take back
 * (LN-62), and a protected account's payout queue (LN-54, LN-55, LN-56): what
 * waits, under which request code, and the release, cancel and co-sign
 * actions this wallet may take.
 *
 * When the sanctions screen flags the wallet (LN-53, RB-FROZEN), the page
 * says so above everything: what is held for it waits, locked, until it is
 * de-listed, and no claim is offered.
 *
 * "Nothing to collect" is said only when every walk completed and its latest
 * read succeeded; a row whose claim could not be read stays, said so.
 */
export function ClaimsPage() {
  const { text, format } = useCopy();
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const served = connected && getSupportedChain(chainId) !== null;
  const own = useOwnStateClient();
  const { book, payouts, claims } = useLoanClaims();
  const rows = claims.data?.rows ?? [];
  // A collected payout leaves the list on the next read (its position token
  // is burnt), but its claim flow must stay reachable until the reader closes
  // its finish card, also after leaving the page and coming back. So every
  // claim flow the store holds for this wallet and network that the list no
  // longer shows is drawn from the store's own record of it.
  const live = new Set(rows.map((r) => `${r.side}:${r.loanId}`));
  const held = useHeldClaims(own ? reviewIdentity(own) : null).filter((h) => !live.has(`${h.side}:${h.loanId}`));
  const assets: Hex[] = rows.flatMap((r) => [...r.lanes.map((l) => l.asset), ...(r.loan ? [r.loan.principalAsset, r.loan.collateralAsset] : [])]);
  const meta = useTokenMeta(assets).data;
  const settled = book.read.error === null && claims.error === null && claims.data !== null && claims.data.complete;
  const frozen = useFrozenState(book.diamond, served && own ? own.account : null);

  return (
    <main className="page claims" aria-labelledby="claims-title">
      <h1 id="claims-title"><PlaceIcon place="/claims" size={27} />{text('claims.title')}</h1>
      {!connected && <p className="tier-b">{text('claims.connectPrompt')}</p>}
      {connected && !served && <p className="tier-b">{text('positions.unsupportedChain')}</p>}
      {served && book.chain && own && (
        <>
          <FrozenNotice state={frozen} />
          <ReadyToClaim claims={claims} bookFailed={book.read.state === 'failed'} frozen={frozen} account={own.account} />
          <ClaimAll own={own} chain={book.chain} payouts={payouts} payoutsFailed={book.read.state === 'failed' && payouts === null} frozen={frozen} />
          <section className="home-section" aria-labelledby="claims-loans">
            <h2 id="claims-loans">{text('claims.loansTitle')}</h2>
            <OwnStamp reads={[book.read, claims]} />
            {claims.data === null && claims.state !== 'failed' && book.read.state !== 'failed' && <p className="tier-b">{text('claims.reading')}</p>}
            {(claims.state === 'failed' || book.read.state === 'failed') && claims.data === null && (
              <p className="tier-a" data-testid="claims-failed">
                {format('claims.failed', { reason: claims.error ?? book.read.error ?? '' })}
              </p>
            )}
            {claims.data !== null && rows.length === 0 && settled && held.length === 0 && (
              <p className="tier-b home-empty" data-testid="claims-empty">
                {format('claims.empty', { chain: book.chain.name })}
              </p>
            )}
            {rows.length + held.length > 0 && (
              <ul className="rows" data-testid="claims-loan-rows">
                {rows.map((r) => (
                  <ClaimCard key={`${r.side}:${r.loanId}`} row={r} paused={claims.data?.paused ?? null} frozen={frozen} own={own} chain={book.chain!} meta={meta} />
                ))}
                {held.map((h) => (
                  <HeldClaimCard key={`${h.side}:${h.loanId}`} loanId={h.loanId} side={h.side} own={own} chain={book.chain!} meta={meta} />
                ))}
              </ul>
            )}
            {claims.data !== null && !claims.data.complete && <p className="tier-b">{text('claims.incomplete')}</p>}
            <WhyLink summaryKey="claims.howSummary" detailKey="loanClaim.why" />
          </section>
          <SellerClaims own={own} chain={book.chain} frozen={frozen} />
          <Reserves own={own} chain={book.chain} frozen={frozen} />
          <PayoutQueue own={own} chain={book.chain} />
          <RewardsWidget />
        </>
      )}
    </main>
  );
}

/** One loan payout: what it pays, and its claim, offered by its rule. */
function ClaimCard({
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
  const { text, format } = copy;
  const nowMs = useNow();
  const flow = useLoanClaimHeld(r.loanId, r.side);
  const verdict = r.loan
    ? claimVerdict(
        { side: r.side, status: Number(r.loan.status), loanAssetType: Number(r.loan.assetType), paused, holder: r.holder, claim: r.claim, frozen },
        own.account,
        copy,
        nowMs,
      )
    : null;
  const payouts = r.lanes.map((l) => ({
    label: laneLabel(l.kind, r.side, copy),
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
 *  each one's loan and side, from the review it stored. */
function useHeldClaims(identity: string | null): { loanId: bigint; side: ClaimSide }[] {
  const store = useTxStore();
  const entries = useTxEntries();
  if (identity === null) return [];
  return entries.flatMap(([key]) => {
    const claim = parseLoanClaimKey(key);
    if (claim === null) return [];
    const review = store.value<LoanClaimReview>(`${key}:review`);
    if (!review || review.identity !== identity || review.loanId !== claim.loanId || review.side !== claim.side) return [];
    return [claim];
  });
}

/** A claim the list no longer shows (its position token burnt by the claim
 *  itself), drawn while its flow is held so the progress and the finish card
 *  stay reachable until the reader closes them. */
function HeldClaimCard({ loanId, side, own, chain, meta }: { loanId: bigint; side: ClaimSide; own: OwnStateClient; chain: SupportedChain; meta: TokenMetaMap | null }) {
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
