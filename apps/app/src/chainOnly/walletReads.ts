/**
 * #4431 — the chain-only copy reads through the user's own wallet first.
 *
 * Ruling A: reads go to the wallet's provider, then to the keyless public
 * defaults. Any figure the copy puts into a transaction should come from
 * the wallet's provider, and the screen says when a public endpoint
 * answered instead (`ChainOnlyBanner`).
 *
 * Each chain's transport in the copy is `fallback([walletFirst(id), public])`,
 * with `stopStaleWalletAttempt` as the fallback's `shouldThrow`.
 * `walletFirst` answers through the connected wallet only while that wallet
 * is on the same chain and the method is a read; otherwise it throws a plain
 * error, which viem's fallback treats as "try the next transport". A real
 * answer from the wallet, including a revert, is final: viem does not fall
 * back on an execution error.
 */
import { custom, HttpRequestError, shouldThrow as viemShouldThrow, TimeoutError, type Transport } from 'viem';
import { copy } from '../content/copy';
import { isChainOnlyBuild, type BuildEnv } from '../lib/endpoints';
import { flowRefused } from './standingApprovals';

/** The part of an EIP-1193 provider the copy reads through. */
export interface ReadProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}

/**
 * Who the copy reads through: the wallet's provider, its chain and its
 * account. The account is part of the identity (Security, #4636 r3), so a
 * change of account alone is a new source and reads again, whatever order
 * the account watcher reports the change in.
 */
interface WalletReadSource {
  provider: ReadProvider;
  chainId: number;
  account: string;
}

let current: WalletReadSource | null = null;
/** Re-render listeners: the source changed, or a public endpoint answered. */
const listeners = new Set<() => void>();
/** Read-again listeners: every cached figure must be read afresh. */
const readAgainListeners = new Set<() => void>();
/**
 * Per chain, the methods a PUBLIC endpoint has answered since the last
 * read-again. Cleared when the read source changes (Security, #4636 r1):
 * the cache is reset at that moment, so every figure on screen after it
 * was read through the wallet unless this set says otherwise.
 */
const publicReads = new Map<number, Set<string>>();
/** A snapshot value for `useSyncExternalStore`, bumped on every change. */
let version = 0;

function changed(): void {
  version += 1;
  for (const l of listeners) l();
}

/** How many read-agains have happened: the routed screens are keyed on it. */
let generation = 0;

/** The read-again generation (`ReadSourceRemount` keys the screens on it). */
export function walletReadGeneration(): number {
  return generation;
}

/**
 * Module-level state made through `generationScoped` (Security's root rule
 * B on #4636): one value per read-again generation.
 */
export interface GenerationScoped<T> {
  /** The value for the current generation, made new on first use after a read-again. */
  get(): T;
  /**
   * Writes through `write` when no read-again happened since `atGeneration`
   * (captured with `walletReadGeneration()` before the request began), and
   * returns whether it wrote. A write from an older generation is dropped.
   */
  write(atGeneration: number, write: (value: T) => void): boolean;
}

/**
 * The ONE way code the chain-only copy can reach keeps module-level state
 * (`stateRule.test.ts` fails on any other, unless it is listed with the
 * reason it holds nothing read from the chain). The value is made by
 * `initial` again after every read-again, so nothing read before one is
 * handed out after it, and a request that began before one cannot write
 * its answer into the new value. The hosted app never reads again, so
 * there it is one value for the life of the tab.
 */
export function generationScoped<T>(initial: () => T): GenerationScoped<T> {
  let at = generation;
  let value = initial();
  const get = (): T => {
    if (at !== generation) {
      at = generation;
      value = initial();
    }
    return value;
  };
  return {
    get,
    write(atGeneration, write) {
      if (atGeneration !== generation) return false;
      write(get());
      return true;
    },
  };
}

/**
 * Drops every cached figure and every screen's own state: the caches
 * re-read, now through the current source, and the routed screens remount
 * (Security, #4636 r2), so no value read earlier survives in a form.
 *
 * The generation moves FIRST (Codex #4636 r12): a listener such as the
 * query cache's reset starts the replacement reads synchronously, and those
 * must already be in the new generation, so they take nothing from the
 * dropped generation's memos and are fenced and counted as new reads.
 * Listeners still run before the screens are told, so they see the old
 * screens mounted.
 */
export function readAgain(): void {
  publicReads.clear();
  generation += 1;
  for (const l of readAgainListeners) l();
  changed();
}

