import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { useCopy, type CopyAccess, type CopyKey } from '../copy/useCopy';
import { assetName, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { AutoLendManage, useManageOpen } from './AutoLendManage';
import { lendingCards, type LendingCard, type PairRow, type WhyNot } from './pairCard';
import { readMyLending } from './pairFacts';
import { useStopPair } from './StopPairFlow';

type Hex = `0x${string}`;

const WHY: Record<Exclude<WhyNot['kind'], 'waiting' | 'assetPaused' | 'noPrice' | 'priceDiffers'>, CopyKey> = {
  stopped: 'lendCard.whyStopped',
  off: 'lendCard.whyOff',
  paused: 'lendCard.whyPaused',
  closing: 'lendCard.whyClosing',
  terms: 'lendCard.whyTerms',
  locked: 'lendCard.whyLocked',
  ended: 'lendCard.whyEnded',
  room: 'lendCard.whyRoom',
  balance: 'lendCard.whyBalance',
  linkUnavailable: 'lendCard.whyLinkUnavailable',
  linkUnusual: 'lendCard.whyLinkUnusual',
  calmMoving: 'lendCard.whyCalmMoving',
  calmNoCheckpoint: 'lendCard.whyCalmNoCheckpoint',
  calmUnpriced: 'lendCard.whyCalmUnpriced',
  unnamed: 'lendCard.whyUnnamed',
};

export function whyText(why: WhyNot, meta: TokenMetaMap | null, { text, format }: Pick<CopyAccess, 'text' | 'format'>): string {
  switch (why.kind) {
    case 'waiting':
      return format('lendCard.whyWaiting', { date: new Date(Number(why.until) * 1000).toLocaleString() });
    case 'assetPaused':
      return format('lendCard.whyAssetPaused', { asset: assetName(why.asset, meta) });
    case 'noPrice':
      return format('lendCard.whyNoPrice', { asset: assetName(why.asset, meta) });
    case 'priceDiffers':
      return format('lendCard.whyPriceDiffers', { asset: assetName(why.asset, meta) });
    default:
      return text(WHY[why.kind]);
  }
}

interface LendingCardsProps {
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onDone: () => void;
}

/**
 * #4102 — one card per lending asset: the balance every setting lends from,
 * and per collateral what is lent, what could be lent now and the first
 * reason it cannot. What a pair could lend is shared with the others and is
 * never added up; a figure that could not be read says so and is never a
 * zero; and no line ever says that nothing stops a fill.
 */
export function LendingCards({ chain, own, meta, onDone }: LendingCardsProps) {
  const { text, format } = useCopy();
  const read = useOwnRead(['autolend', 'cards'], (c) => readMyLending(c, chain.diamondAddress, own.account));
  if (read.data === null) {
    return <p className={read.state === 'failed' ? 'tier-a' : 'tier-b'}>{read.state === 'failed' ? format('lendCard.failed', { reason: read.error ?? '' }) : text('lendCard.reading')}</p>;
  }
  const { rows, balances, pairFacts, at } = read.data;
  const cards = lendingCards(rows, balances, pairFacts, at);
  if (cards.length === 0) return null;
  return (
    <ul className="card-list" data-testid="lend-cards">
      {cards.map((c) => (
        <AssetCard
          key={c.lendingAsset}
          card={c}
          chain={chain}
          own={own}
          meta={meta}
          onDone={() => {
            read.refetch();
            onDone();
          }}
        />
      ))}
    </ul>
  );
}

function AssetCard({ card, chain, own, meta, onDone }: { card: LendingCard } & LendingCardsProps) {
  const { text, format } = useCopy();
  const amt = (v: bigint) => tokenAmount(v, card.lendingAsset, meta, format);
  const { kind, open } = useManageOpen(card.lendingAsset, null, { who: `${own.chainId}:${own.account}`, unlent: card.balance });
  const running = card.pairs.some((p) => p.running > 0);
  return (
    <li className="card lend-card" data-testid="lend-card" data-asset={card.lendingAsset.toLowerCase()}>
      <h3>{format('lendCard.title', { asset: assetName(card.lendingAsset, meta) })}</h3>
      <p>{format('lendCard.balance', { amount: amt(card.balance) })}</p>
      <p>{format('lendCard.lentNow', { amount: amt(card.lent) })}</p>
      {kind !== null ? (
        <AutoLendManage
          kind={kind}
          lending={card.lendingAsset}
          pair={null}
          unlent={card.balance}
          chain={chain}
          own={own}
          meta={meta}
          onClose={() => {
            open(null);
            onDone();
          }}
        />
      ) : (
        <p className="actions">
          {running && (
            <button type="button" className="btn btn-primary" onClick={() => open('add')} data-testid="lend-card-add">
              {text('autoLend.mAddLabel')}
            </button>
          )}
          {card.balance > 0n && (
            <button type="button" className="btn" onClick={() => open('takeBack')} data-testid="lend-card-takeBack">
              {text('autoLend.mTakeBackLabel')}
            </button>
          )}
        </p>
      )}
      <ul className="lend-pairs">
        {card.pairs.map((p) => (
          <Pair key={p.collateral} row={p} lending={card.lendingAsset} shared={card.pairs.length > 1 || card.baskets !== null} own={own} meta={meta} amt={amt} />
        ))}
      </ul>
      {card.baskets !== null && <p data-testid="lend-card-baskets">{format('lendCard.baskets', { n: String(card.baskets.running), amount: amt(card.baskets.lent) })}</p>}
    </li>
  );
}

function Pair({ row, lending, shared, own, meta, amt }: { row: PairRow; lending: Hex; shared: boolean; own: OwnStateClient; meta: TokenMetaMap | null; amt: (v: bigint) => string }) {
  const copy = useCopy();
  const { text, format } = copy;
  const [stopping, setStopping] = useStopPair();
  const { now, why, held, running } = row;
  const lends = now !== null && now.most > 0n;
  const who = `${own.chainId}:${own.account}`;
  return (
    <li data-testid="lend-pair" data-collateral={row.collateral.toLowerCase()} data-why={why?.kind ?? (now === null ? 'unread' : 'waits')}>
      <h4>{format('lendCard.pairTitle', { coll: assetName(row.collateral, meta) })}</h4>
      <p>{format('lendCard.pairLent', { amount: amt(row.lent) })}</p>
      {running > 0 && (
        <p data-testid="lend-pair-now">
          {now === null ? text('lendCard.nowUnread') : lends && now.largest < now.most ? format('lendCard.nowLargest', { amount: amt(now.most), one: amt(now.largest) }) : format('lendCard.now', { amount: amt(now.most) })}
        </p>
      )}
      {lends && shared && <p className="tier-b">{text('lendCard.shared')}</p>}
      {why !== null && (
        <p className="tier-a" data-testid="lend-pair-why">
          {held < running ? format('lendCard.someHeld', { held: String(held), n: String(running), why: whyText(why, meta, copy) }) : whyText(why, meta, copy)}
        </p>
      )}
      {lends && row.longTermNote && <p className="tier-b">{text('lendCard.longTerm')}</p>}
      {lends && <p className="tier-b">{text('lendCard.waits')}</p>}
      {running > 0 && (
        <p className="actions">
          <button type="button" className="btn" disabled={stopping?.who === who} onClick={() => setStopping({ who, lending, collateral: row.collateral })} data-testid="lend-pair-stop">
            {text('lendCard.stopTitle')}
          </button>
        </p>
      )}
    </li>
  );
}
