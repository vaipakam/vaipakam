/** Types for `protectionSteps.mjs` (#4890), imported by the indexer, the keeper and the agent. */

export type ProtectionPhase = 'requested' | 'replaced' | 'cancelled' | 'removed' | 'completed';

export type ProtectionStepKind =
  | 'signerAdd'
  | 'signerRemove'
  | 'signerChange'
  | 'allowlistAdd'
  | 'allowlistRemove'
  | 'delayLower'
  | 'delaySet'
  | 'protectionOff'
  | 'protectionOn'
  | 'unlock'
  | 'positionUnlock'
  | 'ownLimit'
  | 'trustedAdd'
  | 'trustedRemove'
  | 'lock'
  | 'cosignOff'
  | 'recoveryAddress'
  | 'recoveryClear'
  | 'claimSetting'
  | 'claimSettingOff'
  | 'recoveryClaim'
  | 'clawback'
  | 'positionMove'
  | 'replacement'
  | 'replacementDelay'
  | 'readyTopUp'
  | 'readyIdle'
  | 'readyIdleSet'
  | 'exitLoosen'
  | 'payout'
  | 'payoutPart'
  | 'gather'
  | 'riskTier'
  | 'pairConsent'
  | 'pairConsentOff'
  | 'role';

export declare const PROTECTION_PHASES: readonly ProtectionPhase[];
export declare const PROTECTION_STEP_KINDS: readonly ProtectionStepKind[];
/** The kinds whose `value` is a span in seconds. */
export type ProtectionSpanKind =
  | 'delayLower'
  | 'delaySet'
  | 'protectionOn'
  | 'claimSetting'
  | 'replacementDelay'
  | 'readyIdle'
  | 'readyIdleSet';
export declare const PROTECTION_SPAN_KINDS: readonly ProtectionSpanKind[];
/** What a step's `value` states, by its kind (see `protectionStepFigure`). */
export type ProtectionStepFigure =
  | { kind: 'span'; label: 'delay' | 'idle' | 'claimWait'; seconds: number }
  /** A Ready idle period of 0: the Ready balance never expires. */
  | { kind: 'noExpiry' }
  /** A replacement delay of 0: unset, so the account's payout delay applies. */
  | { kind: 'payoutDelayApplies' }
  | { kind: 'amount'; raw: string; asset: string }
  | { kind: 'borrowing'; id: string }
  | { kind: 'payout'; id: string }
  /** A gather: the borrowing, and the loan joining it where the step names it. */
  | { kind: 'gather'; borrowing: string; loan: string | null }
  /** A raise of the asset access level: the new level. */
  | { kind: 'riskLevel'; level: number }
  /** A role change: the role by name, null for a code this reader does not know. */
  | { kind: 'role'; role: 'owner' | 'signer' | 'ownerNominee' | 'recoveryAddress' | null; code: number };
/** The one reading of a step's figure; null where it carries none. */
export declare function protectionStepFigure(step: {
  kind: string;
  value?: string | null;
  subject?: string | null;
  ref?: string | null;
}): ProtectionStepFigure | null;
/** An exit instruction's settings, as the classifier carries them. */
export interface ProtectionExitSettings {
  form: number | null;
  levelHf: string | null;
  targetHf: string | null;
  toleranceBps: number | null;
  actInFastMarket: boolean | null;
}
/** An exit instruction's settings as the readers state them. */
export interface ProtectionExitTerms {
  form: 'close' | 'reduce' | null;
  formCode: number | null;
  levelHf: string | null;
  targetHf: string | null;
  tolerancePercent: string | null;
  fastMarket: boolean | null;
}
export declare function protectionExitTerms(exit: Partial<ProtectionExitSettings> | null | undefined): ProtectionExitTerms | null;
/** What an address a step names is. */
export type ProtectionAddressRole = 'address' | 'lendAsset' | 'collateralAsset' | 'newHolder' | 'previousHolder';
/** The one reading of a step's `subject` and `other`. */
export declare function protectionStepAddresses(step: {
  kind: string;
  subject?: string | null;
  other?: string | null;
}): { role: ProtectionAddressRole; address: string }[];
export declare const PROTECTION_STEP_EVENTS: readonly string[];
export declare const PROTECTION_EVENTS_NOT_STEPS: Readonly<Record<string, string>>;

/** The log shape the classifier reads (structurally a decoded viem log). */
export interface ProtectionSourceLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  logIndex: number;
  transactionHash?: string | null;
}

/** One step of a protection change. Addresses are lowercased; figures are
 *  decimal strings. A field the event does not carry is null. */
export interface ProtectionStep {
  kind: ProtectionStepKind;
  phase: ProtectionPhase;
  /** The wallet the step belongs to; null for a gather (its borrowing's owner is read by the reader). */
  account: string | null;
  subject: string | null;
  /** A pair consent's collateral asset (its `subject` is the lending asset). */
  other: string | null;
  value: string | null;
  /** A gather's loan id (its `value` is the borrowing id). */
  ref: string | null;
  /** Only on a `requested` step: the change applies no earlier than this. */
  effectiveAt: number | null;
  by: string | null;
  tx: string | null;
  eventName: string;
  /** A recovery claim's end reason (`CLAIM_END_*`), where it ended. */
  reason?: number;
  /** What a payout step moves, on a queued, released or partly released
   *  payout (#4890). A cancel carries none. */
  payout?: ProtectionPayout;
  /** An exit instruction loosening: the settings it sets (#4890). */
  exit?: ProtectionExitSettings;
  /** A later time the step names, with what it is (#4890). */
  until?: ProtectionUntil;
}

/** A later time a step names besides the one it applies from (#4890). */
export type ProtectionUntilLabel = 'claimLapses' | 'newClaimFrom' | 'cooldownEnds';
export interface ProtectionUntil {
  label: ProtectionUntilLabel;
  at: number;
}
export declare const PROTECTION_UNTIL_LABELS: readonly ProtectionUntilLabel[];
/** The one reading of a step's later time: a known label and a time, or null. */
export declare function protectionStepUntil(v: unknown): ProtectionUntil | null;

/** What a payout event moves. Figures are decimal strings in the asset's own
 *  units; a figure the event does not carry is null. */
export interface ProtectionPayout {
  asset: string | null;
  /** The asset kind the queue records (0 = ERC-20); only a queued payout carries it. */
  assetKind: number | null;
  /** The NFT token id; only a queued payout carries it. */
  tokenId: string | null;
  /** The whole row when queued; the part paid now when released. */
  amount: string | null;
  /** What the recipient measurably received; only a release carries it. */
  delivered: string | null;
  /** What stays queued; only a partial release carries it. */
  remaining: string | null;
}

export declare function classifyProtectionStep(log: ProtectionSourceLog, blockTime?: number): ProtectionStep | null;

export declare function withoutDuplicateRoleChanges<L extends ProtectionSourceLog>(
  logs: readonly L[],
): { logs: L[]; replaced: Set<string> };

export declare function classifyProtectionSteps<L extends ProtectionSourceLog>(
  logs: readonly L[],
  blockTimes?: ReadonlyMap<bigint, number>,
): { log: L; step: ProtectionStep }[];
