/**
 * vault-takings.mjs — a balance already in a vault is never taken without a
 * word (rule 7 of check-holder-step-reasons.mjs).
 *
 * An owner's step that commits or pays a balance already in the vault must
 * draw on what the account may spend at once (`LibOwnSpend.spend`, or the
 * Ready balance itself). A list of the callers of those two would not find a
 * step that forgets to ask, so this looks from the money's side: it reads,
 * from the compiler's AST, every place where vault money is taken, and each
 * place must be answered for in {ANSWERS}. A place is
 *
 *   - an opening or raising of a lien or a reserve (`LibEncumbrance`, and a
 *     direct write to a vault's own ledger through `LibVaultLedger`);
 *   - an outflow into the Diamond or to the treasury (`LibVaultOutflow`);
 *   - a call to a HOST: a Diamond-only step or library helper that does one
 *     of the two for whoever calls it. The host itself answers "host", and
 *     every caller of it is a place of its own.
 *
 * The answers:
 *
 *   step(name)        a step that takes the owner's own free balance. The
 *                     function at the place must itself reach a draw, through
 *                     its own contract's functions and libraries;
 *   fee(name)         a fee the rules let through without a draw;
 *   notFree(why)      not free vault money: ARRIVED in the same call, LIENED
 *                     already (moved from one lien to another, or released in
 *                     this step), or FORCED, not the owner's own step;
 *   record(why)       a note in the vault's ledger that commits nothing new;
 *   host()            passes on; its callers answer.
 *
 * What this proves is presence, not the path: that a step's function reaches
 * a draw, not that every branch of it does. The tests of each step prove the
 * branch. It also reads names, so a new function in either library is refused
 * until it is listed below.
 */
import { walk, enclosingName } from '../check-loan-terms-writer.mjs';

const LIENS = 'src/libraries/LibEncumbrance.sol';
const LEDGER = 'src/libraries/LibVaultLedger.sol';
const OUTFLOW = 'src/libraries/LibVaultOutflow.sol';
const LOCK = 'src/libraries/LibSanctionedLock.sol';

/** `LibEncumbrance` functions that open, raise or move a lien. */
export const RAISES = new Set([
  'createCollateralLien', 'incrementCollateralLien', 'recreateCollateralLien', 'moveCollateralLien',
  'rekeyCollateralLienOnRefinance', 'createBasketCollateralLien', 'incrementBasketLegLien', 'moveBasketCollateralLien',
  'setLenderProceeds', 'encumberSellerInterest', 'encumberActiveHeld', 'migrateActiveHeld',
  'encumberBorrowerProceeds', 'migrateBorrowerHeld', 'encumberParkedLeg', 'holdForOfferToken', 'rekeyLienToHolder',
  'lienBorrowingReserve', 'lienAdvanceSetAside', 'lienLendingBalance', 'setRentLien',
  'lienAuctionCollateral', 'lienAuctionBid', 'lienFillCollateral', 'lienFillPrincipal',
  'createOfferPrincipalLien', 'incrementOfferPrincipalLien', 'lienOfferBasket',
]);

/** Its other functions: they lower or end a lien, restate terms, or read. */
export const NOT_RAISES = new Set([
  'releaseCollateralLien', 'decrementCollateralLien', 'releaseLenderProceeds', 'reduceLenderProceeds',
  'releaseSellerInterest', 'releaseOfferTokenHold', 'unlienBorrowingReserve', 'unlienAdvanceSetAside',
  'releaseActiveHeld', 'releaseActiveHeldPart', 'capActiveHeld', 'capBorrowerHeldReservation',
  'releaseBorrowerProceeds', 'releaseParkedLeg', 'unlienAuctionCollateral', 'unlienAuctionBid',
  'releaseFillCollateral', 'releaseFillPrincipal', 'unlienLendingBalance', 'decrementOfferPrincipalLien',
  'releaseOfferPrincipalLien', 'releaseOfferBasket', 'decrementBasketLegLien', 'releaseBasketCollateralLien',
  'markBasketLienSplit', 'stateTerms', 'restateTerms', 'stateBasketTerms', 'followLoan', 'notifyTierExclusion',
  'freeBalance', 'vaultFree', 'lienCounts', 'lienUser', 'vpfiReservedOnSide', 'basketVpfiOwed', 'basketLienOf',
]);

