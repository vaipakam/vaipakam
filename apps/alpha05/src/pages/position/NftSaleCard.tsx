import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { assetAmount } from '../../shared/positions/assetAmount';
import { figure } from '../../shared/positions/lastSaleReceipt';
import {
  measureNftSale,
  nftSaleBlockers,
  nftSaleCall,
  nftSaleChanged,
  nftSaleSubject,
  readNftSale,
  readNftSaleReview,
  type NftLot,
  type NftSale,
  type NftSaleReview,
  type NftSaleStep,
} from '../../shared/positions/nftSale';
import { nftSaleReceipt } from '../../shared/positions/nftSaleReceipt';
import { ReadState } from '../../shared/positions/PositionSections';
import type { TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { ReviewedStepFlow, type StepRules } from '../../shared/tx/ReviewedStepFlow';
import { holdsFlow, useStoredValue, useTxEntry } from '../../shared/tx/txStore';
import { formatUtc } from '../../shared/ui/format';
import { Fact } from './Facts';

type Hex = `0x${string}`;

const nftSaleKey = (scope: FlowScope, loanId: bigint) => flowKey('position.nftSale', scope, loanId);

/** Whether a step is open or in flight: the page keeps the card through its
 *  outcome, though a purchase has ended the loan by then. */
export function useNftSaleHeld(loanId: bigint): boolean {
  const key = nftSaleKey(useFlowScope(), loanId);
  const entry = useTxEntry(key);
  const [open] = useStoredValue<NftSaleStep>(`${key}:open`);
  return open !== null || holdsFlow(entry.phase);
}

interface NftSaleCardProps {
  loanId: bigint;
  lot: NftLot;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  graceEnd: bigint | null;
  side: 'lender' | 'borrower' | null;
}

/**
 * #3334 — the sale of an overdue loan's NFT: where it stands as the protocol
 * reports it, and the two steps anyone may take, starting it and buying the
 * NFT. It shows nothing for a loan that has no such sale to start or show.
 */
export function NftSaleCard({ loanId, lot, chain, own, meta, graceEnd, side }: NftSaleCardProps) {
  const { text } = useCopy();
  const diamond = chain.diamondAddress as Hex;
  const [open, setOpen] = useStoredValue<NftSaleStep>(`${nftSaleKey(useFlowScope(), loanId)}:open`);
  const held = useNftSaleHeld(loanId);
  const read = useOwnRead(['position', 'nftSale', diamond, loanId.toString()], async (c) => ({ sale: await readNftSale(c, diamond, loanId) }), { perBlock: true });
  const s = read.data?.sale ?? null;
  const shown = s !== null && s.phase !== 'none';
  if (!shown && !held && read.state !== 'failed') return null;
  return (
    <section className="home-section position-facts" aria-labelledby="position-nft-sale" data-testid="position-nft-sale">
      <h2 id="position-nft-sale">{text('nftSale.title')}</h2>
      {(shown || read.state === 'failed') && (
        <ReadState read={read}>
          {({ sale }) => (sale === null || sale.phase === 'none' ? null : <SaleFacts sale={sale} lot={lot} meta={meta} graceEnd={graceEnd} side={side} canOpen={!held} onOpen={setOpen} />)}
        </ReadState>
      )}
      {held && open !== null && <NftSaleFlow key={open} loanId={loanId} lot={lot} step={open} chain={chain} own={own} meta={meta} onClose={() => setOpen(null)} />}
    </section>
  );
}

interface SaleFactsProps extends Pick<NftSaleCardProps, 'lot' | 'meta' | 'graceEnd' | 'side'> {
  sale: NftSale;
  canOpen: boolean;
  onOpen: (step: NftSaleStep) => void;
}

const MARKET = { own: 'nftSale.marketOwn', borrower: 'nftSale.marketBorrower', none: 'nftSale.marketNone' } as const;

function SaleFacts({ sale: s, lot, meta, graceEnd, side, canOpen, onOpen }: SaleFactsProps) {
  const { text, format } = useCopy();
  const amount = figure(meta, format);
  const unknown = text('receipt.unknown');
  const lead =
    s.phase === 'startable' ? text('nftSale.leadStartable') : s.phase === 'onSale' ? text('nftSale.leadOnSale') : format('nftSale.leadStopped', { reason: s.refusal?.reason ?? '' });
  return (
    <div data-testid="nft-sale-facts" data-phase={s.phase}>
      <p className="tier-a" data-testid="nft-sale-lead">
        {lead}
      </p>
      {side === 'borrower' && <p className="tier-a">{text('nftSale.leadBorrower')}</p>}
      {side !== 'borrower' && <p className="tier-a">{text('nftSale.leadLender')}</p>}
      <dl className="facts">
        <Fact label={text('nftSale.rowNft')} value={assetAmount({ asset: lot.collection, assetType: lot.assetType, amount: 0n, tokenId: lot.tokenId, quantity: lot.quantity }, meta, format)} unknown={unknown} binding />
        {s.phase === 'onSale' && <Fact label={text('nftSale.rowPriceNow')} value={s.price === null ? null : amount(lot.payAsset, s.price)} unknown={unknown} binding />}
        {s.phase === 'onSale' && <Fact label={text('nftSale.rowEndPrice')} value={s.endPrice === null ? null : amount(lot.payAsset, s.endPrice)} unknown={unknown} />}
        {s.phase === 'onSale' && <Fact label={text('nftSale.rowReaches')} value={s.reachesAt === null ? text('nftSale.reached') : formatUtc(s.reachesAt)} unknown={unknown} />}
        <Fact label={text('nftSale.rowGraceEnd')} value={graceEnd === null ? null : formatUtc(Number(graceEnd))} unknown={unknown} />
        {s.phase === 'onSale' && <Fact label={text('nftSale.rowMarket')} value={text(MARKET[s.market])} unknown={unknown} />}
      </dl>
      {s.phase === 'onSale' && <p className="tier-a">{text('nftSale.noValue')}</p>}
      {canOpen && s.phase === 'startable' && (
        <button type="button" className="btn" data-testid="nft-sale-start-open" onClick={() => onOpen('start')}>
          {text('nftSale.startButton')}
        </button>
      )}
      {canOpen && s.phase === 'onSale' && (
        <button type="button" className="btn" data-testid="nft-sale-buy-open" onClick={() => onOpen('buy')}>
          {text('nftSale.buyButton')}
        </button>
      )}
      <WhyLink summaryKey="nftSale.whySummary" detailKey="nftSale.why" />
    </div>
  );
}

/** One step of the sale, in the shared reviewed flow. */
function NftSaleFlow({ loanId, lot, step, chain, own, meta, onClose }: Pick<NftSaleCardProps, 'loanId' | 'lot' | 'chain' | 'own' | 'meta'> & { step: NftSaleStep; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const diamond = chain.diamondAddress as Hex;
  const amount = figure(meta, format);
  const rules: StepRules<NftSaleReview> = {
    read: (who, before) => readNftSaleReview(own, diamond, loanId, step, lot, who, before),
    approval: (r) => (r.step === 'buy' ? { token: r.lot.payAsset, most: r.most, allowance: r.allowance, steps: r.approvalSteps } : null),
    call: (r) => nftSaleCall(r, diamond),
    sending: (r) => text(r.step === 'buy' ? 'lastSale.stepBuy' : 'lastSale.stepStart'),
    changed: (a, b) => nftSaleChanged(a, b, copy),
    blockers: (r) => nftSaleBlockers(r, amount, copy),
    refusalCode: (r) => r.sale.refusal?.code ?? 'NftSaleBlocked',
    receipt: (r) => nftSaleReceipt(r, meta, copy),
    measure: (r, logs) =>
      measureNftSale(
        r,
        logs,
        diamond,
        own.account,
        { amount, nft: (n) => assetAmount({ asset: n.collection, assetType: n.assetType, amount: 0n, tokenId: n.tokenId, quantity: n.quantity }, meta, format) },
        copy,
      ),
    stopCode: 'NftSaleStopped',
  };
  return (
    <ReviewedStepFlow
      flowKey={nftSaleKey(useFlowScope(), loanId)}
      testid={`nft-sale-panel-${step}`}
      chain={chain}
      own={own}
      meta={meta}
      rules={rules}
      subject={nftSaleSubject(loanId, step)}
      publicQueue={step === 'buy'}
      onClose={onClose}
    />
  );
}
