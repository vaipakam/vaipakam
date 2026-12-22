/**
 * attempt.ts — one judgement and the send it leads to, on one provider (#4921).
 *
 * The rule is in `providers.ts`. An attempt runs from the first read about its
 * subject to the signature, and its reads and its wallet are on one provider
 * of the network. A pass runs each one through {@link withAttempt}, and judges
 * what it is about to send through {@link gateOf}, opened after its last
 * outside input (a quote).
 *
 * A provider fault before the signature spends the whole attempt, whoever
 * caught the error. The attempt is then made once more from its first read on
 * the next provider, while there is still time to read; otherwise the next run
 * takes it. After the signature nothing is made again here: the send rules
 * (`publicSends.ts`) apply.
 */
import type { PublicClient, WalletClient } from 'viem';
import { sameBounds } from './batchRead';
import { attemptGate, openAttempt, sendSessionOf } from './providers';

/** What an attempt is made with: a client, its wallet, and the same over
 *  another client of the network ({@link KeeperContext.over}). */
export interface Attemptable {
  client: PublicClient;
  wallet: WalletClient;
  over?(client: PublicClient): { client: PublicClient; wallet: WalletClient };
}

export interface AttemptLimits {
  /** No attempt is made again at or after this: the run's read cutoff. */
  cutoffMs: number;
  /** The attempt ends in a gate, so it reads the head it starts from first. */
  gated: boolean;
}

/**
 * Run `body` as one attempt. It gets `ctx` with its client and wallet on the
 * attempt's provider, and must read and send only through that. A context that
 * is already in an attempt stays in it, and that attempt's own runner makes it
 * again; one the builder did not make (a test's) runs once, as it is.
 *
 * `body` can run twice, so nothing it does before its send may depend on
 * running once.
 */
export async function withAttempt<C extends Attemptable, T>(ctx: C, limits: AttemptLimits, body: (ctx: C) => Promise<T>): Promise<T> {
  const first = ctx.over ? openAttempt(ctx.client) : null;
  if (!first) {
    if (limits.gated && sendSessionOf(ctx.client).attempt) await ctx.client.getBlockNumber({ cacheTime: 0 });
    return body(ctx);
  }

  const run = async (over: PublicClient): Promise<T> => {
    const client = sameBounds(ctx.client, over);
    const bound = { ...ctx, ...ctx.over!(client) };
    if (limits.gated) await client.getBlockNumber({ cacheTime: 0 });
    return body(bound);
  };

  let ended: { value: T } | { error: unknown };
  try {
    ended = { value: await run(first.client) };
  } catch (error) {
    ended = { error };
  }
  const next = Date.now() < limits.cutoffMs ? first.next() : null;
  if (next) return run(next.client);
  if ('error' in ended) throw ended.error;
  return ended.value;
}

/**
 * The attempt's final gate: reads pinned to one block, on the attempt's
 * provider, never below a head the attempt already saw. `client` itself when
 * the builder did not make it.
 */
export function gateOf(client: PublicClient): PublicClient {
  const gate = attemptGate(client);
  return gate ? sameBounds(client, gate) : client;
}