/** Sets (or clears) the wallet the copy reads through, then reads again. */
export function setWalletReadSource(source: WalletReadSource | null): void {
  const same =
    current?.provider === source?.provider &&
    current?.chainId === source?.chainId &&
    current?.account.toLowerCase() === source?.account.toLowerCase();
  current = source;
  if (same) return;
  readAgain();
}

/** Subscribes to read-again moments (the app resets its query cache). */
export function onReadAgain(listener: () => void): () => void {
  readAgainListeners.add(listener);
  return () => readAgainListeners.delete(listener);
}

/**
 * Wires a query cache to the read-again moment: every cached figure is
 * dropped and read again (Security, #4636 r1). A read still in flight from
 * before is cancelled with it, so its late answer is never written into
 * the new generation's cache (#4636 r3). Returns the unsubscribe.
 */
export function resetCacheOnReadAgain(cache: { resetQueries(): Promise<unknown> }): () => void {
  return onReadAgain(() => void cache.resetQueries());
}

/** For `useSyncExternalStore`: a value that changes with every change. */
export function walletReadVersion(): number {
  return version;
}

/** The methods a public endpoint answered on `chainId` since the last read-again. */
export function publicReadMethods(chainId: number): readonly string[] {
  return [...(publicReads.get(chainId) ?? [])].sort();
}

/**
 * Whether a failed request still carried something from the public
 * endpoint. A timeout, or an HTTP failure with no status (the request never
 * reached it), carried nothing; anything else (a JSON-RPC error such as a
 * revert, an HTTP status, an error this copy does not recognise) is counted,
 * since counting too much only adds to what is disclosed.
 */
function publicEndpointReplied(error: unknown): boolean {
  if (error instanceof TimeoutError) return false;
  if (error instanceof HttpRequestError) return error.status !== undefined;
  return true;
}

/**
 * The public endpoint transport, counted: each method it answers on
 * `chainId` is recorded until the next read-again.
 */
export function countedPublic(chainId: number, transport: Transport): Transport {
  return (config) => {
    const inner = transport(config);
    return {
      ...inner,
      request: (async (args: { method: string; params?: unknown }) => {
        // A request sent before a read-again belongs to the discarded
        // figures: its answer is not recorded against the new ones
        // (#4636 Codex r2).
        const sentIn = generation;
        const record = () => {
          if (sentIn !== generation) return;
          const seen = publicReads.get(chainId) ?? new Set<string>();
          if (seen.has(args.method)) return;
          seen.add(args.method);
          publicReads.set(chainId, seen);
          changed();
        };
        try {
          const result = await inner.request(args as never);
          record();
          return result;
        } catch (error) {
          // An error the endpoint answered with is an answer too (Codex
          // #4636 r5): some readers turn a revert into a figure (a zero),
          // so it counts like a result. Only a request that got no reply
          // at all is left out.
          if (publicEndpointReplied(error)) record();
          throw error;
        }
      }) as typeof inner.request,
    };
  };
}

/**
 * A read whose answer arrived after a read-again it was sent before
 * (Codex #4636 r4) and kept arriving late through every retry of the
 * fence below. Internal: the reader's own retry asks again.
 */
export class StaleGenerationRead extends Error {
  constructor(method: string) {
    super(`[chain-only] ${method} was sent before the last read-again; reading it again`);
    this.name = 'StaleGenerationRead';
  }
}

/**
 * The outermost layer of each chain's transport in the copy (Codex #4636
 * r4). viem shares one in-flight request among every caller asking the
 * same thing (its request dedupe and the block-number cache), above the
 * transport, keyed by the client, which outlives a read-again. So a reader
 * in the new generation could join a request sent before it, through the
 * dropped source, and take that answer without anything being asked
 * again. This fence never returns an answer that arrives in a later
 * generation than its request was sent in: it sends the request again,
 * now through the current source, so every joined caller gets an answer
 * read now (after a few read-agains in a row it gives up and throws). The
 * copy's client also keeps no block-number answer between calls
 * (`cacheTime: 0`, chain/wagmi.ts), so no completed answer crosses either.
 */
const STALE_READ_RETRIES = 3;

/**
 * The read-again generation each failed wallet attempt started in, keyed by
 * the error it raised (Codex #4636 r10 and r11). A wallet attempt that fails
 * for ANY reason (no wallet on the chain, a timeout, a provider error) in an
 * older generation than the current one belongs to the dropped source, and
 * must not go on to the public endpoint, whose answer would be counted
 * against the new figures. One rule for every kind of failure, applied at
 * the one moment viem moves on: `stopStaleWalletAttempt`.
 */
const walletAttemptGeneration = new WeakMap<object, number>();

