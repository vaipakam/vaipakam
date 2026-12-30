import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, hashStruct, hashTypedData, keccak256, toBytes, type Address } from 'viem';
import type { AcceptTermsLike } from './acceptCommitment';
import {
  BASKET_ACCEPT_COMMITMENT_TYPES,
  BASKET_ACCEPT_LEG_SLOTS,
  basketAcceptCommitmentMessage,
  basketAcceptTypedData,
} from './basketAcceptCommitment';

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
const WBTC = '0x4444444444444444444444444444444444444444' as Address;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const B32 = `0x${'0'.repeat(64)}`;

/** A basket acceptance's terms: every single-collateral field zero. */
function terms(): AcceptTermsLike {
  return {
    acceptor: '0x5555555555555555555555555555555555555555',
    offerCreator: '0x6666666666666666666666666666666666666666',
    offerKey: `0x${'07'.repeat(32)}`,
    offerType: 0,
    lendingAsset: USDC,
    collateralAsset: ZERO,
    amount: 1_000n,
    collateralAmount: 0n,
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
    parallelSaleOrderHash: B32,
    periodicInterestCadence: 0,
    riskAndTermsConsent: true,
    acknowledgedIlliquidLendingAsset: ZERO,
    acknowledgedIlliquidCollateralAsset: ZERO,
    riskTermsHash: B32,
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    integrator: ZERO,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 0,
    nonce: 42n,
    deadline: 1_900_000_000n,
    settingsVersion: 3n,
  } as AcceptTermsLike;
}

const LEGS = [
  { asset: WETH, amount: 5n, capBps: 0, minLineBps: 8_000 },
  { asset: WBTC, amount: 9n, capBps: 0, minLineBps: 7_500 },
];

describe('the BasketAccept type matches the contract', () => {
  it('type string', () => {
    const fields = BASKET_ACCEPT_COMMITMENT_TYPES.BasketAccept.map((f) => `${f.type} ${f.name}`).join(',');
    expect(`BasketAccept(${fields})`).toBe(solString('BASKET_ACCEPT_TYPE'));
  });

  it('leg slot count', () => {
    expect(BASKET_ACCEPT_LEG_SLOTS).toBe(Number(SOL.match(/BASKET_LEG_SLOTS = (\d+);/)![1]));
  });
});

describe('the message', () => {
  it('names nothing set aside and zero-fills the unused slot', () => {
    const m = basketAcceptCommitmentMessage({ terms: terms(), legs: LEGS });
    expect(m.setAsideAsset).toBe(ZERO);
    expect(m.setAsideAmount).toBe(0n);
    expect(m.leg1Asset).toBe(WETH);
    expect(m.leg2MinLineBps).toBe(7_500);
    expect(m.leg3Asset).toBe(ZERO);
    expect(m.leg3Amount).toBe(0n);
    expect('acceptor' in m).toBe(false);
    expect(Object.keys(m).sort()).toEqual(BASKET_ACCEPT_COMMITMENT_TYPES.BasketAccept.map((f) => f.name).sort());
  });

  it('refuses more legs than there are slots', () => {
    const four = [...LEGS, ...LEGS];
    expect(() => basketAcceptCommitmentMessage({ terms: terms(), legs: four })).toThrow();
  });

  it('refuses a single-collateral term, the discount bound included', () => {
    const with_ = (over: Partial<AcceptTermsLike>) => ({ terms: { ...terms(), ...over }, legs: LEGS });
    expect(() => basketAcceptCommitmentMessage(with_({ maxLiqDiscountBps: 10_000 }))).toThrow(/maxLiqDiscountBps/);
    expect(() => basketAcceptCommitmentMessage(with_({ collateralAsset: WETH }))).toThrow(/collateralAsset/);
  });

  it('hashes as the contract encodes it: the type hash, then every word in order', () => {
    const basket = { terms: terms(), legs: LEGS };
    const typeString = solString('BASKET_ACCEPT_TYPE');
    const fieldTypes = typeString
      .slice(typeString.indexOf('(') + 1, -1)
      .split(',')
      .map((f) => f.split(' ') as [string, string]);
    const m = basketAcceptCommitmentMessage(basket);
    const expected = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, ...fieldTypes.map(([type]) => ({ type }))],
        [keccak256(toBytes(typeString)), ...fieldTypes.map(([, name]) => m[name])] as never,
      ),
    );
    const td = basketAcceptTypedData(basket, 84532, VAULT);
    expect(hashStruct({ data: td.message, primaryType: 'BasketAccept', types: td.types } as never)).toBe(expected);
  });
});

describe('typed data', () => {
  it('is in the vault domain', () => {
    const td = basketAcceptTypedData({ terms: terms(), legs: LEGS }, 84532, VAULT);
    expect(td.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: VAULT });
    expect(td.primaryType).toBe('BasketAccept');
  });

  it('binds the vault and the legs', () => {
    const a = hashTypedData(basketAcceptTypedData({ terms: terms(), legs: LEGS }, 84532, VAULT) as never);
    const b = hashTypedData(basketAcceptTypedData({ terms: terms(), legs: LEGS }, 84532, WETH) as never);
    const c = hashTypedData(
      basketAcceptTypedData({ terms: terms(), legs: [LEGS[0]!, { ...LEGS[1]!, amount: 10n }] }, 84532, VAULT) as never,
    );
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });
});
