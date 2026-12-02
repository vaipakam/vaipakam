/**
 * #4147 — the per-asset lending depth on the active network: what lenders
 * could lend in the pair's lending asset (Auto-lend slots, offers on the
 * book, signed offers) and what is already lent (on every route, from slots,
 * through the instant market), each figure with its own source and time.
 *
 * The chain figures (the market ledger) and the index figures (open offers)
 * are read at different times, so they are stated apart and never added.
 * The flash-loan figure is not available yet and says so (#4150). Every
 * state is stated as itself: a figure that could not be read is never shown
 * as zero.
 */
import { copy } from '../../content/copy';
import { formatDateTime, formatTokenAmount } from '../../lib/format';
import { useActiveChain } from '../../chain/useActiveChain';
import { useAssetDepthOffers, useMarketLedger } from '../../data/assetDepth';
import type { OfferTotal } from '@vaipakam/lib/assetDepthAnswer';

function amountText(v: bigint, decimals: number | undefined, symbol: string | undefined): string {
  if (decimals === undefined) return copy.deskMarket.amountUnknownDecimals;
  return `${formatTokenAmount(v, decimals)}${symbol ? ` ${symbol}` : ''}`;
}

export function AssetDepthView({
  lendingAsset,
  decimals,
  symbol,
}: {
  lendingAsset: string | null;
  decimals: number | undefined;
  symbol: string | undefined;
}) {
  const t = copy.deskAssetDepth;
  const { readChain } = useActiveChain();
  const { ledger, readAt, pending } = useMarketLedger(lendingAsset);
  const offers = useAssetDepthOffers(lendingAsset);
  if (lendingAsset === null) return null;

  const amt = (v: bigint) => amountText(v, decimals, symbol);
  const chainValue = (pick: (l: NonNullable<typeof ledger>) => bigint) =>
    ledger ? amt(pick(ledger)) : pending ? t.loading : t.chainUnknown;
  // The time the shown chain figures were read; no figure, no time.
  const chainSource = ledger && readAt !== null ? t.sourceChainAt(formatDateTime(readAt)) : t.sourceChain;

  const read = offers.data;
  const indexSource =
    read?.kind === 'answer'
      ? read.answer.asOf.chainTime !== null
        ? copy.deskMarket.asOf(String(read.answer.asOf.block), formatDateTime(read.answer.asOf.chainTime))
        : copy.deskMarket.asOfBlockOnly(String(read.answer.asOf.block))
      : null;
  const offerValue = (pick: (a: { offers: OfferTotal; signed: OfferTotal }) => OfferTotal): string => {
    if (offers.isPending) return t.loading;
    if (!read || read.kind === 'unavailable') return t.indexUnavailable;
    if (read.kind === 'malformed') return t.indexMalformed;
    const part = pick(read.answer);
    if (part.state === 'too-many') return t.tooMany;
    if (part.state === 'replay-pending') return t.replayPending;
    return part.count === 0 ? amt(0n) : `${amt(BigInt(part.amount))} · ${copy.deskMarket.offerCount(part.count)}`;
  };

  const row = (label: string, value: string, source: string, testId: string, indent = false) => (
    <tr data-testid={testId}>
      <th scope="row" style={indent ? { paddingLeft: 18, fontWeight: 400 } : { fontWeight: 400 }}>
        {label}
      </th>
      <td>{value}</td>
      <td className="muted" style={{ fontSize: 12 }}>
        {source}
      </td>
    </tr>
  );

  return (
    <section className="card" data-testid="asset-depth" aria-labelledby="asset-depth-title" style={{ marginBottom: 16 }}>
      <h2 className="card-title" id="asset-depth-title">
        {symbol ? t.title(symbol, readChain.name) : t.titleNoSymbol(readChain.name)}
      </h2>
      <p className="muted">{t.lede}</p>
      <div className="rc-table-wrap">
        <table className="rc-table">
          <thead>
            <tr>
              <th scope="col">{t.figureHeading}</th>
              <th scope="col">{t.amountHeading}</th>
              <th scope="col">{t.sourceHeading}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="rowgroup" colSpan={3}>
                {t.groupWaiting}
              </th>
            </tr>
            {row(t.slotsAvailable, chainValue((l) => l.available), chainSource, 'asset-depth-slots')}
            {row(t.setAside, chainValue((l) => l.setAside), chainSource, 'asset-depth-set-aside')}
            {row(t.offers, offerValue((a) => a.offers), indexSource ?? t.sourceIndex, 'asset-depth-offers')}
            {row(t.signed, offerValue((a) => a.signed), indexSource ?? t.sourceIndex, 'asset-depth-signed')}
            {row(t.flash, t.flashNotYet, '—', 'asset-depth-flash')}
            <tr>
              <th scope="rowgroup" colSpan={3}>
                {t.groupLent}
              </th>
            </tr>
            {row(t.lent, chainValue((l) => l.lent), chainSource, 'asset-depth-lent')}
            {row(t.lentFromSlots, chainValue((l) => l.lentFromSlots), chainSource, 'asset-depth-lent-slots', true)}
            {row(t.lentInstant, chainValue((l) => l.lentInstant), chainSource, 'asset-depth-lent-instant', true)}
          </tbody>
        </table>
      </div>
      {read?.kind === 'answer' && read.answer.indexBehind ? (
        <p className="muted" role="status">
          {copy.deskMarket.behind}
        </p>
      ) : null}
      <ul className="muted" style={{ fontSize: 13, paddingLeft: 18, marginTop: 12 }} data-testid="asset-depth-rules">
        <li>{t.ruleChain}</li>
        <li>{t.ruleSetAside}</li>
        <li data-testid="asset-depth-rule-ledger">{t.ruleLedger}</li>
        <li>{t.ruleApart}</li>
        <li>{t.ruleFlash}</li>
      </ul>
    </section>
  );
}