function tagWalletAttempt(error: unknown, startedIn: number): unknown {
  const tagged = typeof error === 'object' && error !== null ? error : new Error(String(error));
  walletAttemptGeneration.set(tagged, startedIn);
  return tagged;
}

/**
 * The `shouldThrow` of the copy's wallet-then-public fallback. viem calls it
 * synchronously when the wallet attempt fails, in the same turn as it would
 * start the public request, so the generation it compares is the one that
 * request would be counted in. It stops a wallet attempt that started before
 * the last read-again (the fence above it asks again through the current
 * source), and otherwise keeps viem's own rule (a rejection or a revert is
 * final). viem wraps the transport's error, so the tag is looked for along
 * the error's causes.
 */
export function stopStaleWalletAttempt(error: Error): boolean {
  let e: unknown = error;
  for (let depth = 0; depth < 8 && typeof e === 'object' && e !== null; depth += 1) {
    const startedIn = walletAttemptGeneration.get(e);
    if (startedIn !== undefined && startedIn !== generation) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return viemShouldThrow(error);
}

export function generationFenced(transport: Transport): Transport {
  return (config) => {
    const inner = transport(config);
    return {
      ...inner,
      request: (async (args: { method: string; params?: unknown }) => {
        // Only a read is ever sent twice (Security P3 on #4636): any other
        // method passes through once, whatever the generation.
        if (!WALLET_READ_METHODS.has(args.method)) return inner.request(args as never);
        for (let attempt = 0; ; attempt += 1) {
          const sentIn = generation;
          let outcome: { ok: true; value: unknown } | { ok: false; error: unknown };
          try {
            outcome = { ok: true, value: await inner.request(args as never) };
          } catch (error) {
            outcome = { ok: false, error };
          }
          // A late answer OR a late failure belongs to the dropped
          // generation (Security P3 on #4636): either is asked again.
          if (sentIn === generation) {
            if (outcome.ok) return outcome.value;
            throw outcome.error;
          }
          if (attempt >= STALE_READ_RETRIES) throw new StaleGenerationRead(args.method);
        }
      }) as typeof inner.request,
    };
  };
}

/** The refusal of a send or signature whose figures were not all read through the wallet. */
export class FiguresNotFromWalletError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FiguresNotFromWalletError';
  }
}

/**
 * The refusal for a step started before the last read-again (Security,
 * #4636 r3). A kind of `FiguresNotFromWalletError`, so every caller that
 * handles that error handles this one the same way; named apart so the
 * allowance helpers can tell that a cleanup was stopped by the fence and
 * leave the approval visible on the new screen (`standingApprovals`).
 */
export class FlowReadAgainError extends FiguresNotFromWalletError {
  constructor(message: string) {
    super(message);
    this.name = 'FlowReadAgainError';
  }
}

/**
 * The read-again generation a user's step started in (Security, #4636 r3).
 * A distinct type so it can only come from `beginFlow`, never from a bare
 * number, and so every guard call and every send helper has to be handed
 * one: there is no default and no "current generation" fallback.
 */
export type ReadGeneration = { readonly generation: number; readonly __readGeneration: unique symbol };

/**
 * Called once where a user's step STARTS (the click or the submit), before
 * any await. The value is passed to every send in that step, so a step
 * whose figures were read before a read-again is refused at its next send
 * even when it was started on the old screen and continues after it.
 */
export function beginFlow(): ReadGeneration {
  // A fresh object per step (Codex #4636 r10): its identity is the step's,
  // so the approvals a step wrote can be found again when it is refused.
  return Object.freeze({ generation }) as ReadGeneration;
}

/**
 * #4431 (Security, #4636 r1 and r3) — called right before every transaction
 * and every typed-data signature, with the generation the user's step
 * started in. In the copy it refuses:
 *  - a step started before the last read-again (its figures were read
 *    from the source that was dropped);
 *  - unless the wallet is the read source on the signing chain;
 *  - when any figure on that chain was answered by a public endpoint since
 *    the cache was last reset.
 * So a figure put into a transaction was read through the wallet, in the
 * generation the step began in. The hosted app passes.
 */
