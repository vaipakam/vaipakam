/**
 * The least of a withdrawal that has to reach the wallet.
 *
 * Every withdrawal of a vault's own balance names that figure, and the
 * contracts refuse the payment when less arrives (`TokenDeliveryShort`). The
 * app names the whole amount. Some tokens take a part of every transfer, or
 * round by a unit or two: the trial run then says what would arrive, and only
 * the owner's own agreement to that figure lowers it. Nothing here lowers it
 * for them.
 */
import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

type Hex = `0x${string}`;

export interface ShortDelivery {
  /** What would arrive, in the token's base units. */
  delivered: bigint;
}

/** The refusal of a payment that would arrive short, or null for any other
 *  error. */
export function shortDelivery(err: unknown): ShortDelivery | null {
  if (!(err instanceof BaseError)) return null;
  const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(reverted instanceof ContractFunctionRevertedError)) return null;
  if (reverted.data?.errorName !== 'TokenDeliveryShort') return null;
  return { delivered: reverted.data.args![2] as bigint };
}

/**
 * Run a payment out of a vault without sending it. Answers what would arrive
 * when that is less than it names, and null when it arrives or when the run
 * says anything else: the send then reports its own reason.
 */
export async function wouldArriveShort(
  client: Pick<PublicClient, 'simulateContract'>,
  where: { diamond: Hex; account: Hex },
  step: { functionName: 'withdrawFromVault' | 'releasePayout'; args: readonly unknown[] },
): Promise<ShortDelivery | null> {
  try {
    await client.simulateContract({
      address: where.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: step.functionName,
      args: step.args as unknown[],
      account: where.account,
    } as never);
    return null;
  } catch (err) {
    return shortDelivery(err);
  }
}
