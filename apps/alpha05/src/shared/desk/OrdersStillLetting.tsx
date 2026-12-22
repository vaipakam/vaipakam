import { Link } from 'react-router-dom';
import { getSupportedChain } from '../../chain/chains';
import { useOwnStateClient, type OwnStateClient } from '../../chain/ownRail';
import { useCopy } from '../copy/useCopy';
import { useOwnRead } from '../reads/useOwnRead';
import { Notice } from '../ui/Notice';
import { useNow } from '../ui/useNow';
import { readSignedStandings } from './mySignedOrders';
import { lettingNow, ordersLetting, usePrivateOffers } from './privateOffers';

type Hex = `0x${string}`;

/** Where the reader's own private orders are, with the cancel on the chain. */
export const PRIVATE_ORDERS_PLACE = '/desk#desk-private';

/**
 * #4811 — said where a wallet comes off a shared list: the private orders
 * this account signed here that still let one of those wallets take them,
 * and the way to where each can be cancelled. A list's change never changes
 * an order already signed, so without this a reader could think the wallet
 * was shut out. Whether an order can still be taken is the chain's answer,
 * read as Your private orders reads it: a filled or cancelled one is not
 * counted, and one that could not be read is said to be unknown.
 */
export function OrdersStillLetting({ wallets }: { wallets: readonly string[] }) {
  const own = useOwnStateClient();
  return own === null ? null : <OrdersOf own={own} wallets={wallets} />;
}

function OrdersOf({ own, wallets }: { own: OwnStateClient; wallets: readonly string[] }) {
  const { text, format } = useCopy();
  const nowMs = useNow();
  const diamond = getSupportedChain(own.chainId)?.diamondAddress as Hex | undefined;
  const orders = ordersLetting(usePrivateOffers(own.chainId, own.account), wallets, nowMs);
  const asked = orders.map((k) => ({ orderHash: k.orderHash, order: k.order, replayPending: false }));
  const read = useOwnRead(['ordersStillLetting', diamond, ...asked.map((o) => o.orderHash)], (c) => readSignedStandings(c, diamond!, asked), {
    enabled: diamond !== undefined && asked.length > 0,
  });
  if (orders.length === 0) return null;
  if (read.state === 'reading') return <p className="tier-b" data-testid="orders-still-letting-checking">{text('sharedList.ordersChecking')}</p>;
  // An answer that could not be refreshed is not the chain's answer now.
  const { open, unread } = lettingNow(orders, read.state === 'ready' && read.error === null ? read.data!.standings : null);
  if (open === 0 && unread === 0) return null;
  return (
    <div data-testid="orders-still-letting" data-open={open} data-unread={unread}>
      <Notice tone="warn" tier="A">
        {open > 0 && format('sharedList.ordersStillLet', { count: String(open) })} {unread > 0 && format('sharedList.ordersMayLet', { count: String(unread) })}{' '}
        <Link to={PRIVATE_ORDERS_PLACE}>{text('sharedList.ordersPlace')}</Link>
      </Notice>
    </div>
  );
}
