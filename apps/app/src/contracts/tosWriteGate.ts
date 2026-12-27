/**
 * Which Diamond writes stay available to a wallet that has not accepted
 * the in-force Terms (#1961, review round 2 P1).
 *
 * WHY THIS EXISTS RATHER THAN MORE ROUTE EXEMPTIONS. Round 1 established
 * that the exit must never be gated, and I implemented that by exempting
 * whole routes. Round 2 found the hole in it: `/vpfi` also carries
 * `depositVPFIToVault*` and `setVPFIDiscountConsent`, and
 * `/positions/:loanId` carries `RefinanceFlow`, whose `createOffer`
 * originates a replacement loan. Exempting a route exempts every action
 * on it, so a wallet that had refused the Terms could take on new
 * exposure by navigating straight there.
 *
 * The fix is not a finer route list. A route is a place; the thing that
 * needs permitting is an ACTION, and the app makes 37 distinct Diamond
 * writes through one function. Classifying the writes is a closed,
 * enumerable problem with a single chokepoint; classifying every control
 * on every route is neither, and would have to be redone each time a
 * page gained a card.
 *
 * So the route exemption stays as an AFFORDANCE — a held user can still
 * reach the page that lets them repay — and this list is the
 * ENFORCEMENT. The two answer different questions and both are needed:
 * without the route exemption a held user cannot reach the repay button;
 * without this list, reaching the page hands them everything else on it.
 */
import { decodeFunctionData, toFunctionSelector, type AbiFunction } from 'viem';
import { VAULT_REFILL_ABI } from '@vaipakam/lib/reserveRefillView';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { VAULT_PROTECT_STEPS_ABI } from '@vaipakam/lib/protectedAccountView';

/**
 * Writes that must work whatever the Terms say.
 *
 * The test is not "is this harmless" but "does refusing it trap the
 * user, or their money". Everything here either reduces the user's
 * exposure, returns their own assets, or is the way out of the gate
 * itself. Anything that opens a NEW position, or changes terms in a way
 * that only matters if you keep trading, is absent on purpose.
 */