/** `LibVaultLedger` functions that write to a vault's own ledger. */
export const LEDGER_WRITES = new Set([
  'adjust', 'lienAdjust', 'lienOpenBasket', 'lienEnd', 'lienMove', 'lienReplace', 'lienFollow',
  'restateCollateralTerms', 'setCollateralTerms', 'lienFunded', 'lienRenew', 'lienReturnPaid', 'lienPrincipalBack',
  'lienAdvance', 'lienAdvanceOwed', 'lienFundingClosed', 'refillReserve', 'endRefillRule',
]);
export const LEDGER_READS = new Set(['refillRoomOf', 'vaultOf', 'figures', 'tracked', 'liened', 'held', 'bound']);

/** `LibVaultOutflow` functions that end at the platform. */
export const TO_PLATFORM = new Set(['toDiamond', 'toDiamondERC20', 'toDiamondExact', 'tryToDiamond', 'toTreasury']);

/** Its other functions: they pay the owner's side or another party, move nothing, or grant. */
export const NOT_TO_PLATFORM = new Set([
  'toOwner', 'toAllowlisted', 'toRecovery', 'releaseOwn', 'toOfferHolder', 'offerHolderCall', 'toPositionHolder',
  'toCounterparty', 'toConsolidatedHolder', 'toMatchedCounterparty', 'toClaimCustody', 'toBorrowerAtAccept',
  'toIncentive', 'toIntegratorShare', 'toReferralShare', 'toAdvanceHolder', 'toAdvanceLender', 'toLiquidationBuyer',
  'toSellerClaim', 'toListingEscrow', 'toCustodyClass', 'grant', 'closeGrant', 'bookListedLot',
]);

/** `LibSanctionedLock` functions that bring a balance to the Diamond. */
export const PULLS = new Set(['pullToDiamond', 'pullToDiamondExact']);

/** Its other functions: they pay a party's vault, resolve one, or keep the claim bar. */
export const NOT_PULLS = new Set([
  'begin', 'beginMoveOut', 'endMoveOut', 'end', 'noteLocked', 'resolveVault',
  'depositLocked', 'depositLockedInFull', 'depositLockedFrom', 'depositLockedFromVault',
  'mustFreezeParty', 'recordFrozenClaimant', 'clearConfirmedFlag', 'recordFrozenClaimantForLoan',
  'frozenClaimant', 'clearFrozenClaimant', 'releaseMarkOnMove', 'requireClaimantClean',
]);

/** Every function of these libraries is in one of its two lists; an unlisted one is refused. */
const LISTED = new Map([
  [LIENS, [RAISES, NOT_RAISES]],
  [LEDGER, [LEDGER_WRITES, LEDGER_READS]],
  [OUTFLOW, [TO_PLATFORM, NOT_TO_PLATFORM]],
  [LOCK, [PULLS, NOT_PULLS]],
]);

/**
 * The hosts, by the name their callers use. A name that other code shares is
 * given with its library. `treasuryShareOrPark` pays from three sources; only
 * a share taken from a vault is a place (see {fromVault}).
 */
export const HOSTS = new Set([
  'createOfferPrincipalLien', 'incrementOfferPrincipalLien',
  'incrementCollateralLien', 'returnCollateralAndRelien', 'recreateCollateralLien', 'moveCollateralLien',
  'setRentLien', 'incrementBasketLegLien', 'rekeyCollateralLienOnRefinance', 'consolidateBasketLegs',
  'vaultFeeToTreasury', 'collectFeeFromVault', ...PULLS, 'lienCreatorStake',
  'LibRentLien.set', 'LibBasketOfferCreate.finish', 'LibLoanLien.moveTo',
  'treasuryShareOrPark',
]);

/** What a step's function has to reach. */
export const DRAWS = new Set(['LibOwnSpend.spend', 'LibReadyBalance.spendViaHost', 'spendReady']);

export const step = (name) => ({ kind: 'step', name });
export const fee = (name) => ({ kind: 'fee', name });
export const notFree = (why, text) => ({ kind: 'notFree', why, text });
export const record = (text) => ({ kind: 'record', text });
export const host = () => ({ kind: 'host' });
/** The same answer for `n` takings of one kind in one function. */
export const times = (n, answer) => ({ ...answer, times: n });

