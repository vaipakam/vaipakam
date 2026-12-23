/** Types for `termsAlertNotifications.mjs`, imported by the indexer and the app. */

export type TermsAlertKind =
  | 'offer_terms'
  | 'slot_terms'
  | 'protection_lowered'
  | 'protection_changed'
  | 'protection_step';

/** The small value for the link-a-channel ask, 1e18-scaled numeraire units.
 *  An owner-changeable Default (owner settings list, entry 59). */
export declare const SMALL_VALUE_NUMERAIRE: bigint;

export declare const TERMS_ALERT_KINDS: readonly TermsAlertKind[];
export declare const TERMS_ALERT_EVENTS: readonly string[];
/** The protection events written as `protection_step` rows (#4890). */
export declare const PROTECTION_STEP_ROW_EVENTS: readonly string[];

/** The minimal source-log shape the planner reads. */
export interface TermsAlertSourceLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  logIndex: number;
  /** The transaction, where the reader has it: a role change is dropped when
   *  a specific step of its account is in the same transaction (#4890). */
  transactionHash?: string | null;
}

export interface TermsAlertContext {
  /** The platform's own contract addresses, lowercased. */
  platform: ReadonlySet<string>;
}

/** One inbox row (the indexer's `notifications` table shape). */
export interface TermsAlertNotifRow {
  chainId: number;
  recipient: string;
  kind: TermsAlertKind;
  loanId: number | null;
  eventKind: string;
  blockNumber: number;
  logIndex: number;
  createdAt: number;
  dedupKey: string;
  dataJson: string;
}

/** One asset of a basket (#4537). A key the event sets to "none" is absent. */
export interface BasketLegTerms {
  asset: string;
  /** What is pledged, a decimal string. */
  amount?: string;
  /** The share of its value the asset counts at, as the loan opened. */
  capBps?: number;
  /** The lender's own cap on that share. */
  lenderCapBps?: number;
  /** The lowest liquidation line the borrower accepts for it. */
  minLineBps?: number;
}

/** The terms bag a `loan_matched` row carries. Amounts are decimal strings. */
export interface LoanOpenedTermsData {
  principal?: string;
  collateralAmount?: string;
  principalAsset?: string;
  collateralAsset?: string;
  assetType?: number;
  collateralAssetType?: number;
  /** NFT leg only: the lent NFT's token id, and its quantity (ERC-1155). */
  tokenId?: string;
  quantity?: string;
  /** NFT rental only: the token `principal` (the daily fee) is paid in. */
  prepayAsset?: string;
  /** NFT collateral only: its token id and quantity (ERC-1155). */
  collateralTokenId?: string;
  collateralQuantity?: string;
  rateBps?: number;
  durationDays?: number;
  dueAt?: number;
  rateFromLink?: boolean;
  integrator?: string;
  linkKind?: number;
  linkMarginBps?: number;
  warnings?: number;
  /** A basket loan's assets; `collateralNotStated` when they are not at hand. */
  collateralLegs?: BasketLegTerms[];
  collateralNotStated?: true;
}

export declare function loanOpenedTermsData(
  initiatedArgs: Record<string, unknown> | null | undefined,
  detailsArgs: Record<string, unknown> | null | undefined,
  legsArgs?: Record<string, unknown> | null,
): LoanOpenedTermsData | null;

export declare function planTermsAlertNotifications(
  chainId: number,
  logs: readonly TermsAlertSourceLog[],
  ctx: TermsAlertContext,
  blockTimestamps: ReadonlyMap<bigint, number>,
  nowSec: number,
): TermsAlertNotifRow[];
