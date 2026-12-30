/**
 * #4428 — the permissionless loan steps a party may run themselves when the
 * automatic runner has not.
 *
 * Every step anyone may call is a row of `contracts/permissionless-steps.json`
 * (#2984), and the rows the keeper backs name the pass that runs them. This
 * module says, for every such row, whether the loan page offers it to a
 * party, offers it later (part 2 of #4428), or never offers it and why. The
 * unit test reads the ledger and refuses a keeper row this table does not
 * place, or a pass name that has drifted, so a new step cannot slip past
 * unconsidered.
 *
 * A step is DUE when the chain says it may run (the protocol's own verdict,
 * read on the page). It is OVERDUE once it has stayed unrun for its pass's
 * interval plus a margin, all measured on the chain's clock (the latest
 * block's time), never the device's. The margin covers a pass that runs a
 * little late and a block or two of indexing; past it, the runner has
 * missed at least one full turn.
 */

/** The DATED steps the loan's page offers once overdue: part 1's three,
 *  and part 2's standing-instruction payments and the NFT rental's daily
 *  deduction. */
export type RunStep = 'default' | 'settle' | 'finish' | 'payments' | 'deduct';

export interface OfferedStep {
  /** The ledger row's key: the facet and the full signature. */
  signature: string;
  /** The keeper pass that runs it (the ledger's `pass`). */
  pass: string;
  /** How often that pass runs, in seconds (the keeper's own schedule;
   *  the unit test reads it from the keeper source). */
  cadenceSec: bigint;
}

export const OFFERED: Readonly<Record<RunStep, OfferedStep>> = {
  default: {
    signature: 'DefaultedFacet.triggerDefault(uint256,uint256,struct:LibSwap.AdapterCall[])',
    pass: 'graceDefault',
    cadenceSec: 5n * 60n,
  },
  settle: {
    signature: 'RepayPeriodicFacet.settlePeriodicInterest(uint256,uint256,struct:LibSwap.AdapterCall[])',
    pass: 'periodicSettle',
    cadenceSec: 15n * 60n,
  },
  finish: {
    // Runs in the positionUpkeep slot, once an hour (the keeper's
    // fallbackEnd module, #3865).
    signature: 'FallbackCustodyFacet.finishFallbackInKind(uint256)',
    pass: 'positionUpkeep',
    cadenceSec: 60n * 60n,
  },
  payments: {
    // The borrowing's one payment walk: interest from the payment reserve
    // at each period's end, a repayment at the due date. Due from the
    // earliest `fellDueAt` the protocol's own plan lists for this loan.
    signature: 'StandingInstructionFacet.runPayments(uint256)',
    pass: 'standingInstructions',
    cadenceSec: 60n,
  },
  deduct: {
    // The NFT rental's daily rent, from the prepaid amount; due a day after
    // the last deduction. Runs in the positionUpkeep slot.
    signature: 'RepayPeriodicFacet.autoDeductDaily(uint256)',
    pass: 'positionUpkeep',
    cadenceSec: 60n * 60n,
  },
};

/**
 * Steps with NO due date: they run when a condition holds (a health factor
 * below the borrower's own trigger), so nothing on chain says since when.
 * The design ruling on #4428 part 2: offer one as soon as the protocol's own
 * plan says a run would move something now, with no margin, only to the
 * borrower position holder whose instruction it is, and never call it late.
 */
export type OnPlanStep = 'topUp' | 'exit' | 'reduce';

export const ON_PLAN: Readonly<Record<OnPlanStep, { signature: string; pass: string }>> = {
  topUp: { signature: 'StandingInstructionFacet.runCollateralTopUp(uint256)', pass: 'standingInstructions' },
  // The exit instruction's two runs (part 3): due when `previewExit` says so.
  exit: { signature: 'ExitInstructionFacet.runExit(uint256,struct:LibSwap.AdapterCall[],uint64)', pass: 'exitRunner' },
  reduce: { signature: 'ExitInstructionFacet.runReduce(uint256,struct:LibSwap.AdapterCall[],uint64)', pass: 'exitRunner' },
};

/** Steps the loan's page offers in a card of their own, which reads the
 *  protocol's answer for them: the last sale's start (LastSaleCard, #3640)
 *  and the overdue NFT's (NftSaleCard, #3334), shown to every reader as soon
 *  as the protocol says it can start. */
export const ON_OWN_CARD: Readonly<Record<string, string>> = {
  'LastSaleFacet.startLastSale(uint256)': 'positionUpkeep',
  // #3334 — the sale of an overdue loan's NFT (NftSaleCard). The keeper also
  // renews its marketplace order with the same call; the page offers the
  // start only, since the sale needs no order.
  'NFTPrepayAutoListFacet.autoListAtFloorOnGrace(uint256)': 'prepayAutoList',
};

/** Steps on one loan that a later part of #4428 will offer. The in-place
 *  extension (#3934, K3) runs by rule inside its window and is open to
 *  anyone, so it belongs on the loan's page; until that part builds its
 *  due time and preview, it is listed here rather than offered. The same
 *  holds for the grace-period sale order (#3334). */
