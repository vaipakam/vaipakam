/**
 * #4147 — the Rate Desk market view: what lenders could lend now on one pair,
 * by rate and loan term range, from three sources stated apart (Auto-lend
 * slots, on-book lender offers, signed lender offers). Facts only, each with
 * its source and time; no lender is named.
 *
 * Advanced mode shows the full ladder (each source's amount, the instant
 * part, the slots' longest terms) and the depth chart drawn from the same
 * rows. Basic mode shows a simple read-only view: rate, amount and the
 * running total, with the same disclosures.
 *
 * Every state is stated as itself: loading, unavailable, a malformed answer,
 * a source too large to read, the index behind, the network paused, and the
 * switches off or unknown. None of them shows a number it cannot back. The running total
 * and the chart count fixed-rate money only: a linked slot's rate may be
 * above any later row's, so its money is stated beside them, never in them.
 */
import { useState } from 'react';
import { TERM_RANGES, type TermRangeKey } from '@vaipakam/lib/lendBookAnswer';
import { copy } from '../../content/copy';
import { formatBpsAsPercent, formatDateTime, formatTokenAmount } from '../../lib/format';
import { ladderRows, useLendBook, useLendSwitches, type MarketLadderRow } from '../../data/lendBook';
import type { DeskPair } from '../../data/desk';
import { useProtocolFees } from '../../data/fees';

const ROWS_SHOWN = 12;

function amountText(v: bigint, decimals: number | undefined, symbol: string | undefined): string {
  if (decimals === undefined) return copy.deskMarket.amountUnknownDecimals;
  return `${formatTokenAmount(v, decimals)}${symbol ? ` ${symbol}` : ''}`;
}

/** The depth chart: one bar per fixed-rate ladder row, its length the
 *  running total of fixed-rate money at that rate or lower. Linked ("at
 *  least") rows are left out, and the view says how much they hold. */
export function DepthChart({
  rows,
  decimals,
  symbol,
}: {
  rows: MarketLadderRow[];
  decimals: number | undefined;
  symbol: string | undefined;
}) {
  const t = copy.deskMarket;
  // Firm rows only: a linked ("at least") row's money is in no running total.
  const firm = rows.filter((r) => !r.atLeast);
  const last = firm[firm.length - 1];
  if (!last || last.cumulative === 0n) return null;
  const max = last.cumulative;
  // Widths in tenths of a percent, so a small level still shows as a sliver.
  const width = (v: bigint) => Math.max(Number((v * 1000n) / max) / 10, 0.5);
  return (
    <figure className="market-depth" data-testid="market-depth" style={{ margin: '12px 0 0' }}>
      <figcaption className="muted" style={{ marginBottom: 6 }}>
        {t.depthCaption}
      </figcaption>
      {firm.map((r) => (
        <div key={r.rateBps} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span style={{ minWidth: 92 }}>{formatBpsAsPercent(r.rateBps)}</span>
          <span
            aria-hidden="true"
            style={{
              height: 10,
              width: `${width(r.cumulative)}%`,
              background: 'var(--accent, currentColor)',
              opacity: 0.55,
              borderRadius: 2,
            }}
          />
          <span className="muted">{amountText(r.cumulative, decimals, symbol)}</span>
        </div>
      ))}
    </figure>
  );
}

