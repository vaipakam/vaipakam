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

/** The steps part 1 offers on a loan's page. */
export type RunStep = 'default' | 'settle' | 'finish';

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
};

/** Steps on one loan that a later part of #4428 will offer. */
export const PART_TWO: Readonly<Record<string, string>> = {
  'ExitInstructionFacet.runExit(uint256,struct:LibSwap.AdapterCall[],uint64)': 'exitRunner',
  'ExitInstructionFacet.runReduce(uint256,struct:LibSwap.AdapterCall[],uint64)': 'exitRunner',
  'StandingInstructionFacet.runCollateralTopUp(uint256)': 'standingInstructions',
  'StandingInstructionFacet.runPayments(uint256)': 'standingInstructions',
  'LenderIntentFacet.rollIntentLoan(uint256)': 'matcher',
  'RepayPeriodicFacet.autoDeductDaily(uint256)': 'positionUpkeep',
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
  /** The retired backstop's fill; the platform does not lend (#4137). */
  | 'backstopRetired'
  /** Platform upkeep that touches no single loan's outcome. */
  | 'platformUpkeep';

/** Whole passes none of whose steps is offered. */
export const NOT_OFFERED_PASSES: Readonly<Record<string, NotOfferedReason>> = {
  liquidator: 'liquidation',
  prepayAutoList: 'platformUpkeep',
  expiredTeardown: 'platformUpkeep',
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
};

/** Single steps not offered, inside passes that have offered ones. */
export const NOT_OFFERED_STEPS: Readonly<Record<string, NotOfferedReason>> = {
  'BackstopFacet.backstopFill': 'backstopRetired',
  'OfferMatchFacet.matchOffers': 'matching',
  'OfferMatchIntentFacet.matchIntent': 'matching',
  'LenderIntentFacet.recommitHeldToIntent': 'ownStepElsewhere',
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
