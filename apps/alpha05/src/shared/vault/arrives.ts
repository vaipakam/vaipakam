/**
 * The least that must arrive when the owner takes a token out of its vault.
 *
 * Every withdrawal names that figure (`leastArrives`), and the app names the
 * whole amount unless the owner agreed to less. A token that takes a part on
 * the way, or rounds, is then refused (`TokenDeliveryShort`), and that answer
 * says how much would arrive: the review states it and the owner decides. The
 * figure is never lowered without them.
 *
 * A payout that waits in the queue moves nothing yet, so the dry run says
 * nothing about it. For one, the token's own transfer is asked instead, from
 * the vault to the payee, so the owner decides before it starts to wait.
 */
import { erc20Abi } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import { refusalFromError, revertArgs } from '../eligibility/refusal';
import { askThrough } from '../tx/simulate';

type Hex = `0x${string}`;

export const DELIVERY_SHORT = 'TokenDeliveryShort';

/** What would arrive of `asset` when the protocol refused a withdrawal
 *  because less than `least` of it would; null for any other refusal. */
export function arrivesShort(error: unknown, asset: Hex, least: bigint): bigint | null {
  if (refusalFromError(error).code !== DELIVERY_SHORT) return null;
  const [token, asked, arrives] = revertArgs(error) ?? [];
  if (typeof token !== 'string' || token.toLowerCase() !== asset.toLowerCase()) return null;
  return asked === least && typeof arrives === 'bigint' && arrives < least ? arrives : null;
}

/** What would arrive of a queued ERC-20 payout when that is less than
 *  `least`; null when it is enough, or when the node can't tell (the release
 *  then checks the figure itself). */
export async function queuedShort(own: Pick<OwnStateClient, 'sources'>, p: { asset: Hex; vault: Hex; payee: Hex; amount: bigint; least: bigint }): Promise<bigint | null> {
  const balance = { to: p.asset, abi: erc20Abi, functionName: 'balanceOf', args: [p.payee] } as const;
  const asked = await askThrough(own, async (c) => {
    const { results } = await c.simulateCalls({
      account: p.vault,
      calls: [balance, { to: p.asset, abi: erc20Abi, functionName: 'transfer', args: [p.payee, p.amount] }, balance],
    });
    return results as readonly { status: 'success' | 'failure'; result?: unknown }[];
  });
  if (asked.kind !== 'answered') return null;
  const [before, sent, after] = asked.value;
  if (sent?.status !== 'success' || typeof before?.result !== 'bigint' || typeof after?.result !== 'bigint') return null;
  const arrives = after.result > before.result ? after.result - before.result : 0n;
  return arrives < p.least ? arrives : null;
}

/** What a payment is measured against: the amount, or for one the owner
 *  agreed may arrive short, what arrived once that is at least the figure. */
export function expectedArrival(amount: bigint, least: bigint | undefined, arrived: bigint): bigint {
  if (least === undefined || arrived >= amount) return amount;
  return arrived >= least ? arrived : least;
}
