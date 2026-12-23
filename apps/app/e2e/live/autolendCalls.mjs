/**
 * THE WRITES THE AUTO-LEND LIFECYCLE RUN BUILDS ITSELF (#4858, #3379 B3).
 *
 * `live-autolend-lifecycle.mjs` sends its own transactions instead of driving
 * the app, so nothing else notices when one of those calls changes shape.
 * Everything it puts in a call that sets money aside is built here, without a
 * chain, and `autolendCalls.test.mjs` encodes each call through the compiled
 * Diamond ABI, so a changed call fails a unit test, not a hand-run drive
 * after a deploy.
 *
 * Since B3 the caller's own vault sets money aside only under its owner's
 * commitment, signed in that vault's EIP-712 domain. The commitments, their
 * typed data and the call arguments are the apps' shared builders
 * (`@vaipakam/lib/offerPostCommitment`, `/vaultFundingCommitment`); only the
 * run's own offer terms are written here. Those builders are TypeScript, so
 * under plain node this module is imported through `importWithLib`
 * (`sharedLib.mjs`).
 *
 * The drive signs with a testnet wallet's own key and proves by signature, so
 * the token approval to the Diamond is still what moves wallet funds.
 */
import { zeroAddress } from 'viem';
import {
  offerPostCommitment,
  offerStake,
  PROOF_SIG,
  randomCommitmentNonce,
  signatureProofTypedData,
  vaultProof,
} from '@vaipakam/lib/offerPostCommitment';
import { lendingBalanceArgs, lendingBalanceCommitment, NO_RENEWAL } from '@vaipakam/lib/vaultFundingCommitment';

export { randomCommitmentNonce };

/** The run signs no renewal terms: the slot's own reinvest setting is what it
 *  tests, and it authorises nothing beyond the amount added. */
const withoutRenewal = ({ lendingAsset, amount }) => ({ lendingAsset, amount, renewal: NO_RENEWAL });

/**
 * The borrow request's `CreateOfferParams`: an ERC-20 loan of exactly
 * `amount` against exactly `collateralAmount`, on the lifecycle's own terms.
 *
 * @param {{ lendingAsset: string, collateralAsset: string, amount: bigint,
 *   collateralAmount: bigint, terms: object, expiresAt: bigint }} r
 */
export function borrowRequestParams({ lendingAsset, collateralAsset, amount, collateralAmount, terms, expiresAt }) {
  return {
    offerType: 1,
    lendingAsset,
    amount,
    interestRateBps: terms.interestRateBps,
    collateralAsset,
    collateralAmount,
    durationDays: terms.durationDays,
    assetType: 0,
    tokenId: 0n,
    quantity: 1n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: zeroAddress,
    collateralAssetType: 0,
    collateralTokenId: 0n,
    collateralQuantity: 0n,
    allowsPartialRepay: terms.allowsPartialRepay,
    amountMax: amount,
    interestRateBpsMax: terms.interestRateBpsMax,
    collateralAmountMax: collateralAmount,
    periodicInterestCadence: 0,
    expiresAt,
    fillMode: 1,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    useFullTermInterest: terms.useFullTermInterest,
    lifecycleFlex: 0,
    integrator: zeroAddress,
    linkKind: 0,
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: false,
    // #4475: no bound on the liquidation terms the loan opens under.
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 10_000,
    // #4734: a term in days, not a due-by date.
    dueBy: 0n,
  };
}

/** The commitment for a borrow request from {@link borrowRequestParams}: it
 *  locks the request's collateral. */
export const borrowRequestCommitment = (params, window) => offerPostCommitment(params, offerStake(params), window);

/** The commitment for adding `amount` of `lendingAsset` to the balance. */
export const balanceAddCommitment = (add, window) => lendingBalanceCommitment(withoutRenewal(add), window);

/** Sign `commitment` with `account` and return the call's `VaultProof`. */
export async function signProof({ account, chainId, vault, commitment }) {
  return vaultProof(commitment, PROOF_SIG, await account.signTypedData(signatureProofTypedData(commitment, chainId, vault)));
}

/** `createOffer(params, validUntil, proof)`: `validUntil` is the signed deadline. */
export const createOfferArgs = (params, proof) => [params, proof.deadline, proof];

/** `addLendingBalance(…, proof)`. */
export const balanceAddArgs = (add, proof) => [...lendingBalanceArgs(withoutRenewal(add)), proof];
