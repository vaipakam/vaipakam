import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../../shared/copy/useCopy';
import { lapseText, orderSentence, targetKey, type CancelTarget } from '../../shared/desk/cancelSigned';
import { fillable, readSignedStandings, type SignedStanding } from '../../shared/desk/mySignedOrders';
import { useContacts } from '../../shared/contacts/contacts';
import { withNickname } from '../../shared/contacts/contactText';
import { forgetPrivateOffer, useEarlierFormatCount, usePrivateOffers, type KeptPrivateOffer } from '../../shared/desk/privateOffers';
import { namesList } from '../../shared/desk/privateLink';
import { PrivateLinks } from '../../shared/desk/PrivateLinks';
import { stageSentences, takerSentence } from '../../shared/desk/takerText';
import { signedFormatOf } from '../../shared/desk/signNew';
import { useCapabilities } from '../../shared/capability/CapabilityContext';
import { tokenAmount, useTokenMeta } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { useStoredValue } from '../../shared/tx/txStore';
import { CancelSigned } from './MySignedOrders';
import { PrivatePublication } from './PrivatePublication';

type Hex = `0x${string}`;

const STANDING_TEXT: Readonly<Record<SignedStanding, CopyKey>> = {
  open: 'privateLink.standingOpen',
  // A private order fills whole; a part fill is not one it can have, and
  // the rest would still be takeable.
  'partly-filled': 'privateLink.standingOpen',
  used: 'privateLink.standingUsed',
  'nonce-cancelled': 'privateLink.standingCancelled',
  'floor-cancelled': 'privateLink.standingCancelled',
  lapsed: 'privateLink.standingLapsed',
  unread: 'privateLink.standingUnread',
};

const OPEN_KEY = 'desk.privateOrders.open';
const SHOWN_KEY = 'desk.privateOrders.shown';

/**
 * #4204 — the private orders this wallet signed here, on this network, from
 * this device's own list (they are on no book), each with where the chain
 * stands on it now, its link again, the on-chain cancel (the only way to stop
 * one before it lapses, as for any signed order) and a way to forget it on
 * this device, which changes nothing on the chain.
 */
export function MyPrivateOrders({ chain, own, copy }: { chain: SupportedChain; own: OwnStateClient; copy: CopyAccess }) {
  const { text, format } = copy;
  const kept = usePrivateOffers(own.chainId, own.account);
  const earlier = useEarlierFormatCount(own.chainId, own.account);
  const capabilities = useCapabilities();
  // Whether an order signed for an earlier version can still be taken is the
  // deployment's answer, read from the functions it routes.
  const takes = capabilities.chainId === own.chainId ? signedFormatOf(capabilities.caps?.routedSelectors, capabilities.error) : 'reading';
  const contacts = useContacts();
  const assets = kept.flatMap((k) => [k.order.lendingAsset as Hex, k.order.collateralAsset as Hex]);
  const meta = useTokenMeta(assets).data;
  const amount = (asset: Hex, v: bigint, exact = false) => tokenAmount(v, asset, meta, format, exact);
  const orders = kept.map((k) => ({ orderHash: k.orderHash, order: k.order, replayPending: false }));
  const standing = useOwnRead(
    ['privateStandings', chain.diamondAddress, ...orders.map((o) => o.orderHash)],
    (c) => readSignedStandings(c, chain.diamondAddress, orders),
    { enabled: orders.length > 0, perBlock: true },
  );
  const stale = standing.state === 'ready' && standing.error !== null;
  const [open, setOpen] = useStoredValue<CancelTarget>(OPEN_KEY);
  const [shown, setShown] = useStoredValue<Hex>(SHOWN_KEY);

  const row = (k: KeptPrivateOffer) => {
    const s = standing.data?.standings.get(k.orderHash) ?? 'unread';
    const target: CancelTarget = { kind: 'order', order: { orderHash: k.orderHash, order: k.order, replayPending: false } };
    const list = namesList(k.order);
    const cancelling = open !== null && targetKey(open) === targetKey(target);
    return (
      <li key={k.orderHash} data-testid="desk-private-order" data-order-hash={k.orderHash} data-standing={s}>
        <p>{orderSentence(k.order, amount, copy)}</p>
        {list ? (
          <p className="tier-b" data-testid="desk-private-stages">{stageSentences(k.order, k.listed ?? [], (w) => withNickname(w, contacts, copy), copy).join(' ')}</p>
        ) : (
          <p className="tier-b">{takerSentence(k.order, copy, withNickname(k.order.allowedTaker, contacts, copy))}</p>
        )}
        <p className="tier-b">
          {lapseText(k.order, copy)} {text(list && fillable(s) ? 'privateLink.standingOpenList' : STANDING_TEXT[s])}
        </p>
        <p className="actions">
          <button type="button" className="btn" onClick={() => setShown(shown === k.orderHash ? null : k.orderHash)} data-testid="desk-private-show">
            {text(shown === k.orderHash ? (list ? 'privateLink.hideLinks' : 'privateLink.hideLink') : list ? 'privateLink.showLinks' : 'privateLink.showLink')}
          </button>
          {fillable(s) && open === null && !stale && standing.error === null && (
            <button type="button" className="btn" onClick={() => setOpen(target)} data-testid="desk-private-cancel">
              {text('privateLink.cancel')}
            </button>
          )}
          {!cancelling && (
            <button type="button" className="btn" onClick={() => forgetPrivateOffer(own.chainId, own.account, k.orderHash)} data-testid="desk-private-forget">
              {text('privateLink.forget')}
            </button>
          )}
        </p>
        <PrivatePublication offer={k} diamond={chain.diamondAddress as Hex} own={own} takeable={fillable(s) && !stale} copy={copy} />
        {shown === k.orderHash && <PrivateLinks offer={k} listed={k.listed} copy={copy} />}
        {cancelling && <CancelSigned target={open} chain={chain} own={own} meta={meta} copy={copy} onClose={() => setOpen(null)} />}
      </li>
    );
  };

  return (
    <section className="home-section" aria-labelledby="desk-private-title" data-testid="desk-private" id="desk-private">
      <h2 id="desk-private-title">{text('privateLink.yoursTitle')}</h2>
      <p className="tier-b">{text('privateLink.yoursLead')}</p>
      {earlier > 0 && (
        <p className="tier-a" data-testid="desk-private-earlier">
          {format('privateLink.earlierFormat', { count: String(earlier) })}{' '}
          {takes === 'current'
            ? text('privateLink.earlierNotTaken')
            : takes === 'reading'
              ? text('privateLink.earlierReading')
              : `${text(takes === 'earlier' ? 'privateLink.earlierTaken' : 'privateLink.earlierUnread')} ${text('privateLink.earlierStop')}`}
        </p>
      )}
      {kept.length === 0 ? (
        <p className="tier-b home-empty" data-testid="desk-private-none">
          {text('privateLink.none')}
        </p>
      ) : (
        <>
          {standing.state === 'failed' && <p className="tier-a">{format('privateLink.standingFailed', { reason: standing.error ?? '' })}</p>}
          {stale && <p className="tier-a">{format('signedOrders.standingStale', { reason: standing.error ?? '' })}</p>}
          <ul className="offer-rows">{kept.map(row)}</ul>
        </>
      )}
      {open !== null && !kept.some((k) => targetKey(open) === targetKey({ kind: 'order', order: { orderHash: k.orderHash, order: k.order, replayPending: false } })) && (
        // A cancel in flight outlives a row forgotten meanwhile.
        <CancelSigned target={open} chain={chain} own={own} meta={meta} copy={copy} onClose={() => setOpen(null)} />
      )}
    </section>
  );
}