export const WHY = new Set(['ARRIVED', 'LIENED', 'FORCED']);
const arrived = (text) => notFree('ARRIVED', text);
const liened = (text) => notFree('LIENED', text);
const forced = (text) => notFree('FORCED', text);

const facet = (name, fns) => Object.entries(fns).map(([fn, a]) => [`src/facets/${name}.sol:${name}.${fn}`, a]);
const lib = (name, fns) => Object.entries(fns).map(([fn, a]) => [`src/libraries/${name}.sol:${name}.${fn}`, a]);

/** Every place, and its answer per taking. */
export const ANSWERS = Object.fromEntries([
  // ── Steps that take the owner's own free balance ─────────────────────────
  ...facet('AddCollateralFacet', {
    _addCollateral: { incrementCollateralLien: step('collateral added') },
    _addToLeg: { incrementBasketLegLien: step('collateral added') },
  }),
  ...facet('AutoExtendChargeFacet', {
    _drawFromHolder: { toDiamondExact: times(2, step('the charge of a renewal; the reserve pays first, from its own lien')) },
  }),
  ...facet('InstantFillFacet', { fillInstant: { lienFillCollateral: step('the collateral of an instant borrow') } }),
  ...facet('PerkFacet', { purchasePerk: { toDiamondERC20: step("a purchase in the platform's token") } }),
  ...facet('RateAuctionFacet', {
    _hold: {
      lienAuctionCollateral: step('committed to a rate auction'),
      lienAuctionBid: step('committed to a rate auction'),
    },
  }),
  ...facet('ReserveRefillFacet', {
    refillApply: {
      lienBorrowingReserve: step("a group's reserve"),
      refillReserve: record('counts the refill against the rule its owner set'),
    },
  }),
  ...facet('StandingInstructionFacet', {
    _fundReserve: { lienBorrowingReserve: step("a group's reserve") },
    setReserveLeg: { endRefillRule: record('ends a refill rule') },
  }),
  ...facet('VaultAssetRepayFacet', { _sell: { toDiamondExact: step('a repayment from the vault, in another asset') } }),
  ...facet('VaultRepayFacet', {
    payRepaymentFromVault: { pullToDiamondExact: step('a repayment from the vault') },
    payPartialFromVault: { pullToDiamondExact: step('a repayment from the vault') },
  }),
  ...facet('LendingBalanceFacet', {
    addLendingBalance: { lienLendingBalance: step('an amount set aside to lend') },
    renewFromLoan: { lienLendingBalance: liened('what the ended loan returned, held for its lender') },
  }),
  ...facet('LenderSideFacet', {
    repayAdvance: { lienAdvance: step("the holder's repayment of an advance") },
    _book: { lienAdvanceSetAside: arrived('the part of an arriving payment owed on an advance') },
    _setAsideInKind: { lienAdvanceSetAside: arrived('the part of an arriving payment owed on an advance') },
    _payOne: { treasuryShareOrPark: liened("the fee on an advance's repayment, set aside or drawn by the step") },
  }),
  ...facet('OfferMaterializeFacet', {
    _materializeSignedOffer: { lienCreatorStake: step('a signed offer filled') },
  }),
  ...facet('BasketOfferFacet', {
    createSignedBasketOfferVault: { 'LibBasketOfferCreate.finish': step('a signed offer filled') },
    createBasketOffer: { 'LibBasketOfferCreate.finish': arrived("the creator's stake, brought in by the creation") },
    createBasketSaleOffer: { 'LibBasketOfferCreate.finish': arrived('a sale listing stakes nothing from the vault') },
  }),

  // ── Fees and settlement ──────────────────────────────────────────────────
  ...lib('LibFeeEntitlement', { resolveAndCharge: { tryToDiamond: fee("the tariff paid in the platform's token") } }),
  ...lib('LibNotificationFee', { bill: { toDiamondERC20: fee('the notification fee') } }),

  // ── Hosts: their callers answer ──────────────────────────────────────────
  ...facet('EncumbranceMutateFacet', {
    createOfferPrincipalLien: { createOfferPrincipalLien: host() },
    incrementOfferPrincipalLien: { incrementOfferPrincipalLien: host() },
  }),
  ...facet('CollateralLienFacet', {
    incrementCollateralLien: { incrementCollateralLien: host() },
    returnCollateralAndRelien: { incrementCollateralLien: host() },
    recreateCollateralLien: { recreateCollateralLien: host() },
    moveCollateralLien: { moveCollateralLien: host() },
    rekeyCollateralLienOnRefinance: { rekeyCollateralLienOnRefinance: host() },
    setRentLien: { setRentLien: host() },
    incrementBasketLegLien: { incrementBasketLegLien: host() },
    consolidateBasketLegs: { moveBasketCollateralLien: host() },
    releaseCollateralLien: { setRentLien: record("ends a rental's lien with its loan") },
  }),
  ...facet('TreasuryFeeFacet', { collectFeeFromVault: { toTreasury: host() } }),
  ...facet('TreasuryParkFacet', {
    treasuryShareOrPark: { collectFeeFromVault: host(), encumberParkedLeg: host() },
    releaseParkedTreasury: { collectFeeFromVault: liened("a treasury share parked under its own lien") },
  }),
  ...lib('LibFacet', {
    vaultFeeToTreasury: { collectFeeFromVault: host() },
    treasuryShareOrPark: { treasuryShareOrPark: host() },
  }),
  ...lib('LibSanctionedLock', { pullToDiamond: { toDiamondERC20: host() } }),
  ...lib('LibRentLien', { set: { setRentLien: host() } }),
  ...lib('LibLoanLien', { moveTo: { moveCollateralLien: host() } }),
  ...lib('LibOfferCreate', { lienCreatorStake: { createOfferPrincipalLien: host() } }),
  ...lib('LibBasketOfferCreate', { finish: { createOfferPrincipalLien: host(), lienOfferBasket: host() } }),

  // ── Offers and openings ──────────────────────────────────────────────────
  ...facet('OfferCreateFacet', {
    createOffer: { lienCreatorStake: arrived("the creator's stake, brought in by the creation") },
    createTakeoverOffer: { lienCreatorStake: arrived("the creator's stake, brought in by the creation") },
    createOfferInternal: { lienCreatorStake: arrived("the creator's stake, brought in by the creation") },
    createCollectionParent: { lienCreatorStake: arrived("the creator's stake, brought in by the creation") },
  }),
  ...facet('OfferMutateFacet', {
    _settleAmountDelta: { incrementOfferPrincipalLien: times(2, arrived("the raise, pulled from the creator's wallet")) },
    _settleCollateralDelta: { incrementOfferPrincipalLien: arrived("the raise, pulled from the creator's wallet") },
  }),
  ...facet('OfferCancelFacet', { refundOfferEscrow: { holdForOfferToken: liened("the offer's own lien, held for its token") } }),
  ...facet('OfferAcceptFacet', { _acceptOfferValue: { toDiamondExact: liened("the lender's offer principal") } }),
  ...facet('OfferAcceptFeeFacet', { _chargeFee: { vaultFeeToTreasury: liened('the opening fee, out of the principal lent') } }),
  ...facet('LoanFacet', {
    initiateLoan: { createCollateralLien: liened("the offer's lien, or collateral the accept brought in") },
    _applyRentalPrepayIfNft: { 'LibRentLien.set': liened("the offer's lien, or rent the accept brought in") },
  }),
  ...facet('BasketLoanFacet', {
    openBasketCollateral: { createBasketCollateralLien: liened("the offer's lien, or collateral the accept brought in") },
  }),
  ...facet('RateAuctionSettleFacet', {
    settleAuctionBid: {
      lienFillPrincipal: liened("the bid's own lien"),
      lienFillCollateral: liened("the auction's own lien"),
    },
  }),
  ...facet('LenderAdvanceFacet', {
    _open: {
      treasuryShareOrPark: liened("the fee, out of the lending balance's lien"),
      lienAdvance: record('notes the advance on the row of the loan it is taken on'),
    },
  }),
  ...facet('MarketLedgerFacet', {
    onSlotFilled: { lienFunded: record('notes the loan a lending balance funded') },
    onSlotReleased: { lienFundingClosed: record('closes that note') },
    onSlotAdvance: { lienAdvanceOwed: record('restates what an advance is owed') },
  }),
  ...facet('FlashLoanFacet', { _book: { vaultFeeToTreasury: arrived('the fee that came back with the flash loan') } }),

  // ── A position changes hands ─────────────────────────────────────────────
  ...facet('EarlyWithdrawalDirectFacet', {
    _sellLoanViaBuyOfferImpl: { toDiamondExact: liened("the buying offer's principal") },
  }),
  ...facet('InstantTakeoverFacet', { _takeover: { toDiamondExact: liened("the buyer's lending balance") } }),
  ...facet('RefinanceFacet', { _refinanceLoanLogic: { rekeyCollateralLienOnRefinance: liened("the old loan's collateral") } }),
  ...facet('PrecloseFacet', {
    precloseDirect: { 'LibRentLien.set': liened('the prepaid rent, lowered to its refund') },
    transferObligationViaOffer: {
      'LibRentLien.set': times(2, liened("the prepaid rent, lowered; and the new renter's, from their offer")),
      treasuryShareOrPark: liened('the fee, out of the prepaid rent'),
      recreateCollateralLien: liened("the incoming borrower's offer collateral"),
    },
  }),
  ...lib('LibConsolidation', {
    consolidateToHolder: { rekeyLienToHolder: liened("the claim's own lien, moved to the holder") },
    _moveBorrowerCollateral: { consolidateBasketLegs: liened("the loan's collateral, moved to the holder") },
    _moveNFT: { toDiamond: times(2, liened("the loan's collateral, moved to the holder")) },
  }),
  ...lib('LibLenderSide', {
    moveHeldAtSale: {
      migrateActiveHeld: liened('what is held for the lender, moved to the buyer'),
      pullToDiamondExact: liened('what is held for the lender, moved to the buyer'),
    },
    reserveHeld: { encumberActiveHeld: arrived('a payment held for the lender') },
    applyFinalReservation: { setLenderProceeds: arrived("the lender's final proceeds") },
    notePrincipalArrived: { lienPrincipalBack: record('notes principal that came back') },
  }),

  // ── Settlement legs ──────────────────────────────────────────────────────
  ...facet('SettlementLegFacet', {
    refinancePayoffOrPark: {
      toDiamondERC20: liened("the new lender's principal, parked by the accept"),
      encumberParkedLeg: arrived('a refused leg stays where it is, under a lien'),
    },
    payRentalLegs: { treasuryShareOrPark: liened('the fee, out of the prepaid rent') },
    _fromWalletOrPark: { encumberParkedLeg: arrived("a leg paid from the payer's wallet into their vault") },
    deliverLenderDueFromVaultOrPark: { encumberParkedLeg: liened("the payment reserve's leg, refused, liened again") },
    vaultLegToStoredLender: { pullToDiamondExact: liened("the payment reserve's leg") },
    moveFallbackSliceOrPark: { encumberParkedLeg: liened("the lender's slice of the collateral") },
    _parkFromDiamond: { encumberParkedLeg: arrived('a refused leg, put into the vault under a lien') },
    _fromVaultOrPark: { encumberParkedLeg: liened('a leg its step already drew or released, refused, liened again') },
  }),
  ...facet('SellerClaimFacet', {
    _deliverOrPark: { encumberParkedLeg: arrived('a refused leg stays with its payer, under a lien') },
    _setAsideForSeller: { encumberSellerInterest: arrived("a seller's interest, delivered to them") },
  }),
  ...facet('ClaimFacet', { claimHeldForLender: { lienReturnPaid: record('notes a return that was paid out') } }),
  ...facet('ClaimPartsFacet', {
    holdBorrowerShare: {
      encumberBorrowerProceeds: arrived("the borrower side's share, put into the vault"),
      encumberParkedLeg: arrived("the borrower side's share, put into the vault"),
    },
  }),
  ...facet('StandingInstructionStepFacet', {
    topUpLoan: { incrementCollateralLien: liened('the collateral reserve') },
    _topUpBasketLeg: { incrementBasketLegLien: liened('the collateral reserve') },
    payRepaymentFromReserve: { treasuryShareOrPark: liened('the payment reserve') },
    _drawPayment: { pullToDiamondExact: liened('the payment reserve') },
  }),
  ...facet('SharedTopUpFacet', { moveShared: { incrementCollateralLien: liened("another loan's collateral, in one group") } }),
  ...facet('RepayFacet', {
    repayLoan: { 'LibRentLien.set': liened('the prepaid rent, lowered') },
    repayPartial: {
      'LibRentLien.set': liened('the prepaid rent, lowered'),
      treasuryShareOrPark: liened('the fee, out of the prepaid rent'),
    },
  }),
  ...facet('RepayPeriodicFacet', {
    autoDeductDaily: {
      'LibRentLien.set': liened('the prepaid rent, lowered'),
      treasuryShareOrPark: liened('the fee, out of the prepaid rent'),
    },
  }),

  // ── Collateral sold, liquidated or returned ──────────────────────────────
  ...facet('CollateralSwapFacet', {
    swapCollateral: { toDiamondExact: liened("the loan's collateral") },
    _rebase: { recreateCollateralLien: arrived('what the swap bought') },
  }),
  ...facet('ConsolidationFacet', { pullForSale: { pullToDiamond: liened("the loan's collateral") } }),
  ...facet('SwapToRepayFacet', {
    _swapToRepayFull: {
      pullToDiamond: liened("the loan's collateral"),
      returnCollateralAndRelien: arrived('collateral the sale left over'),
    },
  }),
  ...facet('SwapToRepayPartialFacet', {
    _swapToRepayPartial: {
      pullToDiamondExact: liened("the loan's collateral"),
      toDiamondExact: liened("the loan's collateral"),
      returnCollateralAndRelien: arrived('collateral the sale left over'),
    },
  }),
  ...lib('LibSwapToRepayIntentSettlement', {
    _runSettlement: { incrementCollateralLien: arrived('collateral the fill left over') },
  }),
  ...lib('LibBasketLegSale', { _pull: { pullToDiamond: liened("the loan's collateral") } }),
  ...facet('RiskMatchLiquidationFacet', { _payLeg: { toDiamondExact: forced('an internal match, of the collateral') } }),
  ...facet('ForcedSaleFacet', { _open: { pullToDiamond: forced('a forced sale, of the collateral') } }),
  ...facet('DefaultedFacet', { triggerDefault: { treasuryShareOrPark: times(2, forced('a default, out of the prepaid rent')) } }),
  ...facet('BasketInKindFacet', { _treasuryShare: { treasuryShareOrPark: forced('a close-out in kind, of the collateral') } }),
  ...facet('FallbackCustodyFacet', {
    _moveOut: { pullToDiamond: forced('a close-out, of the collateral') },
    _treasurySliceOrPark: { treasuryShareOrPark: forced('a close-out in kind, of the collateral') },
  }),

  // ── Figures of the vault's ledger that are no lien ───────────────────────
  ...lib('LibBorrowing', { prune: { endRefillRule: record("ends the refill rule of a group that is over") } }),
  ...lib('LibProtectedAccount', {
    queuePayout: { adjust: record('holds back what its owner asked to withdraw') },
    cancelPayout: { adjust: record('ends that hold') },
    beginRelease: { adjust: record('ends that hold') },
  }),
  ...lib('LibVaipakam', {
    recordVaultDeposit: { adjust: record('the tracked balance') },
    recordVaultWithdraw: { adjust: record('the tracked balance') },
  }),
]);

