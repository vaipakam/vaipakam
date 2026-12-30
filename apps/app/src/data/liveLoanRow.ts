/**
 * Live-chain fallback for a single loan row (#982 review): synthesize
 * an `IndexedLoan`-shaped row from the Diamond's `getLoanDetails` so a
 * loan the indexer hasn't caught up to (or missed) is still viewable —
 * the exact indexer-lag window the on-chain claimables discovery covers
 * must also be covered by the detail page those claims deep-link to.
 *
 * Shared by `useLoan` (detail-page fallback) and `useMyClaimables`
 * (chain-only candidate synthesis). Lives in its own module so both can
 * import it without a hooks ⇄ claimables cycle.
 */
import { type PublicClient } from "viem";
import { DIAMOND_ABI_VIEM } from "@vaipakam/contracts/abis";
import { pauseInForceAt, readPauseLog } from "@vaipakam/lib/loanClock";
import { LIVE_STATUS_TO_INDEXED } from "../lib/types";
import type {
  IndexedLoan,
  IndexedLoanDeadlines,
  IndexedLoanStatus,
} from "./indexer";

/** True when a failed read is a contract REVERT / empty-data (an
 *  authoritative "no" — e.g. no such loan, a burned position NFT, or a
 *  not-claimable side) rather than a transport error.
 *
 *  Re-exported for this module's existing callers; the DEFINITION moved to
 *  `@vaipakam/lib` when the indexer's #2101 repair needed the same rule for
 *  the same decision, and two surfaces answering it differently would be
 *  worse than either answer (#2190 r6). */
export { isRevert } from "@vaipakam/lib/contractRevert";

const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

/** Map a live loan struct (getLoanDetails' full struct, or the #1046
 *  batch view's `LoanSummary` — the field names are identical) plus
 *  its party addresses onto the indexer-row shape. Returns `null` for
 *  a zeroed struct (unknown id — the views return zero values instead
 *  of reverting, and status 0 would otherwise read as a fake "Active"
 *  loan with zero parties) or an unknown FUTURE status enum value. */
export function mapLoanStructToRow(
  d: Record<string, unknown>,
  lender: string,
  borrower: string,
  chainId: number,
  loanId: number,
): IndexedLoan | null {
  if (
    lender.toLowerCase() === ZERO_ADDR &&
    borrower.toLowerCase() === ZERO_ADDR
  ) {
    return null;
  }
  const status = (
    LIVE_STATUS_TO_INDEXED as Record<number, IndexedLoanStatus | undefined>
  )[Number(d.status)];
  if (!status) return null;
  return {
    chainId,
    loanId,
    offerId: Number(d.offerId ?? 0n),
    status,
    lender,
    borrower,
    principal: String(d.principal),
    // The live struct keeps only the outstanding principal; what the loan was
    // initiated with is not in it, so this row says it does not know (#2453).
    initPrincipal: null,
    // Likewise the executed terms: the struct holds only the live ones.
    initRateBps: null,
    initDurationDays: null,
    collateralAmount: String(d.collateralAmount),
    assetType: Number(d.assetType),
    collateralAssetType: Number(d.collateralAssetType),
    lendingAsset: String(d.principalAsset),
    collateralAsset: String(d.collateralAsset),
    // stored-term: a loan's own term, not an offer's.
    durationDays: Number(d.durationDays),
    tokenId: String(d.tokenId),
    collateralTokenId: String(d.collateralTokenId),
    lenderTokenId: String(d.lenderTokenId),
    borrowerTokenId: String(d.borrowerTokenId),
    interestRateBps: Number(d.interestRateBps),
    startTime: Number(d.startTime),
    allowsPartialRepay: Boolean(d.allowsPartialRepay),
    startBlock: 0,
    startAt: Number(d.startTime),
    terminalBlock: null,
    terminalAt: null,
    updatedAt: 0,
  };
}

/** Read the live loan struct and map it onto the indexer-row shape.
 *  Returns `null` when the loan doesn't exist or carries an unknown
 *  FUTURE status enum value (an honest "not found / can't represent"
 *  instead of a lying row). THROWS on revert or transport failure —
 *  callers split those with `isRevert`. */
export async function readLoanRowLive(
  publicClient: PublicClient,
  diamond: `0x${string}`,
  chainId: number,
  loanId: number,
): Promise<IndexedLoan | null> {
  const d = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: "getLoanDetails",
    args: [BigInt(loanId)],
  })) as Record<string, unknown>;
  return mapLoanStructToRow(
    d,
    String(d.lender),
    String(d.borrower),
    chainId,
    loanId,
  );
}

/** Why {@link withChainDeadlines} could not date a row: the block, the pause
 *  log or the loan's own deadlines did not read. */
export const CHAIN_CLOCK_UNREAD = "chain-clock-unread";

/**
 * Date each ACTIVE chain-read row on the loan clock (#668 / #935, #2808),
 * the same figures the indexer serves as `IndexedLoan.deadlines`.
 *
 * The dates are the contract's own answer for each loan
 * (`LoanClockFacet.getLoanDeadlines`), never worked out here: they count the
 * paused time, the grace schedule that loan opened with and the network's
 * latest sequencer outage. The pause log is read at the same block, only to
 * say whether a pause is still moving them. When the block or the log does
 * not read, every active row says so (`available: false`); when one loan's
 * dates do not read, that row does. Neither falls back to the original date,
 * and the rows themselves are still returned: the list's existence and status
 * answers do not depend on the clock.
 */
export async function withChainDeadlines<T extends IndexedLoan>(
  publicClient: PublicClient,
  diamond: `0x${string}`,
  rows: readonly T[],
): Promise<T[]> {
  if (!rows.some((r) => r.status === "active")) return [...rows];
  const unread: IndexedLoanDeadlines = {
    available: false,
    reason: CHAIN_CLOCK_UNREAD,
  };
  let dateRow: (r: T) => Promise<IndexedLoanDeadlines>;
  try {
    const block = await publicClient.getBlock();
    const pauseLog = await readPauseLog({
      client: publicClient,
      diamond,
      blockNumber: block.number,
    });
    const pauseInForce = pauseInForceAt(pauseLog, block.timestamp);
    dateRow = async (r) => {
      try {
        const [originalMaturity, pauseCredit, maturity, graceEnd] =
          (await publicClient.readContract({
            address: diamond,
            abi: DIAMOND_ABI_VIEM,
            functionName: "getLoanDeadlines",
            args: [BigInt(r.loanId)],
            blockNumber: block.number,
          })) as readonly [bigint, bigint, bigint, bigint];
        return {
          available: true,
          originalMaturity: Number(originalMaturity),
          pauseCredit: Number(pauseCredit),
          maturity: Number(maturity),
          graceEnd: Number(graceEnd),
          graceEndMayMove: false,
          pauseInForce,
          asOf: Number(block.timestamp),
        };
      } catch {
        return unread;
      }
    };
  } catch {
    dateRow = async () => unread;
  }
  return Promise.all(
    rows.map(async (r) =>
      r.status === "active" ? { ...r, deadlines: await dateRow(r) } : r,
    ),
  );
}
