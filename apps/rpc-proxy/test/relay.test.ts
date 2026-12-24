import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PASSKEY_ENTRY_POINT, PASSKEY_RELAY_MAX_BODY_BYTES } from '@vaipakam/lib/passkeyRelayPolicy';
import { _resetRpcIdentityCache } from '@vaipakam/lib/rpcIdentity';
import type { Env } from '../src/env';
import worker from '../src/index';
import { handleRelay } from '../src/relay';

const APP = 'https://alpha05.example';
const KEY = 'pk_live_abcdef0123456789';
const SERVICE = `https://relay.example.io/v2/84532/rpc?apikey=${KEY}`;
const HASH = `0x${'ab'.repeat(32)}`;
const GAS = { preVerificationGas: '0x1', verificationGasLimit: '0x2', callGasLimit: '0x3' };

const OP = {
  sender: `0x${'11'.repeat(20)}`,
  nonce: '0x0',
  callData: '0x1234',
  callGasLimit: '0x1',
  verificationGasLimit: '0x1',
  preVerificationGas: '0x1',
  maxFeePerGas: '0x1',
  maxPriorityFeePerGas: '0x0',
  signature: '0x01',
};
const send = (op: unknown = OP, entryPoint: unknown = PASSKEY_ENTRY_POINT) => ({ jsonrpc: '2.0', id: 7, method: 'eth_sendUserOperation', params: [op, entryPoint] });

/** A relay service answering eth_chainId with `chain`, and any other call
 *  with `answer`. */
function service(answer: object = { result: HASH }, chain = '0x14a34', status = 200) {
  const sent: { url: string; init: RequestInit; body: { id: number; method: string; params: unknown } }[] = [];
  const f = vi.fn(async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.method === 'eth_chainId') return Response.json({ jsonrpc: '2.0', id: body.id, result: chain });
    sent.push({ url: String(url), init: init as RequestInit, body });
    return Response.json({ jsonrpc: '2.0', id: body.id, ...answer }, { status });
  });
  return { fetch: f as unknown as typeof fetch, sent, calls: f };
}

function env(over: Partial<Env> = {}): Env {
  return {
    FRONTEND_ORIGIN: `${APP},https://other.example`,
    PASSKEY_RELAY_ORIGIN: APP,
    PASSKEY_RELAY_RATELIMIT: { limit: async () => ({ success: true }) },
    PASSKEY_RELAY_ONE_BASE_SEPOLIA: { get: async () => SERVICE },
    ...over,
  };
}

function post(body: unknown, opts: { path?: string; origin?: string; method?: string; raw?: string } = {}): Request {
  return new Request(`https://rpc.example${opts.path ?? '/bundler/one/84532'}`, {
    method: opts.method ?? 'POST',
    headers: { 'content-type': 'application/json', Origin: opts.origin ?? APP, 'CF-Connecting-IP': '203.0.113.9', 'X-Forwarded-For': '203.0.113.9' },
    body: opts.method === 'GET' || opts.method === 'OPTIONS' ? undefined : (opts.raw ?? JSON.stringify(body)),
  });
}

beforeEach(() => _resetRpcIdentityCache());
afterEach(() => vi.restoreAllMocks());

describe('the relay route: off, origin and budget', () => {
  it('is off without its secret, and says so', async () => {
    const s = service();
    for (const over of [{ PASSKEY_RELAY_ONE_BASE_SEPOLIA: undefined }, { PASSKEY_RELAY_ONE_BASE_SEPOLIA: { get: async () => '' } }]) {
      const res = await handleRelay(post(send()), env(over), s.fetch);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'relay-not-configured' });
    }
    // Another route's secret is not borrowed.
    expect((await handleRelay(post(send(), { path: '/bundler/two/84532' }), env(), s.fetch)).status).toBe(503);
    expect(s.calls).not.toHaveBeenCalled();
  });

  it('serves only its own route names and chains, and is reached through the Worker', async () => {
    for (const path of ['/bundler/three/84532', '/bundler/one/5', '/bundler/one', '/bundler/one/84532/x']) {
      expect((await handleRelay(post(send(), { path }), env())).status).toBe(404);
    }
    expect((await handleRelay(post(null, { method: 'GET' }), env())).status).toBe(405);
    const res = await worker.fetch(post(send()) as never, env({ PASSKEY_RELAY_ONE_BASE_SEPOLIA: undefined }), undefined as never);
    expect(await res.json()).toEqual({ error: 'relay-not-configured' });
  });

  it('refuses an origin the read route lists but this route does not', async () => {
    const res = await handleRelay(post(send(), { origin: 'https://other.example' }), env());
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect((await handleRelay(post(send()), env({ PASSKEY_RELAY_ORIGIN: undefined }))).status).toBe(403);
  });

  it('answers a preflight without a slot, and takes one slot a call from its own budget', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const e = env({ PASSKEY_RELAY_RATELIMIT: { limit } });
    expect((await handleRelay(post(null, { method: 'OPTIONS' }), e)).status).toBe(204);
    expect(limit).not.toHaveBeenCalled();
    expect((await handleRelay(post(send()), e)).status).toBe(429);
    expect(limit).toHaveBeenCalledTimes(1);
    expect((await handleRelay(post(send()), env({ PASSKEY_RELAY_RATELIMIT: undefined }))).status).toBe(503);
  });
});

