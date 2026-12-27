/**
 * A8 — the lender's two ways out of an open position.
 *
 * A4 already shows a lender can LIST a position; this follows the listing
 * through to a sale, and adds the direct route that skips the listing
 * entirely. Both hand the lender side of a live loan to a new lender while
 * the borrower's position runs on unchanged.
 *
 *  - Listed: `createLoanSaleOffer` posts a vehicle offer; a buyer filling it
 *    completes the sale automatically, the same auto-link shape as the
 *    borrower's offset route (A7) — there is no manual second step.
 *  - Direct: `sellLoanViaBuyOffer` sells straight into a standing lender
 *    offer in one transaction, split into its own facet (#1780) and worth
 *    exercising for that reason alone.
 */
import { DIAMOND, MOCKS, POSITION_NFT, TREASURY, borrower, lender, outsider, parseUnits, pub, tx } from '../lib/chain.mjs';
import { ABIS, readPositionNft, ANY, NO_DRIFT_SALE_BOUNDS, acceptStoredOffer, txValidUntil, approveDiamond, createOffer, delta, expectPosition, expectReplacedToken, mint, openLoan, positionOf, read, snapshot, vaultAddressFor, waitOutTermsAge, NFT_LOCK, perSecondInterest } from '../lib/flow.mjs';
import { f18 } from '../lib/chain.mjs';
import { simulate } from '../lib/errors.mjs';
import { parseEventLogs } from 'viem';
import { cannotContinue, check, expectLedger, expectRefusal } from '../lib/report.mjs';

// A sale at par: the new lender pays EXACTLY the outstanding principal, and
// all of it reaches the seller's own vault. The interest earned up to the sale
// is neither charged nor forfeited there: it stays the seller's, recorded as
// a claim the loan's later interest pays first. Its amount is the interest
// accrued by the second to the sale's block.
async function earnedAtSale(loan, receipt) {
  const at = BigInt((await pub.getBlock({ blockNumber: receipt.blockNumber })).timestamp);
  return perSecondInterest(loan.principal, loan.interestRateBps, at - BigInt(loan.startTime));
}

// The seller's claim on the loan after a sale: one, theirs, for exactly the
// interest earned to the sale's block, and the buyer has earned nothing yet.
async function expectSellerClaim(id, loanId, loan, earned) {
  const [, principalOwed, , claims] = await read(ABIS.sellerClaim, 'getInterestLedger', [loanId]);
  check(id, 'the seller keeps the interest earned up to the sale, recorded on the loan as their one claim, and the loan owes the lender side its whole principal',
    claims.length === 1 && claims[0].seller.toLowerCase() === lender.address.toLowerCase() && claims[0].grossOwed === earned && principalOwed === loan.principal,
    `claims=${JSON.stringify(claims, (_, v) => (typeof v === 'bigint' ? String(v) : v))} want ${earned}; principalOwed=${f18(principalOwed)}`);
}

// Lender authority resolves through `ownerOf(lenderTokenId)`, not through the
// loan's cached `lender` field — so a sale is only a sale if the buyer holds
// the lender position NFT the loan now names.
async function lenderNftHolder(loan) {
  try { return await readPositionNft('ownerOf', [loan.lenderTokenId]); }
  catch { return null; }
}
const isBuyer = (a) => a !== null && a.toLowerCase() === outsider.address.toLowerCase();

