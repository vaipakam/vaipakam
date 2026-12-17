import { Link } from 'react-router-dom';
import { useMode } from '../../app/ModeContext';
import { WhyLink } from '../../shared/help/WhyLink';
import { useCopy } from '../../shared/copy/useCopy';
import { GLANCE_FIGURES, type GlanceFigure, type ValuedAsset } from '../../shared/money/glance';
import type { PositionBookRead } from '../../shared/positions/usePositionBook';
import { assetName, tokenAmount, useTokenMeta } from '../../shared/reads/tokens';
import { formatScaled, formatUtc } from '../../shared/ui/format';
import { useMoneyGlance, type GlanceState } from './useMoneyGlance';

/** Where each figure leads: the page that states its parts in full. */
const HREF: Record<GlanceFigure, string> = {
  free: '/vault',
  lent: '/positions?side=lent',
  borrowed: '/positions?side=borrowed',
  claim: '/claims',
};

/** Below this a figure cut to two decimals would read as zero. */
const SMALLEST_SHOWN = 10n ** 16n;

/**
 * #4521 (RB-GLANCE, rulebook §4) — "Your money at a glance": four totals in
 * the unit of account, each linked to the page behind it. A figure says what
 * it could not value ("plus N assets with no price"), says "no price" when it
 * could value nothing, and says "not read" when a read behind it failed:
 * never a zero it cannot stand behind. Facts only: no chart, percentage,
 * ranking or suggestion. Advanced adds each figure's assets.
 */
export function MoneyGlance({ book }: { book: PositionBookRead }) {
  const copy = useCopy();
  const { text, format } = copy;
  const { isAdvanced } = useMode();
  const glance = useMoneyGlance(book);
  const shown = GLANCE_FIGURES.flatMap((f) => {
    const s = glance.figures[f];
    return s.kind === 'value' || s.kind === 'noPrice' ? s.assets.map((a) => a.asset) : [];
  });
  const meta = useTokenMeta(shown).data;
  const unit = book.numeraire.data ?? text('home.exposureUnit');
  if (!book.chain) return null;

  return (
    <section className="home-section money-glance" aria-labelledby="money-glance" data-testid="money-glance">
      <h2 id="money-glance">{text('glance.title')}</h2>
      <dl className="glance-figures">
        {GLANCE_FIGURES.map((f) => (
          <div className="glance-figure" key={f} data-testid={`glance-${f}`} data-state={glance.figures[f].kind}>
            <dt>
              <Link to={HREF[f]} data-testid={`glance-${f}-link`}>
                {text(`glance.${f}`)}
              </Link>
            </dt>
            <dd>
              {figureText(glance.figures[f])}
              {isAdvanced && assetList(glance.figures[f], f)}
            </dd>
          </div>
        ))}
      </dl>
      {glance.asOf && (
        <div className="glance-source" data-testid="glance-as-of">
          <WhyLink
            summaryKey="glance.asOf"
            detailKey="glance.asOfWhy"
            extra={text('glance.sources')}
            vars={{ block: glance.asOf.block.toString(), when: formatUtc(glance.asOf.at) }}
          />
        </div>
      )}
      {glance.failed !== null && (
        <p className="tier-a" data-testid="glance-failed">
          {format('glance.failed', { reason: glance.failed })}
        </p>
      )}
    </section>
  );

  function valueText(value: bigint): string {
    if (value > 0n && value < SMALLEST_SHOWN) return format('glance.tiny', { unit });
    return format('glance.value', { value: formatScaled(value), unit });
  }

  function figureText(state: GlanceState) {
    if (state.kind === 'reading') return <span className="tier-b">{text('glance.reading')}</span>;
    if (state.kind === 'notRead') return <span className="glance-value tier-a">{text('glance.notRead')}</span>;
    const notCounted = state.notCounted ? (
      <span className="glance-not-counted tier-a" data-testid="glance-not-counted">
        {state.notCounted === 1 ? text('glance.notCountedOne') : format('glance.notCounted', { count: String(state.notCounted) })}
      </span>
    ) : null;
    if (state.kind === 'noPrice')
      return (
        <>
          <span className="glance-value">{text('glance.noPrice')}</span>
          {notCounted}
        </>
      );
    return (
      <>
        <span className="glance-value">{valueText(state.value)}</span>
        {notCounted}
        {state.unpriced.length > 0 && (
          <details className="glance-unpriced">
            <summary>{state.unpriced.length === 1 ? text('glance.plusUnpricedOne') : format('glance.plusUnpriced', { count: String(state.unpriced.length) })}</summary>
            <ul>
              {state.unpriced.map((a) => (
                <li key={a.asset}>{assetName(a.asset, meta)}</li>
              ))}
            </ul>
          </details>
        )}
      </>
    );
  }

  function assetList(state: GlanceState, figure: GlanceFigure) {
    if (state.kind !== 'value' && state.kind !== 'noPrice') return null;
    if (state.assets.length === 0) return null;
    return (
      <ul className="glance-assets tier-b" data-testid={`glance-${figure}-assets`}>
        {state.assets.map((a) => (
          <li key={a.asset}>{assetLine(a)}</li>
        ))}
      </ul>
    );
  }

  function assetLine(a: ValuedAsset): string {
    if (a.uncounted) return format('glance.assetUncounted', { name: assetName(a.asset, meta) });
    const amount = a.priceable ? tokenAmount(a.amount, a.asset, meta, format) : assetName(a.asset, meta);
    if (a.value.kind === 'value') return format('glance.assetValued', { amount, value: valueText(a.value.value) });
    return format('glance.assetNoPrice', { amount });
  }
}