export const EXIT_WRITES: ReadonlySet<string> = new Set([
  // The gate's own escape hatch. Omitting this would make the gate
  // unpassable, which is the one bug that cannot be worked around.
  'acceptTerms',
  // Repayment.
  'repayLoan',
  'repayPartial',
  'precloseDirect',
  // The lender's forced close-out of a borrower who stopped paying.
  //
  // By this list's own test — "does refusing it trap the user, or their
  // money" — this is among the clearest entries here. The lender is
  // owed, the borrower has not paid, the grace period has expired, and
  // `triggerDefault` is the ONLY route that moves the collateral to
  // where they can claim it. Withholding it over unsigned paperwork
  // would leave a lender's capital sitting in a defaulted position with
  // no way to reach it, which is the exact trap the list exists to
  // prevent — and unlike most entries, the counterparty here has
  // already broken the agreement.
  //
  // It opens nothing: the loan is terminalised by the call. That it is
  // permissionless does not change the classification — a keeper being
  // ABLE to close it is not the same as the lender being able to, and
  // on a deployment whose keeper is idle the lender is the only one
  // with the incentive to act.
  'triggerDefault',
  // The ATOMIC handoffs (review round 11 P1). Both end the caller's own
  // position in one transaction against a commitment somebody else has
  // already made: `sellLoanViaBuyOffer` pays a lender out into a
  // standing buy offer, `transferObligationViaOffer` moves a borrower's
  // obligation to a replacement who has already offered to take it.
  //
  // I had these in the REFUSED list, and wrote a test asserting it —
  // the classification error and its own guard, shipped together. The
  // line that actually matters is not "does this touch an offer" but
  // "does the caller end up with more or less". These leave the caller
  // with nothing, which is what an exit is. Refusing them told a lender
  // who declined new Terms that their only instant exit was closed,
  // while the slow route through a listing stayed open — protecting
  // nobody and costing them the spread.
  //
  // The listing routes are deliberately NOT here: `createLoanSaleOffer`
  // and `offsetWithNewOffer` publish a standing commitment of the
  // caller's own, which is new business even though it is aimed at an
  // exit. Direct and atomic is the line.
  'sellLoanViaBuyOffer',
  'transferObligationViaOffer',
  // Claims — the user's own settled funds.
  'claimAsBorrower',
  'claimAsLender',
  // #4537 C4 — a basket lender slice a token refused at the lender's claim:
  // the same settled collateral, collected later.
  'claimBasketSlices',
  // A payment a token refused, moved from its payer's vault to the lender
  // side it was made to: settled money, and anyone may send it.
  'releaseParkedHeldLeg',
  // A past seller's interest claim (#1209): the interest they earned on a
  // position they sold, paid into their vault and withdrawn from there.
  'claimAsSeller',
  // #3744 — an offer amount kept for the offer token's holder: their own
  // money or collateral, moved into their vault.
  'collectOfferRefund',
  // #3808 — a borrowing's unused reserve: the depositor's own money.
  'withdrawBorrowingReserve',
  // A recovered account's money: each pays the account's own vault or its
  // recovery address and opens nothing.
  'withdrawLendingBalance',
  'sweepRecovered',
  // #3808 — cancelling a queued gather of the caller's own loan: it opens
  // nothing and only stops a pending change from taking effect.
  'cancelGather',
  'claimInteractionRewards',
  // The held-apart balance alone (#2489 r2) — the same settled funds as the
  // combined claim, taken on their own.
  'claimHeldInteractionRewards',
  'withdrawVPFIFromVault',
  // An operator's own service capacity deposit (#1219), live or in a retired
  // rotation epoch. It is their principal coming home, exactly like a vault
  // withdrawal; refusing it over unsigned Terms would freeze operator capital
  // that no position holds. Posting a deposit is new business and stays gated.
  'withdrawCapacityDeposit',
  'withdrawArchivedCapacityDeposit',
  // Batched claims. Permitted only when every inner call is itself an
  // exit — see `isExitWrite`.
  'multicall',
  // Withdrawing an offer reduces exposure; refusing it would pin a user
  // to a standing commitment they are no longer allowed to manage.
  'cancelOffer',
  'cancelSignedOffer',
  'teardownStaleSaleListing',
  // #3334 — the holder's own grace-period sale order refuses repayment
  // while it is open (IntentPending), and `repayLoan` is on this list: a
  // held holder must be able to take the order down to repay. Posting an
  // order, and the opt-out switches, stay gated.
  'cancelGraceSale',
  // #4534 — turning a borrowing's shared top-up off (and dropping a waiting
  // change) withdraws a standing permission to move the holder's collateral
  // between their own loans. Refusing it would keep that permission running
  // against a user who declined new Terms. Turning it on, or changing it,
  // stays gated.
  'clearSharedTopUp',
  // #4192 — taking back one side's agreement to new terms for a loan. While it
  // stands, the other side can complete the change without asking again, so
  // refusing it would keep a consent running that the user no longer gives.
  // Agreeing to new terms, and completing a change, stay gated.
  'withdrawLoanChange',
  // #3640 — starts the sale of a defaulted loan's collateral where no price is
  // left to close it out at. It moves nothing and is the lender's one way
  // forward; buying at the sale is not listed, since it traps nobody.
  'startLastSale',
  // Topping up collateral is defensive, not new business. Refusing it
  // while a position drifts toward liquidation would use a paperwork
  // rule to cost somebody their collateral — the sharpest version of
  // the trap this whole list exists to avoid.
  'addCollateral',
  // Taking back collateral the loan no longer needs (UX3-009, #2389 r1
  // P1). It returns the user's own assets and opens nothing: the
  // contract refuses any amount that would take the loan past its own
  // health and loan-to-value limits. Refusing it would hold a borrower's
  // surplus hostage to paperwork while repaying — also an exit — stays
  // open, which protects nobody.
  'partialWithdrawCollateral',
  // Withdrawing a THIRD PARTY's authority over your positions (review
  // round 4 P1). A user who declines new Terms and cannot revoke a
  // keeper is left with somebody else still able to act for them, and
  // no way to stop it — the gate would be protecting the delegate
  // rather than the user. `revokeKeeper` is unconditional; the two
  // below are permitted only in their DISABLING direction, handled in
  // `isExitWrite`, so grants and enables stay gated.
  'revokeKeeper',
  'setKeeperAccess',
  'setLoanKeeperEnabled',
  // Withdrawing the fee-deduction authority, and the cache clear it
  // needs (review round 7 P1). `setVPFIDiscountConsent` authorises
  // AUTOMATIC deductions of vaulted VPFI for fees; the contract treats
  // disabling it as security-motivated. Refusing the revocation would
  // leave open positions consuming the user's funds under a permission
  // they are no longer allowed to withdraw — the keeper case again,
  // with the user's own balance in place of a delegate.
  //
  // `pokeMyTier` is on the list because the revocation is incomplete
  // without it: it clears the mirror caches the flag leaves behind. An
  // exit that only half-completes is not an exit.
  'setVPFIDiscountConsent',
  'setAutoExtendBorrowerCaps',
  'setAutoExtendLenderCaps',
  'pokeMyTier',
  // Withdrawing the consent to be charged for paid Push alerts (#2723).
  // The same authority as the fee-deduction consent above — a standing
  // permission for VPFI to leave the user's vault — so its withdrawal is an
  // exit by the same test. Permitted only with a zero cap (see `ZERO_ONLY`):
  // agreeing to pay, or raising a cap, stays gated.
  'setNotificationFeeConsent',
  // #3721 — removing a transfer approval on one's own position token
  // (`approve(0x0, tokenId)` on the position token contract). Refusing it
  // would leave the approved address able to move the position while the
  // holder could not withdraw its authority. Permitted only with the zero
  // address (see `ZERO_ADDRESS_ONLY`): giving an approval stays gated.
  'approve',
  // Protected account mode and the depository vault. Each either takes the
  // user's own free assets out, releases a payout the user already asked
  // for, or protects the account (a lock, a cancellation, a co-signature,
  // turning protection on). Refusing any of them would trap the user's own
  // money or leave a stolen key unanswered. Loosening a setting, adding a
  // signer or a payout address and moving the account stay gated. Asking
  // to unlock is an exit too: a locked vault releases nothing, so refusing
  // it would trap every asset behind a lock the user set themselves.
  'withdrawFromVault',
  'escapeWithdraw',
  'disownUntracked',
  'releasePayout',
  'cancelPayout',
  'cosignPayout',
  // `requestUnlock` is also the PositionNFT holder lock's own unlock
  // request; with `lock`, `cancelUnlock` and `executeUnlock` (#3205) it
  // protects or frees the holder's own tokens.
  'requestUnlock',
  'lock',
  'cancelUnlock',
  'executeUnlock',
  // Protected mode's own switch-on of that holder lock (a Diamond write).
  'lockPositionNfts',
  // #3379 B2 — protected mode's record lives in the account's vault, and its
  // writes go through the vault's one entry, `protect(bytes)`. That entry
  // carries protective and loosening writes alike, so it is permitted only
  // when the VaultProtection call inside it is itself an exit (see
  // `PROTECT_EXITS`), the way `multicall` is read: the inner call decides.
  'protect',
  // #4534 — ending the reserve's refill rule, on the owner's own vault through
  // its one ledger entry, `ledger(bytes)`. It withdraws a standing permission
  // over the owner's free balance, like `clearSharedTopUp`. The inner call
  // decides (see `isLedgerExit`): nothing else that entry carries is an exit
  // this app knows. Signing a rule (`setRefillRule`) stays gated.
  'ledger',
  // Creating (or returning) the wallet's own vault, which protection now
  // needs before it can be switched on there: the retired
  // `enableProtectedMode` did the same inside its own call. It opens nothing.
  'getOrCreateUserVault',
  // The owner's own send of an NFT from its wallet to its own vault, which is
  // how an NFT is added (`nftSend.ts`, the one place that sends it): the
  // deposit's rule (#4242). Listing the NFT afterwards is `createOffer`.
  'safeTransferFrom',
  // The platform side of a posture the vault already holds (a lock, a
  // switch-on, a replacement). It only tightens, so it is an exit like the
  // lock it completes.
  'applyProtection',
  'cancelSettingChange',
  'finalizeSettingChanges',
  // #4242 — PLT-071: a wallet that is not current on the Terms is never
  // asked for them when it creates a vault, deposits into it, or changes
  // its account's safety settings, in either direction. The contracts ask
  // nothing on any of these; the app had gated deposits and the loosening
  // half of the safety settings, which the canonical rule does not allow.
  // Opening a position (PLT-070) stays gated.
  'depositToVault',
  'depositVPFIToVault',
  'depositVPFIToVaultWithPermit',
  'depositToReady',
  // The holder lock's delay is a safety setting too (the PositionNFT).
  'setLockDelay',
  // Applying a shorter wait the holder asked for, once it is due.
  'executeLockDelay',
  // The PositionNFT's move of a replaced account's tokens to the wallet that
  // replaced it: it opens nothing, and the vault's record names the receiver.
  'recover',
]);

