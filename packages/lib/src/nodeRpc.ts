/**
 * The JSON-RPC client the off-chain checkers share (#3919, #4430), and the
 * one rule for what a failure may say.
 *
 * A failure's words are always this repository's own. An outside service's
 * error text is read here once, to choose a category, and is never carried:
 * not in the message, not in a field, not as a cause. What a failure holds is
 * the read's name, our category, and a bounded number (the node's error code
 * or the HTTP status). So whatever a caller does with a failure (a public
 * status file, an alert, a stored record) it can only repeat our words.
 *
 * Categories, and what a caller does with each:
 *   transient  no-answer, rate-limited, try-later, not-yet-known: the node
 *              gave no answer to judge. Hold and ask again later.
 *   refused    state-gone (the block's state is pruned or not held),
 *              reverted (an `eth_call` that reverted), bad-answer (an answer
 *              this build cannot read), other.
 */

/**
 * An error whose message this repository wrote. Only these messages may leave
 * the process; {@link statedText} is how they do.
 */
export class StatedFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StatedFailure';
  }
}

/** The longest stack line that is read. The pattern's cost grows with the
 *  square of the line, so a longer line names no place. It is passed over
 *  whole: a cut line could end inside a place and name the wrong one. */
const FRAME_LINE_MAX = 300;
/** A stack line's file and line number. */
const FRAME_AT = /^\s*at .*?([\w.-]+:\d+):\d+\)?$/;

/**
 * What may be written about any thrown value. A {@link StatedFailure} says its
 * message. Anything else is named by its class and, when known, the line that
 * threw it: its message may quote the value it failed on (`BigInt('…')` and
 * `JSON.parse` both do), so it is not repeated.
 */
export function statedText(e: unknown): string {
  if (e instanceof StatedFailure) return (e.message.split('\n')[0] ?? '').slice(0, 300);
  if (!(e instanceof Error)) return 'unexpected failure';
  const kind = Object.getPrototypeOf(e)?.constructor?.name ?? 'Error';
  const head = `${e.name}: ${e.message}`;
  const frames = typeof e.stack === 'string' && e.stack.startsWith(head) ? e.stack.slice(head.length) : '';
  let at: string | undefined;
  for (const line of frames.split('\n')) {
    if (line.length > FRAME_LINE_MAX) continue;
    at = FRAME_AT.exec(line)?.[1];
    if (at) break;
  }
  return `unexpected ${kind}${at ? ` at ${at}` : ''}`;
}

const TRANSIENT = {
  'no-answer': 'the node did not answer',
  'rate-limited': "over the node's rate limit",
  'try-later': 'the node asked to try again later',
  'not-yet-known': 'not yet known to the node',
} as const;
const REFUSED = {
  'state-gone': 'the node does not hold the state of that block',
  reverted: 'the call reverted',
  'bad-answer': 'the answer is not in the expected form',
  other: 'the node refused the request',
} as const;

export type RpcFailureCategory = keyof typeof TRANSIENT | keyof typeof REFUSED;
export type RpcFailureKind = 'transient' | 'refused';

export interface RpcFailureParts {
  /** The node's error code. */
  code?: number | null;
  /** The HTTP status, when that is what failed. */
  http?: number;
  /** More in our own words. Never an outside service's text. */
  detail?: string;
  /** Revert data a refused `eth_call` carried. */
  data?: string;
}

/** An error code as a number of code size; anything else is no code. */
const boundedCode = (c: unknown): number | null => (typeof c === 'number' && Number.isInteger(c) && Math.abs(c) < 1_000_000 ? c : null);

export class RpcFailure extends StatedFailure {
  readonly kind: RpcFailureKind;
  readonly code: number | null;
  readonly data?: string;
  constructor(
    /** The read that failed: a method or function name. */
    readonly read: string,
    readonly category: RpcFailureCategory,
    private readonly parts: RpcFailureParts = {},
  ) {
    const code = boundedCode(parts.code);
    const says = parts.detail ?? { ...TRANSIENT, ...REFUSED }[category];
    const number = parts.http !== undefined ? ` (HTTP ${parts.http})` : code !== null ? ` (code ${code})` : '';
    super(`${read}: ${says}${number}`);
    this.name = 'RpcFailure';
    this.kind = category in TRANSIENT ? 'transient' : 'refused';
    this.code = code;
    if (parts.data !== undefined) this.data = parts.data;
  }

  /** The same failure, named by the contract read it happened in. */
  within(name: string): RpcFailure {
    return new RpcFailure(`${name}: ${this.read}`, this.category, this.parts);
  }
}

export interface Rpc {
  call<T>(method: string, params: unknown[]): Promise<T>;
}

/** True when the node says it does not hold the state of the asked-for block. */
export const stateGone = (e: unknown): boolean => e instanceof RpcFailure && e.category === 'state-gone';
/** True when an `eth_call` reverted (any other failure is the node's). */
export const reverted = (e: unknown): boolean => e instanceof RpcFailure && e.category === 'reverted';

/**
 * The category of a node's error answer. Its text is read here and goes no
 * further.
 *
 * A revert is decided first. Its text holds words the called contract chose,
 * so once an answer is a revert (code 3, revert data, or a node's own
 * "execution reverted") none of the wordings below may be looked for in it:
 * they are a node's words about itself.
 */
function categoryOf(code: number | null, text: string, data: string | undefined): RpcFailureCategory {
  if (code === 3 || (data !== undefined && data.length > 2) || /execution reverted|vm exception/i.test(text)) return 'reverted';
  if (code === -32005 || code === 429 || /rate limit|too many requests/i.test(text)) return 'rate-limited';
  if (/temporar|try again|timeout/i.test(text)) return 'try-later';
  if (
    /missing trie node|header not found|required historical state|historical state .*not available|state .*(not available|unavailable|pruned)|block .*not found|unknown block|beyond (the )?(current )?(state )?(history|reach)/i.test(
      text,
    )
  )
    return 'state-gone';
  if (/revert/i.test(text)) return 'reverted';
  return 'other';
}

export function jsonRpc(url: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): Rpc {
  const f = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let id = 0;
  return {
    async call<T>(method: string, params: unknown[]): Promise<T> {
      let res: Response;
      try {
        res = await f(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new RpcFailure(method, 'no-answer');
      }
      if (res.status === 429) throw new RpcFailure(method, 'rate-limited', { http: 429 });
      if (res.status >= 500) throw new RpcFailure(method, 'no-answer', { http: res.status });
      let body: { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } } | null;
      try {
        body = (await res.json()) as typeof body;
      } catch {
        throw new RpcFailure(method, res.ok ? 'no-answer' : 'other', { http: res.status, detail: 'the answer is not JSON' });
      }
      const error = body?.error;
      if (error) {
        const code = boundedCode(error.code);
        const data = typeof error.data === 'string' && /^0x[0-9a-f]*$/i.test(error.data) ? error.data : undefined;
        const category = categoryOf(code, typeof error.message === 'string' ? error.message : '', data);
        throw new RpcFailure(method, category, { code, ...(data === undefined ? {} : { data }) });
      }
      if (!res.ok) throw new RpcFailure(method, 'other', { http: res.status });
      if (!body || typeof body !== 'object') throw new RpcFailure(method, 'bad-answer');
      return body.result as T;
    },
  };
}

export const hex = (n: number | bigint): string => `0x${n.toString(16)}`;
export const num = (h: string | null | undefined): number => (h ? Number.parseInt(h, 16) : 0);
