import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { assetAmount } from '../../shared/positions/assetAmount';
import { lotBlockers, lotCall, lotChanged, lotReceipt, lotSubject, measureLot, readLotAway, readLotReview, type LotAway, type LotRef, type LotReview } from '../../shared/positions/listedLot';
import type { TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { ReviewedStepFlow, type StepRules } from '../../shared/tx/ReviewedStepFlow';
import { holdsFlow, useStoredValue, useTxEntry } from '../../shared/tx/txStore';

type Hex = `0x${string}`;

interface ListedLotCardProps {
  /** A listing posted on the loan, or on the offer it came from. */
  lotRef: LotRef;
  assetType: number;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
}

/**
 * #3205 — an NFT whose listing has ended and whose token kept it in the
 * listing's locker: where it is, why it is missing from the free balance, and
 * the step anyone may take to bring it home. Shows nothing otherwise.
 */
export function ListedLotCard({ lotRef, assetType, chain, own, meta }: ListedLotCardProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const diamond = chain.diamondAddress as Hex;
  const subject = lotSubject(lotRef);
  const key = flowKey('position.listedLot', useFlowScope(), `${lotRef.offerKeyed ? 'offer' : 'loan'}.${lotRef.ref}`);
  const entry = useTxEntry(key);
  const [open, setOpen] = useStoredValue<boolean>(`${key}:open`);
  const held = open === true || holdsFlow(entry.phase);
  const read = useOwnRead(['position', 'listedLot', diamond, subject], async (c) => ({ lot: await readLotAway(c, diamond, lotRef) }));
  const lot = read.data?.lot ?? null;
  if (lot === null && !held) return null;
  const named = (l: LotAway) => assetAmount({ asset: l.asset, assetType, amount: 0n, tokenId: l.tokenId, quantity: l.units }, meta, format);
  const rules: StepRules<LotReview> = {
    read: (who) => readLotReview(own, diamond, lotRef, who),
    call: (r) => lotCall(r.ref, diamond),
    sending: () => text('listedLot.step'),
    changed: (a, b) => lotChanged(a, b, copy),
    blockers: (r) => lotBlockers(r, copy),
    refusalCode: (r) => (r.dryRun !== null && r.dryRun !== 'unread' ? r.dryRun.code : 'NoLotAway'),
    receipt: (r) => lotReceipt(r, r.lot === null ? null : named(r.lot), copy),
    measure: async (r, logs, at) => measureLot(r, logs, diamond, await at.read((c, b) => readLotAway(c, diamond, r.ref, b.blockNumber)).catch(() => 'unread' as const), copy),
    stopCode: 'ListedLotStopped',
  };
  return (
    <section className="home-section position-facts" aria-labelledby={`listed-lot-${subject}`} data-testid="listed-lot">
      <h2 id={`listed-lot-${subject}`}>{text('listedLot.title')}</h2>
      {lot !== null && (
        <>
          <p className="tier-a">{format('listedLot.lead', { nft: named(lot) })}</p>
          {!held && (
            <button type="button" className="btn" data-testid="listed-lot-open" onClick={() => setOpen(true)}>
              {text('listedLot.button')}
            </button>
          )}
        </>
      )}
      {held && <ReviewedStepFlow flowKey={key} testid="listed-lot-panel" chain={chain} own={own} meta={meta} rules={rules} subject={subject} onClose={() => setOpen(null)} />}
    </section>
  );
}
