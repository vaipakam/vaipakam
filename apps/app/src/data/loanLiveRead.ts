/**
 * A chain read about ONE loan, for its page: what the loan holds, records or
 * keeps for a side.
 *
 * Any wallet, or an automation, can move these, and the page decides what to
 * say and offer from them. So each one's key sits under the loan's live root
 * and takes that root's cadence: a delivered block, an own transaction, a
 * returning tab and the interval all refresh it, and none of those rails has
 * to name the read.
 */
import { tipAware } from '../chain/railHealth';

const LOAN_LIVE_ROOT = 'loanLive';
const REFRESH_MS = 30_000;

/** Spread into `useQuery`. `parts` follow the chain id and name the loan. */
export function loanLiveRead(
  what: string,
  chain: { chainId: number; wsUrl?: string },
  ...parts: readonly unknown[]
) {
  return {
    queryKey: [LOAN_LIVE_ROOT, what, chain.chainId, ...parts],
    refetchInterval: tipAware(LOAN_LIVE_ROOT, REFRESH_MS, Boolean(chain.wsUrl)),
  };
}
