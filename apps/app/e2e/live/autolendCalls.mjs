/**
 * THE WRITES THE AUTO-LEND LIFECYCLE RUN BUILDS ITSELF (#4858, #3379 B3).
 *
 * `live-autolend-lifecycle.mjs` sends its own transactions instead of driving
 * the app, so nothing else notices when one of those calls changes shape.
 * Everything it puts in a call that sets money aside is built here, without a
 * chain, and `autolendCalls.test.mjs` encodes each call through the compiled
 * Diamond ABI and compares each commitment with the apps' shared builder
 * (`@vaipakam/lib`). A changed call therefore fails a unit test, not a
 * hand-run drive after a deploy.
 *
 * Since B3 the caller's own vault sets money aside only under its owner's
 * commitment, signed in that vault's EIP-712 domain:
 *   - `createOffer`: an `OfferPost`, whose header names the collateral the
 *     request locks;
 *   - `addLendingBalance`: a `LendingBalance`, whose header names the lending
 *     asset and the amount, then the renewal terms.
 * The drive signs with a testnet wallet's own key and proves by signature, so
 * the token approval to the Diamond is still what moves wallet funds.
 */
import { zeroAddress } from 'viem';
import { offerPostTypes, PROOF_SIG, VAULT_HEADER_FIELDS } from './offerPostExpected.mjs';

/** The `LendingBalance` commitment's members, header first
 *  (LibVaultCommitmentTypes.LENDING_BALANCE_TYPE; the test pins them). */
export const LENDING_BALANCE_TYPES = {
  LendingBalance: [
    ...VAULT_HEADER_FIELDS,
    { name: 'renewCeiling', type: 'uint256' },
    { name: 'renewInterest', type: 'bool' },
    { name: 'renewUntil', type: 'uint64' },
  ],
};

/** The run signs no renewal terms: the slot's own reinvest setting is what it
 *  tests, and it authorises nothing beyond the amount added. */
export const NO_RENEWAL = Object.freeze({ ceiling: 0n, interest: false, until: 0n });

/** A fresh random commitment nonce, never zero. */
export function freshNonce() {
  const hex = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  return BigInt(`0x${hex}`) || 1n;
}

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

/** The `OfferPost` commitment for a borrow request from
 *  {@link borrowRequestParams}: it locks the request's collateral. */
export function borrowRequestCommitment(abi, params, { nonce, deadline }) {
  return {
    primaryType: 'OfferPost',
    types: offerPostTypes(abi),
    message: {
      nonce,
      deadline,
      setAsideAsset: params.collateralAsset,
      setAsideTokenId: 0n,
      setAsideAmount: params.collateralAmountMax,
      ...params,
    },
  };
}

/** The `LendingBalance` commitment for adding `amount` of `lendingAsset`. */
export function lendingBalanceCommitment({ lendingAsset, amount, renewal = NO_RENEWAL }, { nonce, deadline }) {
  return {
    primaryType: 'LendingBalance',
    types: LENDING_BALANCE_TYPES,
    message: {
      nonce,
      deadline,
      setAsideAsset: lendingAsset,
      setAsideTokenId: 0n,
      setAsideAmount: amount,
      renewCeiling: renewal.ceiling,
      renewInterest: renewal.interest,
      renewUntil: renewal.until,
    },
  };
}

/** The typed data `commitment` is signed as, in `vault`'s own domain. */
export const commitmentTypedData = (commitment, chainId, vault) => ({
  domain: { name: 'Vaipakam Vault', version: '1', chainId, verifyingContract: vault },
  ...commitment,
});

/** Sign `commitment` with `account` and return the call's `VaultProof`. */
export async function signProof({ account, chainId, vault, commitment }) {
  const sig = await account.signTypedData(commitmentTypedData(commitment, chainId, vault));
  return { proof: PROOF_SIG, nonce: commitment.message.nonce, deadline: commitment.message.deadline, sig };
}

/** `createOffer(params, validUntil, proof)`: `validUntil` is the signed deadline. */
export const createOfferArgs = (params, proof) => [params, proof.deadline, proof];

/** `addLendingBalance(asset, amount, renewCeiling, renewInterest, renewUntil, proof)`. */
export const addLendingBalanceArgs = ({ lendingAsset, amount, renewal = NO_RENEWAL }, proof) => [
  lendingAsset,
  amount,
  renewal.ceiling,
  renewal.interest,
  renewal.until,
  proof,
];