export async function run() {
  const lending = MOCKS.liquidToken2;
  const collateral = MOCKS.liquidToken;
  const tokens = { lending, collateral };
  const holders = {
    lenderEOA: lender.address, lenderVault: await vaultAddressFor(lender),
    borrowerEOA: borrower.address, borrowerVault: await vaultAddressFor(borrower),
    buyerEOA: outsider.address, buyerVault: await vaultAddressFor(outsider),
    diamond: DIAMOND, treasury: TREASURY,
  };
  await mint(outsider, lending, '100000');
  await approveDiamond(outsider, lending);

  // ------------------------------------------------------- listed sale
  {
    const { loanId } = await openLoan({ lender, borrower });
    const before = await read(ABIS.loan, 'getLoanDetails', [loanId]);
    const prePos = await positionOf(loanId);

    const listing = await simulate(DIAMOND, ABIS.earlyWithdrawal, 'createLoanSaleOffer',
      [loanId, 500n, true, BigInt(3 * 86_400), ...NO_DRIFT_SALE_BOUNDS, await txValidUntil()], lender.address);
    if (!listing.ok) cannotContinue('A8.1 listing', listing.name);
    {
      const beforeList = await snapshot(tokens, holders);
      const listed = await tx(lender, {
        address: DIAMOND, abi: ABIS.earlyWithdrawal, functionName: 'createLoanSaleOffer',
        args: [loanId, 500n, true, BigInt(3 * 86_400), ...NO_DRIFT_SALE_BOUNDS, await txValidUntil()],
      }, 'createLoanSaleOffer');
      // `createLoanSaleOffer` returns nothing, so the vehicle's id comes from
      // the `LoanSaleOfferLinked` event rather than from a return value.
      expectLedger('A8.1b', 'listing the position moves no funds — the buyer pays at the fill', beforeList, await snapshot(tokens, holders), {});
      const [link] = parseEventLogs({ abi: ABIS.earlyWithdrawal, eventName: 'LoanSaleOfferLinked', logs: listed.logs });
      const saleOfferId = link.args.saleOfferId;
      const vehicle = await read(ABIS.offerCancel, 'getOffer', [saleOfferId]);
      const linked = await read(ABIS.offerCancel, 'getOfferLinkedLoanId', [saleOfferId]);
      const unchanged = await read(ABIS.loan, 'getLoanDetails', [loanId]);
      check('A8.1', 'listing posts a vehicle offer linked to the loan, and leaves the loan untouched',
        String(linked) === String(loanId) && unchanged.lender === before.lender && String(unchanged.status) === '0',
        `saleOfferId=${saleOfferId} linkedLoanId=${linked} offerType=${vehicle.offerType} ` +
        `creator=${vehicle.creator.slice(0, 10)} expiresAt=${vehicle.expiresAt}`);

      // The live sale offer locks the lender position NFT (spec: a lender
      // early-withdrawal sale offer locks the lender NFT until cancel or
      // settlement); nothing else about the position changes at listing.
      await expectPosition('A8.1c', 'listing changes the position only by locking the lender position NFT for the sale',
        loanId, prePos, { lenderNftLock: NFT_LOCK.EarlyWithdrawalSale });
      // Listing also starts the token's wait: the seller sending their own
      // token to a plain wallet is refused until it has passed.
      const lockedMove = await simulate(POSITION_NFT, ABIS.positionNft, 'transferFrom',
        [lender.address, outsider.address, before.lenderTokenId], lender.address);
      expectRefusal('A8.1d', 'right after the listing the lender position NFT cannot be transferred', lockedMove, 'PositionCoolingDown');

      const listedPos = await positionOf(loanId);
      const pre = await snapshot(tokens, holders);
      const bought = await acceptStoredOffer(saleOfferId, outsider);
      if (!bought.ok) cannotContinue('A8.2 buyer fill', bought.reason);
      {
        const post = await snapshot(tokens, holders);
        const after = await read(ABIS.loan, 'getLoanDetails', [loanId]);
        const nftHolder = await lenderNftHolder(after);
        check('A8.2', 'filling the listing hands the lender side to the buyer — the loan names them AND they hold the lender position NFT — in the same transaction',
          after.lender.toLowerCase() === outsider.address.toLowerCase() && isBuyer(nftHolder),
          `gas=${bought.gas} lender ${before.lender.slice(0, 10)} -> ${after.lender.slice(0, 10)} lenderTokenId ${before.lenderTokenId} -> ${after.lenderTokenId} ownerOf=${nftHolder} status=${after.status}`);
        const earned = await earnedAtSale(before, bought.receipt);
        expectLedger('A8.2b', 'the listed sale settles exactly: the buyer pays the principal and the seller\'s vault receives all of it; the interest earned so far is not taken',
          pre, post, {
            'lending.buyerEOA': -before.principal,
            'lending.lenderVault': before.principal,
          }, `earnedSoFar=${f18(earned)}`);
        await expectSellerClaim('A8.2c', loanId, before, earned);
        check('A8.3', 'the borrower\'s side runs on unchanged — same borrower, principal, rate and term',
          after.borrower === before.borrower && after.principal === before.principal &&
          after.interestRateBps === before.interestRateBps && after.durationDays === before.durationDays && String(after.status) === '0',
          `borrower=${after.borrower.slice(0, 10)} principal=${f18(after.principal)} rate=${after.interestRateBps}bps status=${after.status}`);
        await expectReplacedToken('A8.3c', 'the listed sale gives the buyer a distinct new lender token; the seller keeps the old one, retired',
          before.lenderTokenId, after.lenderTokenId, lender);
        await expectPosition('A8.3b', 'the listed sale changes the position exactly: the lender, the lender token and its holder become the buyer\'s, and the buyer\'s token carries no sale lock; the borrower side, terms and lien unchanged',
          loanId, listedPos, { lender: outsider.address, lenderTokenId: ANY, lenderNftOwner: outsider.address, lenderNftLock: NFT_LOCK.None });
        const late = await simulate(DIAMOND, ABIS.earlyWithdrawalSettle, 'completeLoanSaleInternal', [loanId], lender.address);
        expectRefusal('A8.4', 'only the accept completes a listed sale — a direct completion is refused', late, 'UnauthorizedCrossFacetCall');
      }
    }
  }

  // ------------------------------------------------------- direct sale
  {
    const { loanId } = await openLoan({ lender, borrower });
    const before = await read(ABIS.loan, 'getLoanDetails', [loanId]);

    // The buyer's standing lender offer, on the loan's shape. The direct
    // route sells INTO it without the lender ever listing.
    const beforeBuy = await snapshot(tokens, holders);
    const buy = await createOffer(outsider, {
      amount: before.principal,
      amountMax: before.principal,
      collateralAmount: before.collateralAmount,
      collateralAmountMax: before.collateralAmount,
      durationDays: before.durationDays,
    });
    const standing = await read(ABIS.offerCancel, 'getOffer', [buy.offerId]);
    expectLedger('A8.5b', 'the buyer\'s standing lender offer escrows exactly its principal, buyer wallet → buyer vault',
      beforeBuy, await snapshot(tokens, holders), { 'lending.buyerEOA': -standing.amount, 'lending.buyerVault': standing.amount });
    check('A8.5', 'a buyer posts a standing lender offer matching the loan',
      standing.creator.toLowerCase() === outsider.address.toLowerCase() && String(standing.offerType) === '0' && standing.amount === before.principal,
      `loanId=${loanId} buyOfferId=${buy.offerId}`);

    await waitOutTermsAge(buy.offerId);
    const notLender = await simulate(DIAMOND, ABIS.earlyWithdrawalDirect, 'sellLoanViaBuyOffer',
      [loanId, buy.offerId, ...NO_DRIFT_SALE_BOUNDS, await txValidUntil()], outsider.address);
    expectRefusal('A8.6', 'only the current lender can sell the position', notLender, 'NotNFTOwner');

    const sim = await simulate(DIAMOND, ABIS.earlyWithdrawalDirect, 'sellLoanViaBuyOffer',
      [loanId, buy.offerId, ...NO_DRIFT_SALE_BOUNDS, await txValidUntil()], lender.address);
    if (!sim.ok) cannotContinue('A8.7 direct sale', sim.name);
    const directPos = await positionOf(loanId);
    const pre = await snapshot(tokens, holders);
    const receipt = await tx(lender, {
      address: DIAMOND, abi: ABIS.earlyWithdrawalDirect, functionName: 'sellLoanViaBuyOffer',
      args: [loanId, buy.offerId, ...NO_DRIFT_SALE_BOUNDS, await txValidUntil()],
    }, 'sellLoanViaBuyOffer');
    const post = await snapshot(tokens, holders);
    const after = await read(ABIS.loan, 'getLoanDetails', [loanId]);
    const nftHolder = await lenderNftHolder(after);
    check('A8.7', 'a direct sale hands the lender side over in ONE transaction, with no listing — the buyer holds the lender position NFT',
      after.lender.toLowerCase() === outsider.address.toLowerCase() && isBuyer(nftHolder) && after.borrower === before.borrower && String(after.status) === '0',
      `gas=${receipt.gasUsed} lender ${before.lender.slice(0, 10)} -> ${after.lender.slice(0, 10)} lenderTokenId ${before.lenderTokenId} -> ${after.lenderTokenId} ownerOf=${nftHolder} status=${after.status}`);
    // The buyer's principal was escrowed in their vault when they posted the
    // standing offer, so the direct sale draws it from there.
    const earned = await earnedAtSale(before, receipt);
    expectLedger('A8.7b', 'the direct sale settles exactly: the principal leaves the buyer\'s vault and all of it reaches the seller\'s; the interest earned so far is not taken',
      pre, post, {
        'lending.buyerVault': -before.principal,
        'lending.lenderVault': before.principal,
      }, `earnedSoFar=${f18(earned)}`);
    await expectSellerClaim('A8.7e', loanId, before, earned);
    await expectReplacedToken('A8.7d', 'the direct sale gives the buyer a distinct new lender token; the seller keeps the old one, retired',
      before.lenderTokenId, after.lenderTokenId, lender);
    await expectPosition('A8.7c', 'the direct sale changes the position exactly: the lender, the lender token and its holder become the buyer\'s; the borrower side, terms and lien unchanged',
      loanId, directPos, { lender: outsider.address, lenderTokenId: ANY, lenderNftOwner: outsider.address });
  }
}
