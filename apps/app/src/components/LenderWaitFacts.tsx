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
import { fetchAutoLendShare, fetchLenderWait, lenderWaitAskable, splitWaitSeconds } from '../data/lenderWait';
import { useTokenMeta } from '../contracts/erc20';
import { formatBpsAsPercent, formatDateTime, shortAddress } from '../lib/format';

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
        {w.endedHeld !== null && w.endedHeld > 0 ? <p className="muted">{t.leftOutHeld(w.endedHeld)}</p> : null}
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

/**
 * #4145 part 2a — of the Auto-lend money in the lending asset, across every
 * pair, the share that was lent, averaged over the daily readings of the last
 * 30 days. Per lending asset only: one lending balance serves every pair with
 * a slot, so a per-pair share would count the same money several times.
 */
function AutoLendShareFacts({ chainId, lendingAsset }: { chainId: number; lendingAsset: string }) {
  const t = copy.lenderWait;
  const meta = useTokenMeta(lendingAsset);
  const read = useQuery({
    queryKey: ['autoLendShare', chainId, lendingAsset.toLowerCase()],
    queryFn: () => fetchAutoLendShare(chainId, lendingAsset),
    staleTime: 10 * 60_000,
  });
  if (read.isPending) return null;
  const r = read.data;
  const asset = meta.data?.symbol ?? shortAddress(lendingAsset);
  let body: React.ReactNode;
  if (!r || r.kind === 'unavailable') body = <p className="muted">{t.unavailable}</p>;
  else if (r.kind === 'malformed') body = <p className="muted">{t.malformed}</p>;
  else {
    const a = r.answer;
    body =
      a.state === 'not-computed' ? (
        <p className="muted">{t.autoLendNotComputed}</p>
      ) : a.state === 'stale' ? (
        <p className="muted">{t.autoLendStale}</p>
      ) : (
        <>
          {a.state === 'shown' && a.shareBps !== null ? (
            <p>
              <strong>{t.autoLendShare(formatBpsAsPercent(a.shareBps), a.windowDays)}</strong>
            </p>
          ) : (
            <p className="muted">{t.autoLendWithheld(a.minDays, a.windowDays)}</p>
          )}
          <p className="muted">{t.autoLendDays(a.daysCounted, a.daysWithoutMoney)}</p>
          {a.days.some((d) => !d.blockSettled) ? <p className="muted">{t.autoLendUnsettled}</p> : null}
        </>
      );
  }
  return (
    <div data-testid="auto-lend-share" data-state={r?.kind === 'answer' ? r.answer.state : r?.kind ?? 'unavailable'}>
      <h4 style={{ margin: '12px 0 4px' }}>{t.autoLendTitle(asset)}</h4>
      <p className="muted" style={{ fontSize: '0.85rem' }}>
        {t.autoLendScope}
      </p>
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
      <AutoLendShareFacts chainId={chainId} lendingAsset={lendingAsset} />
    </section>
  );
}
