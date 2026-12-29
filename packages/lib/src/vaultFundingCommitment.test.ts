import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { concat, encodeAbiParameters, hashStruct, keccak256, toHex, type Address } from 'viem';
import lendingBalanceAbi from '../../contracts/src/abis/LendingBalanceFacet.json';
import refillAbi from '../../contracts/src/abis/ReserveRefillFacet.json';
import standingAbi from '../../contracts/src/abis/StandingInstructionFacet.json';
import { PROOF_SIG, signatureProofTypedData, vaultProof } from './offerPostCommitment';
import {
  KIND_LENDING_BALANCE,
  KIND_RESERVE,
  KIND_RESERVE_REFILL,
  LENDING_BALANCE_TYPES,
  NO_RENEWAL,
  RESERVE_PAYMENT,
  RESERVE_REFILL_TYPES,
  RESERVE_TYPES,
  lendingBalanceArgs,
  lendingBalanceCommitment,
  reserveArgs,
  reserveCommitment,
  reserveRefillArgs,
  reserveRefillCommitment,
} from './vaultFundingCommitment';

/** The Solidity type strings, read from the contract source so a change on
 *  either side fails here rather than at the vault. */
const SOL = readFileSync(
  fileURLToPath(new URL('../../../contracts/src/vault/LibVaultCommitmentTypes.sol', import.meta.url)),
  'utf8',
);
function solString(name: string): string {
  const m = SOL.match(new RegExp(`string internal constant ${name} =([\\s\\S]*?);`));
  if (!m) throw new Error(`no ${name} in LibVaultCommitmentTypes.sol`);
  return [...m[1]!.matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
}
function solKind(name: string): number {
  return Number(SOL.match(new RegExp(`uint8 internal constant ${name} = (\\d+);`))![1]);
}
type AbiFn = { type: string; name?: string; inputs?: { name: string; type: string }[] };
function inputs(abi: unknown, name: string): string[] {
  const list = (((abi as { abi?: unknown }).abi ?? abi) as AbiFn[]).find((e) => e.type === 'function' && e.name === name);
  if (!list?.inputs) throw new Error(`no ${name}`);
  return list.inputs.map((i) => i.name);
}

const VAULT = '0x1111111111111111111111111111111111111111' as Address;
const USDC = '0x2222222222222222222222222222222222222222' as Address;
const WINDOW = { nonce: 42n, deadline: 1_900_000_000n };

function typeString(primary: string, fields: readonly { name: string; type: string }[]): string {
  return `${primary}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;
}

describe('LendingBalance matches the contract', () => {
  it('type string and kind', () => {
    expect(typeString('LendingBalance', LENDING_BALANCE_TYPES.LendingBalance)).toBe(solString('LENDING_BALANCE_TYPE'));
    expect(KIND_LENDING_BALANCE).toBe(solKind('KIND_LENDING_BALANCE'));
  });

  it('the call takes the asset, the amount, the renewal terms and the proof, in that order', () => {
    expect(inputs(lendingBalanceAbi, 'addLendingBalance')).toEqual([
      'lendingAsset',
      'amount',
      'renewCeiling',
      'renewInterest',
      'renewUntil',
      'proof',
    ]);
    const add = { lendingAsset: USDC, amount: 5n, renewal: { ceiling: 9n, interest: true, until: 7n } };
    expect(lendingBalanceArgs(add)).toEqual([USDC, 5n, 9n, true, 7n]);
  });

  it('hashes as the vault rebuilds it: the type hash, then the words the facet encodes', () => {
    const c = lendingBalanceCommitment(
      { lendingAsset: USDC, amount: 1_000n, renewal: { ceiling: 3_000n, interest: true, until: 1_950_000_000n } },
      WINDOW,
    );
    const words = encodeAbiParameters(
      [
        { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' },
        { type: 'uint256' }, { type: 'uint256' }, { type: 'bool' }, { type: 'uint64' },
      ],
      [42n, 1_900_000_000n, USDC, 0n, 1_000n, 3_000n, true, 1_950_000_000n],
    );
    const expected = keccak256(concat([keccak256(toHex(solString('LENDING_BALANCE_TYPE'))), words]));
    expect(hashStruct({ data: c.message, primaryType: 'LendingBalance', types: LENDING_BALANCE_TYPES })).toBe(expected);
  });

  it('no renewal signs a zero ceiling, no interest and no end', () => {
    const c = lendingBalanceCommitment({ lendingAsset: USDC, amount: 1n, renewal: NO_RENEWAL }, WINDOW);
    expect(c.message).toMatchObject({ renewCeiling: 0n, renewInterest: false, renewUntil: 0n });
    expect(c.stake).toEqual({ asset: USDC, erc20: true, tokenId: 0n, amount: 1n });
  });
});

describe('Reserve matches the contract', () => {
  it('type string and kind', () => {
    expect(typeString('Reserve', RESERVE_TYPES.Reserve)).toBe(solString('RESERVE_TYPE'));
    expect(KIND_RESERVE).toBe(solKind('KIND_RESERVE'));
  });

  it('the call takes the borrowing, the loan, the kind, the amount and the proof', () => {
    expect(inputs(standingAbi, 'fundBorrowingReserve')).toEqual(['borrowingId', 'loanId', 'kind', 'amount', 'proof']);
    const fund = { asset: USDC, amount: 5n, borrowingId: 0n, loanId: 12n, kind: RESERVE_PAYMENT };
    expect(reserveArgs(fund)).toEqual([0n, 12n, 0, 5n]);
  });

  it('hashes as the vault rebuilds it', () => {
    const c = reserveCommitment({ asset: USDC, amount: 700n, borrowingId: 0n, loanId: 12n, kind: RESERVE_PAYMENT }, WINDOW);
    const words = encodeAbiParameters(
      [
        { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' },
        { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint8' },
      ],
      [42n, 1_900_000_000n, USDC, 0n, 700n, 0n, 12n, 0],
    );
    const expected = keccak256(concat([keccak256(toHex(solString('RESERVE_TYPE'))), words]));
    expect(hashStruct({ data: c.message, primaryType: 'Reserve', types: RESERVE_TYPES })).toBe(expected);
  });
});

describe('ReserveRefill matches the contract (#4534 step 3b)', () => {
  const rule = { triggerHf: 13n, targetHf: 16n, floor: 100n, maxPerRefill: 50n, maxPerWindow: 200n, endsAt: 1_950_000_000n };
  const set = { borrowingId: 7n, asset: USDC, rule };

  it('type string and kind', () => {
    expect(typeString('ReserveRefill', RESERVE_REFILL_TYPES.ReserveRefill)).toBe(solString('RESERVE_REFILL_TYPE'));
    expect(KIND_RESERVE_REFILL).toBe(solKind('KIND_RESERVE_REFILL'));
  });

  it('the call takes the borrowing, the rule in the struct order, and the proof', () => {
    expect(inputs(refillAbi, 'setRefillRule')).toEqual(['borrowingId', 'rule', 'proof']);
    const fn = (refillAbi as unknown as { name?: string; inputs?: { components?: { name: string }[] }[] }[]).find((e) => e.name === 'setRefillRule');
    expect(fn!.inputs![1]!.components!.map((c) => c.name)).toEqual(Object.keys(rule));
    expect(reserveRefillArgs(set)).toEqual([7n, rule]);
  });

  it('hashes as the vault rebuilds it, setting nothing aside', () => {
    const c = reserveRefillCommitment(set, WINDOW);
    const u = { type: 'uint256' } as const;
    const words = encodeAbiParameters(
      [u, u, { type: 'address' }, u, u, u, { type: 'address' }, u, u, u, u, u, { type: 'uint64' }],
      [42n, 1_900_000_000n, '0x0000000000000000000000000000000000000000', 0n, 0n, 7n, USDC, 13n, 16n, 100n, 50n, 200n, 1_950_000_000n],
    );
    const expected = keccak256(concat([keccak256(toHex(solString('RESERVE_REFILL_TYPE'))), words]));
    expect(hashStruct({ data: c.message, primaryType: 'ReserveRefill', types: RESERVE_REFILL_TYPES })).toBe(expected);
    expect(c.stake.amount).toBe(0n);
  });
});

describe('proofs', () => {
  it('signs in the vault domain and carries the window', () => {
    const c = reserveCommitment({ asset: USDC, amount: 1n, borrowingId: 3n, loanId: 0n, kind: 1 }, WINDOW);
    const td = signatureProofTypedData(c, 84532, VAULT);
    expect(td.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: VAULT });
    expect(td.primaryType).toBe('Reserve');
    expect(vaultProof(c, PROOF_SIG, '0xab')).toEqual({ proof: 1, nonce: 42n, deadline: 1_900_000_000n, sig: '0xab' });
  });
});
