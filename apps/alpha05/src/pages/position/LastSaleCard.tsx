import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { ReadState } from '../../shared/positions/PositionSections';
import {
  earliestStart,
  lastSaleBlockers,
  lastSaleCall,
  lastSaleChanged,
  lastSaleSubject,
  measurePurchase,
  measureStart,
  purchaseFromLogs,
  readLastSale,
  readLastSaleReview,
  statedRefusal,
  type LastSale,
  type LastSaleReview,
  type LastSaleStep,
} from '../../shared/positions/lastSale';
import { figure, lastSaleReceipt } from '../../shared/positions/lastSaleReceipt';
import { assetName, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { ReviewedStepFlow, type StepRules } from '../../shared/tx/ReviewedStepFlow';
import { holdsFlow, useStoredValue, useTxEntry } from '../../shared/tx/txStore';
import { Notice } from '../../shared/ui/Notice';
import { formatSpan, formatUtc } from '../../shared/ui/format';
import { Fact } from './Facts';

type Hex = `0x${string}`;

/** The store key a loan's last-sale step keeps its state under. */
export function lastSaleKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.lastSale', scope, loanId);
}

/** Whether a step is open or in flight: the page keeps the card through its
 *  outcome, though the loan has ended by then. */
export function useLastSaleHeld(loanId: bigint): boolean {
  const flowScope = useFlowScope();
  const entry = useTxEntry(lastSaleKey(flowScope, loanId));
  const [open] = useStoredValue<LastSaleStep>(`${lastSaleKey(flowScope, loanId)}:open`);
  return open !== null || holdsFlow(entry.phase);
}

interface LastSaleCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  /** The end of the loan's grace, null when unread. */
  graceEnd: bigint | null;
  /** The grace is over by the chain's clock: read again each block, since
   *  the sale's price falls by the second. */
  graceOver: boolean;
  /** Whether the reader holds the lender position. */
  lender: boolean;
}

/**
 * #3640 — a loan whose price has ended: where it stands as the protocol
 * reports it, and the two steps anyone may take, starting the last sale and
 * buying in it. It shows nothing for a loan with no such record.
 */
export function LastSaleCard({ loanId, chain, own, graceEnd, graceOver, lender }: LastSaleCardProps) {
  const { text } = useCopy();
  const diamond = chain.diamondAddress as Hex;
  const flowScope = useFlowScope();
  const [open, setOpen] = useStoredValue<LastSaleStep>(`${lastSaleKey(flowScope, loanId)}:open`);
  const held = useLastSaleHeld(loanId);
  const read = useOwnRead(['position', 'lastSale', diamond, loanId.toString()], async (c) => ({ sale: await readLastSale(c, diamond, loanId) }), { perBlock: graceOver });
  const s = read.data?.sale ?? null;
  const meta = useTokenMeta(s ? [s.silentAsset, s.payAsset, ...s.lot.map((l) => l.asset)] : []).data;
  const shown = s !== null && s.phase !== 'none';
  // Nothing to say of a loan with no record; a failed read is said.
  if (!shown && !held && read.state !== 'failed') return null;
  return (
    <section className="home-section position-facts" aria-labelledby="position-last-sale" data-testid="position-last-sale">
      <h2 id="position-last-sale">{text(s?.phase === 'onSale' || s?.phase === 'inKind' ? 'lastSale.titleSale' : 'lastSale.titleWait')}</h2>
      {(shown || read.state === 'failed') && (
        <ReadState read={read}>
          {({ sale }) => (sale === null || sale.phase === 'none' ? null : <SaleFacts sale={sale} meta={meta} graceEnd={graceEnd} lender={lender} canOpen={!held} onOpen={setOpen} />)}
        </ReadState>
      )}
      {held && open !== null && <LastSaleFlow key={open} loanId={loanId} step={open} chain={chain} own={own} meta={meta} onClose={() => setOpen(null)} />}
    </section>
  );
}

interface SaleFactsProps {
  sale: LastSale;
  meta: TokenMetaMap | null;
  graceEnd: bigint | null;
  lender: boolean;
  canOpen: boolean;
  onOpen: (step: LastSaleStep) => void;
}

