import { useLocation } from 'react-router-dom';
import { urlPair } from './orders';
import { daysInWindow } from './window';
import { useNow } from '../ui/useNow';

// Only an in-app navigation can suggest assets. Never import transaction
// parameters from a shared URL or carry a selection to another chain.
export function useMarketSelection(chainId: number | undefined, borrow: boolean) {
  const { state } = useLocation();
  const now = useNow();
  if (!chainId || typeof state?.market !== 'string') return;
  const query = new URLSearchParams(state.market);
  if (query.get('side') !== (borrow ? 'borrow' : 'lend')) return;
  const pair = urlPair(query, chainId);
  const date = query.get('date') ?? '';
  if (pair) return { pair, date: daysInWindow(date, now) ? date : '' };
}
