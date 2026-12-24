import { describe, expect, it } from 'vitest';
import { hashTypedData, recoverTypedDataAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { lendingBalanceTypedData, proveLendingBalance } from './balanceCommit';
import { NO_RENEWAL } from './renewal';
import { LENDING_BALANCE_TYPES } from '@vaipakam/lib/vaultFundingCommitment';

const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const VAULT = '0x5555555555555555555555555555555555555555' as Hex;
const KEY = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const ADD = { lendingAsset: USDC, amount: 100n, renewal: { ceiling: 500n, interest: true, until: 1_900_000_000n } };

describe('#3379 B3 part 2c-3a: the LendingBalance commitment alpha05 signs', () => {
  // The shared types are pinned to the contract's type string by the lib's own test.
  it('signs the shared LendingBalance type, in the vault\'s domain, with the header the vault rebuilds', () => {
    const typed = lendingBalanceTypedData(84532, VAULT, ADD, 7n, 99n);
    expect(typed.types.LendingBalance).toEqual(LENDING_BALANCE_TYPES.LendingBalance);
    expect(typed.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: VAULT });
    expect(typed.message).toMatchObject({ nonce: 7n, deadline: 99n, setAsideAsset: USDC, setAsideTokenId: 0n, setAsideAmount: 100n, renewCeiling: 500n, renewInterest: true, renewUntil: 1_900_000_000n });
    expect(hashTypedData(typed)).not.toBe(hashTypedData(lendingBalanceTypedData(84532, VAULT, { ...ADD, renewal: NO_RENEWAL }, 7n, 99n)));
  });

  it('reads the vault before any prompt, and signs once', async () => {
    const said: string[] = [];
    const proved = await proveLendingBalance(
      { chainId: 84532, readVault: async () => VAULT, say: () => said.push('sign'), sign: (typed) => KEY.signTypedData(typed) },
      ADD,
      99n,
    );
    expect(said).toEqual(['sign']);
    expect(proved.kind).toBe('proved');
    if (proved.kind !== 'proved') return;
    expect(proved.proof).toMatchObject({ proof: 1, deadline: 99n });
    const signer = await recoverTypedDataAddress({ ...lendingBalanceTypedData(84532, VAULT, ADD, proved.proof.nonce, 99n), signature: proved.proof.sig });
    expect(signer).toBe(KEY.address);

    const noVault = await proveLendingBalance({ chainId: 1, readVault: async () => Promise.reject(new Error('x')), say: () => said.push('no'), sign: async () => '0x' }, ADD, 99n);
    expect(noVault.kind).toBe('no-vault');
    expect(said).toEqual(['sign']);
    const refused = await proveLendingBalance({ chainId: 1, readVault: async () => VAULT, say: () => undefined, sign: async () => Promise.reject(new Error('no')) }, ADD, 99n);
    expect(refused.kind).toBe('not-signed');
  });
});
