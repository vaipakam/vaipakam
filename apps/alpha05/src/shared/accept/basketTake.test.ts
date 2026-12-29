import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeErrorResult, encodeFunctionData, getAddress, hashTypedData, type Abi, type PublicClient } from 'viem';
import { BasketAcceptFacetABI, DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { buildAcceptTerms } from '../offers/acceptTerms';
import { offer as storedOffer } from '../offers/testOffer';
import { acceptStampBound } from './acceptReview';
import { basketSigningRequest, basketTakeCall, basketTakeError, readBasketTake } from './basketTake';

type Hex = `0x${string}`;
const A: Hex = '0x00000000000000000000000000000000000000a1';
const C: Hex = '0x00000000000000000000000000000000000000a2';
const LEND: Hex = '0x00000000000000000000000000000000000000b1';
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const SELLER: Hex = '0x00000000000000000000000000000000000000d4';
const BUYER: Hex = '0x00000000000000000000000000000000000000c3';
const HOLDER: Hex = '0x00000000000000000000000000000000000000f6';
const LIVE = DEPLOYMENTS['84532']!.diamond as Hex;

const clear = { paused: false, freshSec: 0n, pastDue: false, creator: SELLER, borrowerHolder: HOLDER, buyer: BUYER };

describe('basketTakeError', () => {
  it('names the refusals the basket preview leaves out, and none when clear', () => {
    expect(basketTakeError(clear)).toBe('None');
    expect(basketTakeError({ ...clear, paused: true, pastDue: true })).toBe('ProtocolPaused');
    expect(basketTakeError({ ...clear, freshSec: 1n })).toBe('TermsTooFresh');
    expect(basketTakeError({ ...clear, pastDue: true })).toBe('SaleLoanPastMaturity');
    expect(basketTakeError({ ...clear, buyer: SELLER })).toBe('SelfTrade');
    expect(basketTakeError({ ...clear, buyer: HOLDER })).toBe('SaleSelfBuy');
  });
});

describe('readBasketTake', () => {
  const refusal = encodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, errorName: 'AssetPaused', args: [C] });
  let previewed: readonly unknown[] = [];
  const client = (over: { linked?: bigint; block?: readonly number[]; refusal?: Hex; kind?: number } = {}) =>
    ({
      getBlockNumber: async () => 12n,
      getBlock: async () => ({ number: 12n, timestamp: 50n }),
      readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
        switch (functionName) {
          case 'getOfferLinkedLoanId':
            return over.linked ?? 9n;
          case 'getLoanDetails':
            return { status: 0, borrower: HOLDER, lenderTokenId: 1n, borrowerTokenId: 2n, principal: 100n, interestRateBps: 800n, durationDays: 90n, graceSchedule: 0, liquidationLtvBpsAtInit: 0n, collateralAmount: 0n };
          case 'positionWorth':
            return {
              collateralKind: over.kind ?? 1,
              collateralAsset: (over.kind ?? 1) === 0 ? A : ZERO,
              collateralLegs: (over.kind ?? 1) === 0 ? [] : [A, C].map((asset) => ({ asset, amount: 5n, value: 7n, valueKnown: true, tier: 3 })),
              owedNow: 1n, owedKnown: true, ltvBps: 1n, healthFactor: 1n, riskKnown: true, dueAt: 100n, graceEnd: 200n, pastDue: false, sellerClaimsAhead: 0n, advanceOpen: false, advanceOwed: 0n,
            };
          case 'getLoanCollateral':
            return [1, [A, C].map((asset, i) => ({ asset, amount: 5n, openingCapBps: 7000 - i * 1000, lenderCapBps: 0, minLineBps: 0 }))];
          case 'getSaleListingBounds':
            return [false, 0n, 0n, 0n, 0n];
          case 'getGraceSchedule':
            return [{ maxDurationDays: 0n, graceSeconds: 100n }];
          case 'saleFees':
            return [{ interestShareBps: 200 }, { interestShareBps: 200 }, 200n];
          case 'getInterestLedger':
            return [3n, 0n, 0n, [], 0n, 0n];
          case 'getLoanDeadlines':
            return [90n, 0n, 100n, 200n];
          case 'holderOf':
            return HOLDER;
          case 'isPositionRetired':
          case 'paused':
            return false;
          case 'previewBasketAccept':
            previewed = args ?? [];
            return { assets: [A, C], holderBlock: [0, 0], acceptorBlock: over.block ?? [0, 0], refusal: over.refusal ?? '0x', powerValue: 0n, healthFactor: 0n };
          case 'getOfferReadyAt':
            return [0n, false];
          case 'liquidityAnswer':
            return [0, ZERO];
          default:
            return 0;
        }
      },
    }) as unknown as PublicClient;
  const offer = { id: 4n, creator: SELLER, lendingAsset: LEND };

  it('asks the protocol about exactly the legs it will sign', async () => {
    const r = await readBasketTake(client(), LIVE, offer, BUYER);
    expect(previewed).toEqual([4n, BUYER, [{ asset: A, amount: 5n, capBps: 7000, minLineBps: 0 }, { asset: C, amount: 5n, capBps: 6000, minLineBps: 0 }]]);
    expect(r).toMatchObject({ linkedLoanId: 9n, gate: null, refusal: null, error: 'None' });
  });
  it('names the pair this wallet may not enter, and keeps the protocol’s refusal', async () => {
    const r = await readBasketTake(client({ block: [0, 3], refusal }), LIVE, offer, BUYER);
    expect(r?.gate).toMatchObject({ code: 3, pair: { lendAsset: LEND, collAsset: C } });
    expect(r?.refusal).toBe(refusal);
  });
  it('answers nothing for an offer that lists no loan, or lists one with one collateral', async () => {
    expect(await readBasketTake(client({ linked: 0n }), LIVE, offer, BUYER)).toBeNull();
    expect(await readBasketTake(client({ kind: 0 }), LIVE, offer, BUYER)).toBeNull();
  });
});

