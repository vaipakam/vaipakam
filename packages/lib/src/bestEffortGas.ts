/**
 * The gas rule for a best-effort `MulticallFacet.multicall`, for every sender
 * that batches Diamond calls with `allowFailure: true`: the connected app's
 * batches (#126) and the keeper's bundled match (#4540). The node is passed in
 * as two reads, so the rule is the same whichever client asks.
 */
import { gasLimitFromEstimate } from './gasLimit';

/** One encoded `MulticallFacet.Call`. */
export interface EncodedMulticallCall {
  callData: `0x${string}`;
  allowFailure: boolean;
}

/** One `MulticallFacet.Result`, index-aligned with its call. */
export interface MulticallResult {
  success: boolean;
  returnData: `0x${string}`;
}

/**
 * The gas limit a best-effort batch is sent with (#126).
 *
 * A node's estimate for a best-effort batch is too low, and fatally so.
 * `eth_estimateGas` looks for the lowest limit at which the OUTER call
 * succeeds, and with `allowFailure: true` the outer call succeeds even when
 * every item inside it ran out of gas: the facet records each one as
 * skipped and returns. Each nested call only gets 63/64 of what is left, so
 * a limit just above what the items use leaves them short, they fail out of
 * gas, and the batch mines "successfully" having closed nothing. That is
 * what a two-loan Repay all did on Anvil: both loans skipped, while each
 * one repaid fine on its own at the same block.
 *
 * So the estimate is taken on the STRICT form of the same batch, every item
 * `allowFailure: false`. There an item that runs out of gas reverts the
 * whole call, so the estimate has to give every item what it needs. The
 * batch is still SENT best-effort, at that estimate plus the shared margin.
 *
 * When the strict form reverts, some item would fail now anyway (a loan
 * closed by someone else since the plan, say). The batch is then simulated
 * best-effort, which reports each item's outcome, and the estimate is taken
 * on the WHOLE batch again with each item that ran marked must-succeed and
 * each item that failed left best-effort. Nothing is dropped or reordered:
 * a later item can depend on an earlier one (a refinance request is refused
 * until the item before it sets its caps), and an item that fails still runs
 * and still spends gas before it refuses. So the figure counts every item's
 * cost, and an item expected to run cannot be starved inside it.
 *
 * When nothing would run, or the chain moved between the two reads so the
 * marked batch reverts too, there is no figure to give and the wallet estimates.
 * The batch can then only skip, and its read-back says so.
 *
 * @returns The limit to send with, or `undefined` to leave it to the wallet.
 */
export async function bestEffortGasLimit(
  calls: readonly EncodedMulticallCall[],
  node: BestEffortGasNode,
): Promise<bigint | undefined> {
  const estimate = await bestEffortGasEstimate(calls, node);
  return estimate === undefined ? undefined : gasLimitFromEstimate(estimate);
}

/** The node reads {@link bestEffortGasEstimate} needs. */
export interface BestEffortGasNode {
  /** Estimates one `multicall` with these items; rejects when it reverts. */
  estimate: (calls: EncodedMulticallCall[]) => Promise<bigint>;
  /** Runs one `multicall` with these items and returns its results. */
  simulate: (calls: EncodedMulticallCall[]) => Promise<readonly MulticallResult[]>;
}

/**
 * The bare gas estimate behind {@link bestEffortGasLimit}, before the shared
 * margin: the strict form of the batch, or the marked form when some item
 * would fail now. `undefined` when there is no figure (nothing would run, or
 * the chain moved between the reads). #4321's network fee card prices this,
 * so the fee it shows is the one the batch's items actually need, never the
 * starved best-effort estimate.
 */
export async function bestEffortGasEstimate(
  calls: readonly EncodedMulticallCall[],
  node: BestEffortGasNode,
): Promise<bigint | undefined> {
  const strict = calls.map((c) => ({ ...c, allowFailure: false }));
  try {
    return await node.estimate(strict);
  } catch {
    // Some item would revert now; size from the ones that run.
  }
  try {
    const results = await node.simulate([...calls]);
    const marked = calls.map((c, i) => ({ ...c, allowFailure: results[i]?.success !== true }));
    if (marked.every((c) => c.allowFailure)) return undefined;
    return await node.estimate(marked);
  } catch {
    return undefined;
  }
}