const lone = (e) => (e?.nodeType === 'TupleExpression' ? e.components : null);

/** Does this mention of `treasuryShareOrPark` take from a vault? Anything
 *  but a source that names the wallet or the Diamond counts as one. */
function fromVault(node, parent) {
  let source;
  if (parent?.nodeType === 'FunctionCall') {
    if (parent.expression === node) source = parent.arguments?.[0];
    else if (parent.expression?.memberName === 'encodeCall') source = lone(parent.arguments?.[1])?.[0];
  }
  if (source?.nodeType === 'Literal') return !['0', '2'].includes(source.value);
  if (source?.nodeType === 'Identifier') return !['FROM_WALLET', 'FROM_DIAMOND'].includes(source.name);
  return true;
}

/** What `node`, a member access, takes from a vault, or null. */
function takingOf(node, parent) {
  const name = node.memberName;
  const of = node.expression?.nodeType === 'Identifier' ? node.expression.name : null;
  if (of === 'LibEncumbrance') return RAISES.has(name) ? name : null;
  if (of === 'LibVaultLedger') return LEDGER_WRITES.has(name) ? name : null;
  if (of === 'LibVaultOutflow') return TO_PLATFORM.has(name) ? name : null;
  if (HOSTS.has(`${of}.${name}`)) return `${of}.${name}`;
  if (!HOSTS.has(name)) return null;
  return name !== 'treasuryShareOrPark' || fromVault(node, parent) ? name : null;
}

