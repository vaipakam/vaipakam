import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hashTypedData, keccak256, toHex, type Address } from 'viem';
import offerAcceptAbi from '../../contracts/src/abis/OfferAcceptFacet.json';
import {
  ACCEPT_COMMITMENT_FIELDS,
  ACCEPT_COMMITMENT_TYPES,
  acceptCommitmentMessage,
  acceptStake,
  acceptTypedData,
  type AcceptTermsLike,
} from './acceptCommitment';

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

const VAULT = '0x1111111111111111111111111111111111111111' as Address;
const USDC = '0x2222222222222222222222222222222222222222' as Address;
const WETH = '0x3333333333333333333333333333333333333333' as Address;
const NFT = '0x4444444444444444444444444444444444444444' as Address;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;

function terms(over: Partial<AcceptTermsLike> = {}): AcceptTermsLike {
  return {
    acceptor: '0x5555555555555555555555555555555555555555',
    offerCreator: '0x6666666666666666666666666666666666666666',
    offerKey: keccak256(toHex(7n, { size: 32 })),
    offerType: 0,
    lendingAsset: USDC,
    collateralAsset: WETH,
    amount: 1_000n,
    collateralAmount: 2n,
    interestRateBps: 500n,
    durationDays: 30n,
    tokenId: 0n,
    collateralTokenId: 0n,
    quantity: 0n,
    collateralQuantity: 0n,
    assetType: 0,
    collateralAssetType: 0,
    prepayAsset: ZERO,
    useFullTermInterest: false,
    allowsPartialRepay: false,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    linkedLoanId: 0n,
    parallelSaleOrderHash: `0x${'0'.repeat(64)}`,
    periodicInterestCadence: 0,
    riskAndTermsConsent: true,
    acknowledgedIlliquidLendingAsset: ZERO,
    acknowledgedIlliquidCollateralAsset: ZERO,
    nonce: 42n,
    deadline: 1_900_000_000n,
    settingsVersion: 3n,
    riskTermsHash: `0x${'0'.repeat(64)}`,
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    integrator: ZERO,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 0,
    dueBy: 1_800_000_000n, // #4734: carried into the signed accept
    ...over,
  } as AcceptTermsLike;
}

describe('the Accept type matches the contract', () => {
  it('type string', () => {
    const fields = ACCEPT_COMMITMENT_TYPES.Accept.map((f) => `${f.type} ${f.name}`).join(',');
    expect(`Accept(${fields})`).toBe(solString('ACCEPT_TYPE'));
  });

  it('field count', () => {
    expect(ACCEPT_COMMITMENT_FIELDS.length).toBe(Number(SOL.match(/ACCEPT_FIELDS = (\d+);/)![1]));
  });

  it('every AcceptTerms field but acceptor, nonce and deadline, in struct order', () => {
    const abi = ((offerAcceptAbi as { abi?: unknown }).abi ?? offerAcceptAbi) as {
      type: string;
      name?: string;
      inputs?: { type: string; name: string; components?: { name: string; type: string }[] }[];
    }[];
    const fn = abi.find((e) => e.type === 'function' && e.name === 'acceptOffer');
    const tuple = fn?.inputs?.find((i) => i.type === 'tuple');
    const struct = tuple!.components!.filter((c) => !['acceptor', 'nonce', 'deadline'].includes(c.name));
    expect(ACCEPT_COMMITMENT_FIELDS.map((f) => f.name)).toEqual(struct.map((c) => c.name));
  });
});

describe('acceptStake mirrors LibAcceptTerms.stake', () => {
  it('a borrower on an ERC-20 loan sets aside its ERC-20 collateral', () => {
    expect(acceptStake(terms())).toEqual({ setAsideAsset: WETH, setAsideTokenId: 0n, setAsideAmount: 2n });
  });
  it('an ERC-721 collateral sets aside one token', () => {
    expect(acceptStake(terms({ collateralAsset: NFT, collateralAssetType: 1, collateralTokenId: 9n }))).toEqual({
      setAsideAsset: NFT,
      setAsideTokenId: 9n,
      setAsideAmount: 1n,
    });
  });
  it('an ERC-1155 collateral sets aside its quantity', () => {
    expect(
      acceptStake(terms({ collateralAsset: NFT, collateralAssetType: 2, collateralTokenId: 9n, collateralQuantity: 4n })),
    ).toEqual({ setAsideAsset: NFT, setAsideTokenId: 9n, setAsideAmount: 4n });
  });
  it('a lender acceptor sets aside nothing', () => {
    expect(acceptStake(terms({ offerType: 1 }))).toEqual({ setAsideAsset: ZERO, setAsideTokenId: 0n, setAsideAmount: 0n });
  });
  it('sets aside the NFT a lender acceptor rents out', () => {
    expect(acceptStake(terms({ offerType: 1, assetType: 1, lendingAsset: NFT, tokenId: 7n, quantity: 0n }))).toEqual({
      setAsideAsset: NFT,
      setAsideTokenId: 7n,
      setAsideAmount: 1n,
    });
    expect(acceptStake(terms({ offerType: 1, assetType: 2, lendingAsset: NFT, tokenId: 7n, quantity: 3n }))).toEqual({
      setAsideAsset: NFT,
      setAsideTokenId: 7n,
      setAsideAmount: 3n,
    });
  });
  it('a rental sets aside nothing', () => {
    expect(acceptStake(terms({ assetType: 1, lendingAsset: NFT }))).toEqual({
      setAsideAsset: ZERO,
      setAsideTokenId: 0n,
      setAsideAmount: 0n,
    });
  });
});

describe('typed data', () => {
  it('carries the header from the terms and leaves the acceptor out', () => {
    const m = acceptCommitmentMessage(terms());
    expect(m.nonce).toBe(42n);
    expect(m.deadline).toBe(1_900_000_000n);
    expect(m.setAsideAsset).toBe(WETH);
    expect('acceptor' in m).toBe(false);
    expect(Object.keys(m).sort()).toEqual(ACCEPT_COMMITMENT_TYPES.Accept.map((f) => f.name).sort());
  });

  it('is in the vault domain and hashes', () => {
    const td = acceptTypedData(terms(), 84532, VAULT);
    expect(td.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: VAULT });
    expect(td.primaryType).toBe('Accept');
    expect(hashTypedData(td as never)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('binds the vault: another vault is another digest', () => {
    const a = hashTypedData(acceptTypedData(terms(), 84532, VAULT) as never);
    const b = hashTypedData(acceptTypedData(terms(), 84532, WETH) as never);
    expect(a).not.toBe(b);
  });
});
