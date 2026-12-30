/**
 * A dry run of several calls in a row, each seeing what the ones before it
 * did (`eth_simulateV1`), as one wallet. An action that starts with another
 * transaction (an NFT's send to the vault, then the offer that sets it
 * aside) can be judged whole before the first prompt: a dry run of the
 * action alone would stop at the token that has not arrived yet, and say
 * nothing about the checks after it.
 *
 * Nothing is sent and nothing on chain changes. A node that does not offer
 * the method is an unread check, never a verdict.
 */
import type { Abi, Log, PublicClient } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import { askAfter } from './simulate';

type Hex = `0x${string}`;

export interface StepCall {
  to: Hex;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

export type StepsAnswer =
  | { kind: 'passes'; logs: readonly (readonly Log[])[] }
  /** The first call that was refused, by its place in the list. */
  | { kind: 'reverted'; step: number; error: unknown }
  | { kind: 'unreadable'; reason: string };

/** Judges simulated results: the first failure is the answer, since the
 *  calls after it ran against a state it never reached. */
export function judgeSteps(results: readonly { status: 'success' | 'failure'; error?: unknown; logs?: unknown }[], expected: number): StepsAnswer {
  if (results.length < expected) return { kind: 'unreadable', reason: 'the node answered fewer steps than it was asked' };
  for (let i = 0; i < expected; i++) {
    const r = results[i]!;
    if (r.status !== 'success') return { kind: 'reverted', step: i, error: r.error ?? new Error('the step was refused without a reason') };
  }
  return { kind: 'passes', logs: results.slice(0, expected).map((r) => (r.logs ?? []) as readonly Log[]) };
}

export async function simulateSteps(own: Pick<OwnStateClient, 'sources' | 'account'>, calls: readonly StepCall[], opts: { since?: bigint | null; blockNumber?: bigint } = {}): Promise<StepsAnswer> {
  const asked = await askAfter(own, opts.since ?? opts.blockNumber ?? null, async (c: PublicClient, head) => {
    const block = opts.blockNumber ?? head;
    const { results } = await c.simulateCalls({ account: own.account, calls: calls as never, ...(block === undefined ? {} : { blockNumber: block }) });
    return results as readonly { status: 'success' | 'failure'; error?: unknown; logs?: unknown }[];
  });
  if (asked.kind === 'unreadable') return asked;
  // The method reports a refused call in its results; a revert of the
  // request itself names no step, so it judges none.
  if (asked.kind === 'reverted') return { kind: 'unreadable', reason: 'the node refused the check' };
  return judgeSteps(asked.value, calls.length);
}
