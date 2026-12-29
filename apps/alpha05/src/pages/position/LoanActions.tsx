import { useFlowScope } from '../../shared/tx/flowKey';
import { useRef, useState } from 'react';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { AddCollateral, addCollateralKey } from '../../shared/collateral/AddCollateral';
import { TakeBack, takeBackKey } from '../../shared/collateral/TakeBack';
import { addCollateralVerdict } from '../../shared/eligibility/addCollateral';
import { closeRentalVerdict } from '../../shared/eligibility/closeRental';
import { partialRepayVerdict } from '../../shared/eligibility/partialRepay';
import { repayVerdict } from '../../shared/eligibility/repay';
import { takeBackVerdict } from '../../shared/eligibility/takeBack';
import { unknownVerdict } from '../../shared/eligibility/types';
import { isLiveStatus, loanStatusName } from '../../shared/positions/model';
import { holdsASide, isBasketLoan, type LoanView, type Role } from '../../shared/positions/loanView';
import type { TokenMetaMap } from '../../shared/reads/tokens';
import { PartialRepay, partialKey } from '../../shared/repay/PartialRepay';
import { RepayLoan, repayKey } from '../../shared/repay/RepayLoan';
import { CloseRental, closeRentalKey } from '../../shared/rent/CloseRental';
import { holdsFlow, useStoredValue, useTxEntry } from '../../shared/tx/txStore';
import { useNow } from '../../shared/ui/useNow';
import { PayerNotice, payerMustConfirm, useLoanOpener } from './PayerNotice';

interface LoanActionsProps {
  loanId: bigint;
  view: LoanView;
  role: Role | null;
  own: OwnStateClient;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
}

/**
 * The loan page's actions (rulebook §4, RB-ELIG): each one is offered from
 * its eligibility rule, the same rule its review applies again before the
 * wallet opens. A closed action says why in the protocol's terms; one whose
 * inputs could not be read says that and is not offered. A repayment in
 * flight keeps its panel on screen, even once the loan it repaid has ended,
 * until the reader closes the finish card.
 *
 * Repaying in full is open to anyone but the lender (LN-21), so the row is
 * left out for a reader who holds only the lender side. Paying part
 * (LN-22) is the borrower position holder's alone, so it is offered to that
 * holder only; its closed reason is stated only where it differs from the
 * full repayment's (a reason both share, such as the grace period having
 * ended, is said once). Adding collateral (LN-31) is likewise the borrower
 * position holder's alone; its closed reason is stated only where it is its
 * own (the loan is backed by an NFT or a basket). Taking back collateral
 * (LN-32) is the borrower position holder's alone too; its closed reason is
 * stated only where no action above already said it (the protocol pause,
 * nothing above the loan's limits, an unpriced token, or a refinance request
 * not already named). The flows never run at once.
 *
 * A rental is never repaid: its renter closes it (NFT-05), paid from the rent
 * and buffer prepaid into the renter's own vault, so the repayment rows give
 * way to that one action. Anyone else reading a rental is told the three
 * ways it ends instead.
 */

/** Refusals that close paying part but not repaying in full: the only ones
 *  the page states for it, since every other is already said above. */
const PARTIAL_ONLY = new Set(['PartialRepayNotAllowed', 'RefinanceRequestLive', 'OffsetLive']);
/** Refusals of a top-up the page states: those no repayment shares. */
const ADD_ONLY = new Set(['IlliquidAsset', 'BasketNotSupported']);
/** Refusals of a withdrawal the page states, unless an action above already
 *  named the same hold. */
