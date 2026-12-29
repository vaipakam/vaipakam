import { PlaceIcon } from '../../shared/ui/Icon';
import { useAccount } from 'wagmi';
import { useOwnStateClient } from '../../chain/ownRail';
import { getSupportedChain } from '../../chain/chains';
import { useLoanClaims } from '../../shared/claims/useLoanClaims';
import { ReadyToClaim } from '../../shared/claims/ReadyToClaim';
import { RewardsWidget } from '../../shared/claims/RewardsWidget';
import { useCopy } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { useTokenMeta } from '../../shared/reads/tokens';
import { reviewIdentity } from '../../shared/ui/ActionFlow';
import { SendPayoutStep } from '../../shared/protection/SendPayoutStep';
import { PayoutQueue } from '../../shared/protection/PayoutQueue';
import { SellerClaims } from '../../shared/claims/SellerClaims';
import { KeptAmounts } from '../../shared/claims/KeptAmounts';
import { Reserves } from '../../shared/claims/Reserves';
import { ClaimAll } from '../../shared/claims/ClaimAll';
import { FrozenNotice, useFrozenState } from '../../shared/sanctions/FrozenNotice';
import { ClaimCard, HeldClaimCard, useHeldClaims } from './ClaimCards';
import { ManagedAccounts } from './ManagedAccounts';
import { OwnStamp } from '../../shared/ui/OwnStamp';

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
 * (LN-62), the offer money set apart for a position token it holds (#3744),
 * and a protected account's payout queue (LN-54, LN-55, LN-56): what
 * waits, under which request code, and the release, cancel and co-sign
 * actions this wallet may take. An account the wallet manages since it
 * replaced that account's wallet has its own part: its loan payouts, its
 * borrowing reserves and its set-apart offer money, collected into that account's vault and never counted
 * among the wallet's own.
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
  // is retired), but its claim flow must stay reachable until the reader closes
  // its finish card, also after leaving the page and coming back. So every
  // claim flow the store holds for this wallet and network that the list no
  // longer shows is drawn from the store's own record of it.
  const live = new Set(rows.map((r) => `${r.side}:${r.loanId}`));
  // One made for an account the wallet manages is drawn under that account.
  const held = useHeldClaims(own ? reviewIdentity(own) : null).filter((h) => h.managed === null && !live.has(`${h.side}:${h.loanId}`));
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
          <SendPayoutStep own={own} chain={book.chain} />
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
          <KeptAmounts own={own} chain={book.chain} frozen={frozen} />
          <ManagedAccounts own={own} chain={book.chain} frozen={frozen} />
          <PayoutQueue own={own} chain={book.chain} />
          <RewardsWidget />
        </>
      )}
    </main>
  );
}
