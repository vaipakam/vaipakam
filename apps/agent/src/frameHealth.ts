/**
 * The lowest health factor over a wallet's open loans on one network, for the
 * Frame card, read as a close-out of each loan would read it.
 */
import type { Address } from 'viem';
import { askAsCloseOut, type CloseOutPreviewDeps } from '@vaipakam/lib/closeOutPreview';

/** Asks per simulated call: each is a full health read. */
export const HEALTH_ASKS_PER_CALL = 20;

export interface HealthRead {
  /** The lowest figure read; null when no loan gave one. */
  lowestHf: number | null;
  /** How many of the loans gave none: a loan without a health factor (its
   *  collateral has no price) or one that could not be read. The card states
   *  it beside the lowest, so that figure never reads as the lowest of all. */
  withoutHf: number;
}

export async function lowestCloseOutHealth(
  client: CloseOutPreviewDeps['client'],
  diamond: Address,
  loanIds: readonly bigint[],
): Promise<HealthRead> {
  let lowest: bigint | null = null;
  let withoutHf = 0;
  for (let i = 0; i < loanIds.length; i += HEALTH_ASKS_PER_CALL) {
    const asks = loanIds.slice(i, i + HEALTH_ASKS_PER_CALL).map((id) => ({ id, kind: 'HealthFactor' as const }));
    const answers = await askAsCloseOut({ client, diamond }, asks).catch(() => null);
    if (answers === null) {
      withoutHf += asks.length;
      continue;
    }
    for (const a of answers) {
      if (!a.ok) withoutHf += 1;
      else if (lowest === null || (a.value as bigint) < lowest) lowest = a.value as bigint;
    }
  }
  return { lowestHf: lowest === null ? null : Number(lowest) / 1e18, withoutHf };
}
