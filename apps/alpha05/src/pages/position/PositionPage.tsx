import { useFlowScope } from '../../shared/tx/flowKey';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useSwitchChain } from 'wagmi';
import { LOAN_LINK_CHAIN_PARAM, linkChainId } from '../../shared/loans/loanLink';
import { ServiceSection } from '../../shared/capability/ServiceSection';
import { LoanLinkCard } from './LoanLinkCard';
import { WatchLoanCard } from './WatchLoanCard';
import { GiveLoanCard, giveKey } from '../../shared/give/GiveLoan';
import { ChangeCard, useChangeHeld } from '../../shared/change/ChangeCard';
import { useStoredValue } from '../../shared/tx/txStore';
import { refusalFromError } from '../../shared/eligibility/refusal';
import { useAccount } from 'wagmi';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { useOwnStateClient, type OwnStateClient } from '../../chain/ownRail';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { CADENCE_NAME, isCadence } from '../../shared/offers/cadence';
import { repayOpen } from '../../shared/eligibility/repay';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE, LOAN_STATUS_FALLBACK_PENDING, isLiveStatus, loanObligations, loanStatusName } from '../../shared/positions/model';
import { assetAmount } from '../../shared/positions/assetAmount';
import { InterestLine, ReadState, StageLine } from '../../shared/positions/PositionSections';
import { ILLIQUID, readLoanView, holdsASide, isBasketLoan, collateralListed, initFeeKey, roleOf, type DefaultRefusal, type LoanView, type Role } from '../../shared/positions/loanView';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { tokenAmount, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { formatBps, formatScaled, formatSpan, formatUtc, shortAddress } from '../../shared/ui/format';
import { OwnStamp } from '../../shared/ui/OwnStamp';
import { ASSET_TYPE } from '../../shared/nft/nft';
import { useNow } from '../../shared/ui/useNow';
import { WhyLink } from '../../shared/help/WhyLink';
import { Notice } from '../../shared/ui/Notice';
import { FrozenNotice, useFrozenState } from '../../shared/sanctions/FrozenNotice';
import { RenterRecordLine } from '../../shared/rent/renterRecord';
import { GetCash, cashLoanOf, useCashFlowHeld } from './GetCash';
import { HeldRecommitCard, useHeldRecommitHeld } from './HeldRecommitCard';
import { LendAgainCard } from './LendAgainCard';
import { LoanActions } from './LoanActions';
import { FallbackEndCard, useFallbackFinishHeld } from './FallbackEndCard';
import { LastSaleCard, useLastSaleHeld } from './LastSaleCard';
import { ListedLotCard } from './ListedLotCard';
import { NftSaleCard, useNftSaleHeld } from './NftSaleCard';
import { maySellNft } from '../../shared/positions/nftSale';
import { RunItYourselfCard, useRunHeld } from './RunItYourselfCard';
import { StandingStepsCard, useStandingHeld } from './StandingStepsCard';
import { ExitRunCard, useExitHeld } from './ExitRunCard';
import { BasketLegCard, useBasketLegHeld } from './BasketLegCard';
import { BasketTopUpCard } from './BasketTopUpCard';
import { StandingReserveCard } from './StandingReserveCard';
import { RepayAllCard, useRepayAllHeld } from './RepayAllCard';
import { dueRunStep } from '../../shared/runYourself/due';
import { LoanStatement } from './LoanStatement';
import { RepayDueLine } from './RepayDueLine';
import { RepayNowLine } from './RepayNowLine';
import { LoanClaims } from './LoanClaims';
import { ClaimRunCard } from './ClaimRunCard';
import { Fact, Facts } from './Facts';
import { InterestSchedule } from './InterestSchedule';
import { LenderDiscount } from './LenderDiscount';
import { TokenApprovalCard, useApprovalFlowHeld } from '../../shared/positions/TokenApprovalCard';
import { SharedTopUpCard } from './SharedTopUpCard';
import { RefillRuleCard, useRefillHeld } from './RefillRuleCard';

/** What the page says when the timing allows a default but another gate
 *  of `triggerDefault` refuses it. */
const DEFAULT_REFUSAL_KEY: Readonly<Record<DefaultRefusal, CopyKey>> = {
  paused: 'position.defaultRefusedPaused',
  sequencer: 'position.defaultRefusedSequencer',
  admission: 'position.defaultRefused',
  price: 'position.defaultRefusedPrice',
  lastSale: 'position.defaultRefusedLastSale',
};

type Hex = `0x${string}`;

/** A loan id as the address writes it: a positive whole number. */
function parseLoanId(raw: string | undefined): bigint | null {
  if (!raw || !/^[1-9][0-9]{0,77}$/.test(raw)) return null;
  return BigInt(raw);
}

/**
 * Position (rulebook §4; LN-04, LN-07, LN-08, LN-09, LN-10, LN-11, LN-12,
 * LN-13): one loan, its status first, then the reader's role (the positions
 * their wallet holds now), any deadline that needs them, its dates with the
 * pause credit, its terms as the loan fixed them, its health, and where its
 * collateral is held, and, for the lender side, the fee discount on this
 * loan (LN-18). Every figure is read, and one that could not be read is
 * said to be unknown. A running loan's actions follow its status (LN-21:
 * repaying in full); the actions still to come are said to be coming.
 */
export function PositionPage() {
  const { text, format } = useCopy();
  const params = useParams();
  const loanId = parseLoanId(params.id);
  // #3769: a shared link names its network; a wallet on another network is
  // told so, never shown the different loan that carries the same number.
  const [search] = useSearchParams();
  const linkedId = linkChainId(search.get(LOAN_LINK_CHAIN_PARAM));
  const linked = linkedId === undefined || linkedId === null ? null : getSupportedChain(linkedId);
  const { switchChainAsync, isPending: switching } = useSwitchChain();
  const [switchError, setSwitchError] = useState<string | null>(null);
  const own = useOwnStateClient();
  // Connection and network are read on their own, as Home and Positions do:
  // a wallet on a network this app does not serve is told to switch, not to
  // connect.
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const chain = getSupportedChain(own?.chainId ?? chainId);
  const diamond = (chain?.diamondAddress ?? '0x') as Hex;
  const view = useOwnRead(['position', diamond, loanId?.toString() ?? ''], (c) => readLoanView(c, diamond, loanId!), { enabled: chain !== null && loanId !== null });
  const meta = useTokenMeta(view.data?.view ? [view.data.view.loan.principalAsset, view.data.view.loan.collateralAsset, view.data.view.loan.prepayAsset] : []).data;

  return (
    <main className="page position" aria-labelledby="position-title">
      <p className="tier-b">
        <Link to="/positions">{text('position.back')}</Link>
      </p>
      <h1 id="position-title">{format('position.title', { id: params.id ?? '' })}</h1>
      {loanId === null ? (
        <p className="tier-a">{text('position.badId')}</p>
      ) : !connected ? (
        <p className="tier-b">{text('position.connectPrompt')}</p>
      ) : linkedId === null || (linkedId !== undefined && linked === null) ? (
        <p className="tier-a" data-testid="position-link-bad-chain">
          {text('position.linkBadChain')}
        </p>
      ) : linked !== null && chain?.chainId !== linked.chainId ? (
        <div data-testid="position-link-other-chain">
          <p className="tier-a">{format('position.linkOtherChain', { id: loanId.toString(), linked: linked.name, chain: chain?.name ?? String(chainId ?? '') })}</p>
          <button type="button" className="btn btn-primary" disabled={switching} onClick={() => {
              setSwitchError(null);
              switchChainAsync({ chainId: linked.chainId }).catch((e: unknown) => setSwitchError(refusalFromError(e).reason));
            }}
          >
            {format('position.linkSwitch', { linked: linked.name })}
          </button>
          {switchError !== null && <p className="tier-a">{switchError}</p>}
        </div>
      ) : !chain ? (
        <p className="tier-b">{text('position.unsupportedChain')}</p>
      ) : !own ? (
        <p className="tier-b">{text('position.connectPrompt')}</p>
      ) : (
        <>
          <OwnStamp reads={[view]} />
          <ReadState read={view}>
            {({ view: v }) =>
              v === null ? (
                <p className="tier-a">{format('position.notFound', { id: loanId.toString(), chain: chain.name })}</p>
              ) : (
                <LoanBody loanId={loanId} view={v} own={own} chain={chain} meta={meta} />
              )
            }
          </ReadState>
        </>
      )}
    </main>
  );
}

function LoanBody({ loanId, view: v, own, chain, meta }: { loanId: bigint; view: LoanView; own: OwnStateClient; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const account = own.account;
  const nowSec = Math.floor(useNow() / 1000);
  const l = v.loan;
  const role = roleOf(v.holders, account);
  const live = isLiveStatus(l.status);
  const erc20 = l.assetType === ASSET_ERC20;
  // A loan with an illiquid leg has no price-based risk math: the protocol
  // refuses the health and LTV reads for it, so a refused read here is "none",
  // not "unknown". On a loan with both legs priced, every successful read is
  // a figure, zero included (a collateral value that rounds to nothing).
  const noRiskMath = l.principalLiquidity === ILLIQUID || l.collateralLiquidity === ILLIQUID;
  const amountOf = (asset: Hex, assetType: number, amount: bigint, tokenId: bigint, quantity: bigint) => assetAmount({ asset, assetType, amount, tokenId, quantity }, meta, format);
  // Deadline wording follows the side the reader holds; a viewer who holds
  // neither reads the lender's (no "you must repay").
  const borrowerSide = role?.borrower === true && role.lender !== true;
  const cashHeld = useCashFlowHeld(loanId);
  const finishHeld = useFallbackFinishHeld(loanId);
  const lastSaleHeld = useLastSaleHeld(loanId);
  const nftSaleHeld = useNftSaleHeld(loanId);
  // A gift already under way stays on the page through its outcome, even
  // once the refreshed holders show the receiver as lender: its finish card
  // is the only place that outcome is shown, and it closes on the reader's
  // own act (which clears this record).
  const flowScope = useFlowScope();
  const [giving] = useStoredValue<Hex>(`${giveKey(flowScope, loanId)}:receiver`);
  // The same for an approval removal: once it lands the approval reads as
  // gone, which must not take its finish card away.
  const approvalHeld = {
    lender: useApprovalFlowHeld(l.lenderTokenId),
    borrower: useApprovalFlowHeld(l.borrowerTokenId),
  };
  const canCashOut = erc20 && role?.lender === true && l.status === LOAN_STATUS_ACTIVE;
  const obligations = live ? loanObligations({ loan: l, borrowerSide, healthFactor: v.healthFactor }, v.deadlines, nowSec) : null;
  const unknown = text('receipt.unknown');
  // RB-FROZEN — the reader's own standing, said only to a holder of a side.
  // One held side is enough: once the other party collects, its token is
  // burned and the combined role reads as unconfirmed, while this side's
  // payout may still be frozen.
  const holder = holdsASide(v.holders, account);
  const frozen = useFrozenState(chain.diamondAddress, holder ? account : null);
  // #4428 — a step anyone may take that the platform's runner has left
  // overdue, offered to the parties only; a run under way stays through
  // its outcome, once the step is no longer due.
  const runHeld = useRunHeld(loanId);
  const runDue = runHeld ?? (holder ? dueRunStep(v) : null);
  // #4428 part 2 — the plain steps (payments, a rental's rent, the
  // borrower's top-up), offered to the parties; a run under way stays.
  const standingHeld = useStandingHeld(loanId);
  // #4428 part 3 — the borrower's own exit instruction; a run under way stays.
  const exitHeld = useExitHeld(loanId);
  const repayAllHeld = useRepayAllHeld(loanId);
  const refillHeld = useRefillHeld(loanId);
  // #4192 — new terms by agreement, for either side of a running loan; a step
  // under way stays through its outcome.
  const changeHeld = useChangeHeld(loanId);
  // #4537 — adding to or taking back one asset of a basket loan; a step under
  // way stays through its outcome.
  const basketLegHeld = useBasketLegHeld(loanId);
  // #4537 A4 — a basket loan's collateral top-up: name the token, add to its
  // reserve, set the levels. The card reads whether the loan is a basket and
  // shows nothing for a single-collateral loan.
  // What a running loan already paid that waits for the lender's claim, in
  // the loan's payment token (the principal token, or a rental's prepay
  // token).
  const held = l.status === LOAN_STATUS_ACTIVE && v.heldForLender !== null && v.heldForLender > 0n ? v.heldForLender : null;
  // An unread reserve is said, never shown as none: only a zero read hides it.
  const heldUnread = l.status === LOAN_STATUS_ACTIVE && v.heldForLender === null;
  const recommitHeld = useHeldRecommitHeld(loanId);
  // A surplus still held for the borrower is one payout a repaid loan waits
  // on before it settles (LN-53): said, so the loan's status reads true. The
  // lender's side may be open too, so the note never promises that collecting
  // the surplus alone settles it.
  const surplusOpen = loanStatusName(l.status) === 'repaid' && v.claims.borrower !== null && v.claims.borrower.parts.some((p) => p.kind === 'surplus');

  return (
    <>
      <div className="position-overview">
        <StatusLine status={l.status} />
        <RoleLine role={role} />
        {obligations && <div className="position-now">
          <StageLine stage={obligations.stage} borrowerSide={borrowerSide} rental={!erc20} defaultable={v.defaultable} />
          {obligations.interest && <InterestLine stage={obligations.interest} borrowerSide={borrowerSide} amountOf={(x) => tokenAmount(x, l.principalAsset, meta, format)} />}
          {v.deadlines?.periodic && !v.deadlines.periodic.enforced && (
            <p className="tier-b" data-testid="position-checkpoints-off">
              {text('positions.interestCheckpointsOff')}
            </p>
          )}
          {v.defaultable === true && <p className="tier-a">{text('position.defaultable')}</p>}
          {v.defaultRefusal !== null && (
            <p className="tier-a" data-testid="position-default-refused" data-reason={v.defaultRefusal}>
              {text(DEFAULT_REFUSAL_KEY[v.defaultRefusal])}
            </p>
          )}
        </div>}
      </div>
      {holder && <FrozenNotice state={frozen} />}
      {(['lender', 'borrower'] as const).map((side) => {
        const current = v.approved[side];
        // A removal already under way stays through its outcome.
        const mine = v.holders[side]?.toLowerCase() === account.toLowerCase();
        const to = approvalHeld[side] ?? (current !== null && current !== 'none' && mine ? current : null);
        return to !== null ? <TokenApprovalCard key={side} side={side} tokenId={side === 'lender' ? l.lenderTokenId : l.borrowerTokenId} to={to} chain={chain} own={own} /> : null;
      })}
      {/* An NFT rental has no collateral leg (its collateral liquidity is
          recorded as illiquid regardless), so it states its own default
          consequence instead of the in-kind hand-over. */}
      {erc20 && l.collateralLiquidity === ILLIQUID && live && (
        <div data-testid="position-in-kind">
          <Notice tone="warn" tier="A">
            {text('position.inKind')}
          </Notice>
        </div>
      )}
      {!erc20 && live && (
        <div data-testid="position-rental-default">
          <Notice tone="warn" tier="A">
            {text('position.rentalDefault')}
          </Notice>
          <RenterRecordLine nft={l.principalAsset} multi={l.assetType === ASSET_TYPE.erc1155} reader={role?.borrower === true ? 'renter' : 'owner'} />
        </div>
      )}

      <LoanActions loanId={loanId} view={v} role={role} own={own} chain={chain} meta={meta} />
      {((isBasketLoan(l) && l.status === LOAN_STATUS_ACTIVE && role?.borrower === true) || basketLegHeld) && <BasketLegCard loanId={loanId} chain={chain} own={own} />}
      {erc20 && (role?.borrower === true || repayAllHeld) && <RepayAllCard loanId={loanId} chain={chain} own={own} meta={meta} />}
      {erc20 && ((l.status === LOAN_STATUS_ACTIVE && holder) || changeHeld) && (
        <ChangeCard loanId={loanId} loan={l} sides={(['borrower', 'lender'] as const).filter((s) => v.holders[s]?.toLowerCase() === account.toLowerCase())} chain={chain} own={own} meta={meta} />
      )}
      {(canCashOut || (erc20 && cashHeld)) && <GetCash loanId={loanId} view={v} own={own} chain={chain} meta={meta} canOpen={canCashOut} />}
      {runDue !== null && (
        <RunItYourselfCard
          loan={{ id: loanId, principalAsset: l.principalAsset, collateralAsset: l.collateralAsset, assetType: l.assetType, collateralAssetType: l.collateralAssetType }}
          due={runDue}
          chain={chain}
          own={own}
          meta={meta}
          frozen={frozen}
        />
      )}
      {holder && <StandingReserveCard loanId={loanId} chain={chain} meta={meta} />}
      {(holder || standingHeld !== null) && (
        <StandingStepsCard loanId={loanId} chain={chain} own={own} meta={meta} party={holder} borrowerHolder={v.holders.borrower} />
      )}
      {(holder || exitHeld !== null) && <ExitRunCard loanId={loanId} chain={chain} own={own} meta={meta} borrowerHolder={v.holders.borrower} frozen={frozen} />}
      {/* Any viewer: a former holder may still own a reserve to take back,
          and the card shows nothing to a wallet with no step and nothing reserved. */}
      {erc20 && (

        <BasketTopUpCard
          loanId={loanId}
          chain={chain}
          own={own}
          borrowerHolder={v.holders.borrower}
          active={l.status === LOAN_STATUS_ACTIVE}
          lendingAsset={l.principalAsset}
        />
      )}
      {/* #3865 — a loan in fallback: its dated end, read from the protocol only
          (the date moves with pauses and outages), and the finish anyone may
          take once the protocol allows it. */}
      {(l.status === LOAN_STATUS_FALLBACK_PENDING || finishHeld) && (
        <FallbackEndCard loanId={loanId} chain={chain} own={own} meta={meta} collateralAsset={l.collateralAsset} lender={role?.lender === true} />
      )}
      {/* #3640 — a loan whose price has ended, to every viewer: anyone may
          start its last sale or buy in it. Nothing shows without a record. */}
      {((erc20 && l.status === LOAN_STATUS_ACTIVE) || lastSaleHeld) && (
        <LastSaleCard
          loanId={loanId}
          chain={chain}
          own={own}
          graceEnd={v.deadlines?.graceEnd ?? null}
          graceOver={v.deadlines !== null && v.chainNow !== null && v.chainNow > v.deadlines.graceEnd}
          lender={role?.lender === true}
        />
      )}
      {/* #3334 — an overdue loan's NFT, to every viewer: anyone may start its
          sale or buy it. Nothing shows where the protocol has no such sale. */}
      {((maySellNft(l) && l.status === LOAN_STATUS_ACTIVE && v.deadlines !== null && v.chainNow !== null && v.chainNow >= v.deadlines.maturity) || nftSaleHeld) && (
        <NftSaleCard
          loanId={loanId}
          lot={{ collection: l.collateralAsset, assetType: l.collateralAssetType, tokenId: l.collateralTokenId, quantity: l.collateralQuantity, payAsset: l.principalAsset }}
          chain={chain}
          own={own}
          meta={meta}
          graceEnd={v.deadlines?.graceEnd ?? null}
          side={role?.lender === true ? 'lender' : role?.borrower === true ? 'borrower' : null}
        />
      )}
      {/* #3205 — an NFT its token kept in an ended listing's locker: the loan's
          own listing, or one posted on the borrower's offer before it. */}
      {l.collateralAssetType !== ASSET_ERC20 && (
        <>
          <ListedLotCard lotRef={{ owner: l.borrower, offerKeyed: false, ref: loanId }} assetType={l.collateralAssetType} chain={chain} own={own} meta={meta} />
          {l.offerId !== 0n && <ListedLotCard lotRef={{ owner: l.borrower, offerKeyed: true, ref: l.offerId }} assetType={l.collateralAssetType} chain={chain} own={own} meta={meta} />}
        </>
      )}
      {/* #4534 — the shared top-up: to every reader (the lender first) whether
          this loan's collateral may move to the borrower's other loans; to the
          borrowing owner's manager, the setting itself. */}
      {erc20 && l.status === LOAN_STATUS_ACTIVE && <SharedTopUpCard loanId={loanId} chain={chain} own={own} />}
      {/* #4534 step 3b — the refill rule on that borrowing's reserve, to the
          wallet that may set or end it; it shows nothing to anyone else. */}
      {erc20 && (l.status === LOAN_STATUS_ACTIVE || refillHeld) && <RefillRuleCard loanId={loanId} chain={chain} own={own} />}
      {erc20 && live && role?.borrower === true && <LoanLinkCard loanId={loanId} chainId={chain.chainId} />}
      {erc20 && ((l.status === LOAN_STATUS_ACTIVE && role?.lender === true) || giving !== null) && <GiveLoanCard loanId={loanId} chain={chain} own={own} meta={meta} />}
      {l.status === LOAN_STATUS_ACTIVE && v.holders.lender !== null && v.holders.borrower !== null && !holder && (
        <ServiceSection of="watchLoan">
          <WatchLoanCard loanId={loanId} chainId={chain.chainId} wallet={account} />
        </ServiceSection>
      )}
      <LoanClaims loanId={loanId} view={v} own={own} chain={chain} meta={meta} frozen={frozen} />
      {/* #4739 — a side's collection run by anyone, into its holder's own vault,
          under the holder's allowance (#4736). */}
      <ClaimRunCard loanId={loanId} view={v} chain={chain} own={own} meta={meta} />
      {held !== null && (
        <div data-testid="position-held-for-lender">
          <Notice tone="info" tier="A">
            {format('frozen.reservedRunning', { amount: tokenAmount(held, erc20 ? l.principalAsset : l.prepayAsset, meta, format) })}
          </Notice>
        </div>
      )}
      {heldUnread && (
        <p className="tier-a" data-testid="position-held-for-lender-unread">
          {text('frozen.reservedUnread')}
        </p>
      )}
      {/* #3631 — what a running Auto-lend loan already paid can go back
          into the lender's lending balance; the protocol's dry run decides. */}
      {((l.status === LOAN_STATUS_ACTIVE && role?.lender === true && held !== null) || recommitHeld) && (
        <HeldRecommitCard loanId={loanId} chain={chain} own={own} meta={meta} asset={erc20 ? l.principalAsset : l.prepayAsset} />
      )}
      <LendAgainCard loan={l} repaid={loanStatusName(l.status) === 'repaid'} viewer={account} meta={meta} />
      {surplusOpen && (
        <p className="tier-a" data-testid="position-surplus-open">
          {text('frozen.openForSurplus')}
        </p>
      )}

      {live && erc20 && role !== null && (role.lender || role.borrower) && (
        <LoanStatement role={role} durationDays={l.durationDays} fullTermInterest={l.useFullTermInterest} chain={chain} loan={cashLoanOf(loanId, v)} basket={isBasketLoan(l)} />
      )}
      {/* Only while the protocol takes a full repayment; an answer not read hides nothing. */}
      {erc20 && role?.borrower === true && repayOpen({ status: l.status, repayWindow: v.repayWindow, graceEnd: v.deadlines?.graceEnd ?? null, chainNow: v.chainNow }) !== false && (
        <>
          <RepayNowLine loanId={loanId} asset={l.principalAsset} chain={chain} meta={meta} />
          {l.status === LOAN_STATUS_ACTIVE && (
            <RepayDueLine loanId={loanId} asset={l.principalAsset} chain={chain} meta={meta} deadlines={v.deadlines} chainNow={v.chainNow} nextPayment={v.schedule?.periodEndAt ?? null} />
          )}
        </>
      )}

      {live && (
        <Facts title={text('position.datesTitle')} id="position-dates" lead={v.deadlines === null ? <p className="tier-a">{text('position.datesUnknown')}</p> : null}>
          <Fact label={text('position.rowOriginalDue')} value={v.originalMaturity === null ? null : formatUtc(Number(v.originalMaturity))} unknown={unknown} />
          <Fact
            label={text('position.rowPauseCredit')}
            value={
              v.deadlines === null
                ? null
                : v.deadlines.pauseCredit === 0n
                  ? text('position.pauseNone')
                  : format('position.pauseCredit', { span: formatSpan(Number(v.deadlines.pauseCredit)) })
            }
            unknown={unknown}
          />
          <Fact label={text('position.rowDue')} value={v.deadlines === null ? null : formatUtc(Number(v.deadlines.maturity))} unknown={unknown} binding />
          <Fact label={text('position.rowGraceEnd')} value={v.deadlines === null ? null : formatUtc(Number(v.deadlines.graceEnd))} unknown={unknown} binding />
        </Facts>
      )}

      {l.status === LOAN_STATUS_ACTIVE && erc20 && l.periodicInterestCadence !== 0 && <InterestSchedule view={v} meta={meta} />}

      <Facts title={text('position.termsTitle')} id="position-terms" lead={<p className="tier-b">{text(erc20 ? 'position.termsNow' : 'position.termsNowRental')}</p>}>
        <Fact
          label={text(erc20 ? (live ? 'position.rowPrincipal' : 'position.rowPrincipalEnded') : 'position.rowRented')}
          value={
            erc20 && !live && l.principal === 0n
              ? text(loanStatusName(l.status) === 'matched' ? 'position.principalMatched' : 'position.principalNoneEnded')
              : amountOf(l.principalAsset, l.assetType, l.principal, l.tokenId, l.quantity)
          }
          unknown={unknown}
        />
        {erc20 && <Fact label={text('position.rowRate')} value={format('position.rate', { rate: formatBps(l.interestRateBps) })} unknown={unknown} />}
        {!erc20 && <Fact label={text('position.rowRentPerDay')} value={tokenAmount(l.principal, l.prepayAsset, meta, format)} unknown={unknown} binding />}
        {!erc20 && (
          <Fact label={text('position.rowRentEarly')} value={text(l.useFullTermInterest ? 'position.rentEarlyFull' : 'position.rentEarlyUsed')} unknown={unknown} binding />
        )}
        <Fact label={text('position.rowTerm')} value={format('position.term', { days: l.durationDays.toString() })} unknown={unknown} />
        {erc20 && <Fact label={text('position.rowInterest')} value={text(l.useFullTermInterest ? 'position.interestFull' : 'position.interestProRata')} unknown={unknown} />}
        {erc20 && (
          <Fact
            label={text('position.rowSchedule')}
            value={
              l.periodicInterestCadence === 0
                ? text('accept.scheduleNone')
                : format('accept.scheduleEvery', {
                    cadence: text(isCadence(l.periodicInterestCadence) && l.periodicInterestCadence !== 0 ? CADENCE_NAME[l.periodicInterestCadence] : 'receipt.unknown'),
                  })
            }
            unknown={unknown}
          />
        )}
        {erc20 && <Fact label={text('position.rowPartial')} value={text(l.allowsPartialRepay ? 'position.allowed' : 'position.notAllowed')} unknown={unknown} />}
        {erc20 && <Fact label={text('position.rowListing')} value={text(collateralListed(v.borrowerLock) ? 'position.listedForSale' : l.allowsPrepayListing ? 'position.allowed' : 'position.notAllowed')} unknown={unknown} />}
        {erc20 && (
          <Fact
            label={text('position.rowShare')}
            value={format('position.share', { rate: formatBps(BigInt(l.treasuryFeeBps)) })}
            unknown={unknown}
          />
        )}
        {erc20 && (
          <Fact
            label={text('position.rowInitFee')}
            value={
              v.saleVehicle === null
                ? null
                : v.saleVehicle
                  ? text('position.initFeeNone')
                  : format(initFeeKey(l), { rate: formatBps(BigInt(l.loanInitiationFeeBpsAtInit)) })
            }
            unknown={unknown}
          />
        )}
        <Fact
          label={text('position.rowCollateral')}
          value={amountOf(l.collateralAsset, l.collateralAssetType, l.collateralAmount, l.collateralTokenId, l.collateralQuantity)}
          unknown={unknown}
        />
      </Facts>

      {/* LN-18 — the holding discount on the protocol's share of this loan's
          interest, for the wallet holding the lender side of a running loan. */}
      {live && erc20 && role?.lender === true && <LenderDiscount loanId={loanId} chain={chain} lender={account} />}

      {live && erc20 && (
        <Facts title={text('position.healthTitle')} id="position-health" lead={<WhyLink summaryKey="position.healthSummary" detailKey="position.healthWhy" />}>
          <Fact
            label={text('position.rowHf')}
            value={noRiskMath ? text('position.hfNone') : v.healthFactor === null ? null : formatScaled(v.healthFactor)}
            unknown={unknown}
            binding
          />
          <Fact
            label={text('position.rowLtv')}
            value={noRiskMath ? text('position.ltvNone') : v.ltvBps === null ? null : format('position.ltv', { rate: formatBps(v.ltvBps) })}
            unknown={unknown}
          />
          {/* The figures above are what a close-out would read. Said only when
              they rest on one source, or when that is not known. */}
          {!noRiskMath && (v.priceBasis === null || v.priceBasis.oneSource) && (
            <Fact
              label={text('position.rowPriceCheck')}
              value={v.priceBasis === null ? null : format('position.priceOneSource', { at: formatUtc(Number(v.priceBasis.closesAt)) })}
              unknown={unknown}
            />
          )}
          <Fact label={text('position.rowLiqLtv')} value={format('position.liqLtv', { rate: formatBps(BigInt(l.liquidationLtvBpsAtInit)) })} unknown={unknown} />
          {!noRiskMath && (
            <Fact
              label={text('position.rowSaleVenues')}
              value={v.saleVenuesOn === null ? null : v.saleVenuesOn === 0n ? text('position.saleVenuesNone') : format('position.saleVenues', { count: v.saleVenuesOn.toString() })}
              unknown={unknown}
            />
          )}
        </Facts>
      )}

      <Facts title={text('position.collateralTitle')} id="position-collateral">
        {v.lien === null ? (
          <Fact label={text('position.rowLienState')} value={null} unknown={unknown} />
        ) : v.lien.released ? (
          // A release zeroes the lien's amount, so it is checked before a
          // zero amount is read as "no collateral".
          <Fact label={text('position.rowLienState')} value={text('position.lienReleased')} unknown={unknown} />
        ) : v.lien.amount === 0n && v.lien.assetType === ASSET_ERC20 ? (
          <Fact label={text('position.rowLienState')} value={text('position.lienNone')} unknown={unknown} />
        ) : (
          <>
            <Fact label={text('position.rowLienAmount')} value={amountOf(v.lien.asset, v.lien.assetType, v.lien.amount, v.lien.tokenId, v.lien.amount)} unknown={unknown} />
            <Fact
              label={text('position.rowLienState')}
              value={format(live ? 'position.lienHeld' : 'position.lienHeldEnded', { vault: shortAddress(v.lien.user) })}
              unknown={unknown}
              binding
            />
          </>
        )}
      </Facts>

    </>
  );
}

function StatusLine({ status }: { status: number }) {
  const { text, format } = useCopy();
  const name = loanStatusName(status);
  const KEYS: Record<string, CopyKey> = {
    active: 'position.statusActive',
    fallback: 'position.statusFallback',
    repaid: 'positions.statusRepaid',
    defaulted: 'positions.statusDefaulted',
    settled: 'positions.statusSettled',
    matched: 'position.statusMatchedOpen',
  };
  const adverse = status === LOAN_STATUS_FALLBACK_PENDING || name === 'defaulted';
  const key = KEYS[name];
  return (
    <p className={adverse ? 'tier-a stage' : 'tier-b'} data-status={name} data-testid="position-status">
      {key ? text(key) : format('positions.statusUnknown', { number: String(status) })}
    </p>
  );
}

function RoleLine({ role }: { role: Role | null }) {
  const key: CopyKey =
    role === null
      ? 'position.roleConfirming'
      : role.lender && role.borrower
        ? 'position.roleBoth'
        : role.lender
          ? 'position.roleLender'
          : role.borrower
            ? 'position.roleBorrower'
            : 'position.roleNone';
  return (
    <div
      data-testid="position-role"
      data-role={role === null ? 'confirming' : role.lender && role.borrower ? 'both' : role.lender ? 'lender' : role.borrower ? 'borrower' : 'none'}
    >
      <WhyLink summaryKey={key} detailKey="position.roleWhy" />
    </div>
  );
}