const TAKE_ONLY = new Set(['EnforcedPause', 'NothingToTakeBack', 'RefinanceRequestOpen', 'IlliquidAsset', 'BasketNotSupported']);
export function LoanActions({ loanId, view: v, role, own, chain, meta }: LoanActionsProps) {
  const copy = useCopy();
  const { text } = copy;
  const heading = useRef<HTMLHeadingElement>(null);
  const navigateAction = (change: () => void) => {
    change();
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
  };
  const flowScope = useFlowScope();
  const key = repayKey(flowScope, loanId);
  const entry = useTxEntry(key);
  const [open, setOpen] = useStoredValue<boolean>(`${key}:open`);
  const pKey = partialKey(flowScope, loanId);
  const pEntry = useTxEntry(pKey);
  const [pOpen, setPOpen] = useStoredValue<boolean>(`${pKey}:open`);
  const aKey = addCollateralKey(flowScope, loanId);
  const aEntry = useTxEntry(aKey);
  const [aOpen, setAOpen] = useStoredValue<boolean>(`${aKey}:open`);
  const tKey = takeBackKey(flowScope, loanId);
  const tEntry = useTxEntry(tKey);
  const [tOpen, setTOpen] = useStoredValue<boolean>(`${tKey}:open`);
  const cKey = closeRentalKey(flowScope, loanId);
  const cEntry = useTxEntry(cKey);
  const [cOpen, setCOpen] = useStoredValue<boolean>(`${cKey}:open`);
  const nowMs = useNow();
  const live = isLiveStatus(v.loan.status);
  // #3769: a reader who holds neither side of a running ERC-20 loan is a
  // payer for someone else. Their confirmation is kept per holder, so a new
  // holder read from the chain asks again.
  const payer = live && v.loan.assetType === 0 && !holdsASide(v.holders, own.account);
  const opener = useLoanOpener(chain, loanId, payer);
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  const payerHolder = v.holders.borrower;
  const payerConfirmed = payerHolder !== null && confirmedFor === payerHolder.toLowerCase();
  // A payer may open the repayment only once the page has named who it
  // benefits and, where the position is not known to sit with its opener,
  // the payer has confirmed that line.
  const payerClear = !payer || (payerHolder !== null && (!payerMustConfirm(opener, payerHolder) || payerConfirmed));
  const inClose = cOpen === true || holdsFlow(cEntry.phase);
  const inRepay = !inClose && (open === true || holdsFlow(entry.phase));
  const inPartial = !inClose && !inRepay && (pOpen === true || holdsFlow(pEntry.phase));
  const inAdd = !inClose && !inRepay && !inPartial && (aOpen === true || holdsFlow(aEntry.phase));
  const inTake = !inClose && !inRepay && !inPartial && !inAdd && (tOpen === true || holdsFlow(tEntry.phase));
  const lenderOnly = role?.lender === true && role.borrower !== true;
  if ((!live || (lenderOnly && v.loan.assetType === 0)) && !inClose && !inRepay && !inPartial && !inAdd && !inTake) return null;
  const l = v.loan;
  const verdict =
    v.chainNow === null
      ? unknownVerdict(text('repay.unread'))
      : repayVerdict(
          {
            status: l.status,
            assetType: l.assetType,
            recordedLender: l.lender,
            lenderHolder: v.holders.lender,
            graceEnd: v.deadlines?.graceEnd ?? null,
            repayWindow: v.repayWindow,
            chainNow: v.chainNow,
            borrowerLock: v.borrowerLock,
            orderGivesWay: v.orderGivesWay.full,
          },
          own.account,
          copy,
          nowMs,
        );
  const partial =
    v.chainNow === null
      ? unknownVerdict(text('partial.unread'))
      : partialRepayVerdict(
          {
            status: l.status,
            assetType: l.assetType,
            allowsPartialRepay: l.allowsPartialRepay,
            borrowerHolder: v.holders.borrower,
            graceEnd: v.deadlines?.graceEnd ?? null,
            repayWindow: v.repayWindow,
            chainNow: v.chainNow,
            borrowerLock: v.borrowerLock,
            orderGivesWay: v.orderGivesWay.part,
            refinanceLive: v.refinanceLive,
          },
          own.account,
          copy,
          nowMs,
        );
  const add = addCollateralVerdict(
    {
      status: l.status,
      assetType: l.assetType,
      borrowerHolder: v.holders.borrower,
      borrowerLock: v.borrowerLock,
      orderGivesWay: v.orderGivesWay.part,
      collateralAssetType: l.collateralAssetType,
      collateralAsset: l.collateralAsset,
    },
    own.account,
    copy,
    nowMs,
  );
  const take = takeBackVerdict(
    {
      status: l.status,
      assetType: l.assetType,
      paused: v.paused,
      borrowerHolder: v.holders.borrower,
      borrowerLock: v.borrowerLock,
      orderGivesWay: v.orderGivesWay.back,
      refinanceLive: v.refinanceLive,
      collateralAsset: l.collateralAsset,
      collateralLiquid: v.collateralLiquidNow,
      maxWithdrawable: v.maxWithdrawable,
      hold: v.takeBackHold,
    },
    own.account,
    copy,
    nowMs,
  );
  const borrower = role?.borrower === true;
  const erc20 = l.assetType === 0;
  // A basket loan's collateral moves asset by asset, in its own card; the two
  // actions here name a single collateral token it does not have.
  const oneCollateral = erc20 && !isBasketLoan(l);
  const offersAdd = borrower && oneCollateral && add.state === 'open';
  const offersTake = borrower && oneCollateral && take.state === 'open';
  const rentClose =
    v.chainNow === null
      ? unknownVerdict(text('rentClose.unread'))
      : closeRentalVerdict({ status: l.status, assetType: l.assetType, borrowerHolder: v.holders.borrower, graceEnd: v.deadlines?.graceEnd ?? null, chainNow: v.chainNow }, own.account, copy, nowMs);
  const addCode = add.refusals[0]?.code;
  const partialCode = partial.refusals[0]?.code;
  const takeCode = take.refusals[0]?.code;
  // A hold both actions share is said once, by the action above, in words
  // that name both, so the withdrawal's closed reason is never left unsaid.
  const refinanceBoth = oneCollateral && takeCode === 'RefinanceRequestOpen' && partialCode === 'RefinanceRequestLive';
  const addNote =
    !borrower || !oneCollateral || add.state === 'open' ? null : add.state === 'unknown' ? (
      <p className="tier-a" data-testid="add-collateral-refusal">
        {text('addColl.unknown')}
      </p>
    ) : addCode !== undefined && ADD_ONLY.has(addCode) ? (
      <p className="tier-b" data-testid="add-collateral-refusal" data-code={addCode}>
        {add.refusals[0]?.reason}
      </p>
    ) : null;
  const takeNote =
    !borrower || !oneCollateral || take.state === 'open' ? null : take.state === 'unknown' ? (
      <p className="tier-a" data-testid="take-back-refusal">
        {text('takeBack.unknown')}
      </p>
    ) : takeCode !== undefined && TAKE_ONLY.has(takeCode) && !refinanceBoth ? (
      <p className="tier-b" data-testid="take-back-refusal" data-code={takeCode}>
        {take.refusals[0]?.reason}
      </p>
    ) : null;
  const partialNote =
    !borrower || partial.state === 'open' ? null : partial.state === 'unknown' ? (
      <p className="tier-a" data-testid="partial-refusal">
        {text('partial.unknown')}
      </p>
    ) : partialCode !== undefined && PARTIAL_ONLY.has(partialCode) ? (
      <p className="tier-b" data-testid="partial-refusal" data-code={partialCode}>
        {refinanceBoth ? text('partial.refinanceLiveBoth') : partial.refusals[0]?.reason}
      </p>
    ) : null;

  return (
    <section className="home-section position-actions" aria-labelledby="position-actions">
      <h2 id="position-actions" ref={heading} tabIndex={-1}>{text('position.actionsTitle')}</h2>
      {payer && !inClose && (
        <PayerNotice
          holder={payerHolder}
          opener={opener}
          allowsPartialRepay={l.allowsPartialRepay}
          confirmed={payerConfirmed}
          onConfirm={(yes) => setConfirmedFor(yes && payerHolder !== null ? payerHolder.toLowerCase() : null)}
        />
      )}
      {inClose ? (
        <CloseRental loanId={loanId} chain={chain} own={own} meta={meta} onClose={() => navigateAction(() => setCOpen(null))} />
      ) : !erc20 ? (
        borrower && rentClose.state === 'open' ? (
          <div className="position-action-row">
            <button type="button" className="btn btn-primary" onClick={() => navigateAction(() => setCOpen(true))} data-testid="rent-close-open">
              {text('rentClose.action')}
            </button>
          </div>
        ) : borrower ? (
          <p className={rentClose.state === 'unknown' ? 'tier-a' : 'tier-b'} data-testid="rent-close-refusal" data-code={rentClose.refusals[0]?.code}>
            {rentClose.state === 'unknown' ? text('rentClose.unknown') : rentClose.refusals[0]?.reason}
          </p>
        ) : (
          <p className="tier-b" data-testid="rent-close-ends">
            {text('rentClose.endsNote')}
          </p>
        )
      ) : inRepay ? (
        <RepayLoan
          loanId={loanId}
          chain={chain}
          own={own}
          meta={meta}
          onClose={() => navigateAction(() => setOpen(null))}
          namedHolder={payer ? (payerClear ? payerHolder : null) : undefined}
          showClaimLink={borrower && loanStatusName(l.status) === 'repaid'}
        />
      ) : inPartial ? (
        <PartialRepay loanId={loanId} chain={chain} own={own} meta={meta} asset={l.principalAsset} principal={l.principal} onClose={() => navigateAction(() => setPOpen(null))} />
      ) : inAdd ? (
        <AddCollateral loanId={loanId} chain={chain} own={own} meta={meta} asset={l.collateralAsset} onClose={() => navigateAction(() => setAOpen(null))} />
      ) : inTake ? (
        <TakeBack loanId={loanId} chain={chain} own={own} meta={meta} asset={l.collateralAsset} onClose={() => navigateAction(() => setTOpen(null))} />
      ) : (
        <>
          {payer && !payerClear && payerHolder !== null && verdict.state === 'open' && (
            <p className="tier-b" data-testid="payer-confirm-first">
              {text('payer.confirmFirst')}
            </p>
          )}
          {((!lenderOnly && verdict.state === 'open') || (borrower && partial.state === 'open') || offersAdd || offersTake) && (
            <div className="position-action-row">
              {!lenderOnly && verdict.state === 'open' && (
                <button type="button" className="btn btn-primary" onClick={() => navigateAction(() => setOpen(true))} disabled={!payerClear} data-testid="repay-open">
                  {text('repay.action')}
                </button>
              )}
              {borrower && partial.state === 'open' && (
                <button type="button" className="btn" onClick={() => navigateAction(() => setPOpen(true))} data-testid="partial-open">
                  {text('partial.action')}
                </button>
              )}
              {offersAdd && (
                <button type="button" className="btn" onClick={() => navigateAction(() => setAOpen(true))} data-testid="add-collateral-open">
                  {text('addColl.action')}
                </button>
              )}
              {offersTake && (
                <button type="button" className="btn" onClick={() => navigateAction(() => setTOpen(true))} data-testid="take-back-open">
                  {text('takeBack.action')}
                </button>
              )}
            </div>
          )}
          {!lenderOnly && verdict.state === 'open' && v.repayWindow === 'waitsForPrice' && (
            <p className="tier-a" data-testid="repay-waits-for-price">
              {text('repay.waitsForPrice')}
            </p>
          )}
          {!lenderOnly && verdict.state === 'open' && v.repayWindow === 'fullOnly' && (
            <p className="tier-a" data-testid="repay-full-only">
              {text('repay.fullOnly')}
            </p>
          )}
          {!lenderOnly && verdict.state !== 'open' && (
            <p className={verdict.state === 'unknown' ? 'tier-a' : 'tier-b'} data-testid="repay-refusal" data-code={verdict.refusals[0]?.code}>
              {verdict.state === 'unknown' ? text('repay.unknown') : verdict.refusals[0]?.reason}
            </p>
          )}
          {partialNote}
          {addNote}
          {takeNote}
        </>
      )}
    </section>
  );
}
