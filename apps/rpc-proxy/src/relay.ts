/**
 * The passkey relay route (#4216): `POST /bundler/<route>/<chainId>`.
 *
 * A passkey account's signed step goes to a relay service through here, so
 * the service's key stays on the server and the service sees this Worker's
 * address, not the user's. What a request goes through, in order:
 *
 *   1. The path names a relay route and a chain the proxy serves (404).
 *   2. The page's `Origin` is listed for this route (403). The list is its
 *      own (`PASSKEY_RELAY_ORIGIN`), because a send spends the relay plan. A
 *      preflight is answered here.
 *   3. The caller's slot is taken from this route's own budget (429 / 503).
 *   4. The body is read up to the cap (413) and parsed (400). One call only.
 *   5. The method and the operation are checked against
 *      `@vaipakam/lib/passkeyRelayPolicy`; a refusal is answered as that
 *      call's JSON-RPC error and nothing is forwarded.
 *   6. The service's URL is read from its secret. With no secret the route is
 *      off: 503 `relay-not-configured`.
 *   7. The service's chain is confirmed once per isolate (502).
 *   8. The call goes upstream once, under a fresh id. It is never retried
 *      here: the app moves to its next relay, and then to the way any
 *      ordinary wallet can send the signed step.
 *
 * The Worker cannot change what a step does: the account's signature covers
 * the calls, the fee caps and the time limit. No operation is logged.
 */
import { isListedOrigin } from '@vaipakam/lib/originAllowList';
import {
  PASSKEY_RELAY_MAX_BODY_BYTES,
  PASSKEY_RELAY_MAX_UPSTREAM_BYTES,
  checkRelayCall,
  passkeyRelaySecret,
  relayResult,
  type PasskeyRelayMethod,
} from '@vaipakam/lib/passkeyRelayPolicy';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import type { Env } from './env';
import { confirmChain, corsHeaders, json, parseCall, passOn, postUpstream, preflight, reply, upstreamUrl, urlFragments } from './upstream';

const RELAY_ROUTE = /^\/bundler\/([a-z0-9-]{1,32})\/(\d{1,10})$/;

export function isRelayPath(pathname: string): boolean {
  return pathname.startsWith('/bundler/');
}

/** Handle one relay request. `upstreamFetch` is the test seam. */
export async function handleRelay(req: Request, env: Env, upstreamFetch: typeof fetch = fetch): Promise<Response> {
  const route = RELAY_ROUTE.exec(new URL(req.url).pathname);
  const chainId = Number(route?.[2]);
  const secretName = route ? passkeyRelaySecret(route[1], chainId) : null;
  if (secretName === null) return json({ error: 'not-found' }, 404);

  const origin = req.headers.get('Origin');
  if (!isListedOrigin(origin, env.PASSKEY_RELAY_ORIGIN)) return json({ error: 'origin-not-allowed' }, 403);
  const cors = corsHeaders(origin as string);
  if (req.method === 'OPTIONS') return preflight(cors);
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405, { ...cors, allow: 'POST, OPTIONS' });

  const refused = slotRefusalStatus(await takeCallerSlot(req, env.PASSKEY_RELAY_RATELIMIT));
  if (refused) return json({ error: refused.error }, refused.status, cors);

  const body = await readJsonBody(req, PASSKEY_RELAY_MAX_BODY_BYTES);
  if (!body.ok) return json({ error: body.error }, body.status, cors);
  if (Array.isArray(body.value)) return json(reply(null, { code: -32600, message: 'one call at a time' }), 400, cors);
  const call = parseCall(body.value);
  if ('refusal' in call) return json(call.refusal, 200, cors);
  const check = checkRelayCall(call.method, call.params);
  if (!check.ok) return json(reply(call.id, { code: check.code, message: check.message }), 200, cors);

  const url = await upstreamUrl(env, secretName);
  if (url === null) return json({ error: 'relay-not-configured' }, 503, cors);
  const identity = await confirmChain(url, chainId, upstreamFetch, PASSKEY_RELAY_MAX_UPSTREAM_BYTES);
  if (!identity.ok) {
    return json({ error: identity.reason === 'mismatch' ? 'upstream-chain-mismatch' : 'upstream-unavailable' }, 502, cors);
  }

  const answer = await postUpstream(
    url,
    { jsonrpc: '2.0', id: 1, method: call.method, params: call.params },
    chainId,
    upstreamFetch,
    PASSKEY_RELAY_MAX_UPSTREAM_BYTES,
  );
  if (!answer.ok || typeof answer.value !== 'object' || answer.value === null) return json({ error: 'upstream-unavailable' }, 502, cors);
  const upstream = answer.value as Record<string, unknown>;
  if (typeof upstream.error === 'object' && upstream.error !== null) return json(passOn(call.id, upstream, urlFragments(url)), 200, cors);
  const result = relayResult(call.method as PasskeyRelayMethod, upstream.result);
  if (result === null) return json(reply(call.id, { code: -32603, message: 'the relay gave no usable answer' }), 200, cors);
  return json({ jsonrpc: '2.0', id: call.id, result }, 200, cors);
}
