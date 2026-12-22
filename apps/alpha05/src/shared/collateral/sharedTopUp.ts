/**
 * #4534 — the shared top-up of a borrowing on alpha05: the lender's statement
 * (whether a loan's collateral may move to its borrower's other loans, and
 * the lowest health factor it may fall to that way) and the owner's own
 * setting. The rule and the read are the one in `@vaipakam/lib/sharedTopUpView`
 * the connected app uses too; this file adds alpha05's read rail, the owner's
 * protected record, the two calls and the receipt check.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { readSharedTopUpWith, type SharedTopUpState } from '@vaipakam/lib/sharedTopUpView';
import { refusalFromError } from '../eligibility/refusal';
import { answerOrNull } from '../reads/answer';
import { readProtection, type Protection } from '../protection/payout';

type Hex = `0x${string}`;

const DIAMOND = DIAMOND_ABI_VIEM as Abi;

export interface SharedTopUpRead {
  state: SharedTopUpState;
  /** The owner account's protected record, read for the owner's own
   *  screen only: null when the contract gave no answer, undefined when it
   *  was not read (not ready) or could not be read. */
  protection: Protection | null | undefined;
}

/** Every figure at one block, plus the owner's protected record. */
export async function readSharedTopUp(c: PublicClient, diamond: Hex, loanId: bigint): Promise<SharedTopUpRead> {
  const blockNumber = await c.getBlockNumber();
  const state = await readSharedTopUpWith(
    {
      read: <T,>(functionName: string, args: readonly unknown[] = []) =>
        c.readContract({ address: diamond, abi: DIAMOND, functionName, args, blockNumber }) as Promise<T>,
      blockTime: async () => (await c.getBlock({ blockNumber })).timestamp,
      isMissing: (e) => refusalFromError(e).code === 'FunctionDoesNotExist',
    },
    loanId,
  );
  if (state.kind !== 'ready') return { state, protection: undefined };
  let protection: Protection | null | undefined;
  try {
    protection = await answerOrNull(readProtection(c, diamond, state.view.owner, blockNumber));
  } catch {
    protection = undefined;
  }
  return { state, protection };
}

/** Turn the shared top-up on, or change its keep level (1e18). */
export function setSharedCall(borrowingId: bigint, keepHf: bigint) {
  return { abi: DIAMOND, functionName: 'setSharedTopUp' as const, args: [borrowingId, keepHf] as const };
}

/** Turn the shared top-up off and drop any change waiting. */
export function clearSharedCall(borrowingId: bigint) {
  return { abi: DIAMOND, functionName: 'clearSharedTopUp' as const, args: [borrowingId] as const };
}

/** What the transaction recorded for this borrowing, from its own logs:
 *  `set` (in force now), `queued` (waits the protection delay), `cleared`,
 *  or null when it recorded none. */
export function sharedOutcome(logs: readonly Log[], diamond: Hex, borrowingId: bigint): 'set' | 'queued' | 'cleared' | null {
  const mine = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()) as Log[];
  const events = parseEventLogs({ abi: DIAMOND, logs: mine, strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  let out: 'set' | 'queued' | 'cleared' | null = null;
  for (const e of events) {
    if (e.args?.borrowingId !== borrowingId) continue;
    if (e.eventName === 'SharedTopUpSet') out = 'set';
    else if (e.eventName === 'SharedTopUpChangeQueued') out = 'queued';
    else if (e.eventName === 'SharedTopUpCleared') out = 'cleared';
  }
  return out;
}
