import { Link } from 'react-router-dom';
import type { CopyAccess } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import { useNow } from '../ui/useNow';
import { ordersLetting, usePrivateOffers } from './privateOffers';

type Hex = `0x${string}`;

/** Where the reader's own private orders are, with the cancel on the chain. */
export const PRIVATE_ORDERS_PLACE = '/desk#desk-private';

/**
 * #4811 — said where a wallet comes off a shared list: the private orders
 * this account signed here that still let one of those wallets take them,
 * and the way to where each can be cancelled. A list's change never changes
 * an order already signed, so without this a reader could think the wallet
 * was shut out. Where the chain stands on each order is read there, not here.
 */
export function OrdersStillLetting({ chainId, account, wallets, copy }: { chainId: number; account: Hex; wallets: readonly string[]; copy: Pick<CopyAccess, 'text' | 'format'> }) {
  const nowMs = useNow();
  const orders = ordersLetting(usePrivateOffers(chainId, account), wallets, nowMs);
  if (orders.length === 0) return null;
  return (
    <div data-testid="orders-still-letting" data-count={orders.length}>
      <Notice tone="warn" tier="A">
        {copy.format('sharedList.ordersStillLet', { count: String(orders.length) })} <Link to={PRIVATE_ORDERS_PLACE}>{copy.text('sharedList.ordersPlace')}</Link>
      </Notice>
    </div>
  );
}
