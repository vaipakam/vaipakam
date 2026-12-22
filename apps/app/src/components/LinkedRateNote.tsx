/**
 * A rate-linked offer's rate on an accept review: the rate it would open at
 * now and that it is signed as the acceptor's limit, or why it has none.
 * Renders nothing for an offer with no market link.
 */
import { copy } from '../content/copy';
import { formatBpsAsPercent } from '../lib/format';
import type { FillRateReview } from '../contracts/useFillRateReview';

export function LinkedRateNote({ review }: { review: FillRateReview }) {
  if (!review.linked) return null;
  if (review.failed) {
    // The blocked check names itself and offers the retry.
    return (
      <div className="banner banner-warn" role="alert">
        <span className="banner-body">{copy.acceptTerms.checkFailed}</span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => review.refetch()}
        >
          {copy.offerFlow.retry}
        </button>
      </div>
    );
  }
  if (review.rate === undefined) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        {copy.acceptTerms.checking}
      </p>
    );
  }
  if ('refusal' in review.rate) {
    return (
      <div className="banner banner-warn" role="alert">
        <span className="banner-body">{copy.errors.acceptBlocked[review.rate.refusal]}</span>
      </div>
    );
  }
  return (
    <>
      <p style={{ margin: '4px 0' }}>
        {copy.basketAccept.rate(formatBpsAsPercent(Number(review.rate.rateBps)))}
      </p>
      <p className="muted" style={{ margin: '4px 0' }}>
        {copy.basketAccept.rateLinked}
      </p>
    </>
  );
}
