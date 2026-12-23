/**
 * #3327 — the taker-side reads and messages for the maker's limits on a
 * signed order (a named taker, a co-signer, the fee caps, the cancel floor).
 * The rule itself is `signedOrderTakerRefusal` in `lib/signedOffer`.
 */
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { formatDateTime } from '../lib/format';
import { isMissingSelectorError } from '../contracts/preflights';
import type { SignedTakerRefusal } from '../lib/signedOffer';

/** The signer's cancel floor, or `undefined` on a Diamond that predates it
 *  (no floor exists there). Any other read failure is thrown: an unknown
 *  floor must not read as "no floor". */
export async function readSignedOfferCancelFloor(
  publicClient: PublicClient,
  diamond: Address,
  signer: Address,
): Promise<bigint | undefined> {
  try {
    return (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'signedOfferCancelFloor',
      args: [signer],
    })) as bigint;
  } catch (err) {
    if (isMissingSelectorError(err)) return undefined;
    throw err;
  }
}

/** The plain-language reason a taker cannot fill the order. `order` gives
 *  the time a staged order opens to everyone (#4810). */
export function signedTakerRefusalMessage(
  refusal: SignedTakerRefusal,
  order?: { openToAllAt: string },
): string {
  const t = copy.desk.signed;
  switch (refusal) {
    case 'takerRule':
      return t.takerRuleMalformed;
    case 'notYetOpen':
      return order === undefined
        ? t.reservedForChosenTakers
        : t.opensToAllAt(formatDateTime(Number(order.openToAllAt)));
    case 'listOnly':
      return t.reservedForChosenTakers;
    case 'taker':
      return t.reservedForOtherTaker;
    case 'coSigner':
      return t.needsCoSigner;
    case 'feeAboveCap':
      return t.feeAboveCap;
    case 'cancelled':
      return t.gone;
  }
}
