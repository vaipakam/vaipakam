/**
 * The read-only JSON-RPC proxy (#1724): `POST /rpc/<chainId>`.
 *
 * What one request goes through, in order, and what each refusal is:
 *
 *   1. The route names a chain the proxy serves (404 otherwise).
 *   2. The page's `Origin` is listed (403 otherwise). A preflight is
 *      answered here, before any budget is spent.
 *   3. The caller's per-IP slot is taken (429, or 503 when the limiter is
 *      missing or failing: the shared rule in `@vaipakam/lib/rateLimit`).
 *   4. The body is read up to the cap (413) and parsed (400).
 *   5. Each call is checked against `@vaipakam/lib/rpcProxyPolicy`: its
 *      method and the shape of its params. A refused call gets its own
 *      JSON-RPC error; the rest still go.
 *   6. The calls that will go upstream are charged against the per-call
 *      budget by weight (429 / 503 as in step 3). A batch of fifty log
 *      scans costs far more than one block-number poll, so it is charged
 *      that way (#1283).
 *   7. The chain's upstream URL is read from its dedicated secret (503 when
 *      absent), and its chain id is confirmed once per isolate (502 when it
 *      answers for another chain, or cannot be asked).
 *   8. The allowed calls go upstream as one batch under fresh ids, and each
 *      answer is matched back to the caller's own id. The answer is read
 *      only up to a byte cap (502 `upstream-answer-too-large` past it).
 *
 * Every refusal at the HTTP level (4xx/5xx) is one the app's transport
 * treats as "this endpoint failed", so it moves on to its public fallback;
 * a per-call JSON-RPC error is answered in place.
 *
 * The upstream URL carries the provider key, so it is never written into a
 * response or a log. An upstream error's message is scrubbed of the URL's
 * parts and of anything URL- or credential-shaped before it is passed on,
 * and its `data` is passed on only when it is revert data (hex), which the
 * app needs to name a contract error.
 */
import { isListedOrigin } from '@vaipakam/lib/originAllowList';
import { slotRefusalStatus, takeCallerSlot, takeCallerSlots } from '@vaipakam/lib/rateLimit';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import {
  RPC_PROXY_CHAINS,
  RPC_PROXY_MAX_BATCH,
  RPC_PROXY_MAX_BODY_BYTES,
  RPC_PROXY_MAX_UPSTREAM_BYTES,
  RPC_PROXY_UNITS_PER_SLOT,
  checkRpcCall,
  rpcCallWeight,
} from '@vaipakam/lib/rpcProxyPolicy';
import type { Env } from './env';
import { confirmChain, corsHeaders, json, parseCall, passOn, postUpstream, preflight, reply, upstreamUrl, urlFragments, type RpcCall, type RpcReply } from './upstream';

const ROUTE = /^\/rpc\/(\d{1,10})$/;
/** Handle one request. `upstreamFetch` is the test seam. */
export async function handle(req: Request, env: Env, upstreamFetch: typeof fetch = fetch): Promise<Response> {
  const route = ROUTE.exec(new URL(req.url).pathname);
  if (!route) return json({ error: 'not-found' }, 404);

  const origin = req.headers.get('Origin');
  if (!isListedOrigin(origin, env.FRONTEND_ORIGIN)) return json({ error: 'origin-not-allowed' }, 403);
  const cors = corsHeaders(origin as string);

  if (req.method === 'OPTIONS') return preflight(cors);
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405, { ...cors, allow: 'POST, OPTIONS' });

  const chainId = Number(route[1]);
  const secretName = RPC_PROXY_CHAINS[chainId];
  if (!secretName) return json({ error: 'chain-not-served' }, 404, cors);

  const refused = slotRefusalStatus(await takeCallerSlot(req, env.RPC_CALLER_RATELIMIT));
  if (refused) return json({ error: refused.error }, refused.status, cors);

  const body = await readJsonBody(req, RPC_PROXY_MAX_BODY_BYTES);
  if (!body.ok) return json({ error: body.error }, body.status, cors);

  const isBatch = Array.isArray(body.value);
  const raw: unknown[] = isBatch ? (body.value as unknown[]) : [body.value];
  if (raw.length === 0 || raw.length > RPC_PROXY_MAX_BATCH) {
    return json(
      reply(null, { code: -32600, message: `a batch holds 1 to ${RPC_PROXY_MAX_BATCH} calls` }),
      400,
      cors,
    );
  }

  // Answer what can be answered here; collect the rest for one upstream batch.
  const replies: (RpcReply | undefined)[] = new Array(raw.length);
  const forward: { index: number; call: RpcCall }[] = [];
  raw.forEach((r, index) => {
    const call = parseCall(r);
    if ('refusal' in call) {
      replies[index] = call.refusal;
      return;
    }
    const check = checkRpcCall(call.method, call.params);
    if (!check.ok) {
      replies[index] = reply(call.id, { code: check.code, message: check.message });
      return;
    }
    if (call.method === 'eth_chainId') {
      // The route already says which chain this is, and the upstream is
      // confirmed to be that chain before anything is forwarded.
      replies[index] = { jsonrpc: '2.0', id: call.id, result: `0x${chainId.toString(16)}` };
      return;
    }
    forward.push({ index, call });
  });

  if (forward.length > 0) {
    // The per-call budget, charged by weight before anything is spent
    // upstream. Calls answered here (refusals, the chain id) cost nothing.
    const units = forward.reduce((sum, { call }) => sum + rpcCallWeight(call.method, call.params), 0);
    const overBudget = slotRefusalStatus(
      await takeCallerSlots(req, env.RPC_CALL_RATELIMIT, Math.ceil(units / RPC_PROXY_UNITS_PER_SLOT)),
    );
    if (overBudget) return json({ error: overBudget.error }, overBudget.status, cors);

    const url = await upstreamUrl(env, secretName);
    if (url === null) return json({ error: 'chain-not-configured' }, 503, cors);

    const identity = await confirmChain(url, chainId, upstreamFetch, RPC_PROXY_MAX_UPSTREAM_BYTES);
    if (!identity.ok) {
      return json({ error: identity.reason === 'mismatch' ? 'upstream-chain-mismatch' : 'upstream-unavailable' }, 502, cors);
    }

    // Fresh ids upstream: the caller's ids may repeat or collide, and the
    // position in this list is what maps an answer back.
    const answer = await postUpstream(
      url,
      forward.map(({ call }, i) => ({
        jsonrpc: '2.0',
        id: i,
        method: call.method,
        ...(call.params === undefined ? {} : { params: call.params }),
      })),
      chainId,
      upstreamFetch,
      RPC_PROXY_MAX_UPSTREAM_BYTES,
    );
    if (!answer.ok) {
      return json({ error: answer.failure === 'too-large' ? 'upstream-answer-too-large' : 'upstream-unavailable' }, 502, cors);
    }
    if (!Array.isArray(answer.value)) return json({ error: 'upstream-unavailable' }, 502, cors);

    const byId = new Map<number, unknown>();
    for (const a of answer.value) {
      const id = (a as { id?: unknown } | null)?.id;
      if (typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < forward.length) byId.set(id, a);
    }
    const fragments = urlFragments(url);
    forward.forEach(({ index, call }, i) => {
      const a = byId.get(i);
      replies[index] =
        a === undefined
          ? reply(call.id, { code: -32603, message: 'upstream returned no answer for this call' })
          : passOn(call.id, a, fragments);
    });
  }

  return json(isBatch ? replies : replies[0], 200, cors);
}