/**
 * Whether `data`, the argument of a vault's `protect(bytes)`, is an exit.
 *
 * #4242 — every call `protect(bytes)` carries is an account safety setting
 * (lock, unlock, signers, payout addresses, the delay, replacement, the
 * account's own limits and trusted addresses, switching protection on or off,
 * the recovery address, a recovery claim, moving positions to the recovery
 * account, and applying a change that has waited), and
 * PLT-071 never asks the Terms for one, in either direction. Until #4242 only
 * the protective direction passed (#3379 B2); the design ruling on #4242
 * reads "safety settings" as all of them. A payload that does not decode
 * against those steps is still refused: it is not a safety setting
 * this app knows.
 */
function isProtectExit(data: unknown): boolean {
  if (typeof data !== 'string' || data.length < 10) return false;
  try {
    decodeFunctionData({ abi: VAULT_PROTECT_STEPS_ABI, data: data as `0x${string}` });
    return true;
  } catch {
    // Undecodable is not harmless — refuse it.
    return false;
  }
}

/** Whether `data`, the argument of a vault's `ledger(bytes)`, ends a refill
 *  rule: the one exit that entry carries. Anything else is refused. */
function isLedgerExit(data: unknown): boolean {
  if (typeof data !== 'string') return false;
  try {
    return decodeFunctionData({ abi: VAULT_REFILL_ABI, data: data as `0x${string}` }).functionName === 'endRefillRule';
  } catch {
    return false;
  }
}

