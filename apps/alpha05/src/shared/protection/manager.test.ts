import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, type Abi } from 'viem';
import { ProtectedAccountFacetABI } from '@vaipakam/contracts/abis';
import { actingFor, managedBy, readManagerOf, readRetiredAccountsOf } from './manager';

type Hex = `0x${string}`;
const A = '0x00000000000000000000000000000000000000Aa' as Hex;
const B = '0x00000000000000000000000000000000000000bb' as Hex;
const D = '0x00000000000000000000000000000000000000d1' as Hex;
const client = (answer: () => unknown) => ({ readContract: async (q: { args: unknown[] }) => (expect(q.args).toEqual([A]), answer()) }) as never;

describe('which wallet acts for an account', () => {
  it('is the account’s own wallet until another one replaced it', () => {
    expect(actingFor(A, A.toLowerCase() as Hex, A)).toBe('self');
    expect(actingFor(A, B, B)).toBe('manager');
    expect(actingFor(A, B, A)).toBe('other');
    expect(actingFor(A, A, B)).toBe('other');
  });
  it('names the account a step is for only when that is not the reader', () => {
    expect(managedBy(A, B, B)).toBe(A);
    expect(managedBy(A, A, A)).toBeNull();
    expect(managedBy(A, B, A)).toBeNull();
    expect(managedBy(A, null, B)).toBeNull();
    expect(managedBy(null, B, B)).toBeNull();
  });
  it('lists the accounts a wallet manages', async () => {
    expect(await readRetiredAccountsOf(client(() => [B]), D, A)).toEqual([B]);
  });
  it('is not known while it could not be read', () => {
    expect(actingFor(A, null, A)).toBe('unread');
  });
  it('reads the protocol’s answer, and throws a source that failed', async () => {
    expect(await readManagerOf(client(() => B), D, A)).toBe(B);
    const revert = new ContractFunctionRevertedError({ abi: ProtectedAccountFacetABI as Abi, functionName: 'protectionManagerOf', data: '0x' });
    expect(await readManagerOf(client(() => { throw revert; }), D, A)).toBeNull();
    await expect(readManagerOf(client(() => { throw new Error('timeout'); }), D, A)).rejects.toThrow('timeout');
  });
});
