/**
 * What both routes of the proxy do with a JSON-RPC call and the service
 * behind it: read a call's shape, find the service's URL in its secret, post
 * to it within a time and size bound, and pass an answer on with nothing of
 * that URL in it. Stated once so the read route (`proxy.ts`) and the passkey
 * relay route (`relay.ts`) cannot differ on how a key is kept.
 */
import { redactedError, redactSecrets } from '@vaipakam/lib/errorDescription';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { verifyRpcChainIdentity, type RpcIdentityVerdict } from '@vaipakam/lib/rpcIdentity';
import type { Env, SecretBinding } from './env';

/** How long one upstream request may take before it counts as failed. */
export const UPSTREAM_TIMEOUT_MS = 10_000;

const HEX_DATA = /^0x[0-9a-f]*$/i;
/** Parts of the upstream URL at least this long are scrubbed by value. */
const MIN_SCRUBBED_FRAGMENT = 8;
const MAX_MESSAGE = 500;

export type RpcId = string | number | null;

export interface RpcError {
  code: number;
  message: string;
  data?: string;
}

export type RpcReply = { jsonrpc: '2.0'; id: RpcId } & ({ result: unknown } | { error: RpcError });

/** A call that passed the shape check. */
export interface RpcCall {
  id: RpcId;
  method: string;
  params?: unknown;
}

export function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

export function reply(id: RpcId, error: RpcError): RpcReply {
  return { jsonrpc: '2.0', id, error };
}

function isRpcId(v: unknown): v is RpcId {
  return v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
}

/** A call's shape, or the reason it has none. A call without an `id` (a
 *  JSON-RPC notification) is refused: the proxy forwards reads, and a read
 *  whose answer nobody receives is only spend. */
export function parseCall(raw: unknown): RpcCall | { refusal: RpcReply } {
  const o = raw as Record<string, unknown> | null;
  const id = typeof o === 'object' && o !== null && isRpcId(o.id) ? o.id : null;
  if (
    typeof o !== 'object' ||
    o === null ||
    Array.isArray(o) ||
    o.jsonrpc !== '2.0' ||
    typeof o.method !== 'string' ||
    !('id' in o) ||
    !isRpcId(o.id)
  ) {
    return { refusal: reply(id, { code: -32600, message: 'invalid request' }) };
  }
  return { id: o.id, method: o.method, params: o.params };
}

/** An upstream URL from its dedicated secret, or `null` when the
 *  deployment has none: an absent binding, a read that fails, an empty
 *  value or one that is not an https URL all read as "not configured". */
export async function upstreamUrl(env: Env, secretName: string): Promise<string | null> {
  const binding = (env as Record<string, SecretBinding | undefined>)[secretName];
  if (!binding) return null;
  let value: string;
  try {
    value = (await binding.get()).trim();
  } catch (err) {
    console.error(`[rpc-proxy] ${secretName}: secret read failed`, redactedError(err));
    return null;
  }
  if (value === '') return null;
  try {
    if (new URL(value).protocol !== 'https:') throw new Error('not https');
  } catch {
    // Never the value itself: it is the key.
    console.error(`[rpc-proxy] ${secretName}: secret is not an https URL; treating it as not configured`);
    return null;
  }
  return value;
}

/** The pieces of the upstream URL a provider might echo in an error: host
 *  labels, path segments, query values, user info. */
export function urlFragments(url: string): string[] {
  const u = new URL(url);
  const parts = [
    ...u.hostname.split('.'),
    ...u.pathname.split('/'),
    ...[...u.searchParams.values()],
    u.username,
    u.password,
  ].map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  return [...new Set(parts.filter((p) => p.length >= MIN_SCRUBBED_FRAGMENT))];
}

function scrub(text: string, fragments: readonly string[]): string {
  let out = text;
  for (const f of fragments) out = out.split(f).join('<redacted>');
  return redactSecrets(out).slice(0, MAX_MESSAGE);
}

/** One upstream answer, rebuilt field by field under the caller's id. */
export function passOn(id: RpcId, upstream: unknown, fragments: readonly string[]): RpcReply {
  const o = upstream as Record<string, unknown>;
  if (typeof o.error === 'object' && o.error !== null) {
    const e = o.error as Record<string, unknown>;
    const error: RpcError = {
      code: typeof e.code === 'number' && Number.isInteger(e.code) ? e.code : -32603,
      message: typeof e.message === 'string' ? scrub(e.message, fragments) : 'upstream error',
    };
    if (typeof e.data === 'string' && HEX_DATA.test(e.data)) error.data = e.data;
    return reply(id, error);
  }
  if ('result' in o) return { jsonrpc: '2.0', id, result: o.result };
  return reply(id, { code: -32603, message: 'upstream answer had neither result nor error' });
}

/** Why an upstream request produced no answer to pass on. */
type UpstreamFailure = 'unavailable' | 'too-large';

/** POST a JSON-RPC body upstream; the parsed answer, or why there is none:
 *  `too-large` when the answer is over the byte cap (read no further than
 *  the cap), `unavailable` on any other failure (network, timeout,
 *  non-2xx, not JSON). */
export async function postUpstream(
  url: string,
  body: unknown,
  chainId: number,
  upstreamFetch: typeof fetch,
  maxBytes: number,
): Promise<{ ok: true; value: unknown } | { ok: false; failure: UpstreamFailure }> {
  const unavailable = { ok: false as const, failure: 'unavailable' as const };
  let res: Response;
  try {
    res = await upstreamFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    console.error(`[rpc-proxy] chain ${chainId}: upstream request failed`, redactedError(err));
    return unavailable;
  }
  if (!res.ok) {
    console.error(`[rpc-proxy] chain ${chainId}: upstream answered HTTP ${res.status}`);
    await res.body?.cancel().catch(() => {});
    return unavailable;
  }
  let read: Awaited<ReturnType<typeof readJsonBody>>;
  try {
    read = await readJsonBody(res, maxBytes);
  } catch (err) {
    // A stream that breaks mid-read (the timeout above fires on the body too).
    console.error(`[rpc-proxy] chain ${chainId}: upstream answer could not be read`, redactedError(err));
    return unavailable;
  }
  if (!read.ok) {
    if (read.status === 413) {
      console.error(`[rpc-proxy] chain ${chainId}: upstream answer is over ${maxBytes} bytes`);
      return { ok: false, failure: 'too-large' };
    }
    console.error(`[rpc-proxy] chain ${chainId}: upstream answer was not JSON`);
    return unavailable;
  }
  return { ok: true, value: read.value };
}

/** Confirm once per isolate that the service at `url` is on `chainId`. */
export function confirmChain(
  url: string,
  chainId: number,
  upstreamFetch: typeof fetch,
  maxBytes: number,
): Promise<RpcIdentityVerdict> {
  return verifyRpcChainIdentity(
    {
      getChainId: async () => {
        const answer = await postUpstream(url, { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }, chainId, upstreamFetch, maxBytes);
        const result = answer.ok ? (answer.value as { result?: unknown } | null)?.result : undefined;
        if (typeof result !== 'string') throw new Error('no chain id');
        return Number(BigInt(result));
      },
    },
    chainId,
    url,
    'rpc-proxy',
  );
}

/** The CORS headers for an allowed page, and the answer to its preflight. */
export function corsHeaders(origin: string): Record<string, string> {
  return { 'access-control-allow-origin': origin, vary: 'Origin' };
}

export function preflight(cors: Record<string, string>): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...cors,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600',
    },
  });
}
