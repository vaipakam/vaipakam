/**
 * One open basket loan (#4537): WETH lent against two collateral assets, the
 * fixture's tLIQ and mUSDC, opened through the protocol's public entry
 * points. The lender posts a basket offer naming both assets with its limit
 * on each; the borrower signs the acceptance with the amount of each and
 * accepts it.
 *
 * Basket loans are switched off on every network. This helper turns them on
 * for the local chain it is given and nowhere else.
 */
import { erc20Abi, parseEther, type Address } from 'viem';
import { basketAcceptTypedData } from '@vaipakam/lib/basketAcceptCommitment';
import { txValidUntil } from '@vaipakam/lib/txDeadline';
import { acceptTermsFor, ageOffer, WETH, type OpenedLoan } from './lending';
import { vaultOf } from './offerPost';
import { TOKEN_ABI, type Party, type ScenarioChain } from './scenarioChain';

const ZERO = '0x0000000000000000000000000000000000000000' as Address;

export interface BasketTerms {
  lender: Party;
  borrower: Party;
  /** WETH lent, decimal string. */
  principalWeth: string;
  /** Collateral of each asset, decimal strings (minted to the borrower). */
  tliq: string;
  musdc: string;
  /** The lender's limit on each asset, in bps. */
  capBps: number;
  rateBps: number;
  days: number;
}

export interface BasketLoan extends OpenedLoan {
  /** The two collateral assets, in the loan's order. */
  tliq: Address;
  musdc: Address;
}

/** A lender's standing basket offer: `principalWeth` against the fixture's two
 *  collateral assets, at most `capBps` lent on each. Returns its id once its
 *  terms have stood long enough to be filled. */
export async function postBasketOffer(sc: ScenarioChain, t: Omit<BasketTerms, 'borrower' | 'tliq' | 'musdc'>): Promise<bigint> {
  const mocks = sc.fixture.artifact.testnetMocks as Record<string, Address>;
  const tliq = mocks.liquidToken!;
  const musdc = mocks.liquidToken2!;
  const principal = parseEther(t.principalWeth);
  await sc.diamondWrite('admin', 'setBasketsEnabled', [true]);

  // The lender's offer: each accepted asset with its own limit, no amounts.
  await sc.write(t.lender, WETH, TOKEN_ABI, 'deposit', [], principal);
  await sc.write(t.lender, WETH, TOKEN_ABI, 'approve', [sc.diamond, principal]);
  const named = [tliq, musdc].map((asset) => ({ asset, amount: 0n, openingCapBps: 0, lenderCapBps: t.capBps, minLineBps: 0 }));
  const posted = await sc.diamondWrite(t.lender, 'createBasketOffer', [
    {
      offerType: 0,
      lendingAsset: WETH,
      amount: principal,
      interestRateBps: BigInt(t.rateBps),
      // A basket offer leaves every single-collateral field empty.
      collateralAsset: ZERO,
      collateralAmount: 0n,
      durationDays: BigInt(t.days),
      assetType: 0,
      tokenId: 0n,
      quantity: 0n,
      creatorRiskAndTermsConsent: true,
      prepayAsset: WETH,
      collateralAssetType: 0,
      collateralTokenId: 0n,
      collateralQuantity: 0n,
      allowsPartialRepay: true,
      amountMax: principal,
      interestRateBpsMax: BigInt(t.rateBps),
      collateralAmountMax: 0n,
      periodicInterestCadence: 0,
      expiresAt: 0n,
      fillMode: 0,
      allowsPrepayListing: false,
      allowsParallelSale: false,
      refinanceTargetLoanId: 0n,
      useFullTermInterest: false,
      lifecycleFlex: 0,
      integrator: ZERO,
      linkKind: 0,
      linkMarginBps: 0,
      rateFarFromAverageAcknowledged: false,
      minLiquidationLtvBps: 0,
      maxLiqDiscountBps: 0, // a basket states its bound per asset
      dueBy: 0n,
    },
    named,
    txValidUntil(BigInt(await sc.now())),
  ]);
  const offerId = BigInt(sc.decodeDiamondLogs(posted.logs).find((e) => e.eventName === 'OfferCreated')!.args.offerId as bigint);
  await ageOffer(sc, offerId);
  return offerId;
}

export async function openBasketLoan(sc: ScenarioChain, t: BasketTerms): Promise<BasketLoan> {
  const mocks = sc.fixture.artifact.testnetMocks as Record<string, Address>;
  const tliq = mocks.liquidToken!;
  const musdc = mocks.liquidToken2!;
  const offerId = await postBasketOffer(sc, t);

  // The borrower's side: the amount of each asset, signed to its own vault.
  const legs = [
    { asset: tliq, amount: parseEther(t.tliq), capBps: 0, minLineBps: 0 },
    { asset: musdc, amount: parseEther(t.musdc), capBps: 0, minLineBps: 0 },
  ];
  for (const leg of legs) {
    await sc.write(t.borrower, leg.asset, TOKEN_ABI, 'mint', [sc.address(t.borrower), leg.amount]);
    await sc.write(t.borrower, leg.asset, erc20Abi, 'approve', [sc.diamond, leg.amount]);
  }
  const terms = { ...(await acceptTermsFor(sc, t.borrower, offerId)), acknowledgedIlliquidCollateralAsset: ZERO, maxLiqDiscountBps: 0 };
  const w = sc.wallet(t.borrower);
  const signature = await w.signTypedData({
    account: w.account!,
    ...basketAcceptTypedData({ terms, legs }, sc.chain.id, await vaultOf(sc, t.borrower)),
  } as never);
  const accepted = await sc.diamondWrite(t.borrower, 'acceptBasketOffer', [offerId, { terms, legs }, signature]);
  const opened = sc.decodeDiamondLogs(accepted.logs).find((e) => e.eventName === 'LoanInitiated');
  if (!opened) throw new Error('acceptBasketOffer emitted no LoanInitiated');
  return { loanId: BigInt(opened.args.loanId as bigint), offerId, acceptBlock: accepted.blockNumber, tliq, musdc };
}
