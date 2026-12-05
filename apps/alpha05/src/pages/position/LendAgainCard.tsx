import { useNavigate } from 'react-router-dom';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { lendAgain } from '../../shared/desk/lendAgain';
import type { LoanDetails } from '../../shared/positions/loanView';
import type { TokenMetaMap } from '../../shared/reads/tokens';
import type { TicketInput } from '../../shared/desk/ticket';
import type { SignDraft } from '../../shared/desk/signNew';
import type { PostDraft } from '../../shared/post/postReview';
import { useStoredValue } from '../../shared/tx/txStore';
import { ticketKey } from '../desk/OrderTicket';

type Hex = `0x${string}`;

const NOT_OFFERED: Readonly<Record<'nft-collateral' | 'lifecycle' | 'other', CopyKey>> = {
  'nft-collateral': 'privateLink.againNotOffered',
  lifecycle: 'privateLink.againNotLifecycle',
  other: 'privateLink.againNotOther',
};

/**
 * #4204 — on a repaid loan, either party may start a new private order with
 * the other on the same terms. The button only fills the desk's ticket and
 * opens it; the order is reviewed and signed there, or not at all.
 */
export function LendAgainCard({ loan, repaid, viewer, meta }: { loan: LoanDetails; repaid: boolean; viewer: Hex; meta: TokenMetaMap | null }) {
  const { text } = useCopy();
  const navigate = useNavigate();
  const again = lendAgain(loan, repaid, viewer, meta);
  const key = again.kind === 'offer' ? ticketKey(again.market) : 'desk.ticket:none';
  const [, setInput] = useStoredValue<TicketInput>(`${key}:input`);
  // A review the desk already holds for this market (a post, a signing, or
  // one waiting on the Terms) is shown there in place of the form. Filling
  // the form under it would leave the person facing the earlier order's
  // terms, possibly for another wallet, and replacing it could cut across a
  // signature or transaction in flight: so it is left alone and said.
  const [draft] = useStoredValue<PostDraft>(`${key}:draft`);
  const [pending] = useStoredValue<PostDraft>(`${key}:pending`);
  const [sign] = useStoredValue<SignDraft>(`${key}:sign`);
  const reviewOpen = draft !== null || pending !== null || sign !== null;
  if (again.kind === 'none') return null;
  if (again.kind === 'not-offered') {
    return (
      <p className={again.reason === 'lifecycle' ? 'tier-a' : 'tier-b'} data-testid="position-again-not-offered" data-reason={again.reason}>
        {text(NOT_OFFERED[again.reason])}
      </p>
    );
  }
  return (
    <section className="home-section" aria-labelledby="position-again-title" data-testid="position-again">
      <h2 id="position-again-title">{text(again.input.side === 'lender' ? 'privateLink.lendAgain' : 'privateLink.borrowAgain')}</h2>
      <p className="tier-a">{text('privateLink.againNote')}</p>
      {reviewOpen ? (
        <>
          <p className="tier-a" data-testid="position-again-review-open">
            {text('privateLink.againReviewOpen')}
          </p>
          <button type="button" className="btn" onClick={() => navigate(`/desk?market=${again.key}`)} data-testid="position-again-go-review">
            {text('privateLink.againGoToReview')}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn"
          onClick={() => {
            setInput(again.input);
            navigate(`/desk?market=${again.key}`);
          }}
          data-testid="position-again-open"
        >
          {text(again.input.side === 'lender' ? 'privateLink.lendAgain' : 'privateLink.borrowAgain')}
        </button>
      )}
    </section>
  );
}