function SaleFacts({ sale: s, meta, graceEnd, lender, canOpen, onOpen }: SaleFactsProps) {
  const { text, format } = useCopy();
  const amount = figure(meta, format);
  const silent = assetName(s.silentAsset, meta);
  const unknown = text('receipt.unknown');
  const from = earliestStart(s, graceEnd);
  const refusal = statedRefusal(s);
  const several = s.lot.length > 1;
  const before = s.phase === 'waiting' || s.phase === 'open';
  return (
    <div data-testid="last-sale-facts" data-phase={s.phase}>
      <p className="tier-a" data-testid="last-sale-lead">
        {before && format(s.recordOf === 'source' ? 'lastSale.leadSource' : 'lastSale.leadAsset', { asset: silent })}
        {s.phase === 'onSale' && format('lastSale.leadOnSale', { asset: silent })}
        {s.phase === 'inKind' && text(several ? 'lastSale.leadInKindBasket' : 'lastSale.leadInKind')}
      </p>
      {before && <p className="tier-a">{text('lastSale.noPriceSteps')}</p>}
      {s.phase === 'open' && <p className="tier-a">{text('lastSale.openNow')}</p>}
      <dl className="facts">
        <Fact label={text('lastSale.rowRecorded')} value={formatUtc(s.recordedAt)} unknown={unknown} />
        {before && (
          <Fact label={text('lastSale.rowWait')} value={format('lastSale.waitOf', { counted: formatSpan(Math.min(s.countedFor, s.waitFor)), wait: formatSpan(s.waitFor) })} unknown={unknown} />
        )}
        {before && <Fact label={text('lastSale.rowConfirmed')} value={s.confirmedAt === null ? text('lastSale.notConfirmed') : formatUtc(s.confirmedAt)} unknown={unknown} />}
        {s.phase === 'waiting' && (
          <Fact
            label={text('lastSale.rowEarliest')}
            value={graceEnd === null ? null : from === null ? text('lastSale.datesPassed') : format('lastSale.notBefore', { date: formatUtc(from) })}
            unknown={unknown}
            binding
          />
        )}
        {s.phase !== 'waiting' && s.lot.map((l) => <Fact key={l.asset} label={text('lastSale.rowForSale')} value={amount(l.asset, l.amount)} unknown={unknown} binding />)}
        {s.phase === 'onSale' && <Fact label={text('lastSale.rowPriceNow')} value={s.priceNow === null ? null : amount(s.payAsset, s.priceNow)} unknown={unknown} binding />}
        {(s.phase === 'onSale' || s.phase === 'open') && <Fact label={text('lastSale.rowFallsTo')} value={amount(s.payAsset, s.owed)} unknown={unknown} binding />}
        {s.phase === 'onSale' && <Fact label={text('lastSale.rowEnds')} value={s.endsAt === null ? null : formatUtc(s.endsAt)} unknown={unknown} binding />}
        {before && <Fact label={text('lastSale.rowLength')} value={formatSpan(s.saleFor)} unknown={unknown} />}
      </dl>
      {s.phase === 'onSale' && (
        <>
          <p className="tier-a">{text('lastSale.whoBuys')}</p>
          <p className="tier-a">{text('lastSale.endMoves')}</p>
          <p className="tier-a">{text(several ? 'lastSale.unsoldBasket' : 'lastSale.unsold')}</p>
          {several && <p className="tier-a">{text('lastSale.basketMoves')}</p>}
        </>
      )}
      {before && lender && <p className="tier-a">{text('lastSale.noAdvance')}</p>}
      {refusal !== null && (
        <div data-testid="last-sale-refusal" data-code={refusal.code}>
          <Notice tone="info" tier="A">
            {format(s.phase === 'onSale' ? 'lastSale.buyRefusedNow' : 'lastSale.startRefusedNow', { reason: refusal.reason })}
          </Notice>
        </div>
      )}
      {canOpen && s.phase === 'open' && (
        <button type="button" className="btn" data-testid="last-sale-start-open" onClick={() => onOpen('start')}>
          {text('lastSale.startButton')}
        </button>
      )}
      {canOpen && s.phase === 'onSale' && (
        <button type="button" className="btn" data-testid="last-sale-buy-open" onClick={() => onOpen('buy')}>
          {text('lastSale.buyButton')}
        </button>
      )}
      <WhyLink summaryKey="lastSale.whySummary" detailKey="lastSale.why" />
    </div>
  );
}

/** One step of the last sale, in the shared reviewed flow. A purchase
 *  approves exactly the price the review stated; the price only falls, so it
 *  takes that or less. */
function LastSaleFlow({ loanId, step, chain, own, meta, onClose }: { loanId: bigint; step: LastSaleStep; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const diamond = chain.diamondAddress as Hex;
  const amount = figure(meta, format);
  const rules: StepRules<LastSaleReview> = {
    read: (who) => readLastSaleReview(own, diamond, loanId, step, who),
    approval: (r) => (r.step === 'buy' ? { token: r.sale.payAsset, most: r.most, allowance: r.allowance, steps: r.approvalSteps } : null),
    call: (r) => ({ address: diamond, ...lastSaleCall(r) }),
    sending: (r) => text(r.step === 'buy' ? 'lastSale.stepBuy' : 'lastSale.stepStart'),
    changed: (a, b) => lastSaleChanged(a, b, copy),
    blockers: (r) => lastSaleBlockers(r, amount, copy),
    refusalCode: (r) => r.sale.refusal?.code ?? 'LastSaleBlocked',
    receipt: (r) => lastSaleReceipt(r, meta, assetName(r.sale.silentAsset, meta), copy),
    measure: (r, logs) => (r.step === 'start' ? measureStart(r, logs, diamond, copy) : measurePurchase(r, purchaseFromLogs(logs, diamond, loanId, own.account), amount, copy)),
    stopCode: 'LastSaleStopped',
  };
  return (
    <ReviewedStepFlow
      flowKey={lastSaleKey(useFlowScope(), loanId)}
      testid={`last-sale-panel-${step}`}
      chain={chain}
      own={own}
      meta={meta}
      rules={rules}
      subject={lastSaleSubject(loanId, step)}
      publicQueue={step === 'buy'}
      onClose={onClose}
    />
  );
}
