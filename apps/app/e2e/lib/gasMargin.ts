import { hexToBigInt, numberToHex, type Hex } from 'viem';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';

/**
 * The node answers that carry a gas limit the node worked out itself, and
 * where in each answer that limit sits (#4087).
 *
 * viem fills a write's gas in one of two ways. It asks `eth_fillTransaction`
 * first, and the node returns the whole transaction with its own estimate in
 * `tx.gas`. Only when the node does not serve that method does viem fall back
 * to `eth_estimateGas`. Anvil serves both, so a transport that margined only
 * `eth_estimateGas` sent every setup write at the node's bare estimate. That
 * is how a seeded `createOffer` reverted with `PriceReadOutOfGas()` on the
 * fork tier: it needs a reserve of gas at the offer-book step, the bare
 * estimate is the lowest limit that keeps that reserve in the latest block's
 * environment, and the write mined one block later.
 *
 * So both answers are margined here, by the one rule (`@vaipakam/lib/
 * gasLimit`). A fill whose request already named a gas limit is left alone:
 * that limit is the caller's, not an estimate.
 */
export function marginGasAnswer(method: string, params: unknown, result: unknown): unknown {
  if (method === 'eth_estimateGas') {
    return typeof result === 'string' ? numberToHex(gasLimitFromEstimate(hexToBigInt(result as Hex))) : result;
  }
  if (method === 'eth_fillTransaction') {
    const request = Array.isArray(params) ? (params[0] as { gas?: unknown } | undefined) : undefined;
    if (request?.gas !== undefined) return result;
    const answer = result as { tx?: { gas?: unknown } } | null | undefined;
    const gas = answer?.tx?.gas;
    if (typeof gas !== 'string') return result;
    return { ...answer, tx: { ...answer!.tx, gas: numberToHex(gasLimitFromEstimate(hexToBigInt(gas as Hex))) } };
  }
  return result;
}
