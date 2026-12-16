/**
 * #4431 (Codex #4636 r4) — a read sent before a read-again never answers a
 * reader after it. viem shares in-flight requests (and the block-number
 * cache) above the transport, so a reader in the new generation can join a
 * request the dropped source is still answering. The generation fence
 * refuses that late answer, viem's retry asks again through the current
 * source, and nothing public is left counted against the new figures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPublicClient, custom, fallback } from 'viem';
import { mainnet } from 'viem/chains';
import {
  countedPublic,
  generationFenced,
  publicReadMethods,
  setWalletReadSource,
  walletFirst,
} from './walletReads';

const ACCOUNT = `0x${'01'.repeat(20)}`;

/** A public endpoint whose block-number answers are released by hand. */
function heldPublic() {
  const pending: Array<(v: string) => void> = [];
  const transport = custom({
    request: ({ method }: { method: string }) => {
      if (method !== 'eth_blockNumber') throw new Error(`unexpected ${method}`);
      return new Promise<string>((resolve) => pending.push(resolve));
    },
  });
  return { transport, pending };
}

function client(chainId: number, publicTransport: ReturnType<typeof custom>, fenced: boolean) {
  const inner = fallback([walletFirst(chainId), countedPublic(chainId, publicTransport)]);
  return createPublicClient({
    chain: { ...mainnet, id: chainId },
    transport: fenced ? generationFenced(inner) : inner,
    cacheTime: 0,
  });
}

const WALLET = { request: async ({ method }: { method: string }) => (method === 'eth_blockNumber' ? '0x2' : null) };

beforeEach(() => setWalletReadSource(null));
afterEach(() => {
  setWalletReadSource(null);
  vi.unstubAllEnvs();
});

describe('a read sent before a read-again (#4431, Codex #4636 r4)', () => {
  it('is asked again through the wallet for a reader that joined it', async () => {
    const pub = heldPublic();
    const c = client(9101, pub.transport, true);
    // No wallet yet: the read goes to the public endpoint and waits there.
    const before = c.getBlockNumber();
    await vi.waitFor(() => expect(pub.pending).toHaveLength(1));
    // The wallet connects: a read-again. A new reader asks the same thing.
    setWalletReadSource({ provider: WALLET, chainId: 9101, account: ACCOUNT });
    const after = c.getBlockNumber();
    // The public endpoint answers the old request late.
    pub.pending[0]('0x1');
    await expect(after).resolves.toBe(2n);
    await expect(before).resolves.toBe(2n);
    expect(publicReadMethods(9101)).toEqual([]);
  });

  it('without the fence, the new reader takes the public answer (the case it closes)', async () => {
    const pub = heldPublic();
    const c = client(9102, pub.transport, false);
    const before = c.getBlockNumber();
    await vi.waitFor(() => expect(pub.pending).toHaveLength(1));
    setWalletReadSource({ provider: WALLET, chainId: 9102, account: ACCOUNT });
    const after = c.getBlockNumber();
    pub.pending[0]('0x1');
    await expect(after).resolves.toBe(1n);
    await before;
    expect(publicReadMethods(9102)).toEqual([]);
  });
});
