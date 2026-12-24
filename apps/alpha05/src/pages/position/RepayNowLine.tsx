import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokenMeta';
import { currentAnswer } from '../../shared/reads/ownCurrent';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { readRepayNow } from '../../shared/repay/payoff';

/**
 * #4546 — what repaying in full costs the borrower at the latest block, on
 * the loan's own page: a term is a last date, not a wait. The figure is the
 * protocol's settlement figure, never app arithmetic, and an unread one is
 * said to be unread.
 */
export function RepayNowLine({ loanId, asset, chain, meta }: { loanId: bigint; asset: `0x${string}`; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const now = useOwnRead(['position', 'repayNow', loanId.toString()], (c) => readRepayNow(c, chain.diamondAddress, loanId));
  const figures = currentAnswer(now);
  if (figures === null) {
    return now.error !== null ? (
      <p className="tier-a" data-testid="position-repay-now" data-state="unread">
        {text('position.repayNowUnread')}
      </p>
    ) : null;
  }
  const { total, principal } = figures;
  const amount = (v: bigint) => tokenAmount(v, asset, meta, format);
  return (
    <p className="tier-a" data-testid="position-repay-now" data-state="read">
      {format('position.repayNow', { total: amount(total), principal: amount(principal), above: amount(total > principal ? total - principal : 0n) })}
    </p>
  );
}
