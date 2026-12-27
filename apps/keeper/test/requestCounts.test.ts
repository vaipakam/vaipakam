/** The hourly line that says how many requests each network's providers got, and from which job. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { countedFetch, reportRequestCounts, requestCountLines, resetRequestCounts, underJob } from '../src/requestCounts';
import { parseProviderList, readClient, resetProviderHealth } from '../src/providers';
import { SubrequestBudgetExhausted } from '../src/subrequestBudget';

const URLS = 'https://one.invalid/SECRETKEY1 https://two.invalid/SECRETKEY2';
const HOUR = 3_600_000;
const ask = (method: string, f: typeof fetch) => f('https://one.invalid/SECRETKEY1', { method: 'POST', body: JSON.stringify({ id: 1, method }) });
const ok = (async () => Response.json({ jsonrpc: '2.0', id: 1, result: '0x1' })) as unknown as typeof fetch;

beforeEach(() => {
  resetRequestCounts();
  resetProviderHealth();
});
afterEach(() => vi.restoreAllMocks());

it('files a request under its network, provider, job and method', async () => {
  const [first, second] = [countedFetch(84532, 0, ok), countedFetch(84532, 1, ok)];
  await underJob('graceDefault', async () => {
    await ask('eth_call', first);
    await ask('eth_call', first);
    await ask('eth_getBlockByNumber', second);
  });
  await ask('eth_call', countedFetch(97, 'private-send', ok));
  const lines = requestCountLines(Date.now());
  expect(lines).toHaveLength(2);
  const base = lines.find((l) => l.includes('chain=84532'))!;
  expect(base).toContain('total=3');
  expect(base).toContain('provider 1 2');
  expect(base).toContain('provider 2 1');
  expect(base).toMatch(/graceDefault 3 \(eth_call 2, eth_getBlockByNumber 1\)/);
  // A request made outside every job is the tick's own.
  expect(lines.find((l) => l.includes('chain=97'))).toMatch(/private-send 1.*tick 1/);
});

it('keeps two jobs that run side by side apart', async () => {
  const f = countedFetch(84532, 0, (async (...a: Parameters<typeof fetch>) => {
    await new Promise((r) => setTimeout(r, 1));
    return ok(...a);
  }) as typeof fetch);
  await Promise.all([underJob('a', () => ask('eth_call', f)), underJob('b', async () => [await ask('eth_call', f), await ask('eth_call', f)])]);
  const [line] = requestCountLines(Date.now());
  expect(line).toMatch(/a 1 \(/);
  expect(line).toMatch(/b 2 \(/);
});

it('counts a request that failed on the way, and not one the keeper’s own budget refused', async () => {
  const lost = countedFetch(84532, 0, (async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch);
  const refused = countedFetch(84532, 0, (async () => {
    throw new SubrequestBudgetExhausted('budget');
  }) as unknown as typeof fetch);
  await expect(ask('eth_call', lost)).rejects.toThrow('fetch failed');
  await expect(ask('eth_call', refused)).rejects.toBeInstanceOf(SubrequestBudgetExhausted);
  expect(requestCountLines(Date.now())[0]).toContain('total=1');
});

it('counts a provider session’s repeats and network check, and never prints a URL', async () => {
  let n = 0;
  const fetchFn = (async (_u: string, init: RequestInit) => {
    const { id, method } = JSON.parse(String(init.body)) as { id: number; method: string };
    if (method === 'eth_chainId') return Response.json({ jsonrpc: '2.0', id, result: '0x14a34' });
    n += 1;
    return n === 1 ? new Response('busy', { status: 503 }) : Response.json({ jsonrpc: '2.0', id, result: '0x5' });
  }) as unknown as typeof fetch;
  const client = readClient(parseProviderList(84532, URLS)!, { fetchFn, retryCount: 1, retryDelay: 0 });
  await underJob('watcher', () => client.getBlockNumber({ cacheTime: 0 }));
  const [line] = requestCountLines(Date.now());
  expect(line).toMatch(/watcher 3 \(eth_blockNumber 2, eth_chainId 1\)/);
  expect(line).not.toMatch(/invalid|SECRET|http/);
});

it('reports once an hour, then starts again from nothing', async () => {
  const log = vi.fn();
  const t0 = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockReturnValue(t0);
  reportRequestCounts(log, t0);
  await ask('eth_call', countedFetch(84532, 0, ok));
  reportRequestCounts(log, t0 + HOUR - 1);
  expect(log).not.toHaveBeenCalled();
  reportRequestCounts(log, t0 + HOUR);
  expect(log).toHaveBeenCalledTimes(1);
  reportRequestCounts(log, t0 + 2 * HOUR);
  expect(log).toHaveBeenCalledTimes(1);
});