describe('what the buyer signs and sends', () => {
  const vault: Hex = '0x00000000000000000000000000000000000000aa';
  const legs = [{ asset: A, amount: 5n, capBps: 7000, minLineBps: 0 }, { asset: C, amount: 6n, capBps: 5000, minLineBps: 0 }];
  const terms = buildAcceptTerms(
    { ...storedOffer(), collateralAsset: ZERO, collateralAmount: 0n },
    { acceptor: BUYER, linkedLoanId: 9n, riskTermsHash: `0x${'00'.repeat(32)}`, nonce: 7n, deadline: 99n, settingsVersion: 4n, illiquidLending: false, illiquidCollateral: true, stampBound: acceptStampBound({ role: 'lender', stampBasis: null, basket: { classes: [], refusal: null } }), sale: { principal: 100n, collateralAmount: 0n, durationDays: 90n, dueAt: 77n } },
  );
  it('names no single collateral and binds every asset in the buyer’s own vault', () => {
    expect(terms).toMatchObject({ collateralAsset: ZERO, collateralAmount: 0n, collateralTokenId: 0n, collateralQuantity: 0n, acknowledgedIlliquidCollateralAsset: ZERO, minLiquidationLtvBps: 0, maxLiqDiscountBps: 0, amount: 100n, durationDays: 90n, linkedLoanId: 9n, settingsVersion: 4n });
    const digest = (l: typeof legs, v = vault) => hashTypedData(basketSigningRequest(terms, l, 84532, v) as never);
    expect(basketSigningRequest(terms, legs, 84532, vault).primaryType).toBe('BasketAccept');
    expect(digest(legs)).not.toBe(digest([{ ...legs[0]!, amount: 4n }, legs[1]!]));
    expect(digest(legs)).not.toBe(digest([{ ...legs[0]!, capBps: 0 }, legs[1]!]));
    expect(digest(legs)).not.toBe(digest(legs, SELLER));
  });
  it('sends the same terms and assets to acceptBasketOffer', () => {
    const { functionName, args } = basketTakeCall(4n, terms, legs, '0x1234');
    const sent = decodeFunctionData({ abi: BasketAcceptFacetABI as Abi, data: encodeFunctionData({ abi: BasketAcceptFacetABI as Abi, functionName, args }) });
    expect(sent.functionName).toBe('acceptBasketOffer');
    expect(sent.args?.[0]).toBe(4n);
    const checksummed = legs.map((l) => ({ ...l, asset: getAddress(l.asset) }));
    expect(sent.args?.[1]).toMatchObject({ legs: checksummed, terms: { linkedLoanId: 9n, amount: 100n } });
  });
});