export function assertFiguresReadThroughWallet(
  signer: { chain?: { id: number } | undefined } | undefined,
  flow: ReadGeneration,
  env: BuildEnv = import.meta.env,
): void {
  if (!isChainOnlyBuild(env)) return;
  if (flow.generation !== generation) {
    // The approvals this step wrote are left in force by the refusal: they
    // are recorded for the new screen, which reads them from the chain and
    // offers their removal (Codex #4636 r10).
    flowRefused(flow);
    throw new FlowReadAgainError(copy.chainOnlyCopy.figuresReadAgain);
  }
  const chainId = signer?.chain?.id;
  if (chainId === undefined || current?.chainId !== chainId) {
    throw new FiguresNotFromWalletError(copy.chainOnlyCopy.walletNotReading);
  }
  const methods = publicReadMethods(chainId);
  if (methods.length > 0) {
    throw new FiguresNotFromWalletError(copy.chainOnlyCopy.figuresFromPublic);
  }
}

/**
 * Runs one user step inside the flow it started in (Codex #4636 r13). A step
 * that begins after a read-again is refused at once, before any preflight
 * asks a node or the user anything. And when a step fails for any reason
 * after its generation has moved (a preflight such as the opening rule or
 * the Terms gate threw before the send-time check was reached), the
 * approvals the flow already sent are recorded for the new screen, exactly
 * as the send-time refusal records them. A failure in the generation the
 * step began in records nothing: that screen is still showing its own
 * warning, and the caller's cleanup runs on it.
 */
export async function runInFlow<T>(
  flow: ReadGeneration,
  step: () => Promise<T>,
  env: BuildEnv = import.meta.env,
): Promise<T> {
  if (!isChainOnlyBuild(env)) return step();
  if (flow.generation !== generation) {
    flowRefused(flow);
    throw new FlowReadAgainError(copy.chainOnlyCopy.figuresReadAgain);
  }
  try {
    return await step();
  } catch (error) {
    if (flow.generation !== generation) flowRefused(flow);
    throw error;
  }
}

/** The chain the connected wallet answers reads for, or null. */
export function walletReadChainId(): number | null {
  return current?.chainId ?? null;
}

/** For `useSyncExternalStore`: re-render when the read source or the public reads change. */
export function subscribeWalletReadSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** JSON-RPC methods the copy sends to the wallet: reads, never signing. */
export const WALLET_READ_METHODS: ReadonlySet<string> = new Set([
  'eth_blockNumber',
  'eth_call',
  'eth_chainId',
  'eth_estimateGas',
  'eth_feeHistory',
  'eth_gasPrice',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getCode',
  'eth_getLogs',
  'eth_getStorageAt',
  'eth_getTransactionByHash',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_maxPriorityFeePerGas',
]);

/** The error that sends a read on to the public endpoint. */
export class NoWalletReadSource extends Error {
  constructor(chainId: number, method: string) {
    super(`[chain-only] no wallet on chain ${chainId} for ${method}; reading from a public endpoint`);
    this.name = 'NoWalletReadSource';
  }
}

/**
 * How long a read may wait on the wallet before it goes to the public
 * endpoint (#4636 Codex r1): a provider that never answers would otherwise
 * hold the read, and any screen waiting on it, forever. The public answer
 * that follows is recorded like any other, so the screen says so and a
 * send refuses until the figures are read again through the wallet.
 */
export const WALLET_READ_TIMEOUT_MS = 15_000;

/** The error that sends an unanswered wallet read on to the public endpoint. */
export class WalletReadTimeout extends Error {
  constructor(chainId: number, method: string) {
    super(`[chain-only] the wallet did not answer ${method} on chain ${chainId} in time; reading from a public endpoint`);
    this.name = 'WalletReadTimeout';
  }
}

function withTimeout<T>(read: Promise<T>, chainId: number, method: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WalletReadTimeout(chainId, method)), WALLET_READ_TIMEOUT_MS);
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

/** The chains on which a public endpoint answered since the last read-again. */
export function publicReadChainIds(): readonly number[] {
  return [...publicReads.keys()].sort((x, y) => x - y);
}

/** A transport that reads through the connected wallet on `chainId` only. */
export function walletFirst(chainId: number): Transport {
  return custom(
    {
      request: async ({ method, params }: { method: string; params?: unknown }) => {
        // The generation this attempt starts in, tagged on whatever it
        // fails with, so the fallback does not carry a dropped source's
        // attempt on to the public endpoint (`stopStaleWalletAttempt`).
        const startedIn = generation;
        const source = current;
        if (!source || source.chainId !== chainId || !WALLET_READ_METHODS.has(method)) {
          throw tagWalletAttempt(new NoWalletReadSource(chainId, method), startedIn);
        }
        try {
          return await withTimeout(source.provider.request({ method, params }), chainId, method);
        } catch (error) {
          throw tagWalletAttempt(error, startedIn);
        }
      },
    },
    { key: 'wallet', name: 'Your wallet', retryCount: 0 },
  );
}
