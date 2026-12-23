import { describe, expect, it } from 'vitest';
import { recoverTypedDataAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { RESERVE_TYPES } from '@vaipakam/lib/vaultFundingCommitment';
import { assumedProof } from '../post/vaultCommit';
import { proveReserve, reserveTypedData } from './reserveCommit';
import { reviewFund, topUpCall, topUpPromptCount, type TopUpChoice, type TopUpReview } from './review';

const LEG = '0x3333333333333333333333333333333333333333' as Hex;
const VAULT = '0x5555555555555555555555555555555555555555' as Hex;
const KEY = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');

const review = (choice: TopUpChoice, borrowingId: bigint, reserveLeg: Hex | null = LEG) =>
  ({ loanId: 42n, choice, approvalSteps: 1, read: { facts: { borrowingId, reserveLeg, reserved: 0n } } }) as unknown as TopUpReview;

describe('#3379 B3 part 2c-3a: the Reserve commitment a basket top-up signs', () => {
  it('names the reserve leg as the asset, and the borrowing reviewed, or the loan when it is in none, as the call names it', () => {
    for (const borrowingId of [0n, 7n]) {
      const r = review({ action: 'fund', amount: 5n }, borrowingId);
      const typed = reserveTypedData(84532, VAULT, reviewFund(r)!, 1n, 99n);
      expect(typed.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: VAULT });
      expect(typed.types.Reserve).toEqual(RESERVE_TYPES.Reserve);
      const [callBorrowing, callLoan, callKind, callAmount] = topUpCall(r, KEY.address, assumedProof(99n)).args;
      expect(typed.message).toMatchObject({ setAsideAsset: LEG, setAsideAmount: callAmount, borrowingId: callBorrowing, loanId: callLoan, reserveKind: callKind });
      expect([callBorrowing, callLoan, callKind, callAmount]).toEqual([borrowingId, borrowingId === 0n ? 42n : 0n, 1, 5n]);
    }
  });

  it('sends the signed proof as the fifth argument, signed by the owner', async () => {
    const r = review({ action: 'fund', amount: 5n }, 7n);
    const proved = await proveReserve({ chainId: 84532, readVault: async () => VAULT, say: () => undefined, sign: (t) => KEY.signTypedData(t) }, reviewFund(r)!, 99n);
    if (proved.kind !== 'proved') throw new Error(proved.kind);
    expect(topUpCall(r, KEY.address, proved.proof).args[4]).toEqual(proved.proof);
    const signer = await recoverTypedDataAddress({ ...reserveTypedData(84532, VAULT, reviewFund(r)!, proved.proof.nonce, 99n), signature: proved.proof.sig });
    expect(signer).toBe(KEY.address);
  });

  it('never builds an addition without a proof or a named leg', () => {
    expect(() => topUpCall(review({ action: 'fund', amount: 5n }, 7n), KEY.address)).toThrow();
    expect(() => topUpCall(review({ action: 'fund', amount: 5n }, 7n, null), KEY.address, assumedProof(99n))).toThrow();
  });

  it('counts the signature among the prompts of an addition only', () => {
    expect(topUpPromptCount(review({ action: 'fund', amount: 5n }, 7n))).toBe(3);
    expect(topUpPromptCount({ ...review({ action: 'clear' }, 7n), approvalSteps: 0 })).toBe(1);
  });
});