/**
 * Writes permitted only when their argument turns something OFF.
 *
 * The boolean's position differs per function, so it is named rather
 * than assumed: `setKeeperAccess(bool enabled)` carries it first,
 * `setLoanKeeperEnabled(uint256 loanId, address keeper, bool enabled)`
 * third. Guessing an index here would either gate a revocation or
 * permit a grant, and the second is the one that matters.
 */
const DISABLE_ONLY: Readonly<Record<string, number>> = {
  setKeeperAccess: 0,
  setLoanKeeperEnabled: 2,
  setVPFIDiscountConsent: 0,
  // #2814 — turning one's own auto-extend consent off is always open. #3808 —
  // the borrower's limits are a borrowing's: `(borrowingId, loanId, bool
  // enabled, …)`; the lender's stay per loan, `(loanId, bool enabled, …)`.
  setAutoExtendBorrowerCaps: 2,
  setAutoExtendLenderCaps: 1,
};

/**
 * Writes permitted only when an amount argument is ZERO — the revoking value.
 * Named per function for the same reason as `DISABLE_ONLY`; a missing or
 * non-bigint argument is refused rather than read as zero.
 */
const ZERO_ONLY: Readonly<Record<string, number>> = {
  setNotificationFeeConsent: 0,
};

/**
 * Writes permitted only when an address argument is the ZERO address — the
 * revoking value. A missing or non-string argument is refused.
 */
