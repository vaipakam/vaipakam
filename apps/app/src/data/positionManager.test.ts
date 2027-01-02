/** #5123 — who may act on a position is who manages its holder. */
import { describe, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

// The token's owner is the deployment record's PositionNFT's to answer; here
// it is the stubbed client's `ownerOf`.
vi.mock('../contracts/positionNft', async (real) => {
  const owner = (c: PublicClient, _d: string, id: bigint) =>
    c.readContract({ address: '0x', abi: [], functionName: 'ownerOf', args: [id] } as never);
  return { ...(await real<object>()), readPositionOwnerOn: owner, readPositionHolderOn: owner };
});

import { positionRight, positionRole, readAccountManager } from './positionManager';
import { assertPositionManagedLive, assertPositionNftHeldLive } from '../contracts/preflights';
import { probeClaim } from './claimables';
import type { PositionLoan } from './hooks';
import { copy } from '../content/copy';

const D = '0xd1a0000000000000000000000000000000000001' as const;
const OLD = '0x00000000000000000000000000000000000000A1' as const;
const NEW = '0x00000000000000000000000000000000000000b2' as const;
const LENDER = '0x00000000000000000000000000000000000000c3' as const;

/** OLD was moved to NEW; everyone else manages itself. */
function client(answers: Record<string, unknown> = {}): PublicClient {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      if (functionName in answers) {
        const a = answers[functionName];
        if (a instanceof Error) throw a;
        return a;
      }
      if (functionName === 'ownerOf') return OLD;
      if (functionName === 'protectionManagerOf') return args[0] === OLD ? NEW : args[0];
      throw new Error(`unexpected ${functionName}`);
    },
  } as unknown as PublicClient;
}

describe('the right a wallet has on a position', () => {
  it('is its own, a managed one, a replaced one, or none', () => {
    expect(positionRight(LENDER, LENDER, LENDER.toUpperCase().replace('0X', '0x'))).toBe('own');
    expect(positionRight(OLD, NEW, NEW)).toBe('managed');
    expect(positionRight(OLD, NEW, OLD)).toBe('replaced');
    expect(positionRight(OLD, NEW, LENDER)).toBe('none');
    expect(positionRight('burned', undefined, OLD)).toBe('none');
    expect(positionRight(OLD, NEW, undefined)).toBe('none');
  });

  it('gives the new wallet the account’s side and the old wallet none', () => {
    const p = { borrowerOwner: OLD, borrowerManager: NEW, lenderOwner: LENDER, lenderManager: LENDER };
    expect(positionRole(p, NEW)).toEqual({ role: 'borrower', actingFor: OLD, replacedBy: null });
    expect(positionRole(p, OLD)).toEqual({ role: 'viewer', actingFor: null, replacedBy: NEW });
    expect(positionRole(p, LENDER)).toEqual({ role: 'lender', actingFor: null, replacedBy: null });
  });

  it('moves to the lender side once the borrower side is closed', () => {
    const p = { borrowerOwner: 'burned', borrowerManager: undefined, lenderOwner: OLD, lenderManager: NEW };
    expect(positionRole(p, NEW)).toEqual({ role: 'lender', actingFor: OLD, replacedBy: null });
  });
});

describe('reading the manager', () => {
  it('is the account itself where the Diamond has no such read', async () => {
    const missing = new ContractFunctionRevertedError({
      abi: DIAMOND_ABI_VIEM,
      data: '0xa9ad62f8',
      functionName: 'protectionManagerOf',
    });
    // As viem raises it: the revert inside a call error.
    const err = new BaseError('call failed', { cause: missing });
    await expect(readAccountManager(client({ protectionManagerOf: err }), D, OLD)).resolves.toBe(OLD);
  });
  it('is unknown, never the account, when the read fails', async () => {
    await expect(readAccountManager(client({ protectionManagerOf: new Error('timeout') }), D, OLD)).rejects.toThrow();
  });
});

describe('the live gates before a signature', () => {
  const gate = (expectedOwner: `0x${string}`, c = client()) => ({
    publicClient: c,
    diamondAddress: D,
    tokenId: '7',
    expectedOwner,
  });
  it('lets the manager repay, and only the account itself take its own steps', async () => {
    await expect(assertPositionManagedLive(gate(NEW))).resolves.toBeUndefined();
    await expect(assertPositionNftHeldLive(gate(NEW))).rejects.toThrow(copy.errors.positionMoved);
  });
  it('names the manager to the replaced wallet on both', async () => {
    for (const f of [assertPositionManagedLive, assertPositionNftHeldLive]) {
      await expect(f(gate(OLD))).rejects.toThrow(copy.errors.accountManagedElsewhere(NEW));
    }
  });
  it('stops when the manager cannot be read', async () => {
    await expect(
      assertPositionManagedLive(gate(OLD, client({ protectionManagerOf: new Error('timeout') }))),
    ).rejects.toThrow(copy.errors.checkRetry);
  });
});

describe('a claim on a moved account’s loan', () => {
  const loan = { loanId: 1, role: 'lender', lenderTokenId: '7', borrowerTokenId: '8', assetType: 1, status: 'repaid' } as unknown as PositionLoan;
  const ZERO = `0x${'0'.repeat(40)}`;
  const paid = {
    getClaimParts: [],
    getParkedHeldLeg: [{ payer: ZERO }, 0n],
    getParkedLenderLeg: { payer: ZERO },
    getClaimable: { asset: LENDER, amount: 5n, claimed: false, assetType: 0n, heldForLender: 0n } };
  it('is the manager’s to collect, not the old wallet’s', async () => {
    expect((await probeClaim(client(paid), D, NEW.toLowerCase(), loan)).kind).toBe('claimable');
    expect((await probeClaim(client(paid), D, OLD.toLowerCase(), loan)).kind).toBe('none');
  });
  it('is unconfirmed when the manager cannot be read', async () => {
    const c = client({ ...paid, protectionManagerOf: new Error('timeout') });
    expect((await probeClaim(c, D, NEW.toLowerCase(), loan)).kind).toBe('unconfirmed');
  });
});