export const LATER: Readonly<Record<string, string>> = {
  'AutoLifecycleFacet.extendLoanInPlace(uint256)': 'autoLifecycle',
  // #3334 — the grace-period sale order of a loan's ERC-20 collateral. Open
  // to anyone during the grace period, so it belongs on the loan's page; it
  // needs a signed order from a relay quote, which this page cannot build
  // yet, so it is listed here rather than offered.
  'GraceSaleFacet.postGraceSaleByAnyone(uint256,uint256,uint256,bytes)': 'graceSale',
  // Payments a token refused, moved on to the lender side or the past lender
  // they are for. Each waiting record is found in the protocol's own logs
  // (whose vault holds it), which the loan's page doesn't read yet.
  'SettlementLegFacet.releaseParkedHeldLeg(uint256,address)': 'positionUpkeep',
  'SellerClaimFacet.releaseParkedSellerShare(uint256,address,address,address)': 'positionUpkeep',
  // #4537 part D2 — the steps on a loan backed by several assets. Each one
  // needs a route per asset, which this page does not build yet, and new loans
  // of that kind are switched off on every network.
  'BasketLiquidationFacet.triggerBasketDefault(uint256,uint256[],struct:LibSwap.AdapterCall[][])':
    'graceDefault',
  'BasketOpenStepFacet.settleBasketPeriodicInterest(uint256,struct:BasketSaleFacet.LegQuotes)':
    'periodicSettle',
  'BasketExitFacet.runBasketExit(uint256,struct:BasketSaleFacet.LegQuotes,uint64)': 'exitRunner',
  'BasketExitFacet.runBasketReduce(uint256,struct:BasketSaleFacet.LegQuotes,uint64)': 'exitRunner',
};

/** Why a keeper-backed step is not offered on a loan's page. */
export type NotOfferedReason =
  /** A health-factor liquidation: open to anyone and paid for, run by
   *  liquidators; not a step a party is left stuck without. */
  | 'liquidation'
  /** Matching offers or slots: market making, not a step on one loan. */
  | 'matching'
  /** The owner's own step, already on its own page (a held payment
   *  re-lent from the Claims panel). */
  | 'ownStepElsewhere'
  /** The slot owner's own convenience: an unrolled repayment is still
   *  claimed by the lender side as any other, so nobody is left stuck. */
  | 'claimInstead'
  /** Platform upkeep that touches no single loan's outcome. */
  | 'platformUpkeep';

/** Whole passes none of whose steps is offered. */
export const NOT_OFFERED_PASSES: Readonly<Record<string, NotOfferedReason>> = {
  liquidator: 'liquidation',
  expiredTeardown: 'platformUpkeep',
  pauseRecord: 'platformUpkeep',
  protocolUpkeep: 'platformUpkeep',
  protectedAccount: 'platformUpkeep',
  dailyOracleSnapshot: 'platformUpkeep',
  priceCheckpoint: 'platformUpkeep',
  sequencerRecord: 'platformUpkeep',
  crossCheckReading: 'platformUpkeep',
  rateReferenceUpdate: 'platformUpkeep',
  vaultBeaconUpkeep: 'platformUpkeep',
  rewardHorizonHeartbeat: 'platformUpkeep',
  rewardReturnTransport: 'platformUpkeep',
  rewardDayClose: 'platformUpkeep',
  rewardSanctionsHold: 'platformUpkeep',
  rewardCloseOut: 'platformUpkeep',
  rewardZeroedDay: 'platformUpkeep',
  commitmentReport: 'platformUpkeep',
  rewardDeliveryConflict: 'platformUpkeep',
  remitAck: 'platformUpkeep',
  rewardStagingUpkeep: 'platformUpkeep',
  // A collateral asset's confidence reading and its tier step: per asset,
  // not per loan, so no party waits on them.
  liquidityConfidence: 'platformUpkeep',
};

/** Single steps not offered, inside passes that have offered ones. */
export const NOT_OFFERED_STEPS: Readonly<Record<string, NotOfferedReason>> = {
  'OfferMatchFacet.matchOffers': 'matching',
  'OfferMatchIntentFacet.matchIntent': 'matching',
  // #4537 part D: the matcher's basket steps pair a basket offer with an
  // offer or a basket slot, as market making, not a step on one loan.
  'BasketMatchFacet.matchBasketOffers': 'matching',
  'BasketSlotMatchFacet.matchBasketSlot': 'matching',
  // #3640: a record about an asset's price source, not a step on one loan.
  'PriceGuard.noteSilence': 'platformUpkeep',
  'PriceGuard.confirmSilence': 'platformUpkeep',
  // #3384: a past day of an asset's price record, not a step on one loan.
  'PriceRecordFacet.fillPriceDay': 'platformUpkeep',
  // A fee share for the platform's treasury: no party is owed it.
  'TreasuryParkFacet.releaseParkedTreasury': 'platformUpkeep',
  'LenderIntentFacet.recommitHeldToIntent': 'ownStepElsewhere',
  'LenderIntentFacet.rollIntentLoan': 'claimInstead',
};

/** Fifteen minutes past the pass's own interval. */
export const OVERDUE_MARGIN_SEC = 15n * 60n;

/** When a step due from `dueAt` counts as overdue: a full pass interval
 *  and the margin later. */
export function overdueAt(step: RunStep, dueAt: bigint): bigint {
  return dueAt + OFFERED[step].cadenceSec + OVERDUE_MARGIN_SEC;
}

/** Whether a step due from `dueAt` is overdue at the chain time `chainNow`.
 *  An unread time or date is never overdue: the page says nothing rather
 *  than claim the runner missed a turn it cannot place. */
export function isOverdue(step: RunStep, dueAt: bigint | null, chainNow: bigint | null): boolean {
  if (dueAt === null || chainNow === null || dueAt === 0n) return false;
  return chainNow >= overdueAt(step, dueAt);
}
