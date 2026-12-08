import { useCopy, type CopyAccess } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import { formatBps } from '../ui/format';
import type { Averaged } from '../offers/termAverage';
import type { PostRateBand } from './postReview';
import type { PostSide } from './postModel';

/**
 * #3715 — the posted rate against the warning band, in the review. Outside
 * the band, the gap is stated in plain figures (the 24-hour, 30-day and
 * 90-day averages of outside variable rates, the average for this term and
 * the creator's own rate) and a second confirmation is asked; only that
 * confirmation sets the acknowledgement the protocol asks for. It never
 * blocks: the protocol accepts the rate once it is acknowledged.
 */
export function FarRateConfirm({
  band,
  side,
  asset,
  durationDays,
  confirmed,
  onConfirm,
}: {
  band: PostRateBand;
  side: PostSide;
  asset: string;
  durationDays: number;
  confirmed: boolean;
  onConfirm: (yes: boolean) => void;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  if (band.kind !== 'outside') {
    return (
      <p className="tier-b" data-testid="rate-band" data-state={band.kind}>
        {bandLine(band, copy)}
      </p>
    );
  }
  return (
    <div data-testid="rate-band" data-state="outside" data-above={String(band.above)}>
      <Notice tone="warn" tier="A">
        {farLines(band, side, asset, durationDays, copy).join(' ')}
      </Notice>
      <p className="consent tier-a">
        <label>
          <input type="checkbox" checked={confirmed} onChange={(e) => onConfirm(e.target.checked)} data-testid="rate-far-confirm" />
          <span>{format('termAverage.farConfirm', { rate: formatBps(band.rateBps) })}</span>
        </label>
      </p>
      {!confirmed && <p className="tier-b">{text('termAverage.farNeeded')}</p>}
    </div>
  );
}

/** The one line a rate inside the band, without a band, or unread gets. */
export function bandLine(band: Exclude<PostRateBand, { kind: 'outside' }>, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  if (band.kind === 'inside') return copy.format('termAverage.bandInside', { rate: formatBps(band.rateBps), average: formatBps(band.averageBps) });
  if (band.kind === 'no-band') return copy.text('termAverage.bandNone');
  return copy.format('termAverage.bandUnread', { reason: band.reason });
}

function windowText(a: Averaged, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  return a.kind === 'value' ? copy.format('termAverage.windowPercent', { value: formatBps(a.bps) }) : copy.text('termAverage.windowNone');
}

/** The sentences of the far-rate warning (pure, for tests): the figures,
 *  what the side gives up, and what the protocol asks. */
export function farLines(
  band: Extract<PostRateBand, { kind: 'outside' }>,
  side: PostSide,
  asset: string,
  durationDays: number,
  copy: Pick<CopyAccess, 'text' | 'format'>,
): string[] {
  const common = { rate: formatBps(band.rateBps), days: String(durationDays), gap: formatBps(band.distanceBps), average: formatBps(band.averageBps) };
  const figures = band.windows
    ? copy.format(band.above ? 'termAverage.farAbove' : 'termAverage.farBelow', {
        ...common,
        asset,
        day: windowText(band.windows.day, copy),
        month: windowText(band.windows.month, copy),
        quarter: windowText(band.windows.quarter, copy),
      })
    : copy.format('termAverage.farNoWindows', { ...common, direction: copy.text(band.above ? 'termAverage.above' : 'termAverage.below') });
  const consequence =
    side === 'lender'
      ? copy.text(band.above ? 'termAverage.farLenderAbove' : 'termAverage.farLender')
      : copy.text(band.above ? 'termAverage.farBorrower' : 'termAverage.farBorrowerBelow');
  return [figures, consequence, copy.text('termAverage.farAsk')];
}
