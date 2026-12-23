import { describe, expect, it, vi } from 'vitest';
import { createPublicClient, custom } from 'viem';
import { readNotBefore } from './readNotBefore';

describe('readNotBefore', () => {
  it('asks the node for the head, whatever head the client still holds', async () => {
    let head = 9n;
    const client = createPublicClient({ transport: custom({ request: async () => `0x${head.toString(16)}` }), cacheTime: 60_000 });
    expect(await client.getBlockNumber()).toBe(9n);
    head = 10n;
    const read = vi.fn(async (at: bigint) => at);
    expect(await readNotBefore(client, 10n, read)).toEqual({ value: 10n });
    expect(read).toHaveBeenCalledExactlyOnceWith(10n);
  });

  it('never reads below the block, and says so when no node reaches it', async () => {
    const read = vi.fn(async () => true);
    expect(await readNotBefore({ getBlockNumber: async () => 9n }, 10n, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('asks again when the head or the read fails', async () => {
    let n = 0;
    const getBlockNumber = async () => (n++ === 0 ? Promise.reject(new Error('down')) : 10n);
    const read = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(false);
    expect(await readNotBefore({ getBlockNumber }, 10n, read)).toEqual({ value: false });
  });
});
