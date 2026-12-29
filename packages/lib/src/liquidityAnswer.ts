/**
 * @file liquidityAnswer.ts
 * @notice One reading of `OracleFacet.liquidityAnswer(asset)`, shared by
 *         every surface that asks whether the protocol prices a token now.
 *
 *         The contract answers a status and, when a price it needed cannot
 *         be used now, the token whose price that is. In that case the
 *         status is not a verdict on the token: it says Illiquid only
 *         because nothing better is known. So such an answer reads as
 *         unknown here, never as illiquid.
 */

/** The view to read. */
export const LIQUIDITY_ANSWER = 'liquidityAnswer';

/** `LibVaipakam.LiquidityStatus.Liquid`. */
const LIQUID = 0;
const ZERO = /^0x0{40}$/i;

/** True: priced and traded enough now. False: not. Null: not known now. */
export function liquidNow(answer: unknown): boolean | null {
  const [status, unusable] = answer as readonly [number | bigint, string];
  if (!ZERO.test(unusable)) return null;
  return Number(status) === LIQUID;
}
