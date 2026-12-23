import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { indexApi } from '../src/indexApi';

let server: Server;
async function serving(body: string, end: boolean) {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write(body);
    if (end) res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return indexApi(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { timeoutMs: 200 });
}
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

describe('what counts as an answer from the indexer', () => {
  it('a body that never completes is no answer', async () => {
    const api = await serving('{"chains":', false);
    await expect(api.health()).rejects.toMatchObject({ message: '/health/ingest: the indexer did not answer', answered: false });
  });

  it('a whole body that is not JSON is an answer that cannot be used', async () => {
    const api = await serving('<html>', true);
    await expect(api.health()).rejects.toMatchObject({ message: '/health/ingest: not JSON', answered: true });
  });
});
