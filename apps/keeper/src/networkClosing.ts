// apps/keeper/src/networkClosing.ts
//
// #3864 — the closing switch, as the keeper's opening passes read it.
//
// A network that is winding down is CLOSING from the moment governance (or the
// Pauser, in an incident) turns `LegalFacet.setNetworkClosing` on: no new loan
// opens there, and every step that would open a position reverts
// `NetworkClosing(since)` (NetworkWindDownDesign §6, §9). The keeper's passes
// that open positions stand down for that network: the matcher (offer
// matches, standing-intent fills, rolls and held-payment re-commits), the
// backstop fill and the in-place auto-extension. The passes that back a
// close-out step (liquidation, the time-based default, the periodic
// settlement, the standing-instruction runs, the price checkpoints, the rest
// of position upkeep) keep running.
//
// The chain is the one source of the fact: nothing off-chain records Closing,
// so each opening pass reads `getNetworkClosing()` once per chain per run and
// acts on that. A switch that cannot be read stands the opening steps down
// for the run too, the same way the matcher treats an unreadable keeper
// pause: opening is never the step that must not wait, and the contract would
// refuse every opening send on a closing network anyway.

import type { Address, PublicClient } from 'viem';
import { LegalFacetABI } from '@vaipakam/contracts/abis';
import { shortErr } from './callErrors';

/** The one read this module makes. */
export const NETWORK_CLOSING_ABI = LegalFacetABI;

/** What the closing switch said, or that it was not read. */
export type NetworkState =
  | { kind: 'open' }
  /** Closing since `since` (unix seconds, the switch's first switch-on). */
  | { kind: 'closing'; since: bigint }
  | { kind: 'unread'; why: string };

/**
 * Read the closing switch. Throws what the read throws; callers that must
 * keep a deadline error apart (a {@link PassReader}) catch it themselves, and
 * {@link readNetworkState} turns every other failure into `unread`.
 */
export async function networkStateOf(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  blockNumber?: bigint,
): Promise<NetworkState> {
  const [closing, since] = (await client.readContract({
    address: diamond,
    abi: NETWORK_CLOSING_ABI,
    functionName: 'getNetworkClosing',
    ...(blockNumber === undefined ? {} : { blockNumber }),
  })) as readonly [boolean, bigint];
  return closing ? { kind: 'closing', since: BigInt(since) } : { kind: 'open' };
}

/** {@link networkStateOf}, with any failure read as `unread`. */
export async function readNetworkState(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  blockNumber?: bigint,
): Promise<NetworkState> {
  try {
    return await networkStateOf(client, diamond, blockNumber);
  } catch (err) {
    return { kind: 'unread', why: shortErr(err) };
  }
}

/**
 * Why an opening step stands down on this state, or null when the network is
 * open. One wording for every pass, so the run log reads the same everywhere.
 */
export function openingStandDown(state: NetworkState): string | null {
  switch (state.kind) {
    case 'open':
      return null;
    case 'closing':
      return `the network is closing (since ${new Date(Number(state.since) * 1000).toISOString()}); no new position opens here`;
    case 'unread':
      return `the closing switch could not be read (${state.why}); opening steps wait for a read`;
  }
}
