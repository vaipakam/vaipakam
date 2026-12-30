import { describe, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError } from 'viem';
import { copy } from '../../content/copy';
import { ownRenterRecord, renterRecordRow } from './renterRecord';

const NFT = '0x1111111111111111111111111111111111111111' as const;
const own = (answer: () => unknown) => {
  const readContract = vi.fn(async () => answer());
  return { readContract, client: { read: (async (fn: (c: unknown) => Promise<unknown>) => ({ value: await fn({ readContract }) })) as never } };
};

describe('whether other apps can see the renter (#5062)', () => {
  it('reads the collection’s own answer for a single NFT', async () => {
    const yes = own(() => true);
    expect(await ownRenterRecord(yes.client, NFT, 'erc721')).toBe('kept');
    expect(yes.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: NFT, functionName: 'supportsInterface', args: ['0xad092b5c'] }));
    expect(await ownRenterRecord(own(() => false).client, NFT, 'erc721')).toBe('none');
  });
  it('takes a refusal as no, and a failed read as not checked', async () => {
    const refuse = () => {
      throw new BaseError('refused', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'supportsInterface' }) });
    };
    expect(await ownRenterRecord(own(refuse).client, NFT, 'erc721')).toBe('none');
    const down = () => {
      throw new Error('no answer');
    };
    expect(await ownRenterRecord(own(down).client, NFT, 'erc721')).toBe('unknown');
  });
  it('asks nothing for an ERC-1155: the vault never copies a renter there', async () => {
    const o = own(() => true);
    expect(await ownRenterRecord(o.client, NFT, 'erc1155')).toBe('none');
    expect(o.readContract).not.toHaveBeenCalled();
  });
  it('has a line of its own for each answer and each side, bound to nothing', () => {
    const text = (k: string) => (copy.renterRecord as Record<string, { text: string }>)[k.split('.')[1]!]!.text;
    const lines = (['renter', 'owner'] as const).flatMap((who) =>
      (['kept', 'none', 'unknown'] as const).map((r) => {
        const row = renterRecordRow(r, who, { text: text as never });
        expect(row.binding).toBe(false);
        return (row.value as { text: string }).text;
      }),
    );
    expect(new Set(lines).size).toBe(6);
  });
});
