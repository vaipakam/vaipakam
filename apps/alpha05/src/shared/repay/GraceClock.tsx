import { useCopy } from '../copy/useCopy';
import { formatSpan, formatUtc } from '../ui/format';
import { Notice } from '../ui/Notice';
import { useNow } from '../ui/useNow';
import { graceClock, type GraceDates } from './graceClock';

const TEXT = {
  full: { running: 'repay.graceClockFull', urgent: 'repay.graceClockFullUrgent' },
  part: { running: 'repay.graceClock', urgent: 'repay.graceClockUrgent' },
} as const;

/**
 * RB-GRACE-CLOCK: a repayment of a loan in grace counts down to the end of
 * grace by the chain's clock and says to send early, since a default filed
 * after grace ends and a repayment sent just before it race, and whichever
 * is mined first wins. A full repayment is still taken after it, until a
 * default lands; a part payment is not. It states; the re-read verdict refuses.
 */
export function GraceClock({ dates, inFull }: { dates: GraceDates; inFull: boolean }) {
  const { format } = useCopy();
  const clock = graceClock(dates, useNow(5_000), inFull);
  if (clock.kind === 'none') return null;
  const time = formatUtc(clock.endsAt);
  return (
    <div data-testid="grace-clock" data-kind={clock.kind}>
      {clock.kind === 'ended' ? (
        <Notice tone="danger" tier="A">
          {format(inFull ? 'repay.graceClockFullEnded' : 'repay.graceClockEnded', { time })}
        </Notice>
      ) : (
        <Notice tone={clock.kind === 'urgent' ? 'danger' : 'warn'} tier="A">
          {format(TEXT[inFull ? 'full' : 'part'][clock.kind], { time, left: formatSpan(clock.leftSeconds) })}
        </Notice>
      )}
    </div>
  );
}
