/**
 * #3624 — what the Lend page needs before it offers the choice between a
 * one-time offer and Auto-lend: whether Auto-lend can run on this network
 * now (the protocol's gates, the same reading the borrow side's standing
 * lenders use) and whether the wallet already has one on the pair (one pair
 * carries one Auto-lend; setting it again would replace its terms), and,
 * for a stopped one, the limits it still records (#4100).
 */
import type { PublicClient } from 'viem';
import { readIntentGates } from '../offers/intents';
import { FIRST_SLOT, fillPosture, readIntent, type FillPosture, type IntentRecord } from './autoLend';

type Hex = `0x${string}`;

export interface LendChoiceFacts {
  posture: FillPosture;
  /** The wallet has an active Auto-lend in the slot a new setup takes. */
  has: boolean;
  /** #4100 — the record in that slot when it was set once and is stopped
   *  now: the protocol keeps a stopped Auto-lend's limits, so a new setup on
   *  the pair can open on them. null when the slot is running or was never
   *  set. */
  stopped: IntentRecord | null;
}

export async function readLendChoice(c: PublicClient, diamond: Hex, account: Hex, lending: Hex, collateral: Hex): Promise<LendChoiceFacts> {
  const blockNumber = await c.getBlockNumber();
  const [gates, intent] = await Promise.all([readIntentGates(c, diamond, blockNumber), readIntent(c, diamond, account, lending, collateral, FIRST_SLOT, blockNumber)]);
  return { posture: fillPosture(gates), has: intent.active, stopped: stoppedRecord(intent) };
}

/** #4100 — a record that was set once (`termsSetAt` is written by every set
 *  and kept by a stop) and is not running now; null otherwise. */
export function stoppedRecord(r: IntentRecord): IntentRecord | null {
  return !r.active && r.termsSetAt > 0n ? r : null;
}

/** Whether the Auto-lend option may be chosen, and why not. A posture that
 *  could not be read leaves it open: the review reads the gates again and
 *  refuses there with the reason. */
export function autoLendOption(facts: LendChoiceFacts | null): 'open' | 'has' | 'halted' | 'off' {
  if (facts === null) return 'open';
  if (facts.has) return 'has';
  if (facts.posture === 'halted' || facts.posture === 'off') return facts.posture;
  return 'open';
}
