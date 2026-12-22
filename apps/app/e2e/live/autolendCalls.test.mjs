/** The Auto-lend run's own writes, checked against the compiled ABI. The
 *  commitments themselves are pinned to the contract's type strings by the
 *  shared builders' own tests (`packages/lib`). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeFunctionData, recoverTypedDataAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import { balanceAddArgs, balanceAddCommitment, borrowRequestCommitment, borrowRequestParams, createOfferArgs, signProof } from './autolendCalls.mjs';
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
const signer = (c, proof) => recoverTypedDataAddress({ ...signatureProofTypedData(c, CHAIN, VAULT), signature: proof.sig });

describe('the borrow request', () => {
  it('names every CreateOfferParams field the ABI has, and no other', () => {
    const fn = ABI.find((x) => x.type === 'function' && x.name === 'createOffer');
    expect(Object.keys(params)).toEqual(fn.inputs[0].components.map((c) => c.name));
  });

  it('locks exactly the request\'s collateral, for the terms it posts', () => {
    const c = borrowRequestCommitment(params, WINDOW);
    expect(c.primaryType).toBe('OfferPost');
    expect(c.message).toMatchObject({ ...params, ...WINDOW, setAsideAsset: WETH, setAsideTokenId: 0n, setAsideAmount: E / 10n });
  });

  it('encodes, carrying the signed proof and its deadline as validUntil', async () => {
    const commitment = borrowRequestCommitment(params, WINDOW);
    const proof = await signProof({ account, chainId: CHAIN, vault: VAULT, commitment });
    expect(await signer(commitment, proof)).toBe(account.address);
    const data = encodeFunctionData({ abi: ABI, functionName: 'createOffer', args: createOfferArgs(params, proof) });
    const { args } = decodeFunctionData({ abi: ABI, data });
    expect(args[1]).toBe(WINDOW.deadline);
    expect(args[2]).toEqual({ proof: 1, nonce: 77n, deadline: WINDOW.deadline, sig: proof.sig });
  });
});

describe('the lending balance', () => {
  it('commits to the amount added and to no renewal', () => {
    const c = balanceAddCommitment(add, WINDOW);
    expect(c.primaryType).toBe('LendingBalance');
    expect(c.message).toEqual({
      ...WINDOW,
      setAsideAsset: USDC,
      setAsideTokenId: 0n,
      setAsideAmount: 200n * E,
      renewCeiling: 0n,
      renewInterest: false,
      renewUntil: 0n,
    });
  });

  it('encodes in the call order, signed by the owner', async () => {
    const commitment = balanceAddCommitment(add, WINDOW);
    const proof = await signProof({ account, chainId: CHAIN, vault: VAULT, commitment });
    const data = encodeFunctionData({ abi: ABI, functionName: 'addLendingBalance', args: balanceAddArgs(add, proof) });
    const back = decodeFunctionData({ abi: ABI, data });
    const [asset, ...rest] = back.args;
    expect(asset.toLowerCase()).toBe(USDC);
    expect(rest).toEqual([200n * E, 0n, false, 0n, proof]);
    expect(await signer(commitment, proof)).toBe(account.address);
  });
});
