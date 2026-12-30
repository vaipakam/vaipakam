import { flowKey, type FlowScope, useFlowScope } from '../../shared/tx/flowKey';
import { useEffect } from 'react';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import type { TokenMetaMap } from '../../shared/reads/tokens';
import { offersRepayAll, readRepayAllOffer } from '../../shared/repay/repayAll';
import { RepayAll, repayAllKey } from '../../shared/repay/RepayAll';
import { holdsFlow, useStoredValue, useTxEntry } from '../../shared/tx/txStore';
import { Notice } from '../../shared/ui/Notice';

type Hex = `0x${string}`;

/** The storage key of the borrowing a Repay all flow was opened for, per loan. */
const openedKey = (scope: FlowScope, loanId: bigint) => flowKey('position.repayAll.loan', scope, loanId);

/**
 * Whether a Repay all flow was opened from this loan's page: the card stays
 * mounted for it whoever holds the positions now (a lender's collect retires
 * its position after the batch), so the finish card and the approval clean-up
 * are never hidden. Only opening a new flow needs the borrower role.
 */
export function useRepayAllHeld(loanId: bigint): boolean {
  const flowScope = useFlowScope();
  const [opened] = useStoredValue<string>(openedKey(flowScope, loanId));
  return opened !== null;
}

/**
 * #4740 — on a loan that is one of several running parts of the reader's
 * own borrowing: repay every part in one transaction. Read from the chain
 * (`borrowingOf`, then the borrowing's counted loans and their status); a
 * read that fails is said, never taken as "no other parts".
 */
export function RepayAllCard({ loanId, chain, own, meta }: { loanId: bigint; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress as Hex;
  const read = useOwnRead(['position', 'repayAll', diamond, loanId.toString()], (c) => readRepayAllOffer(c, diamond, loanId), { perBlock: true });
  const offer = read.data;
  // The borrowing a flow was opened for is kept per loan: once the parts are
  // repaid the loan counts in no borrowing, and the outcome must still show.
  const flowScope = useFlowScope();
  const [opened, setOpened] = useStoredValue<string>(openedKey(flowScope, loanId));
  const borrowingId = opened !== null ? BigInt(opened) : offer !== null && offer.kind === 'borrowing' ? offer.borrowingId : 0n;
  const key = repayAllKey(flowScope, borrowingId);
  const entry = useTxEntry(key);
  const [open, setOpen] = useStoredValue<boolean>(`${key}:open`);
  const inFlow = borrowingId !== 0n && (open === true || holdsFlow(entry.phase));
  // A part that shows a flow another part opened keeps the borrowing too, so
  // its finish card stays once the repaid loans leave the borrowing.
  useEffect(() => {
    if (inFlow && opened === null) setOpened(borrowingId.toString());
  }, [inFlow, opened, borrowingId, setOpened]);
  const close = () => {
    setOpen(null);
    setOpened(null);
  };
  if (!inFlow && (read.state === 'failed' || (read.state === 'ready' && offer === null))) {
    return (
      <section className="home-section" data-testid="repay-all-unread">
        <Notice tone="warn" tier="A">
          {text('repayAll.cardUnread')}
        </Notice>
      </section>
    );
  }
  if (!inFlow && !offersRepayAll(offer, own.account)) return null;
  return (
    <section className="home-section" aria-labelledby="position-repay-all" data-testid="repay-all-card">
      <h2 id="position-repay-all">{text('repayAll.cardTitle')}</h2>
      {inFlow ? (
        <RepayAll borrowingId={borrowingId} chain={chain} own={own} meta={meta} onClose={close} />
      ) : (
        offersRepayAll(offer, own.account) && (
          <>
            <p className="tier-a">{format('repayAll.cardBody', { count: String(offer.running), id: offer.borrowingId.toString() })}</p>
            <div className="position-action-row">
              <button type="button" className="btn btn-primary" onClick={() => {
                  setOpened(offer.borrowingId.toString());
                  setOpen(true);
                }} data-testid="repay-all-open">
                {format('repayAll.action', { count: String(offer.running) })}
              </button>
            </div>
          </>
        )
      )}
    </section>
  );
}
