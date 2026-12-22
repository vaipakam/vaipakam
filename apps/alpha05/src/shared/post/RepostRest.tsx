import { useNavigate } from 'react-router-dom';
import { useCopy } from '../copy/useCopy';
import type { StoredOffer } from '../offers/acceptTerms';
import { tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useStoredValue } from '../tx/txStore';
import { formatUtc } from '../ui/format';
import { useNow } from '../ui/useNow';
import { startState, type WizardState } from '../wizard/wizardModel';
import { dueByRepost } from './dueBy';
import { REQUEST_KEY, REQUEST_PAIR_STORE } from './OfferForm';
import type { PostDraft } from './postReview';
import type { PostInput } from './postModel';

type Hex = `0x${string}`;

/**
 * #4734 bridge: on the creator's own lapsed request that was posted "due by"
 * a date, the rest can be posted again for the same date. The button only
 * fills the borrow page's request form (the rest, the same date, rate and
 * terms) and opens it; the new term and expiry are worked out at review from
 * the chain's clock, and nothing is posted without that review.
 */
export function RepostRest({ offer, viewer, chainId, meta }: { offer: StoredOffer; viewer: Hex; chainId: number; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const navigate = useNavigate();
  const now = useNow();
  const [, setInput] = useStoredValue<PostInput>(`${REQUEST_KEY}:input`);
  const [, setComposing] = useStoredValue<boolean>(`${REQUEST_KEY}:composing`);
  // The form's step record is tied to the wallet and network it was kept
  // for; one left from another wallet would clear the seeded form when it
  // mounts, so the repost starts a fresh record for this one.
  const [, setWizard] = useStoredValue<WizardState>(`${REQUEST_KEY}:wizard`);
  const [, setPair] = useStoredValue<{ lending: Hex; collateral: Hex }>(`${REQUEST_PAIR_STORE}:draft:${chainId}`);
  // A request already under review on the borrow page is left alone: filling
  // the form under it could cut across a signature in flight.
  const [draft] = useStoredValue<PostDraft>(`${REQUEST_KEY}:draft`);
  const [pending] = useStoredValue<PostDraft>(`${REQUEST_KEY}:pending`);
  const [choice] = useStoredValue<PostDraft>(`${REQUEST_KEY}:choice`);
  const lending = meta?.[offer.lendingAsset.toLowerCase()]?.decimals;
  const collateral = meta?.[offer.collateralAsset.toLowerCase()]?.decimals;
  if (lending == null || collateral == null) return null;
  const repost = dueByRepost(offer, viewer, BigInt(Math.floor(now / 1000)), { lending, collateral });
  if (repost === null) return null;
  const reviewOpen = draft !== null || pending !== null || choice !== null;
  return (
    <div data-testid="offer-repost-rest">
      <p className="tier-a">{format('offerPage.repostNote', { amount: tokenAmount(repost.rest.amount, offer.lendingAsset, meta, format) })}</p>
      {repost.shifted && (
        <p className="tier-a" data-testid="offer-repost-zone">
          {text('offerPage.repostZoneNote')}
        </p>
      )}
      {reviewOpen ? (
        <p className="tier-a" data-testid="offer-repost-review-open">
          {text('offerPage.repostReviewOpen')}
        </p>
      ) : (
        <button
          type="button"
          className="btn"
          onClick={() => {
            setPair({ lending: offer.lendingAsset, collateral: offer.collateralAsset });
            setWizard(startState(`${chainId}:${viewer.toLowerCase()}`));
            setInput(repost.input);
            setComposing(true);
            navigate('/borrow');
          }}
          data-testid="offer-repost-open"
        >
          {format('offerPage.repostRest', { date: formatUtc(Number(repost.dueBy)) })}
        </button>
      )}
    </div>
  );
}
