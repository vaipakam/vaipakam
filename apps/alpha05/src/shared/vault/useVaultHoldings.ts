import { readOpenOffers } from '../positions/reads';
import type { PositionBookRead } from '../positions/usePositionBook';
import { useOwnRead } from '../reads/useOwnRead';
import { positionAssets, readVaultHoldings } from './holdings';

/**
 * The connected wallet's vault holdings on its chain, read the one way the
 * Vault page and Home's money glance (#4521) both use, so the two can never
 * state different free balances. The read waits for the position sources to
 * settle (an answer or a failure), so a slow position read is never
 * mistaken for none.
 */
export function useVaultHoldings(book: PositionBookRead) {
  const { chain, diamond, account } = book;
  const offers = useOwnRead(['home', 'offers'], (c) => readOpenOffers(c, diamond, account), { enabled: chain !== null });
  const bookSettled = book.read.data !== null || book.read.state === 'failed';
  const offersSettled = offers.data !== null || offers.state === 'failed';
  const loans = [...(book.loans.data?.rows ?? []).map((r) => r.loan), ...(book.ended.data?.rows ?? []).map((r) => r.loan)];
  const offerRows = offers.data?.rows ?? [];
  const positionsComplete =
    book.loans.data !== null && book.ended.data !== null && offers.data !== null && book.loans.data.complete && book.ended.data.complete && offers.data.complete;
  const sources = positionAssets(loans, offerRows, positionsComplete);
  const sig = [
    ...sources.erc20.map((e) => `${e.asset}:${e.source}`),
    ...sources.nfts.map((n) => `${n.asset}:${n.tokenId}:${n.source}`),
    ...sources.loanIds.map((id) => `loan:${id}`),
    String(positionsComplete),
  ].join(',');
  const holdings = useOwnRead(['vault', 'holdings', diamond, sig], (c) => readVaultHoldings(c, diamond, account, sources), {
    enabled: chain !== null && bookSettled && offersSettled,
  });
  return { holdings, offers };
}
