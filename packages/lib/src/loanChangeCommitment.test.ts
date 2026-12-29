import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { concat, encodeAbiParameters, hashStruct, keccak256, toHex, zeroAddress, type Hex } from 'viem';
import {
  KIND_LOAN_CHANGE,
  LOAN_CHANGE_MAX_STANDING_SECONDS,
  LOAN_CHANGE_TYPES,
  loanChangeArgs,
  loanChangeCommitment,
  type LoanChangeAgreement,
} from './loanChangeCommitment';

const sol = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../../contracts/src/${path}`, import.meta.url)), 'utf8');
const SOL = sol('vault/LibVaultCommitmentTypes.sol');
const TYPE = [
  ...SOL.match(/string internal constant LOAN_CHANGE_TYPE =([\s\S]*?);/)![1]!.matchAll(/"([^"]*)"/g),
]
  .map((x) => x[1])
  .join('');

const A: LoanChangeAgreement = {
  loanId: 7n,
  lenderSide: false,
  rateBps: 450n,
  addedDays: 30n,
  loanMark: `0x${'ab'.repeat(32)}` as Hex,
  until: 1_900_500_000n,
  maxPayment: 12_345n,
  rateFarFromAverageAcknowledged: true,
};
const WINDOW = { nonce: 42n, deadline: 1_900_000_000n };

describe('LoanChange matches the contract', () => {
  it('type string, kind and longest standing', () => {
    expect(`LoanChange(${LOAN_CHANGE_TYPES.LoanChange.map((f) => `${f.type} ${f.name}`).join(',')})`).toBe(TYPE);
    expect(KIND_LOAN_CHANGE).toBe(Number(SOL.match(/uint8 internal constant KIND_LOAN_CHANGE = (\d+);/)![1]));
    expect(sol('libraries/LibLoanConsent.sol')).toContain(
      `MAX_STANDING = ${LOAN_CHANGE_MAX_STANDING_SECONDS / 86_400n} days`,
    );
  });

  it('hashes as the vault rebuilds it: the type hash, then the words the facet encodes', () => {
    const c = loanChangeCommitment(A, WINDOW);
    const words = encodeAbiParameters(
      LOAN_CHANGE_TYPES.LoanChange.map((f) => ({ type: f.type })),
      [42n, 1_900_000_000n, zeroAddress, 0n, 0n, 7n, false, 450n, 30n, A.loanMark, 1_900_500_000n, 12_345n, true],
    );
    expect(hashStruct({ data: c.message, primaryType: 'LoanChange', types: LOAN_CHANGE_TYPES })).toBe(
      keccak256(concat([keccak256(toHex(TYPE)), words])),
    );
    expect(c.stake).toEqual({ asset: zeroAddress, erc20: false, tokenId: 0n, amount: 0n });
  });

  it('gives the call its loan, side, terms and limits', () => {
    expect(loanChangeArgs(A)).toEqual([
      7n,
      false,
      { rateBps: 450n, addedDays: 30n, loanMark: A.loanMark },
      { until: 1_900_500_000n, maxPayment: 12_345n, rateFarFromAverageAcknowledged: true },
    ]);
  });
});