/** The places, each function's calls and draws, and the three libraries' names. Pure. */
export function scanTakings(units) {
  const out = { places: new Map(), calls: new Map(), draws: new Set(), unlisted: [] };
  const add = (map, key, make) => map.get(key) ?? map.set(key, make()).get(key);
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    walk(unit, (node, ancestors) => {
      if (node.nodeType === 'FunctionDefinition' && node.visibility !== 'private') {
        const known = LISTED.get(path);
        const owner = ancestors.at(-1);
        if (known && owner?.nodeType === 'ContractDefinition' && owner.contractKind === 'library' && !known.some((k) => k.has(node.name))) {
          out.unlisted.push(`${path}:${owner.name}.${node.name}`);
        }
        return;
      }
      if (node.nodeType !== 'MemberAccess' && node.nodeType !== 'Identifier') return;
      const fn = enclosingName(ancestors);
      if (fn.endsWith('<top-level>')) return;
      const parent = ancestors.at(-1);
      if (node.nodeType === 'Identifier') {
        // A call to a function of the same contract, for the reach of a step.
        if (parent?.nodeType === 'FunctionCall' && parent.expression === node) {
          add(out.calls, fn, () => new Set()).add(`${fn.split('.')[0]}.${node.name}`);
        }
        return;
      }
      const of = node.expression?.nodeType === 'Identifier' ? node.expression.name : null;
      if (DRAWS.has(node.memberName) || DRAWS.has(`${of}.${node.memberName}`)) out.draws.add(fn);
      if (of) add(out.calls, fn, () => new Set()).add(`${of}.${node.memberName}`);
      if (path === LIENS || path === LEDGER) return;
      const taking = takingOf(node, parent);
      if (!taking) return;
      const at = add(out.places, `${path}:${fn}`, () => new Map());
      at.set(taking, (at.get(taking) ?? 0) + 1);
    });
  }
  return out;
}

