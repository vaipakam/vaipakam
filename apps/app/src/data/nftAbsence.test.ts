import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { classifyAbsence, readNftAbsence } from './nftAbsence';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;

const clientReturning = (impl: (args?: unknown) => Promise<unknown>) => {
  const readContract = vi.fn(impl);
  return { client: { readContract } as unknown as PublicClient, readContract };
};

describe('classifyAbsence', () => {
  it('calls an id at or below the highest ever allocated retired', () => {
    expect(classifyAbsence(1n, 5n)).toBe('retired');
    expect(classifyAbsence(5n, 5n)).toBe('retired');
  });

  it('calls an id above it never minted', () => {
    expect(classifyAbsence(6n, 5n)).toBe('never-minted');
  });

  it('calls every id never minted before the first allocation', () => {
    expect(classifyAbsence(1n, 0n)).toBe('never-minted');
  });

  it('calls an id at or below the network base never minted (#4365)', () => {
    const base = 84530000000000n;
    expect(classifyAbsence(base + 1n, base + 5n, base)).toBe('retired');
    expect(classifyAbsence(57n, base + 5n, base)).toBe('never-minted');
    expect(classifyAbsence(base, base + 5n, base)).toBe('never-minted');
    expect(classifyAbsence(base + 6n, base + 5n, base)).toBe('never-minted');
  });
});

describe('readNftAbsence', () => {
  it('reads the view at the block that established the absence', async () => {
    const { client, readContract } = clientReturning(async (args?: unknown) =>
      (args as { functionName: string }).functionName === 'positionTokenIdBase' ? 0n : 9n,
    );
    expect(await readNftAbsence(client, DIAMOND, 3n, 1234n)).toBe('retired');
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: 'highestTokenId', blockNumber: 1234n }),
    );
  });

  it('reads the base too, and numbers from 1 where it is not served', async () => {
    const { client } = clientReturning(async () => 9n);
    // base 9: id 3 is below the base, so it was never minted here.
    expect(await readNftAbsence(client, DIAMOND, 3n, 1n)).toBe('never-minted');
    const readContract = vi.fn(async (args: { functionName: string }) => {
      if (args.functionName === 'positionTokenIdBase') {
        throw new Error('execution reverted: FunctionDoesNotExist()');
      }
      return 9n;
    });
    const older = { readContract } as unknown as PublicClient;
    expect(await readNftAbsence(older, DIAMOND, 3n, 1n)).toBe('retired');
  });

  it('says the deployment cannot tell when the view is not served', async () => {
    const { client } = clientReturning(async () => {
      throw new Error('execution reverted: FunctionDoesNotExist()');
    });
    expect(await readNftAbsence(client, DIAMOND, 3n, 1n)).toBe('unrecorded');
  });

  it('says it could not check when the read fails for any other reason', async () => {
    const { client } = clientReturning(async () => {
      throw new Error('fetch failed');
    });
    expect(await readNftAbsence(client, DIAMOND, 3n, 1n)).toBe('unchecked');
  });
});
