/**
 * The collateral amount a live drive quotes a forced close-out for (#2796).
 *
 * `triggerDefault(loanId, sellAmount, adapterCalls)` refuses, before
 * anything moves, a sale whose `sellAmount` lies outside the range
 * `previewForcedSale(loanId, TimeBasedDefault)` publishes. A drive that
 * probes the close-out with an empty try-list must therefore quote inside
 * that range, or the probe stops at `ForcedSaleQuoteOutOfRange` instead of
 * the `NoEnabledSwapRoute` it is asking about.
 *
 * The rule is the app's own (`forcedSaleQuoteAmount` in
 * `@vaipakam/lib/routeBuilder`: the middle of the range, or nothing when no
 * sale is due). It is restated here because the drives run under plain
 * Node, which cannot import that TypeScript source;
 * `forcedSaleQuote.test.mjs` pins the two to the same answers.
 */

import { decodeFunctionResult, toFunctionSelector } from 'viem';

/** `CLOSE_OUT_ASK.DefaultSale` in `@vaipakam/lib/closeOutPreview`. */
export const DEFAULT_SALE_ASK = 4;

/**
 * The amount to quote for a plan, or `0n` when the plan says no sale is due.
 * `0n` is what the card sends then too: the contract reads the amount only
 * on the liquid sale route, which a plan with no sale never reaches.
 *
 * @param {{ sell: bigint, maxSell: bigint }} plan
 * @returns {bigint}
 */
export function quoteFromPlan(plan) {
  if (plan.sell === 0n) return 0n;
  return plan.sell + (plan.maxSell - plan.sell) / 2n;
}

/**
 * Read the default's sale plan as the default itself would size it
 * (`previewAsCloseOut`, the page's own read), and quote it. Throws when the
 * chain refused the plan or the loan is a basket, as the page's read does.
 *
 * @param {{ simulateContract: Function }} pub a viem public client
 * @param {`0x${string}`} diamond
 * @param {readonly unknown[]} abi an ABI carrying `previewAsCloseOut` and
 *        `previewForcedSale`
 * @param {bigint} loanId
 * @param {bigint} [blockNumber] read at this block when given
 * @returns {Promise<bigint>}
 */
export async function readDefaultQuote(pub, diamond, abi, loanId, blockNumber) {
  const { result } = await pub.simulateContract({
    address: diamond,
    abi,
    functionName: 'previewAsCloseOut',
    args: [[{ id: loanId, kind: DEFAULT_SALE_ASK }]],
    ...(blockNumber !== undefined ? { blockNumber } : {}),
  });
  const [answer] = result;
  if (!answer?.ok) throw new Error(`the default's sale plan was refused (${String(answer?.data).slice(0, 10)})`);
  const view = abi.find((e) => e.type === 'function' && e.name === 'previewForcedSale');
  if (answer.view_.toLowerCase() !== toFunctionSelector(view)) {
    throw new Error(`the default's sale plan was answered by another view (${answer.view_})`);
  }
  return quoteFromPlan(decodeFunctionResult({ abi: [view], functionName: 'previewForcedSale', data: answer.data }));
}
