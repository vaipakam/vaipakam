import { formatUnits } from 'viem';
import { useCopy } from '../copy/useCopy';
import { cadenceText, acceptErrorText, gateBlockText, stateText } from '../accept/acceptReview';
import { tokenAmount, type TokenMetaMap } from '../reads/tokenMeta';
import { Notice } from '../ui/Notice';
import { formatBps, formatSpan, shortAddress } from '../ui/format';
import { fundingOf, openingHealthBps, pickOf, sameSource, slotKey, slotLends, waitedSeconds, walletRateBps, type LendPick, type RouteLimits, type RouteOutside, type Source, type WaitingRequest } from './model';
import { slotVerdictText } from './slotFill';
import type { PriceRisk } from '../whatIf/whatIf';
import { offerTermNow } from '@vaipakam/lib/dueBy';

type Hex = `0x${string}`;

interface WaitingRowProps {
  row: WaitingRequest;
  /** The block's time every figure was read at. */
  time: bigint;
  block: bigint;
  walletBalance: bigint | null;
  meta: TokenMetaMap | null;
  picks: readonly LendPick[];
  onPick: (source: Source) => void;
  disabled: boolean;
  /** The lender's loan-to-value, rate and amount limits, applied to each
   *  route on what it would actually open at ({@link routeOutside}). */
  limits: RouteLimits;
}

/**
 * One waiting borrow request, as facts: what it asks, at what rate, for how
 * long, against what collateral; its loan-to-value at current prices beside
 * the network's cap and the ratio it would be liquidated at; how long it has
 * waited; and which of the lender's sources can fund it now, with why each
 * other one cannot. Nothing is scored or recommended.
 */
