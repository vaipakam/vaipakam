/**
 * #4475 — the liquidation line and discount a loan would record when it
 * opens, as every accept review that binds them shows them (the direct
 * accept and the signed-offer fill). The signer signs exactly these figures
 * as the borrower's bound.
 */
import { copy } from '../content/copy';
import { openingStampRows } from '../contracts/openingStamp';
import type { OpeningStampReview } from '../contracts/useOpeningStampReview';

export function OpeningStampList({ review }: { review: OpeningStampReview }) {
  const t = copy.acceptTerms;
  if (!review.shown) return null;
  if (review.stamp) {
    return (
      <div className="opening-stamp" style={{ margin: '8px 0' }}>
        <p style={{ margin: '0 0 4px', fontWeight: 600, fontSize: '0.9rem' }}>{t.stampHeading}</p>
        <dl style={{ margin: 0, fontSize: '0.85rem' }}>
          {openingStampRows(review.stamp).map((row) => (
            <div key={row.label} style={{ margin: '2px 0' }}>
              <dt style={{ display: 'inline', fontWeight: 600 }}>{row.label}: </dt>
              <dd style={{ display: 'inline', margin: 0 }}>{row.value}</dd>
            </div>
          ))}
        </dl>
        <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
          {t.stampBoundNote}
        </p>
      </div>
    );
  }
  if (review.failed) {
    return (
      <div className="banner banner-warn" role="alert" style={{ margin: '8px 0' }}>
        <span className="banner-body">{t.stampCheckFailed}</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={review.refetch}>
          {copy.offerFlow.retry}
        </button>
      </div>
    );
  }
  return (
    <p className="muted" style={{ margin: '8px 0' }}>
      {t.stampChecking}
    </p>
  );
}
