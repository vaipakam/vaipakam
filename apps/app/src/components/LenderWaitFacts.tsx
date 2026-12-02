/**
 * #4145 — how lender offers on one pair fared, shown to a lender posting an
 * offer on that pair. Past facts only: for the last 30 and 90 days, how long
 * the filled offers took (median and the middle half) beside how many were
 * cancelled, expired or are still open, because the times alone describe only
 * the offers that filled. Never a forecast, an expected time or a ranking.
 *
 * Every state the answer can carry is stated as itself: below the minimum,
 * not yet computed, the index behind, a window reaching before the index's
 * complete record, the read unavailable, or an answer the shared parser
 * refused. None of them shows a number.
 */
import { useQuery } from '@tanstack/react-query';
import type { LenderWaitWindow } from '@vaipakam/lib/lenderWaitAnswer';
import { copy } from '../content/copy';
import { fetchLenderWait, lenderWaitAskable, splitWaitSeconds } from '../data/lenderWait';
import { formatDateTime } from '../lib/format';

function durationText(sec: number): string {
  const t = copy.lenderWait;
  const d = splitWaitSeconds(sec);
  switch (d.unit) {
    case 'under-minute':
      return t.durUnderMinute;
    case 'minutes':
      return t.durMinutes(d.m);
    case 'hours':
      return t.durHours(d.h, d.m);
    case 'days':
      return t.durDays(d.d, d.h);
  }
}

function WindowFacts({ w, minPosted }: { w: LenderWaitWindow; minPosted: number }) {
  const t = copy.lenderWait;
  let body: React.ReactNode;
  if (w.state === 'indexer-behind') body = <p className="muted">{t.behind}</p>;
  else if (w.state === 'not-computed') body = <p className="muted">{t.notComputed}</p>;
  else if (w.state === 'history-incomplete') body = <p className="muted">{t.historyIncomplete}</p>;
  else {
    body = (
      <>
        {w.state === 'withheld' ? <p className="muted">{t.withheld(minPosted)}</p> : null}
        {w.state === 'shown' && w.medianSec !== null && w.p25Sec !== null && w.p75Sec !== null ? (
          <>
            <p>
              {t.medianLabel} <strong>{durationText(w.medianSec)}</strong>.
            </p>
            <p>{t.middleHalf(durationText(w.p25Sec), durationText(w.p75Sec))}</p>
          </>
        ) : null}
        {w.state === 'shown' && w.filled === 0 ? <p>{t.noneFilled}</p> : null}
        <p>{t.counts(w.posted, w.filled, w.cancelled, w.expired, w.open)}</p>
        <p className="muted">{t.lenders(w.lenders)}</p>
        <p className="muted">{t.leftOut(w.oneAddress)}</p>
      </>
    );
  }
  return (
    <div data-testid={`lender-wait-${w.windowDays}`} data-state={w.state}>
      <h4 style={{ margin: '8px 0 4px' }}>{t.windowLabel(w.windowDays)}</h4>
      {body}
    </div>
  );
}

export function LenderWaitFacts({
  chainId,
  lendingAsset,
  collateralAsset,
}: {
  chainId: number;
  lendingAsset: string;
  collateralAsset: string;
}) {
  const t = copy.lenderWait;
  const askable = lenderWaitAskable(lendingAsset, collateralAsset);
  const read = useQuery({
    queryKey: ['lenderWait', chainId, lendingAsset.toLowerCase(), collateralAsset.toLowerCase()],
    queryFn: () => fetchLenderWait(chainId, lendingAsset, collateralAsset),
    enabled: askable,
    staleTime: 5 * 60_000,
  });
  if (!askable || read.isPending) return null;
  const r = read.data;
  return (
    <section className="card" data-testid="lender-wait" aria-labelledby="lender-wait-title" style={{ marginBottom: 16 }}>
      <h3 id="lender-wait-title" style={{ marginTop: 0 }}>
        {t.title}
      </h3>
      <p className="muted">{t.notice}</p>
      {!r || r.kind === 'unavailable' ? (
        <p className="muted" data-testid="lender-wait-unavailable">
          {t.unavailable}
        </p>
      ) : r.kind === 'malformed' ? (
        <p className="muted" data-testid="lender-wait-malformed">
          {t.malformed}
        </p>
      ) : (
        <>
          {r.answer.windows.map((w) => (
            <WindowFacts key={w.windowDays} w={w} minPosted={r.answer.rule.minPosted} />
          ))}
          <p className="muted" style={{ fontSize: '0.85rem' }}>
            {t.rule(r.answer.rule.minPosted)}
            {r.answer.asOf !== null ? ` ${t.asOf(formatDateTime(r.answer.asOf))}` : ''}
          </p>
        </>
      )}
    </section>
  );
}
