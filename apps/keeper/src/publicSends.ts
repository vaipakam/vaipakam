/**
 * The send rules over a network's ordered providers (#4921).
 *
 * A signed transaction may reach the network through more than one provider,
 * and each provider answers for itself: one that never saw a send reports a
 * lower pending count, and "not found" from it proves nothing. Two rules keep
 * that from ever producing a second transaction or replacing the first:
 *
 *  - {@link broadcastPublic}: a broadcast a provider did not answer goes on to
 *    the next provider as the SAME signed bytes, never as a new signature. An
 *    answer that refuses the transaction ends it: the next provider is not
 *    asked for a different opinion.
 *  - {@link reofferPublic}: before a nonce is chosen, every earlier send the
 *    serving provider does not count and was never handed is handed to it, as
 *    the same bytes. From then the send's nonce is held for
 *    {@link FLOOR_TTL_MS}, so it is given up only when a provider that was
 *    handed the send has not counted it for that long.
 *
 * Public sends only. A private send's bytes are never recorded here, so they
 * are never handed to a public provider by these rules; `privateRebroadcast.ts`
 * decides that.
 *
 * The record lives in this process, like the queue's floor. With one provider
 * served, every send has been handed to it, nothing is offered again, and a
 * broadcast is one request.
 */
import { keccak256, parseTransaction, type Address, type Client, type Hex } from 'viem';
import { getTransactionCount, sendRawTransaction } from 'viem/actions';
import { getAction } from 'viem/utils';
import { classifyProviderError, sendSessionOf } from './providers';
import { isDefinitiveRejection } from './sendErrors';

/** How long a remembered nonce outranks the RPC's pending count. */
export const FLOOR_TTL_MS = 60_000;

/**
 * The nonce a send takes: the lowest at or above the pending count that no
 * recent send still holds. Each held nonce carries its own send time, so a
 * nonce that never went out (dropped, or never broadcast before a crash) is
 * refilled once ITS window has passed, while the sends behind it keep theirs
 * (Codex #3275 r7, r8). The in-memory floor and the private nonce record
 * both feed this one rule.
 */
export function chooseNonce(pending: number, held: ReadonlySet<number>): number {
  let nonce = pending;
  while (held.has(nonce)) nonce++;
  return nonce;
}

/** Kept sends per account before the mined ones are looked for and dropped. */
const PRUNE_AT = 32;

/** The answer of a node that already holds these very bytes. */
const ALREADY_KNOWN = /already known|known transaction/i;

type PublicSend = {
  readonly serialized: Hex;
  /** Providers handed the bytes, whatever they answered. */
  readonly offered: Set<number>;
  /** When a provider last took them, or may have. */
  atMs: number;
};

/**
 * Per `chain:account`: each public send that may still be unmined, by nonce.
 * A provider's pending count reaching a send says only that THAT provider has
 * it, so with more than one served it stays here until it is mined.
 */
const sends = new Map<string, Map<number, PublicSend>>();

function keyOf(chainId: number, address: Address): string {
  return `${chainId}:${address.toLowerCase()}`;
}

/** Test seam: forget every send. */
export function resetPublicSends(): void {
  sends.clear();
}

/** Drop a send whose nonce is given up, or taken on chain. */
export function forgetPublicSend(chainId: number, address: Address, nonce: number): void {
  sends.get(keyOf(chainId, address))?.delete(nonce);
}

/** The nonces of `address` at or above `mined` that a provider was handed within the window. */
export function recentPublicNonces(chainId: number, address: Address, mined: number, now: () => number = Date.now): number[] {
  return [...(sends.get(keyOf(chainId, address)) ?? [])].filter(([n, send]) => n >= mined && now() - send.atMs < FLOOR_TTL_MS).map(([n]) => n);
}

type PublicSender = {
  /** The client whose transport the builder made (`sendTransport`). */
  client: Pick<Client, 'transport'>;
  chainId: number;
  /**
   * The caller's last checks before signed bytes leave: deadline, epoch,
   * lease. Asked before every broadcast except a send's first, whose checks
   * the caller has just made.
   */
  guard: () => Promise<void>;
  now?: () => number;
};

const messageHas = (err: unknown, re: RegExp): boolean => {
  for (let e: unknown = err, i = 0; e && i < 8; e = (e as { cause?: unknown }).cause, i += 1) {
    if (re.test(String((e as { message?: unknown }).message ?? ''))) return true;
  }
  return false;
};

/** One broadcast, on the provider the session serves next. */
async function hand(client: PublicSender['client'], serialized: Hex, offered: Set<number>): Promise<Hex> {
  const span = sendSessionOf(client).hold();
  offered.add(span.position);
  try {
    // The client's own method when it carries one, as viem's actions do.
    return await getAction(client as Client, sendRawTransaction, 'sendRawTransaction')({ serializedTransaction: serialized });
  } finally {
    span.release();
  }
}

/**
 * Broadcast `serialized` through the network's providers and return its hash.
 *
 * A provider that did not answer (`classifyProviderError`) may still have
 * relayed the bytes. They go on to the next provider that has not had them,
 * if one serves. The error thrown is then the first that may have relayed:
 * a later provider's refusal says nothing about what the earlier one did, so
 * the nonce stays taken and the hash findable.
 */
