/** The Auto-lend run's own writes, checked against the compiled ABI, the
 *  contract's type strings and the apps' shared commitment builder. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeFunctionData, hashTypedData, recoverTypedDataAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { offerPostCommitment, offerStake, signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import * as lib from '@vaipakam/lib/vaultFundingCommitment';
import {
  addLendingBalanceArgs,
  borrowRequestCommitment,
  borrowRequestParams,
  commitmentTypedData,
  createOfferArgs,
  freshNonce,
  LENDING_BALANCE_TYPES,
  lendingBalanceCommitment,
  NO_RENEWAL,
  signProof,
} from './autolendCalls.mjs';
import { lifecycleTerms } from './autolendLifecycle.mjs';

const at = (rel) => new URL(`../../../../${rel}`, import.meta.url);
const ABI = JSON.parse(readFileSync(at('packages/contracts/src/diamondAbi.json'), 'utf8'));
const CHAIN = 84532;
const VAULT = '0x00000000000000000000000000000000000000f1';
const USDC = '0x00000000000000000000000000000000000000d1';
const WETH = '0x00000000000000000000000000000000000000e1';
const E = 10n ** 18n;
const WINDOW = { nonce: 77n, deadline: 1_800_000_600n };
const account = privateKeyToAccount(generatePrivateKey());

const params = borrowRequestParams({
  lendingAsset: USDC,
  collateralAsset: WETH,
  amount: 120n * E,
  collateralAmount: E / 10n,
  terms: lifecycleTerms({ rateBps: 605n, minRateBps: 500n, durationDays: 7 }).request,
  expiresAt: 1_800_086_400n,
});
const add = { lendingAsset: USDC, amount: 200n * E };
const digest = (c) => hashTypedData(commitmentTypedData(c, CHAIN, VAULT));

describe('the borrow request', () => {
  it('names every CreateOfferParams field the ABI has, and no other', () => {
    const fn = ABI.find((x) => x.type === 'function' && x.name === 'createOffer');
    expect(Object.keys(params)).toEqual(fn.inputs[0].components.map((c) => c.name));
  });

  it('signs the commitment the apps sign', () => {
    const want = signatureProofTypedData(offerPostCommitment(params, offerStake(params), WINDOW), CHAIN, VAULT);
    expect(digest(borrowRequestCommitment(ABI, params, WINDOW))).toBe(hashTypedData(want));
  });

  it('encodes, carrying the signed proof and its deadline as validUntil', async () => {
    const proof = await signProof({ account, chainId: CHAIN, vault: VAULT, commitment: borrowRequestCommitment(ABI, params, WINDOW) });
    const data = encodeFunctionData({ abi: ABI, functionName: 'createOffer', args: createOfferArgs(params, proof) });
    const { args } = decodeFunctionData({ abi: ABI, data });
    expect(args[1]).toBe(WINDOW.deadline);
    expect(args[2]).toEqual({ proof: 1, nonce: 77n, deadline: WINDOW.deadline, sig: proof.sig });
  });
});

describe('the lending balance', () => {
  it('matches the contract type string', () => {
    const sol = readFileSync(at('contracts/src/vault/LibVaultCommitmentTypes.sol'), 'utf8');
    const m = sol.match(/string internal constant LENDING_BALANCE_TYPE =([\s\S]*?);/);
    const want = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
    expect(`LendingBalance(${LENDING_BALANCE_TYPES.LendingBalance.map((f) => `${f.type} ${f.name}`).join(',')})`).toBe(want);
  });

  it('signs the commitment the apps sign, with no renewal', () => {
    expect(NO_RENEWAL).toEqual(lib.NO_RENEWAL);
    const want = signatureProofTypedData(lib.lendingBalanceCommitment({ ...add, renewal: lib.NO_RENEWAL }, WINDOW), CHAIN, VAULT);
    expect(digest(lendingBalanceCommitment(add, WINDOW))).toBe(hashTypedData(want));
  });

  it('encodes in the call order the apps use, signed by the owner', async () => {
    const commitment = lendingBalanceCommitment(add, WINDOW);
    const proof = await signProof({ account, chainId: CHAIN, vault: VAULT, commitment });
    const args = addLendingBalanceArgs(add, proof);
    expect(args).toEqual([...lib.lendingBalanceArgs({ ...add, renewal: lib.NO_RENEWAL }), proof]);
    const back = decodeFunctionData({ abi: ABI, data: encodeFunctionData({ abi: ABI, functionName: 'addLendingBalance', args }) });
    expect(back.args[5]).toEqual(proof);
    expect(await recoverTypedDataAddress({ ...commitmentTypedData(commitment, CHAIN, VAULT), signature: proof.sig })).toBe(account.address);
  });
});

it('a fresh nonce is above zero and not repeated', () => {
  const a = freshNonce();
  expect(a > 0n).toBe(true);
  expect(freshNonce()).not.toBe(a);
});
