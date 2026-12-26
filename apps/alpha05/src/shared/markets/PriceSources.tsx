import type { SupportedChain } from '../../chain/chains';
import type { CalmStatus } from '../autolend/calmCheck';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { useChainRead } from '../reads/chainRead';
import { currentAnswer } from '../reads/ownCurrent';
import { assetName, useTokenMeta } from '../reads/tokens';
import { formatFigureText, formatLocal } from '../ui/format';
import { readPairSources, type AssetSources, type Check } from './priceSources';

type Hex = `0x${string}`;

const CHECK: Readonly<Record<Check, CopyKey>> = { agrees: 'priceSources.agrees', differs: 'priceSources.differs', none: 'priceSources.noReading' };
const STATE: Readonly<Record<Exclude<AssetSources['state'], 'priced'>, CopyKey>> = {
  unavailable: 'priceSources.unavailable',
  distrusted: 'priceSources.distrusted',
  unread: 'priceSources.unread',
};
const CALM: Readonly<Record<Exclude<CalmStatus, 'off'>, CopyKey>> = {
  clear: 'priceSources.calm',
  moving: 'priceSources.moving',
  'no-checkpoint': 'priceSources.calmNoCheck',
  unpriced: 'priceSources.calmUnpriced',
};

/** #4531 — the pair's price sources, the latest price of each asset with its
 *  time, and whether the pair is calm now. */
export function PriceSources({ chain, lending, collateral }: { chain: SupportedChain; lending: Hex; collateral: Hex }) {
  const { text, format } = useCopy();
  const meta = useTokenMeta([lending, collateral]).data;
  const read = useChainRead(['priceSources', lending, collateral], (c) => readPairSources(c, chain.diamondAddress, lending, collateral), { chain });
  // Prices and calm are facts about now: one that could not be read again is unread.
  const data = currentAnswer(read);
  const asset = (a: Hex, s: AssetSources) => (
    <div key={a} data-testid="price-source" data-state={s.state}>
      <h4>
        <bdi>{assetName(a, meta)}</bdi>
      </h4>
      <p className="tier-a">
        {s.price === null || s.state !== 'priced'
          ? text(s.state === 'priced' ? 'priceSources.unread' : STATE[s.state])
          : format('priceSources.price', { price: formatFigureText(s.price.value, s.price.decimals), unit: data?.unit ?? text('priceSources.unitUnread') })}{' '}
        {s.price !== null && (s.updatedAt === null ? text('priceSources.timeUnread') : format(s.fromRate === false ? 'priceSources.updated' : 'priceSources.updatedUnder', { time: formatLocal(s.updatedAt) }))}
      </p>
      <ul>
        {s.state !== 'unread' && <li>{text(s.fromRate === null ? 'priceSources.mainUnread' : s.fromRate ? 'priceSources.mainRate' : 'priceSources.main')}</li>}
        {s.marketHeld && <li>{text('priceSources.market')}</li>}
        {s.checks.map((k) => (
          <li key={k.name}>
            {format(CHECK[k.says], { source: k.name })}
            {k.onHold !== null && <>. {text(k.onHold === 'cross' ? 'priceSources.holdCross' : 'priceSources.holdSecond')}</>}
          </li>
        ))}
        {s.checksUnread && <li>{text('priceSources.checksUnread')}</li>}
      </ul>
    </div>
  );
  return (
    <div data-testid="price-sources">
      <p className="tier-a">{text('priceSources.lead')}</p>
      {data === null ? (
        <p role="status">{text(read.error !== null ? 'priceSources.failed' : 'priceSources.reading')}</p>
      ) : (
        <>
          <p className="tier-a" data-testid="price-calm" data-calm={data.calm ?? 'unread'}>
            {text(data.calm === null || data.calm === 'off' ? 'priceSources.calmUnread' : CALM[data.calm])}
          </p>
          {asset(lending, data.lending)}
          {asset(collateral, data.collateral)}
        </>
      )}
    </div>
  );
}