export async function broadcastPublic(
  /** `address`: the sending account; undefined when the wallet names none, and the send is then not remembered. */
  opts: PublicSender & { address: Address | undefined; serialized: Hex },
): Promise<Hex> {
  const { client, chainId, address, serialized, guard, now = Date.now } = opts;
  const nonce = address === undefined ? undefined : nonceOf(serialized);
  const send: PublicSend = { serialized, offered: new Set(), atMs: now() };
  let settle = (_taken: boolean): void => {};
  if (address !== undefined && nonce !== undefined) {
    const key = keyOf(chainId, address);
    let mine = sends.get(key);
    if (!mine) sends.set(key, (mine = new Map()));
    const held = mine;
    const prior = held.get(nonce);
    held.set(nonce, send);
    settle = (taken) => {
      send.atMs = now();
      // Nothing left the process, or every provider refused: the nonce is
      // free, and an earlier send recorded there stands as it did.
      if (!taken && held.get(nonce) === send) {
        if (prior) held.set(nonce, prior);
        else held.delete(nonce);
      }
    };
  }

  let mayHaveRelayed: unknown;
  for (;;) {
    let err: unknown;
    try {
      const hash = await hand(client, serialized, send.offered);
      settle(true);
      return hash;
    } catch (e) {
      err = e;
    }
    if (mayHaveRelayed !== undefined && messageHas(err, ALREADY_KNOWN)) {
      settle(true);
      return keccak256(serialized);
    }
    if (mayHaveRelayed === undefined && !isDefinitiveRejection(err)) mayHaveRelayed = err;
    let another = classifyProviderError(err).kind !== 'answer' && !send.offered.has(sendSessionOf(client).position());
    if (another) {
      try {
        await guard();
      } catch {
        another = false;
      }
    }
    if (another) continue;
    settle(mayHaveRelayed !== undefined);
    throw mayHaveRelayed ?? err;
  }
}

/** The nonce signed into `serialized`; undefined when it does not parse. */
function nonceOf(serialized: Hex): number | undefined {
  try {
    // viem leaves a zero nonce out of a parsed transaction.
    return parseTransaction(serialized).nonce ?? 0;
  } catch {
    return undefined;
  }
}

/**
 * Hand every send of `address` at or above `pending` to the provider now
 * serving, unless it has had it, lowest nonce first, and return the nonces
 * handed over, whose window starts now. `pending` is that provider's own count.
 *
 * A refusal starts the window too: another provider may still hold the send,
 * and a refusal can mean it is already mined and this count lags. A provider
 * that does not answer throws, and the caller signs nothing: its count cannot
 * be trusted.
 */
export async function reofferPublic(opts: PublicSender & { address: Address; pending: number }): Promise<number[]> {
  const { client, chainId, address, pending, guard, now = Date.now } = opts;
  const mine = sends.get(keyOf(chainId, address));
  if (!mine) return [];
  await dropMined(opts, mine);
  const handed: number[] = [];
  for (const nonce of [...mine.keys()].sort((a, b) => a - b)) {
    const send = mine.get(nonce)!;
    if (nonce < pending || send.offered.has(sendSessionOf(client).position())) continue;
    await guard();
    const before = new Set(send.offered);
    try {
      await hand(client, send.serialized, send.offered);
    } catch (err) {
      if (classifyProviderError(err).kind !== 'answer') {
        // It may not have the send, so the next slot offers it again.
        send.offered.clear();
        for (const p of before) send.offered.add(p);
        throw err;
      }
    }
    send.atMs = now();
    handed.push(nonce);
  }
  return handed;
}

/**
 * Forget the sends that no longer matter. With one provider served, its
 * pending count reaching a send is enough: nobody else will be asked. With
 * more, only the mined count is, read once enough have gathered.
 */
async function dropMined({ client, address, pending }: PublicSender & { address: Address; pending: number }, mine: Map<number, PublicSend>): Promise<void> {
  let below = pending;
  if (sendSessionOf(client).served > 1) {
    if (mine.size < PRUNE_AT) return;
    below = await getTransactionCount(client as Client, { address, blockTag: 'latest' });
  }
  for (const nonce of [...mine.keys()]) if (nonce < below) mine.delete(nonce);
}

/**
 * The next nonce for an account whose sends all go through
 * {@link broadcastPublic} and outside the submission queue (the fee relayer):
 * the serving provider's pending count, past every send still held.
 */
export async function nextPublicNonce(opts: PublicSender & { address: Address; pending: number }): Promise<number> {
  const { chainId, address, pending, now = Date.now } = opts;
  await reofferPublic(opts);
  const held = new Set<number>();
  for (const [nonce, send] of sends.get(keyOf(chainId, address)) ?? []) {
    if (nonce < pending) continue;
    if (now() - send.atMs < FLOOR_TTL_MS) held.add(nonce);
    else forgetPublicSend(chainId, address, nonce);
  }
  return chooseNonce(pending, held);
}
