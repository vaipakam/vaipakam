/**
 * react-query hook for the in-app notification inbox (#1213 / E-11).
 *
 * Follows the indexer loading contract every hook shares:
 *   - `data === undefined` → loading
 *   - `data === null`      → indexer unavailable (bell stays quiet)
 *   - `data === {...}`     → real result (empty list means truly empty)
 *
 * Read/unread is CLIENT-side — this hook only fetches the feed; the
 * unread count is derived in the component from the wallet's
 * last-seen cursor in each inbox (`lib/notifSeen`). The chain stays authoritative:
 * rows deep-link to Loan Details, which re-verify on chain.
 */
import { useQuery } from '@tanstack/react-query';
import { useActiveChain } from '../chain/useActiveChain';
import {
  fetchNotifications,
  indexerConfigured,
  type IndexedNotification,
} from './indexer';
import { signalAware } from '../chain/railHealth';
import { useRetiredAccountsOf } from './protectedAccount';

const REFRESH_MS = 30_000;

/** How many rows the bell fetches per inbox — one page is plenty for a
 *  dropdown. */
export const NOTIF_PAGE = 20;

/** One row of the bell. */
export interface BellRow extends IndexedNotification {
  /** The managed account the row was written for; null for the connected
   *  wallet's own row. */
  account: `0x${string}` | null;
}

export interface NotificationsResult {
  /** The wallet's own rows and those of the accounts it manages, newest
   *  first by chain order. */
  notifications: BellRow[];
  /** Some managed account's rows are not here: which accounts the wallet
   *  manages, or one account's inbox, could not be read. Each inbox
   *  has its own read cursor, so marking the shown ones read passes over none
   *  of these. */
  incomplete: boolean;
}

/** One inbox page, or null when it is missing or answers for another chain or
 *  wallet (a misconfigured indexer or proxy): showing such a page would name
 *  unrelated loans. */
async function readInbox(chainId: number, address: string): Promise<IndexedNotification[] | null> {
  const page = await fetchNotifications(chainId, address, { limit: NOTIF_PAGE });
  if (page === null || page.chainId !== chainId || page.address?.toLowerCase() !== address.toLowerCase()) {
    return null;
  }
  return page.notifications;
}

const newestFirst = (a: BellRow, b: BellRow) =>
  (b.blockNumber ?? 0) - (a.blockNumber ?? 0) || (b.logIndex ?? 0) - (a.logIndex ?? 0) || b.id - a.id;

/**
 * The inboxes a wallet reads: its own, and that of every account it manages
 * (#5123). The indexer writes a row to the wallet that HOLDS the position,
 * and a moved account keeps its positions, so its rows stay addressed to the
 * account. Who manages it is asked of the chain, never of the indexer.
 *
 * `accounts` is null when the wallet's managed accounts are not known. Returns
 * null when the wallet's own inbox could not be read.
 */
export async function readBell(
  chainId: number,
  wallet: string,
  accounts: readonly `0x${string}`[] | null,
): Promise<NotificationsResult | null> {
  const others = (accounts ?? []).filter((a) => a.toLowerCase() !== wallet.toLowerCase());
  const [own, ...managed] = await Promise.all([wallet, ...others].map((a) => readInbox(chainId, a)));
  if (own === null) return null;
  const rows: BellRow[] = own.map((r) => ({ ...r, account: null }));
  managed.forEach((page, i) => page?.forEach((r) => rows.push({ ...r, account: others[i] })));
  return {
    notifications: rows.sort(newestFirst),
    incomplete: accounts === null || managed.some((page) => page === null),
  };
}

/**
 * The bell's rows on the active read chain. Disabled when no wallet is
 * connected or the indexer origin is unset — the bell is a convenience, never
 * a gate.
 */
export function useNotifications() {
  const { readChain, walletChain, address } = useActiveChain();
  const managed = useRetiredAccountsOf();
  // The managed accounts are read on the wallet's network; on any other there
  // is no such read, and the own inbox is all there is to show.
  const accounts = walletChain?.chainId === readChain.chainId ? (managed.data ?? null) : [];
  return useQuery({
    queryKey: ['notifications', readChain.chainId, address?.toLowerCase(), accounts?.join() ?? 'unknown'],
    enabled: Boolean(address) && indexerConfigured() && !managed.isLoading,
    // A list root, not tip-critical — push + 30s carry it (RPC read-diet
    // §4.1.2 cadence discipline).
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<NotificationsResult | null> =>
      address ? readBell(readChain.chainId, address, accounts) : { notifications: [], incomplete: false },
  });
}
