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
  | 'lock'
  | 'cosignOff'
  | 'recoveryAddress'
  | 'recoveryClear'
  | 'claimSetting'
  | 'claimSettingOff'
  | 'recoveryClaim'
  | 'positionMove'
  | 'replacement'
  | 'replacementDelay'
  | 'readyTopUp'
  | 'readyIdle'
  | 'readyIdleSet'
  | 'exitLoosen'
  | 'payout'
  | 'gather'
  | 'riskTier'
  | 'pairConsent'
  | 'pairConsentOff'
  | 'role';

export declare const PROTECTION_PHASES: readonly ProtectionPhase[];
export declare const PROTECTION_STEP_KINDS: readonly ProtectionStepKind[];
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
}

export declare function classifyProtectionStep(log: ProtectionSourceLog, blockTime?: number): ProtectionStep | null;

export declare function withoutDuplicateRoleChanges<L extends ProtectionSourceLog>(
  logs: readonly L[],
): { logs: L[]; replaced: Set<string> };

export declare function classifyProtectionSteps<L extends ProtectionSourceLog>(
  logs: readonly L[],
  blockTimes?: ReadonlyMap<bigint, number>,
): { log: L; step: ProtectionStep }[];
