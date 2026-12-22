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
import type { Abi, Address, Hex, PublicClient, WalletClient } from 'viem';
import { sameBounds } from './batchRead';
import { attemptGate, decisionOn, openAttempt, sendSessionOf } from './providers';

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
  if (!first) return body(ctx);

  const run = async (over: PublicClient): Promise<T> => body({ ...ctx, ...ctx.over!(sameBounds(ctx.client, over)) });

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

/** A call a pass sends. */
export interface AttemptCall {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args: readonly unknown[];
  value?: bigint;
}

type Bounded = Attemptable & { notAfterMs: number };

function write(on: Attemptable, call: AttemptCall): Promise<Hex> {
  return on.wallet.writeContract({ ...call, chain: undefined, account: on.wallet.account ?? null } as never) as Promise<Hex>;
}

/**
 * Send `call` as an attempt of its own. For a call the contract checks in full
 * and reverts, or one that does no harm when it is no longer needed: the gas
 * estimate is then the last check, and what the pass read before it only chose
 * or sized the call.
 */
export function sendChecked(ctx: Bounded, call: AttemptCall): Promise<Hex> {
  return withAttempt(ctx, { cutoffMs: ctx.notAfterMs }, (on) => write(on, call));
}

/** How far {@link sendSimulated} went. */
export type SimulatedSend =
  | { at: 'simulation'; err: unknown }
  | { at: 'idle'; result: unknown }
  | { at: 'send'; result: unknown; err: unknown }
  | { at: 'sent'; result: unknown; hash: Hex; client: PublicClient };

export interface SimulatedSendOptions<C> {
  /** Whether the simulation's result is worth a send. */
  worth?: (result: unknown) => boolean;
  /** Runs as the attempt opens, before its first read. */
  opening?: (on: C) => void;
  /** Runs the send, for a caller that names its subject around it. */
  around?: (send: () => Promise<Hex>) => Promise<Hex>;
}

/**
 * Simulate `call` and send it, on one provider. The simulation is the last
 * check: it is one decision, and `worth` reads its result. For a call that can
 * succeed while doing nothing, which a gas estimate cannot tell.
 *
 * Says how far it went and changes nothing else, since it can run twice: the
 * caller counts, logs and records from the answer.
 */
export function sendSimulated<C extends Bounded>(ctx: C, call: AttemptCall, o: SimulatedSendOptions<C> = {}): Promise<SimulatedSend> {
  return withAttempt(ctx, { cutoffMs: ctx.notAfterMs }, async (on): Promise<SimulatedSend> => {
    o.opening?.(on);
    let result: unknown;
    try {
      ({ result } = await decisionOf(on.client).simulateContract({ ...call, account: on.wallet.account! } as never));
    } catch (err) {
      return { at: 'simulation', err };
    }
    if (o.worth && !o.worth(result)) return { at: 'idle', result };
    const send = () => write(on, call);
    try {
      return { at: 'sent', result, hash: await (o.around ? o.around(send) : send()), client: on.client };
    } catch (err) {
      return { at: 'send', result, err };
    }
  });
}

/**
 * The head an attempt starts from. An attempt that ends in {@link gateOf}
 * reads it first, inside its own read phase, so the read cutoff that bounds
 * its other reads bounds this one too. Nothing outside an attempt.
 */
export async function openingHead(client: PublicClient): Promise<void> {
  if (sendSessionOf(client).attempt) await client.getBlockNumber({ cacheTime: 0 });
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

/**
 * One decision within the attempt: reads pinned to one block together, where
 * nothing outside the chain was asked before them. `client` itself when the
 * builder did not make it.
 */
export function decisionOf(client: PublicClient): PublicClient {
  const decision = decisionOn(client);
  return decision ? sameBounds(client, decision) : client;
}
