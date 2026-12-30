import { useCopy, type CopyAccess, type CopyKey } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import { formatBps } from '../ui/format';
import type { Averaged } from '../offers/termAverage';
import type { PostRateBand } from './postReview';
import type { PostSide } from './postModel';

/** What the reader is about to do with the rate: post it on an offer, or
 *  agree to it for a running loan (#4192). The figures are the same; only
 *  the sentences about the act differ. */
export type RateAct = 'post' | 'change';

const WORDS: Readonly<Record<RateAct, Readonly<Record<'lender' | 'lenderAbove' | 'borrower' | 'borrowerBelow' | 'ask' | 'confirm' | 'needed' | 'unread', CopyKey>>>> = {
  post: {
    lender: 'termAverage.farLender',
    lenderAbove: 'termAverage.farLenderAbove',
    borrower: 'termAverage.farBorrower',
    borrowerBelow: 'termAverage.farBorrowerBelow',
    ask: 'termAverage.farAsk',
    confirm: 'termAverage.farConfirm',
    needed: 'termAverage.farNeeded',
    unread: 'termAverage.bandUnread',
  },
  change: {
    lender: 'changeTerms.farLender',
    lenderAbove: 'changeTerms.farLenderAbove',
    borrower: 'changeTerms.farBorrower',
    borrowerBelow: 'changeTerms.farBorrowerBelow',
    ask: 'changeTerms.farAsk',
    confirm: 'changeTerms.farConfirm',
    needed: 'changeTerms.farNeeded',
    unread: 'changeTerms.bandUnread',
  },
};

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
  act = 'post',
}: {
  band: PostRateBand;
  side: PostSide;
  asset: string;
  durationDays: number;
  confirmed: boolean;
  onConfirm: (yes: boolean) => void;
  act?: RateAct;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  if (band.kind !== 'outside') {
    return (
      <p className="tier-b" data-testid="rate-band" data-state={band.kind}>
        {bandLine(band, copy, act)}
      </p>
    );
  }
  return (
    <div data-testid="rate-band" data-state="outside" data-above={String(band.above)}>
      <Notice tone="warn" tier="A">
        {farLines(band, side, asset, durationDays, copy, act).join(' ')}
      </Notice>
      <p className="consent tier-a">
        <label>
          <input type="checkbox" checked={confirmed} onChange={(e) => onConfirm(e.target.checked)} data-testid="rate-far-confirm" />
          <span>{format(WORDS[act].confirm, { rate: formatBps(band.rateBps) })}</span>
        </label>
      </p>
      {!confirmed && <p className="tier-b">{text(WORDS[act].needed)}</p>}
    </div>
  );
}

/** The one line a rate inside the band, without a band, or unread gets. */
export function bandLine(band: Exclude<PostRateBand, { kind: 'outside' }>, copy: Pick<CopyAccess, 'text' | 'format'>, act: RateAct = 'post'): string {
  if (band.kind === 'inside') return copy.format('termAverage.bandInside', { rate: formatBps(band.rateBps), average: formatBps(band.averageBps) });
  if (band.kind === 'no-band') return copy.text('termAverage.bandNone');
  return copy.format(WORDS[act].unread, { reason: band.reason });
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
  act: RateAct = 'post',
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
      ? copy.text(band.above ? WORDS[act].lenderAbove : WORDS[act].lender)
      : copy.text(band.above ? WORDS[act].borrower : WORDS[act].borrowerBelow);
  return [figures, consequence, copy.text(WORDS[act].ask)];
}