/** Does the function `fn` reach a draw, inside its contract and libraries? */
function reachesDraw(found, fn) {
  const seen = new Set([fn]);
  for (const at of seen) {
    if (found.draws.has(at)) return true;
    for (const next of found.calls.get(at) ?? []) {
      if (next.split('.')[0] === fn.split('.')[0] || next.startsWith('Lib')) seen.add(next);
    }
  }
  return false;
}

/** Problems with `found`. Pure. */
export function takingProblems(found, answers = ANSWERS) {
  const problems = found.unlisted.map(
    (at) => `${at}: this check does not know whether it takes vault money (raises a lien, writes the vault's ledger, pays the platform) — list it in script/lib/vault-takings.mjs`,
  );
  for (const [site, takings] of found.places) {
    for (const [taking, n] of takings) {
      const a = answers[site]?.[taking];
      if (!a) {
        problems.push(
          `${site}: takes vault money (${taking}) without an answer — a step that takes the owner's own balance draws on it first (LibOwnSpend.spend); name the step, or the reason it is not free vault money, in script/lib/vault-takings.mjs`,
        );
        continue;
      }
      if ((a.times ?? 1) !== n) {
        problems.push(`${site}: takes vault money (${taking}) ${n} times, its answer covers ${a.times ?? 1}`);
      }
      if (a.kind === 'step' && !reachesDraw(found, site.split(':')[1])) {
        problems.push(`${site}: ${taking} is the step "${a.name}", which takes the owner's own balance, and it reaches no draw (LibOwnSpend.spend or spendReady)`);
      }
    }
  }
  for (const [site, takings] of Object.entries(answers)) {
    for (const [taking, a] of Object.entries(takings)) {
      if (a.kind === 'notFree' && !WHY.has(a.why)) problems.push(`${site}: ${taking} has no known reason (${a.why})`);
      if (!found.places.get(site)?.has(taking)) {
        problems.push(`${site}: no longer takes vault money (${taking}) — remove its answer from script/lib/vault-takings.mjs`);
      }
    }
  }
  return problems;
}
