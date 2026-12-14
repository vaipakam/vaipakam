import { formatUnits } from 'viem';
import { useCopy } from '../copy/useCopy';
import { cadenceText, acceptErrorText, gateBlockText, stateText } from '../accept/acceptReview';
import { tokenAmount, type TokenMetaMap } from '../reads/tokenMeta';
import { Notice } from '../ui/Notice';
import { formatBps, formatSpan, shortAddress } from '../ui/format';
import { fundingOf, openingHealthBps, pickOf, sameSource, slotKey, waitedSeconds, type LendPick, type Source, type WaitingRequest } from './model';
import { slotVerdictText } from './slotFill';
import type { PriceRisk } from '../whatIf/whatIf';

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
  /** The lender's loan-to-value limit, applied to each slot's own ratio. */
  maxLtvBps: bigint | null;
  /** The lender's lowest-rate filter: a slot whose fill would open below
   *  it is not offered. */
  minRateBps: bigint | null;
}

/**
 * One waiting borrow request, as facts: what it asks, at what rate, for how
 * long, against what collateral; its loan-to-value at current prices beside
 * the network's cap and the ratio it would be liquidated at; how long it has
 * waited; and which of the lender's sources can fund it now, with why each
 * other one cannot. Nothing is scored or recommended.
 */
export function WaitingRow({ row, time, block, walletBalance, meta, picks, onPick, disabled, maxLtvBps, minRateBps }: WaitingRowProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const o = row.offer;
  const amt = (a: Hex, v: bigint) => tokenAmount(v, a, meta, format);
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const funding = fundingOf(row, walletBalance, maxLtvBps, minRateBps);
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

  const walletWhy =
    funding.wallet === null
      ? null
      : funding.wallet.kind === 'short'
        ? format('lendNow.walletShort', { have: amt(o.lendingAsset, funding.wallet.have), need: amt(o.lendingAsset, funding.wallet.need) })
        : funding.wallet.kind === 'unread'
          ? text('lendNow.walletUnread')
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
    const rate = slotRisk(s)?.verdict?.matchRateBps;
    return rate === undefined ? format('lendNow.fromSlotShort', { slot: String(s.slot + 1) }) : format('lendNow.fromSlotAt', { slot: String(s.slot + 1), rate: formatBps(rate) });
  };

  return (
    <li className="lend-now-row" data-testid={`lend-now-row-${o.id.toString()}`}>
      <p className="tier-b">
        {format('lendNow.rowAsk', {
          id: o.id.toString(),
          amount: amt(o.lendingAsset, row.amount),
          rate: formatBps(row.rateBps),
          days: o.durationDays.toString(),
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
            why: s.aboveLimit
              ? format('lendNow.slotAboveLimit', { risk: ratioText(row.slots.find((x) => x.slot === s.slot)?.price ?? { kind: 'unread' }) })
              : s.belowRate && s.verdict !== null
                ? format('lendNow.slotBelowRate', { rate: formatBps(s.verdict.matchRateBps) })
                : (slotVerdictText(s.verdict, copy) ?? ''),
          })}
        </p>
      ))}
      {funding.noSlot && <p className="tier-b">{format('lendNow.noSlot', { coll: symbol(o.collateralAsset) })}</p>}
      {funding.usable.length === 0 && <p className="tier-b">{text('lendNow.noSource')}</p>}
    </li>
  );
}