describe('the relay route: what it forwards', () => {
  it('refuses a batch, an oversized body and one that is not JSON', async () => {
    expect((await handleRelay(post([send()]), env())).status).toBe(400);
    expect((await handleRelay(post(null, { raw: '{nope' }), env())).status).toBe(400);
    expect((await handleRelay(post(null, { raw: `"${'a'.repeat(PASSKEY_RELAY_MAX_BODY_BYTES)}"` }), env())).status).toBe(413);
  });

  it('forwards nothing outside the two methods and the closed operation shape', async () => {
    const s = service();
    const { signature: _s, ...unsigned } = OP;
    const refused: [unknown, number][] = [
      [{ ...send(), method: 'eth_sendRawTransaction' }, -32601],
      [{ ...send(), method: 'pm_sponsorUserOperation' }, -32601],
      [{ ...send(), params: [OP] }, -32602],
      [{ ...send(), params: [OP, PASSKEY_ENTRY_POINT, {}] }, -32602],
      [send(OP, `0x${'22'.repeat(20)}`), -32602],
      [send(unsigned), -32602],
      [send({ ...OP, paymaster: `0x${'22'.repeat(20)}` }), -32602],
      [send({ ...OP, factory: `0x${'22'.repeat(20)}` }), -32602],
      [send({ ...OP, callData: '0x123' }), -32602],
    ];
    for (const [body, code] of refused) {
      const res = await handleRelay(post(body), env(), s.fetch);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { error: { code: number } }).error.code).toBe(code);
    }
    expect(s.calls).not.toHaveBeenCalled();
  });

  it('forwards a send once, with nothing about the caller, and answers under the caller’s id', async () => {
    const s = service();
    const res = await handleRelay(post(send()), env(), s.fetch);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 7, result: HASH });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].url).toBe(SERVICE);
    expect(s.sent[0].body).toEqual({ jsonrpc: '2.0', id: 1, method: 'eth_sendUserOperation', params: [OP, PASSKEY_ENTRY_POINT] });
    expect(s.sent[0].init.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.stringify(s.calls.mock.calls)).not.toContain('203.0.113.9');
  });

  it('forwards an estimate for an account’s first step, and passes on only the three gas figures', async () => {
    const s = service({ result: { ...GAS, paymasterVerificationGasLimit: null, note: KEY } });
    const op = { ...OP, factory: `0x${'22'.repeat(20)}`, factoryData: '0x' };
    const res = await handleRelay(post({ ...send(op), method: 'eth_estimateUserOperationGas' }), env(), s.fetch);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 7, result: GAS });
  });
});

describe('the relay route: answers', () => {
  it('passes the service’s refusal on without its key', async () => {
    const s = service({ error: { code: -32500, message: `AA21 didn't pay prefund (${SERVICE})`, data: { url: SERVICE } } });
    const text = await (await handleRelay(post(send()), env(), s.fetch)).text();
    expect(text).toContain('AA21');
    expect(text).toContain('-32500');
    expect(text).not.toContain(KEY);
  });

  it('gives no result for an answer that is not the operation’s hash or the gas figures', async () => {
    for (const result of ['0x12', null, { hash: HASH }]) {
      const s = service({ result });
      expect(((await (await handleRelay(post(send()), env(), s.fetch)).json()) as { error: { code: number } }).error.code).toBe(-32603);
    }
  });

  it('forwards nothing to a service on another chain, and reports one that is down, never retrying a send', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const wrong = service({}, '0x1');
    const res = await handleRelay(post(send()), env(), wrong.fetch);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream-chain-mismatch' });
    expect(wrong.sent).toHaveLength(0);
    const down = service({}, '0x14a34', 500);
    expect((await handleRelay(post(send()), env(), down.fetch)).status).toBe(502);
    expect(down.sent).toHaveLength(1);
  });

  it('writes neither the key nor the step to the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await handleRelay(post(send()), env(), service({}, '0x14a34', 500).fetch);
    const text = JSON.stringify(log.mock.calls);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(OP.sender);
  });
});