export function MarketView({
  pair,
  decimals,
  symbol,
  simple,
}: {
  pair: DeskPair | null;
  decimals: number | undefined;
  symbol: string | undefined;
  /** Basic mode: rate, amount and running total only. */
  simple: boolean;
}) {
  const t = copy.deskMarket;
  const [range, setRange] = useState<TermRangeKey>('d8-30');
  const read = useLendBook(pair);
  const switches = useLendSwitches();
  const fees = useProtocolFees();
  if (pair === null) return null;
  // The network's loan-term cap: new offers, signed offers and Auto-lend
  // slices cannot open a loan above it; an offer listed before the cap fell
  // still can. Stated beside a range it cuts, or stated unknown.
  const termRange = TERM_RANGES.find((r) => r.key === range)!;
  const cap = fees.ready ? fees.maxOfferDurationDays : null;
  const capNote =
    cap === null
      ? t.capUnknown
      : termRange.minDays > cap
        ? t.capAbove(String(cap))
        : termRange.maxDays === null || termRange.maxDays > cap
          ? t.capWithin(String(cap))
          : null;

  let body: React.ReactNode;
  if (read.isPending) {
    body = <p className="muted">{t.loading}</p>;
  } else if (!read.data || read.data.kind === 'unavailable') {
    body = <p className="muted">{t.unavailable}</p>;
  } else if (read.data.kind === 'malformed') {
    body = <p className="muted">{t.malformed}</p>;
  } else {
    const a = read.data.answer;
    const ladder = ladderRows(a, range);
    const shown = ladder.rows.slice(0, ROWS_SHOWN);
    const leftOut = (
      [
        ['autoLend', t.sourceAutoLend],
        ['offers', t.sourceOffers],
        ['signed', t.sourceSigned],
      ] as const
    ).flatMap(([k, name]) => {
      const why = ladder.left[k];
      return why === null ? [] : [[k, why === 'replay-pending' ? t.replayPending(name) : t.tooMany(name)] as const];
    });
    body = (
      <>
        <p className="muted" data-testid="market-as-of">
          {a.asOf.chainTime !== null
            ? t.asOf(String(a.asOf.block), formatDateTime(a.asOf.chainTime))
            : t.asOfBlockOnly(String(a.asOf.block))}
        </p>
        {a.indexBehind ? (
          <p className="muted" role="status">
            {t.behind}
          </p>
        ) : null}
        {leftOut.map(([k, line]) => (
          <p key={k} className="muted" role="status" data-testid={`market-left-${k}`}>
            {line}
          </p>
        ))}
        {capNote ? (
          <p className="muted" role="status" data-testid="market-term-cap">
            {capNote}
          </p>
        ) : null}
        {shown.length === 0 ? (
          // "Nothing waiting" is said only when every source was read: a
          // source left out for size may hold money for this term.
          <p className="muted" data-testid="market-empty">
            {leftOut.length > 0 ? t.emptyPartial : t.empty}
          </p>
        ) : (
          <div className="rc-table-wrap">
            <table className="rc-table" data-testid="market-ladder">
              <thead>
                <tr>
                  <th scope="col">{t.rateHeading}</th>
                  {simple ? (
                    <th scope="col">{t.amountHeading}</th>
                  ) : (
                    <>
                      <th scope="col">{t.sourceAutoLend}</th>
                      <th scope="col">{t.sourceOffers}</th>
                      <th scope="col">{t.sourceSigned}</th>
                    </>
                  )}
                  <th scope="col">{t.depthHeading}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={`${r.rateBps}:${r.atLeast}`}>
                    <td>{r.atLeast ? t.atLeast(formatBpsAsPercent(r.rateBps)) : formatBpsAsPercent(r.rateBps)}</td>
                    {simple ? (
                      <td>{amountText(r.total, decimals, symbol)}</td>
                    ) : (
                      <>
                        <td>
                          {r.autoLendSlots > 0 ? (
                            <>
                              {amountText(r.autoLend, decimals, symbol)}
                              <div className="muted" style={{ fontSize: 12 }}>
                                {r.longest && r.longest.min === r.longest.max
                                  ? t.slotsOneTerm(r.autoLendSlots, r.longest.min)
                                  : t.slotsTerms(r.autoLendSlots, r.longest?.min ?? 0, r.longest?.max ?? 0)}
                                {r.instant > 0n ? ` ${t.instantPart(amountText(r.instant, decimals, symbol))}` : ''}
                              </div>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{r.offerCount > 0 ? `${amountText(r.offers, decimals, symbol)} · ${t.offerCount(r.offerCount)}` : '—'}</td>
                        <td>{r.signedCount > 0 ? `${amountText(r.signed, decimals, symbol)} · ${t.offerCount(r.signedCount)}` : '—'}</td>
                      </>
                    )}
                    <td>{r.atLeast ? '—' : amountText(r.cumulative, decimals, symbol)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {ladder.rows.length > ROWS_SHOWN ? <p className="muted">{t.moreRows(ladder.rows.length - ROWS_SHOWN)}</p> : null}
        {ladder.linked > 0n ? (
          <p className="muted" data-testid="market-linked-note">
            {t.linkedOutOfDepth(amountText(ladder.linked, decimals, symbol))}
          </p>
        ) : null}
        {ladder.lenders > 0 ? <p className="muted">{t.lenders(ladder.lenders)}</p> : null}
        {ladder.idleSlots > 0 ? <p className="muted">{t.idleSlots(ladder.idleSlots)}</p> : null}
        {!simple ? <DepthChart rows={shown} decimals={decimals} symbol={symbol} /> : null}
      </>
    );
  }

  return (
    <section className="card" data-testid="market-view" aria-labelledby="market-view-title" style={{ marginBottom: 16 }}>
      <h2 className="card-title" id="market-view-title">
        {t.title}
      </h2>
      <p className="muted">{t.lede}</p>
      <div className="field" style={{ margin: '8px 0' }}>
        <label>{t.rangeLabel}</label>
        <div className="desk-chips" role="group" aria-label={t.rangeLabel}>
          {TERM_RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className={`desk-chip${r.key === range ? ' active' : ''}`}
              aria-pressed={r.key === range}
              onClick={() => setRange(r.key)}
            >
              {t.ranges[r.key]}
            </button>
          ))}
        </div>
      </div>
      {body}
      <ul className="muted" style={{ fontSize: 13, paddingLeft: 18, marginTop: 12 }} data-testid="market-rules">
        <li>{t.ruleSlots}</li>
        <li>{t.ruleBalance}</li>
        <li>{t.ruleLinked}</li>
        <li>{t.ruleOffers}</li>
        <li data-testid="market-switch-paused">
          {switches.paused === 'on' ? t.pausedOn : switches.paused === 'off' ? t.pausedOff : t.pausedUnknown}
        </li>
        <li data-testid="market-switch-auto-lend">
          {switches.autoLend === 'on' ? t.autoLendOn : switches.autoLend === 'off' ? t.autoLendOff : t.autoLendUnknown}
        </li>
        <li data-testid="market-switch-matching">
          {switches.matching === 'on' ? t.matchingOn : switches.matching === 'off' ? t.matchingOff : t.matchingUnknown}
        </li>
        <li data-testid="market-switch-instant">
          {switches.instant === 'on' ? t.instantOn : switches.instant === 'off' ? t.instantOff : t.instantUnknown}
        </li>
      </ul>
    </section>
  );
}
