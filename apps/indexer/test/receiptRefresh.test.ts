import { expect, test, vi } from 'vitest';
import { requestRefresh } from '../src/receiptRefresh';
import type { WorkerEnv } from '../src/env';

test('only recent verified receipts trigger a bounded scan with server-derived height', async () => {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response(null, {status: 202}));
  const limit = async () => ({ success: true });
  const env = {
    CHAIN_INGEST_VIA_DO: 'true', RPC_BASE_SEPOLIA: { get: async () => 'test' },
    RECEIPT_RATELIMIT: { limit }, RECEIPT_REPLAY: { limit },
    CHAIN_INGEST_DO: { get: () => ({ fetch }), idFromName: String },
  } as unknown as WorkerEnv;
  const req = new Request('https://example.org/refresh/84532/0x' + 'ab'.repeat(32) + '?target=999', {
    method: 'POST', headers: { Origin: 'https://alpha06.vaipakam.com', 'CF-Connecting-IP': '192.0.2.1' },
  });
  const lookup = async () => ({ number: 21n, timestamp: BigInt(Math.floor(Date.now()/1000)) });
  expect((await requestRefresh(req, env, async () => undefined)).status).toBe(400);
  expect((await requestRefresh(req, env, async () => ({number: 1n, timestamp: 1n}))).status).toBe(400);
  expect((await requestRefresh(req, {...env, RECEIPT_REPLAY: undefined}, lookup)).status).toBe(429);
  expect(fetch).not.toHaveBeenCalled();
  expect((await requestRefresh(req, env, lookup)).status).toBe(202);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({chainId:84532,targetBlock:'21'});
});
