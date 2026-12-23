/**
 * How the shared wallet fixture opens a page (#4770), counted by the server
 * it opens it from: the caller's setup finishes before the first request,
 * and there is one page load, on the caller's path or on the root. No app
 * and no chain, so what is tested is the fixture alone.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, walletTest } from '@vaipakam/e2e-wallet';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const account = privateKeyToAccount(generatePrivateKey());

const test = walletTest<'visitor'>({
  chainId: 84532,
  rpcUrl: 'http://127.0.0.1:1',
  accountFor: () => account,
}).extend<{ asked: string[] }>({
  asked: async ({}, use) => use([]),
  baseURL: async ({ asked }, use) => {
    const server = createServer((req, res) => {
      if (req.url !== '/favicon.ico') asked.push(req.url ?? '');
      res.setHeader('content-type', 'text/html').end('<title>launch</title><p>open</p>');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  },
});

test('the setup step finishes before the page asks for anything, and the page loads once, on its path', async ({ launchWallet, asked }) => {
  let seenInSetup: string[] | undefined;
  const loads: string[] = [];
  const { page } = await launchWallet('visitor', {
    path: '/positions/7?view=all',
    beforeOpen: async (session) => {
      session.page.on('request', (r) => r.isNavigationRequest() && loads.push(new URL(r.url()).pathname));
      // Long enough for a page load that did not wait to be seen.
      await new Promise((r) => setTimeout(r, 500));
      seenInSetup = [...asked];
      expect(session.page.url()).toBe('about:blank');
    },
  });
  await page.waitForLoadState('load');
  expect(seenInSetup).toEqual([]);
  expect(asked).toEqual(['/positions/7?view=all']);
  expect(loads).toEqual(['/positions/7']);
});

test('with neither a path nor a setup step, the page loads once, on the root', async ({ launchWallet, asked }) => {
  const { page } = await launchWallet('visitor');
  await page.waitForLoadState('load');
  expect(asked).toEqual(['/']);
  expect(new URL(page.url()).pathname).toBe('/');
});

test('a setup step that fails fails the launch, and the page is never opened', async ({ launchWallet, asked }) => {
  const failing = launchWallet('visitor', { beforeOpen: () => Promise.reject(new Error('setup refused')) });
  await expect(failing).rejects.toThrow('setup refused');
  expect(asked).toEqual([]);
});
