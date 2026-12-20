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
  stopStaleWalletAttempt,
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
  const inner = fallback([walletFirst(chainId), countedPublic(chainId, publicTransport)], { shouldThrow: stopStaleWalletAttempt });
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

  it('asks again when the late request failed, so its error stays in the old generation', async () => {
    const pending: Array<(e: Error) => void> = [];
    const failing = custom({
      request: () => new Promise((_, reject) => pending.push(reject)),
    });
    const c = client(9103, failing, true);
    const before = c.getBlockNumber();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    setWalletReadSource({ provider: WALLET, chainId: 9103, account: ACCOUNT });
    const after = c.getBlockNumber();
    pending[0](new Error('endpoint down'));
    await expect(after).resolves.toBe(2n);
    await expect(before).resolves.toBe(2n);
  });

  it('never sends a method outside the read list twice', async () => {
    let calls = 0;
    const fenced = generationFenced(
      custom({
        request: async () => {
          calls += 1;
          setWalletReadSource({ provider: WALLET, chainId: 9104, account: `0x${String(calls).padStart(40, '0')}` });
          return '0xabc';
        },
      }),
    )({ chain: undefined, retryCount: 0 });
    await expect(fenced.request({ method: 'eth_sendRawTransaction', params: ['0x00'] })).resolves.toBe('0xabc');
    expect(calls).toBe(1);
  });

  it('a wallet attempt that fails after a read-again never reaches the public endpoint (Codex #4636 r10)', async () => {
    let publicCalls = 0;
    const pub = custom({
      request: async () => {
        publicCalls += 1;
        return '0x9';
      },
    });
    const c = client(9105, pub, true);
    // The old wallet holds the read, then rejects it after the account changes.
    const held: Array<(e: Error) => void> = [];
    const oldWallet = { request: () => new Promise((_, reject) => held.push(reject)) };
    setWalletReadSource({ provider: oldWallet, chainId: 9105, account: ACCOUNT });
    const before = c.getBlockNumber();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    setWalletReadSource({ provider: WALLET, chainId: 9105, account: `0x${'02'.repeat(20)}` });
    held[0](new Error('wallet gone'));
    await expect(before).resolves.toBe(2n);
    expect(publicCalls).toBe(0);
    expect(publicReadMethods(9105)).toEqual([]);
  });

  it('a read started with no wallet never reaches the public endpoint once a wallet connects (Codex #4636 r11)', async () => {
    let publicCalls = 0;
    const pub = custom({
      request: async () => {
        publicCalls += 1;
        return '0x9';
      },
    });
    const c = client(9106, pub, true);
    // No wallet: the attempt fails at once, and the wallet connects before
    // viem has moved on to the public endpoint.
    const before = c.getBlockNumber();
    setWalletReadSource({ provider: WALLET, chainId: 9106, account: ACCOUNT });
    await expect(before).resolves.toBe(2n);
    expect(publicCalls).toBe(0);
    expect(publicReadMethods(9106)).toEqual([]);
  });

  it('a read started with no wallet still reads publicly while no wallet connects', async () => {
    const pub = custom({ request: async () => '0x9' });
    const c = client(9107, pub, true);
    await expect(c.getBlockNumber()).resolves.toBe(9n);
    expect(publicReadMethods(9107)).toEqual(['eth_blockNumber']);
  });
});