export function WaitingRow({ row, time, block, walletBalance, meta, picks, onPick, disabled, limits }: WaitingRowProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const o = row.offer;
  const amt = (a: Hex, v: bigint) => tokenAmount(v, a, meta, format);
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const funding = fundingOf(row, walletBalance, limits);
  const picked = pickOf(picks, o.id);
  const hf = openingHealthBps(row.price);
  const schedule = cadenceText(o.periodicInterestCadence, copy);
  const at = { block: block.toString() };

  const ratioText = (p: PriceRisk): string => {
    if (p.kind === 'ratio') {
      const h = openingHealthBps(p);
      return `${format('lendNow.ltv', { ltv: formatBps(p.ltvBps), liq: formatBps(p.liqLtvBps) })}${h !== null ? ` ${format('lendNow.health', { hf: formatUnits(h, 4) })}` : ''}`;
    }
    return p.kind === 'illiquid' ? text('lendNow.noPrice') : text('lendNow.ltvUnread');
  };
  let ltv: string;
  if (row.price.kind === 'ratio') ltv = format('lendNow.ltv', { ltv: formatBps(row.price.ltvBps), liq: formatBps(row.price.liqLtvBps) });
  else if (row.price.kind === 'illiquid') ltv = text('lendNow.noPrice');
  else ltv = text('lendNow.ltvUnread');
  // Each usable slot opens on its own collateral requirement: its ratio.
  const slotRisk = (s: Source) => (s.kind === 'slot' ? row.slots.find((x) => slotKey(x.slot.collateralAsset, x.slot.slot) === slotKey(s.collateral, s.slot)) : undefined);
  const cap =
    row.ltvCap.kind === 'bps' ? format('lendNow.cap', { cap: formatBps(row.ltvCap.bps) }) : text('lendNow.capUnread');

  // Why a route falls outside the lender's own limits, on its own terms.
  const outsideText = (why: RouteOutside, price: PriceRisk, rateBps: bigint, amount: bigint, route: 'wallet' | 'slot'): string => {
    if (why === 'outsideAmount') return format('lendNow.outsideAmount', { amount: amt(o.lendingAsset, amount) });
    if (why === 'belowRate') return format(route === 'slot' ? 'lendNow.slotBelowRate' : 'lendNow.walletBelowRate', { rate: formatBps(rateBps) });
    return format(route === 'slot' ? 'lendNow.slotAboveLimit' : 'lendNow.walletAboveLimit', { risk: ratioText(price) });
  };

  const walletWhy =
    funding.wallet === null
      ? null
      : funding.wallet.kind === 'short'
        ? format('lendNow.walletShort', { have: amt(o.lendingAsset, funding.wallet.have), need: amt(o.lendingAsset, funding.wallet.need) })
        : funding.wallet.kind === 'unread'
          ? text('lendNow.walletUnread')
          : funding.wallet.kind === 'outside'
            ? outsideText(funding.wallet.reason, row.price, funding.wallet.rateBps, funding.wallet.amount, 'wallet')
          : funding.wallet.why.kind === 'state'
            ? stateText(funding.wallet.why.state, copy, 'lender')
            : funding.wallet.why.kind === 'refused'
              ? acceptErrorText(funding.wallet.why.error, copy, 'lender')
              : funding.wallet.why.kind === 'gate'
                ? gateBlockText(funding.wallet.why.block, copy, 'lender')
                : funding.wallet.why.kind === 'moved'
                  ? text('accept.blockPositionMoved')
                  : funding.wallet.why.reason;

  const sourceLabel = (s: Source) => {
    if (s.kind === 'wallet') return text('lendNow.fromWallet');
    // A slot fill opens at the rate the match sets, which on a ranged
    // request can be under the rate the request offers at most.
    // The slot fills its own amount, up to the request's upper amount and
    // capped by its room, so the label names it beside the rate.
    const v = slotRisk(s);
    const rate = v?.verdict?.matchRateBps;
    return v === undefined || rate === undefined
      ? format('lendNow.fromSlotShort', { slot: String(s.slot + 1) })
      : format('lendNow.fromSlotAt', { slot: String(s.slot + 1), amount: amt(o.lendingAsset, slotLends(v)), rate: formatBps(rate) });
  };

  return (
    <li className="lend-now-row" data-testid={`lend-now-row-${o.id.toString()}`}>
      <p className="tier-b">
        {format('lendNow.rowAsk', {
          id: o.id.toString(),
          amount: amt(o.lendingAsset, row.amount),
          // The wallet's preview rate where read: for a rate-linked request it
          // is the effective rate now, not the stored endpoint.
          rate: formatBps(walletRateBps(row) ?? row.rateBps),
          days: BigInt(offerTermNow(o)).toString(),
          collateral: amt(o.collateralAsset, o.collateralAmount),
        })}
      </p>
      <p className="tier-b">
        {ltv} {cap}
        {hf !== null ? ` ${format('lendNow.health', { hf: formatUnits(hf, 4) })}` : ''}
      </p>
      <p className="tier-b">
        {format('lendNow.waited', { span: formatSpan(Number(waitedSeconds(row, time))) })}
        {row.createdAt === 0n ? ` ${text('lendNow.postedUnread')}` : ''} {schedule !== null ? format('lendNow.schedule', { schedule }) : text('lendNow.scheduleUnread')}{' '}
        {format('lendNow.atBlock', at)}
      </p>
      {row.refinanceLoanId !== null && (
        <Notice tone="info" tier="A">
          {format('lendNow.refinance', { loan: row.refinanceLoanId.toString() })}
        </Notice>
      )}
      {row.price.kind === 'illiquid' && (
        <Notice tone="warn" tier="A">
          {format('lendNow.noPriceConsent', { coll: symbol(o.collateralAsset) })}
        </Notice>
      )}
      <div className="lend-now-sources" role="group" aria-label={format('lendNow.sourcesLabel', { id: o.id.toString() })}>
        {funding.usable.map((s) => {
          const on = picked !== null && sameSource(picked.source, s);
          return (
            <button
              key={s.kind === 'wallet' ? 'wallet' : slotKey(s.collateral, s.slot)}
              type="button"
              className={on ? 'btn btn-primary' : 'btn'}
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onPick(s)}
            >
              {sourceLabel(s)}
            </button>
          );
        })}
      </div>
      {walletWhy !== null && <p className="tier-b">{format('lendNow.walletWhy', { why: walletWhy })}</p>}
      {funding.walletStep !== null && (
        <p className="tier-b" data-testid={`lend-now-wallet-step-${o.id.toString()}`}>
          {text('lend.rowRiskStep')}
        </p>
      )}
      {funding.usable.map((s) => {
        const v = slotRisk(s);
        if (s.kind !== 'slot' || v === undefined) return null;
        return (
          <p key={`risk:${slotKey(s.collateral, s.slot)}`} className="tier-b" data-testid={`lend-now-slot-risk-${o.id.toString()}-${s.slot}`}>
            {format('lendNow.slotRisk', { slot: String(s.slot + 1), coll: amt(o.collateralAsset, v.verdict?.reqCollateral ?? 0n), risk: ratioText(v.price) })}
          </p>
        );
      })}
      {funding.slots.map((s) => (
        <p key={slotKey(s.slot.collateralAsset, s.slot.slot)} className="tier-b">
          {format('lendNow.slotWhy', {
            slot: String(s.slot.slot + 1),
            why: (() => {
              const v = row.slots.find((x) => x.slot === s.slot);
              return s.outside !== undefined && v !== undefined && s.verdict !== null
                ? outsideText(s.outside, v.price, s.verdict.matchRateBps, slotLends(v), 'slot')
                : (slotVerdictText(s.verdict, copy) ?? '');
            })(),
          })}
        </p>
      ))}
      {funding.noSlot && <p className="tier-b">{format('lendNow.noSlot', { coll: symbol(o.collateralAsset) })}</p>}
      {funding.usable.length === 0 && <p className="tier-b">{text('lendNow.noSource')}</p>}
    </li>
  );
}