const ZERO_ADDRESS_ONLY: Readonly<Record<string, number>> = {
  approve: 0,
};

/** Selectors of the exit writes, for inspecting batched calls. */
const EXIT_SELECTORS: ReadonlySet<string> = new Set(
  (DIAMOND_ABI_VIEM as readonly unknown[])
    .filter(
      (item): item is AbiFunction =>
        typeof item === 'object' &&
        item !== null &&
        (item as AbiFunction).type === 'function' &&
        EXIT_WRITES.has((item as AbiFunction).name) &&
        // `multicall` is the wrapper, never an inner call.
        (item as AbiFunction).name !== 'multicall',
    )
    .map((item) => toFunctionSelector(item)),
);

/** A batched call as `MulticallFacet` takes it. */
interface BatchedCall {
  callData?: `0x${string}`;
}

/**
 * True when this write may proceed without accepted Terms.
 *
 * `multicall` is the only shape needing its arguments: it is on the list
 * because batched CLAIMS go through it, and permitting the wrapper
 * unconditionally would permit anything anyone chose to batch. Every
 * inner call must be an exit in its own right, and a batch that cannot
 * be read is refused rather than assumed harmless.
 */
export function isExitWrite(functionName: string, args: readonly unknown[]): boolean {
  if (!EXIT_WRITES.has(functionName)) return false;

  // Disable-only writes: permitted when switching OFF, gated when
  // switching on. A missing or non-boolean argument is refused rather
  // than assumed to be the harmless direction.
  const flagAt = DISABLE_ONLY[functionName];
  if (flagAt !== undefined) return args[flagAt] === false;
  const zeroAt = ZERO_ONLY[functionName];
  if (zeroAt !== undefined) return args[zeroAt] === 0n;
  const zeroAddrAt = ZERO_ADDRESS_ONLY[functionName];
  if (zeroAddrAt !== undefined) {
    const who = args[zeroAddrAt];
    return typeof who === 'string' && /^0x0{40}$/i.test(who);
  }

  if (functionName === 'protect') return isProtectExit(args[0]);
  if (functionName === 'ledger') return isLedgerExit(args[0]);
  if (functionName !== 'multicall') return true;

  const calls = args[0];
  if (!Array.isArray(calls) || calls.length === 0) return false;
  return calls.every((call) => {
    const data = (call as BatchedCall)?.callData;
    if (typeof data !== 'string' || data.length < 10) return false;
    if (!EXIT_SELECTORS.has(data.slice(0, 10).toLowerCase())) return false;
    // Review round 7 P2: a selector is not an argument. A disable-only
    // write batched with `enabled: true` carries an ALLOWLISTED
    // selector while doing the opposite of the thing that earned it a
    // place on the list, and `MulticallFacet` delegatecalls it either
    // way. So the inner call is decoded and its flag read, exactly as a
    // direct submission's would be.
    try {
      const inner = decodeFunctionData({ abi: DIAMOND_ABI_VIEM, data });
      return isExitWrite(inner.functionName, (inner.args ?? []) as readonly unknown[]);
    } catch {
      // Undecodable is not harmless — refuse it.
      return false;
    }
  });
}
