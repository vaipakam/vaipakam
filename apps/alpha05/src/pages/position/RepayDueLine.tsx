import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import type { Deadlines } from '../../shared/positions/model';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokenMeta';
import { currentAnswer } from '../../shared/reads/ownCurrent';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { readPayoffAt } from '../../shared/repay/payoff';
import { formatLocal } from '../../shared/ui/format';

/**
 * #4531 — what the borrower owes on the due date if nothing is paid before
 * it, that date and the grace period's end in the reader's own time zone.
 * The figure is the protocol's settlement figure read at that moment. With
 * an interest schedule the next payment is named and the schedule linked.
 * Past the due date the line above states the figure that applies.
 */
export function RepayDueLine({
  loanId,
  asset,
  chain,
  meta,
  deadlines,
  chainNow,
  nextPayment,
}: {
  loanId: bigint;
  asset: `0x${string}`;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
  deadlines: Deadlines | null;
  chainNow: bigint | null;
  nextPayment: bigint | null;
}) {
  const { text, format } = useCopy();
  const maturity = deadlines?.maturity ?? null;
  const ahead = maturity !== null && chainNow !== null && maturity > chainNow;
  const due = useOwnRead(['position', 'repayDue', loanId.toString(), String(maturity)], (c) => readPayoffAt(c, chain.diamondAddress, loanId, maturity!), { enabled: ahead });
  if (!ahead || deadlines === null) return null;
  const total = currentAnswer(due);
  if (total === null) {
    return due.error !== null ? (
      <p className="tier-a" data-testid="position-repay-due" data-state="unread">
        {text('position.repayDueUnread')}
      </p>
    ) : null;
  }
  return (
    <p className="tier-a" data-testid="position-repay-due" data-state="read">
      {format('position.repayDue', { date: formatLocal(maturity), total: tokenAmount(total, asset, meta, format), graceEnd: formatLocal(deadlines.graceEnd) })}
      {nextPayment !== null && nextPayment < maturity && (
        <>
          {' '}
          {format('position.repayNext', { date: formatLocal(nextPayment) })} <a href="#position-schedule">{text('position.repaySchedule')}</a>
        </>
      )}
    </p>
  );
}
