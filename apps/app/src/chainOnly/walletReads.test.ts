// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPublicClient, custom, fallback } from 'viem';
import { mainnet } from 'viem/chains';
import { setWalletReadSource, walletFirst, walletReadChainId } from './walletReads';

function clientWith(publicAnswer: () => unknown) {
  const publicRequest = vi.fn(async () => publicAnswer());
  const client = createPublicClient({
    chain: mainnet,
    transport: fallback([walletFirst(1), custom({ request: publicRequest }, { retryCount: 0 })]),
  });
  return { client, publicRequest };
}

describe('the copy reads through the wallet first (#4431)', () => {
  afterEach(() => setWalletReadSource(null));

  it('reads from the public endpoint while no wallet is connected', async () => {
    const { client, publicRequest } = clientWith(() => '0x10');
    expect(await client.getBlockNumber({ cacheTime: 0 })).toBe(16n);
    expect(publicRequest).toHaveBeenCalled();
  });

  it('reads from the wallet when it is on the same chain, and never from the public endpoint', async () => {
    const wallet = { request: vi.fn(async () => '0x20') };
    setWalletReadSource({ provider: wallet, chainId: 1 });
    expect(walletReadChainId()).toBe(1);
    const { client, publicRequest } = clientWith(() => '0x10');
    expect(await client.getBlockNumber({ cacheTime: 0 })).toBe(32n);
    expect(wallet.request).toHaveBeenCalledWith({ method: 'eth_blockNumber', params: undefined });
    expect(publicRequest).not.toHaveBeenCalled();
  });

  it('reads from the public endpoint when the wallet is on another chain', async () => {
    const wallet = { request: vi.fn(async () => '0x20') };
    setWalletReadSource({ provider: wallet, chainId: 8453 });
    const { client } = clientWith(() => '0x10');
    expect(await client.getBlockNumber({ cacheTime: 0 })).toBe(16n);
    expect(wallet.request).not.toHaveBeenCalled();
  });

  it('never sends a signing method to the wallet through the read path', async () => {
    const wallet = { request: vi.fn(async () => '0xsig') };
    setWalletReadSource({ provider: wallet, chainId: 1 });
    const { client } = clientWith(() => {
      throw new Error('public refused');
    });
    await expect(
      client.request({ method: 'eth_sign' as never, params: ['0x0', '0x0'] as never }),
    ).rejects.toThrow();
    expect(wallet.request).not.toHaveBeenCalled();
  });

  it("takes the wallet's revert as the answer, without asking the public endpoint", async () => {
    const wallet = {
      request: vi.fn(async () => {
        throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' });
      }),
    };
    setWalletReadSource({ provider: wallet, chainId: 1 });
    const { client, publicRequest } = clientWith(() => '0x');
    await expect(client.call({ to: '0x0000000000000000000000000000000000000001', data: '0x' })).rejects.toThrow();
    expect(publicRequest).not.toHaveBeenCalled();
  });
});
