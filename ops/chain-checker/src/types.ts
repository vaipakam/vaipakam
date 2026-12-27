/**
 * The shapes the chain checker (#4430) compares. The chain side is read
 * through `ChainReader` at one pinned block; the index side through
 * `IndexApi`, the indexer's public routes. Both are interfaces so the
 * comparison runs against fixtures in tests.
 */

/** The loan status enum, in the contract's order (LibVaipakam.LoanStatus). */
export const CHAIN_LOAN_STATUS = ['Active', 'Repaid', 'Defaulted', 'Settled', 'FallbackPending', 'InternalMatched'] as const;

/** One loan as the chain holds it, the fields the check compares or uses. */
export interface ChainLoan {
  id: bigint;
  /** Index into CHAIN_LOAN_STATUS. */
  status: number;
  principal: bigint;
  lenderTokenId: bigint;
  borrowerTokenId: bigint;
  principalAsset: string;
  collateralAsset: string;
  assetType: number;
  collateralAssetType: number;
}

/** One Auto-lend slot as `getOwnerAssetSlots` returns it. */
export interface ChainSlot {
  owner: string;
  lendingAsset: string;
  collateralAsset: string;
  slot: number;
  maxExposure: bigint;
  minRateBps: number;
  maxDurationDays: number;
  minFillAmount: bigint;
  livePrincipal: bigint;
  lendUntil: number;
}

/** One owner's funded balance in one lending asset (`getFundedBalances`). */
export interface ChainFunded {
  owner: string;
  lendingAsset: string;
  balance: bigint;
  activeSlots: number;
}

/** A log as the transaction receipt holds it. */
export interface ReceiptLog {
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: bigint;
  logIndex: number;
}

export interface ChainReader {
  latest(): Promise<{ number: bigint; timestamp: bigint }>;
  blockTimestamp(block: bigint): Promise<bigint>;
  activeLoanIds(block: bigint): Promise<bigint[] | 'too-many'>;
  activeOfferIds(block: bigint): Promise<bigint[] | 'too-many'>;
  /** The loan, or null when the chain has no such loan at the block. */
  loan(block: bigint, id: bigint): Promise<ChainLoan | null>;
  /** The token's holder, or null when the token does not exist (burned). */
  ownerOf(block: bigint, tokenId: bigint): Promise<string | null>;
  graceEnd(block: bigint, id: bigint): Promise<bigint>;
  /** A periodic settlement that can run now and its grace end, or null when the loan has none due. */
  periodicDue(block: bigint, id: bigint): Promise<{ graceEndsAt: bigint } | null>;
  /** The hourly price checkpoint the contract holds for an asset (0 = none). */
  checkpoint(block: bigint, asset: string, hour: bigint): Promise<bigint>;
  /** Whether the oracle reads a price for the asset now (a checkpoint is skipped when it does not). */
  priceReads(block: bigint, asset: string): Promise<boolean>;
  fundedBalances(block: bigint): Promise<ChainFunded[] | 'too-many'>;
  ownerAssetSlots(block: bigint, owner: string, lendingAsset: string): Promise<ChainSlot[]>;
  /** The log at a log index of a transaction, 'no-receipt' when the node has no such transaction. */
  receiptLog(txHash: string, logIndex: number): Promise<ReceiptLog | null | 'no-receipt'>;
  /** The vault the Diamond's factory records for an account at the block; null when it has none. */
  userVault(block: bigint, account: string): Promise<string | null>;
}

/** The index's view of a loan: the fields the check compares. */
export interface IndexLoan {
  loanId: number;
  status: string;
  principal: string;
  lenderTokenId: string;
  borrowerTokenId: string;
  lenderCurrentOwner: string | null;
  borrowerCurrentOwner: string | null;
  /** A basket loan's collateral legs (#4537); null for single collateral. */
  collateralLegs?: { state: 'not-read' } | { state: 'read'; found: string; legs: { asset: string }[] } | null;
}

export interface IndexChainHealth {
  chainId: number;
  lastBlock: number | null;
  ageSeconds: number | null;
}

export interface IndexActivityRow {
  blockNumber: number;
  logIndex: number;
  txHash: string;
  kind: string;
  args: Record<string, unknown> | null;
}

/** The parts of the lend book answer the check compares. */
export interface IndexLendBook {
  judgedAt: number;
  autoLend:
    | { state: 'shown'; activeSlots: number; ranges: { key: string; total: string }[] }
    | { state: string };
}

export interface IndexApi {
  health(): Promise<IndexChainHealth[]>;
  activeLoans(chainId: number): Promise<IndexLoan[]>;
  /** One loan, or null when the index has no such loan. */
  loan(chainId: number, loanId: number): Promise<IndexLoan | null>;
  activeOfferIds(chainId: number): Promise<number[]>;
  /** The latest activity rows, newest first, up to `max`. */
  activity(chainId: number, max: number): Promise<IndexActivityRow[]>;
  /** The index's row at one log position as it stands now, or null when it holds none there. */
  activityAt(chainId: number, blockNumber: number, logIndex: number): Promise<IndexActivityRow | null>;
  /** The lend book of one pair, or 'not-served' when the route is not on this indexer. */
  lendBook(chainId: number, lendingAsset: string, collateralAsset: string): Promise<IndexLendBook | 'not-served'>;
}

/** One difference the check found. `key` is stable across runs (no amounts), so a
 *  difference seen in two runs in a row is recognised as the same one. */
export interface Finding {
  key: string;
  kind: string;
  text: string;
}
