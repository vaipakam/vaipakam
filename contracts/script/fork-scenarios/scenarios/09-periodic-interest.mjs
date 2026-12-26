/**
 * A9 — periodic interest, and the switch it ships behind.
 *
 * Periodic interest is a governance-armed feature: the master switch
 * defaults OFF ("feature ships dormant; flipped on by governance when
 * ready"), and on this deployment it is off. So the scenario first records
 * the deployed posture — an offer carrying a cadence is refused outright —
 * and only then arms the switch on the FORK to exercise the settlement path
 * the deployment cannot currently reach. The switch is always put back.
 *
 * The connected app is consistent with the dark posture: its offer form
 * never offers a cadence (it hard-defaults to None) and only carries an
 * existing position's cadence through accept / sale / refinance. So there is
 * no user-reachable capability hidden behind the flag — this file checks the
 * contract path, not an interface gap.
 */
import { ADMIN, DIAMOND, ERC20, MOCKS, TREASURY, VENUE_ROUTE, borrower, chainNow, lender, outsider, parseUnits, pub, tx } from '../lib/chain.mjs';
import { ABIS, approveDiamond, delta, expectPosition, mint, offerParams, openLoan, txValidUntil, createOfferArgs, positionOf, read, snapshot, vaultAddressFor, STATUS, bothNfts, NFT_STATUS, perSecondInterest } from '../lib/flow.mjs';
import { f18 } from '../lib/chain.mjs';
import { sendAs, warpDays } from '../lib/impersonate.mjs';
import { simulate } from '../lib/errors.mjs';
import { cannotContinue, check, expectEq, expectLedger, observe, expectRefusal } from '../lib/report.mjs';
import { FORCED_SALE_KIND, dynamicIncentiveBps, forcedCloseWaterfall, forcedSaleQuote } from '../lib/flow.mjs';

const MONTHLY = 1;

/**
 * Warp to just past the loan's CURRENT period end plus its grace, as the chain
 * reports them — the grace bucket is governance-configurable, so a fixed
 * "31 days" is only right while that grace is at most a day.
 */
async function warpPastPeriodGrace(loanId) {
  const [, , graceEndsAt] = await read(ABIS.repayPeriodic, 'previewPeriodicSettle', [loanId]);
  const now = BigInt(await chainNow());
  const target = BigInt(graceEndsAt) + 60n;
  if (target > now) await warpDays(Number(target - now) / 86_400);
  return target;
}

export async function run() {
  const initial = await read(ABIS.numeraireConfig, 'getPeriodicInterestEnabled');
  try {
    await runPeriodic(initial);
  } finally {
    // Restore the deployment's own posture whatever happened above.
    await sendAs(ADMIN, { address: DIAMOND, abi: ABIS.numeraireConfig, functionName: 'setPeriodicInterestEnabled', args: [initial] });
  }
}

async function runPeriodic(initial) {
  const lending = MOCKS.liquidToken2;
  await mint(lender, lending, '1000000');
  await approveDiamond(lender, lending);

  // ------------------------------------------------ the deployed posture
  // Governance flips this switch when ready, so its value is configuration:
  // observed, not certified.
  observe('A9.1', 'periodic-interest master switch on this deployment (the documented default is OFF)',
    `getPeriodicInterestEnabled=${initial}`);

  // The dark-posture refusal is only testable while the switch is dark; the
  // scenario turns it off first so the row asserts regardless of the
  // deployment's own setting (the `finally` in run() restores it).
  await sendAs(ADMIN, { address: DIAMOND, abi: ABIS.numeraireConfig, functionName: 'setPeriodicInterestEnabled', args: [false] });
  const dark = await simulate(DIAMOND, ABIS.offerCreate, 'createOffer',
    await createOfferArgs(lender, await offerParams({ amount: parseUnits('100000', 18), collateralAmount: parseUnits('125', 18), durationDays: 90n, periodicInterestCadence: MONTHLY })),
    lender.address);
  expectRefusal('A9.2', 'while dark, an offer carrying a cadence is refused outright rather than silently downgraded to None', dark, 'PeriodicInterestDisabled');

  // The cap is governance-set (default 365) but bounded by a CODE ceiling of
  // 4,385 days, so a term one day past the ceiling exceeds every valid
  // setting — the probe cannot be defeated by a legitimate retune.
  const tooLong = await simulate(DIAMOND, ABIS.offerCreate, 'createOffer',
    await createOfferArgs(lender, await offerParams({ durationDays: 4386n })), lender.address);
  expectRefusal('A9.3', 'offer terms are capped — a term past the setter\'s ceiling is refused, naming the live cap', tooLong, 'OfferDurationExceedsCap');

  // ------------------------------------------- armed on the fork only
  await sendAs(ADMIN, { address: DIAMOND, abi: ABIS.numeraireConfig, functionName: 'setPeriodicInterestEnabled', args: [true] });
  const threshold = await read(ABIS.numeraireConfig, 'getMinPrincipalForFinerCadence');
  const armedNow = await read(ABIS.numeraireConfig, 'getPeriodicInterestEnabled');
  check('A9.4', 'the switch is admin-armed on the FORK to exercise the path; the deployment is untouched', armedNow === true,
    `getPeriodicInterestEnabled=${armedNow} minPrincipalForFinerCadence=${f18(threshold)} (numeraire units)`);

  // Admission filters, each named by the chain.
  const shortTerm = await simulate(DIAMOND, ABIS.offerCreate, 'createOffer',
    await createOfferArgs(lender, await offerParams({ amount: parseUnits('100000', 18), collateralAmount: parseUnits('125', 18), durationDays: 20n, periodicInterestCadence: MONTHLY })),
    lender.address);
  expectRefusal('A9.5', 'a monthly cadence on a term shorter than one interval is refused', shortTerm, 'CadenceNotAllowed');

  const small = await simulate(DIAMOND, ABIS.offerCreate, 'createOffer',
    await createOfferArgs(lender, await offerParams({ amount: parseUnits('10', 18), collateralAmount: parseUnits('0.0125', 18), durationDays: 90n, periodicInterestCadence: MONTHLY })),
    lender.address);
  // The threshold is in NUMERAIRE units, so the 10-token principal is valued
  // at the live oracle price (token and feed decimals from the chain, not a
  // $1 assumption): refused exactly when that value is below the threshold.
  const [smallPrice, smallFeedDec] = await read(ABIS.oracle, 'getAssetPrice', [lending]);
  const smallValue = (parseUnits('10', 18) * smallPrice) / 10n ** BigInt(smallFeedDec);
  const shouldRefuse = smallValue < threshold;
  check('A9.6', 'the finer-cadence principal threshold decides admission of a 10-token principal, valued at the live oracle price',
    small.ok === !shouldRefuse && (small.ok || small.name.split('(')[0] === 'CadenceNotAllowed'),
    `value=${f18(smallValue)} threshold=${f18(threshold)} -> ${small.ok ? 'admitted' : small.name}`);

  // ---------------------------------------- a periodic loan, settled
  // A 20,000-token principal with 25 collateral, small enough for the
  // collateral's exposure limit. Admission needs its live numeraire value to
  // reach the finer-cadence threshold; where the deployment's own threshold is
  // higher, the fork's admin lowers it to that value (on the FORK only, as
  // the switch above), within the setter's own bounds.
  const PRINCIPAL = parseUnits('20000', 18);
  const PLEDGE = parseUnits('25', 18);
  const [pPrice, pFeedDec] = await read(ABIS.oracle, 'getAssetPrice', [lending]);
  const principalValue = (PRINCIPAL * pPrice) / 10n ** BigInt(pFeedDec);
  if (principalValue < threshold) {
    await sendAs(ADMIN, { address: DIAMOND, abi: ABIS.numeraireConfig, functionName: 'setMinPrincipalForFinerCadence', args: [principalValue] });
  }
  // Armed and above the threshold, so a failure to open is a broken flow —
  // `openLoan` throws and the file aborts rather than recording an INFO.
  const { loanId } = await openLoan({ lender, borrower, amount: PRINCIPAL, collateralAmount: PLEDGE, durationDays: 90n, periodicInterestCadence: MONTHLY });
  const loan = await read(ABIS.loan, 'getLoanDetails', [loanId]);
  check('A9.7', 'a monthly-cadence loan opens once the feature is armed', String(loan.periodicInterestCadence) === String(MONTHLY),
    `loanId=${loanId} cadence=${loan.periodicInterestCadence} principal=${f18(loan.principal)} term=${loan.durationDays}d`);

  const early = await simulate(DIAMOND, ABIS.repayPeriodic, 'settlePeriodicInterest', [loanId, 0n, []], outsider.address);
  expectRefusal('A9.8', 'settling before the first period closes is refused', early, 'PeriodicSettleNotDue');

  await warpPastPeriodGrace(loanId);
  const preview = await read(ABIS.repayPeriodic, 'previewPeriodicSettle', [loanId]);
  // [cadence, periodEndAt, graceEndsAt, expected, paidByBorrower, shortfall, dueNow]
  check('A9.9', 'after the first interval, a settlement preview reports the period due and its shortfall before anything moves',
    Array.isArray(preview) && preview[6] === true && preview[5] > 0n && preview[5] === preview[3] - preview[4],
    JSON.stringify(preview, (_, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 220));

  // The period closes on one of two paths, chosen by whether the borrower
  // has already paid it. Here they have NOT, so settling needs a swap route:
  // the protocol sells only the collateral the shortfall needs, at the amount
  // the settler quotes from the published plan (A9.11 asserts the exact size).
  const noRoute = await simulate(DIAMOND, ABIS.repayPeriodic, 'settlePeriodicInterest', [loanId, 0n, []], outsider.address);
  expectRefusal('A9.10', 'an UNPAID period cannot be stamped closed — settling it needs a swap route, and says so', noRoute, 'PeriodicSettleSwapPathRequired');

  // Auto-liquidate path: a permissionless settler supplies the route.
  const venue = MOCKS.mockSwapAdapter;
  await tx(outsider, { address: lending, abi: (await import('../lib/chain.mjs')).ERC20, functionName: 'mint', args: [venue, parseUnits('10000000', 18)] }, 'fund venue');
  const holders = {
    lenderEOA: lender.address, lenderVault: await vaultAddressFor(lender),
    borrowerEOA: borrower.address, borrowerVault: await vaultAddressFor(borrower),
    settlerEOA: outsider.address, treasury: TREASURY, venue,
    // The swap proceeds transit the Diamond, so it is watched too: nothing
    // may be left in it, or paid out of a balance it already held.
    diamond: DIAMOND,
  };
  const tokens = { lending, collateral: MOCKS.liquidToken };
  const autoPos = await positionOf(loanId);
  // The sale size the specification fixes (#2795, owner decision 2026-10-25,
  // sell-to-need): the least collateral whose worst-case proceeds (oracle
  // value less the configured max liquidation slippage) cover the shortfall
  // plus the largest charges, never more than is pledged. The contract
  // publishes that plan; the settler quotes inside its accepted range, and
  // the sale sells exactly the quote.
  const { plan, sellAmount: quote } = await forcedSaleQuote(loanId, FORCED_SALE_KIND.Periodic);
  check('A9.10b', 'once the period is due the contract publishes a sale plan that covers the shortfall, and the quote lies inside its accepted range',
    plan.covered && plan.debt === preview[5] && quote >= plan.sell && quote <= plan.maxSell && quote < autoPos.collateralAmount,
    `plan debt=${f18(plan.debt)} sell=${f18(plan.sell)} maxSell=${f18(plan.maxSell)} covered=${plan.covered} quote=${f18(quote)} pledged=${f18(autoPos.collateralAmount)}`);
  const beforeAuto = await snapshot(tokens, holders);
  const autoReceipt = await tx(outsider, {
    address: DIAMOND, abi: ABIS.repayPeriodic, functionName: 'settlePeriodicInterest',
    args: [loanId, quote, VENUE_ROUTE],
  }, 'settlePeriodicInterest(auto)');
  const afterAuto = await snapshot(tokens, holders);
  const autoLoan = await read(ABIS.loan, 'getLoanDetails', [loanId]);
  // Spec (periodic settlement reuses the liquidation policy, sell-to-need):
  // the settler earns the dynamic incentive and the treasury the handling
  // charge, both on the shortfall the sale settles, the charge subordinated to
  // the lender; the lender receives the shortfall net of the treasury's stamped
  // share of interest; the rest of the proceeds
  // is the borrower's, paid into the borrower's vault.
  const shortfallDue = preview[5];
  const sold = beforeAuto['collateral.borrowerVault'] - afterAuto['collateral.borrowerVault'];
  const proceeds = beforeAuto['lending.venue'] - afterAuto['lending.venue'];
  const toSettler = afterAuto['lending.settlerEOA'] - beforeAuto['lending.settlerEOA'];
  const toTreasury = afterAuto['lending.treasury'] - beforeAuto['lending.treasury'];
  const toLender = afterAuto['lending.lenderEOA'] - beforeAuto['lending.lenderEOA'] + (afterAuto['lending.lenderVault'] - beforeAuto['lending.lenderVault']);
  const toBorrower = afterAuto['lending.borrowerVault'] - beforeAuto['lending.borrowerVault'];
  const [handlingFeeBps] = await read(ABIS.config, 'getLiquidationConfig');
  const settlerBps = await dynamicIncentiveBps(MOCKS.liquidToken, lending, sold, proceeds);
  // The shortfall is the whole debt and all of it is interest, so the
  // treasury's stamped share of interest applies to it as to any interest paid.
  const w = forcedCloseWaterfall({
    proceeds, incentiveBps: settlerBps, handlingBps: handlingFeeBps, treasuryFeeBps: autoPos.treasuryFeeBpsAtInit,
    principal: 0n, interest: shortfallDue, fee: 0n,
  });
  // The collateral leg too: exactly `sold` goes from the borrower's vault to
  // the venue, and no other watched holder's collateral moves.
  const colMoved = Object.keys(afterAuto).filter((k) => k.startsWith('collateral.') && afterAuto[k] !== beforeAuto[k]);
  const colLegOk = afterAuto['collateral.venue'] - beforeAuto['collateral.venue'] === sold &&
    colMoved.every((k) => k === 'collateral.venue' || k === 'collateral.borrowerVault');
  check('A9.11', 'an unpaid period is closed by selling exactly the quoted collateral (sell-to-need) — the loan stays Active, the settler earns the dynamic incentive and the treasury its subordinated handling charge on the shortfall, the lender receives the shortfall net of the treasury\'s stamped share of interest, the borrower the rest, and every unit is accounted',
    String(autoLoan.status) === '0' && colLegOk && sold === quote &&
    loan.collateralAmount - autoLoan.collateralAmount === sold &&
    toSettler === w.bonus && toTreasury === w.treasury && toLender === w.lender && toBorrower === w.borrower &&
    w.allocated === shortfallDue &&
    toSettler + toTreasury + toLender + toBorrower === proceeds,
    `gas=${autoReceipt.gasUsed} sold=${f18(sold)} quote=${f18(quote)} proceeds=${f18(proceeds)} settler=${f18(toSettler)} (${settlerBps}bps of the shortfall) ` +
    `treasury=${f18(toTreasury)} (${handlingFeeBps}bps of the shortfall) lender=${f18(toLender)} borrower=${f18(toBorrower)} shortfall=${f18(shortfallDue)}`);
  await expectPosition('A9.11c', 'the auto-settlement changes the position exactly: recorded collateral and lien down by the collateral sold, the period checkpointed and the shortfall the sale paid booked as interest settled — principal, NFTs and status unchanged',
    loanId, autoPos, {
      collateralAmount: autoPos.collateralAmount - sold, lienAmount: autoPos.lienAmount - sold,
      // The period closes: the checkpoint lands on the previewed period end,
      // and the shortfall the sale paid is booked as interest settled, so a
      // later repayment does not charge those days again.
      lastPeriodicInterestSettledAt: preview[1], interestSettled: autoPos.interestSettled + shortfallDue,
    });
  // The same settlement as an EXACT ledger, each holder on its own: the
  // lender's net shortfall and the borrower's extra both land in that side's own
  // VAULT, and no wallet but the settler's moves.
  expectLedger('A9.11d', 'the auto-settlement moves exactly: collateral vault → venue, proceeds venue → settler (incentive), treasury (handling and its stamped share of the interest), the lender\'s vault (the shortfall net of that share) and the borrower\'s vault (the rest); nothing else, neither party\'s wallet and not the Diamond',
    beforeAuto, afterAuto, {
      'collateral.borrowerVault': -sold,
      'collateral.venue': sold,
      'lending.venue': -proceeds,
      'lending.settlerEOA': w.bonus,
      'lending.treasury': w.treasury,
      'lending.lenderVault': w.lender,
      'lending.borrowerVault': w.borrower,
    });
  // What is booked as interest settled is exactly the shortfall the borrower's
  // collateral paid (the lender's part and the treasury's share of it), never
  // more: the proceeds above it are the borrower's, not prepaid interest, so a
  // later repayment or forced close credits back only what was really paid.
  check('A9.11b', 'only the shortfall the sale paid is booked as interest settled; the proceeds above it went to the borrower, not to the lender as prepaid interest',
    BigInt(autoLoan.interestSettled) - BigInt(autoPos.interestSettled) === shortfallDue && toLender === w.lender && toBorrower === w.borrower,
    `lender=${f18(toLender)} shortfall=${f18(shortfallDue)} borrower=${f18(toBorrower)} interestSettled ${f18(autoPos.interestSettled)} -> ${f18(autoLoan.interestSettled)}`);

  const twice = await simulate(DIAMOND, ABIS.repayPeriodic, 'settlePeriodicInterest', [loanId, 0n, VENUE_ROUTE], outsider.address);
  expectRefusal('A9.12', 'the same period cannot be settled twice', twice, 'PeriodicSettleNotDue');

  // Closing the auto-settled loan (#2332 item 4). The specification credits
  // interest already forwarded to the lender through a periodic
  // auto-liquidation against the interest due, so it is never charged to the
  // borrower — or paid to the lender — a second time. This loan carries
  // full-term interest and has had no partial repayment, so the interest due
  // at a repay inside the term is the full term's simple interest; the
  // borrower pays that, net of what A9.11 booked as interest settled, plus
  // the principal, and every unit of it reaches the lender and the treasury.
  {
    const settled = await read(ABIS.loan, 'getLoanDetails', [loanId]);
    const closePos = await positionOf(loanId);
    const fullTerm = (settled.principal * BigInt(settled.interestRateBps) * BigInt(settled.durationDays)) / (365n * 10_000n);
    const credited = BigInt(settled.interestSettled);
    const interestDue = fullTerm > credited ? fullTerm - credited : 0n;
    const quoted = await read(ABIS.repay, 'calculateRepaymentAmount', [loanId]);
    const quote = Array.isArray(quoted) ? quoted[0] : quoted;
    expectEq('A9.15', 'after an auto-settlement the payoff quote is the principal plus the full-term interest LESS the interest already settled to the lender',
      quote, settled.principal + interestDue,
      `fullTerm=${f18(fullTerm)} settled=${f18(credited)} principal=${f18(settled.principal)}`);
    await mint(borrower, lending, '200000');
    await approveDiamond(borrower, lending);
    const beforeClose = await snapshot(tokens, holders);
    const closeReceipt = await tx(borrower, { address: DIAMOND, abi: ABIS.repay, functionName: 'repayLoan', args: [loanId] }, 'repayLoan(after auto-settlement)');
    const afterClose = await snapshot(tokens, holders);
    const paidIn = beforeClose['lending.borrowerEOA'] - afterClose['lending.borrowerEOA'];
    const toLenderSide = (afterClose['lending.lenderEOA'] - beforeClose['lending.lenderEOA']) +
      (afterClose['lending.lenderVault'] - beforeClose['lending.lenderVault']);
    const toTreasuryOnClose = afterClose['lending.treasury'] - beforeClose['lending.treasury'];
    const elsewhere = Object.keys(afterClose).filter((k) => afterClose[k] !== beforeClose[k] &&
      !['lending.borrowerEOA', 'lending.lenderEOA', 'lending.lenderVault', 'lending.treasury'].includes(k));
    check('A9.16', 'the close charges the settled days once: the borrower pays the principal plus the full-term interest less the interest already settled, and exactly that reaches the lender and the treasury, nothing else moving',
      paidIn === settled.principal + interestDue && toLenderSide + toTreasuryOnClose === paidIn && elsewhere.length === 0,
      `gas=${closeReceipt.gasUsed} paid=${f18(paidIn)} want ${f18(settled.principal + interestDue)} lender=${f18(toLenderSide)} treasury=${f18(toTreasuryOnClose)} other=${elsewhere.join(',') || 'none'}`);
    // The treasury's share of the remaining interest is a split the
    // specification does not fix for a loan whose earlier interest was
    // settled by a sale (that sale paid a handling charge, not the interest
    // fee), so it is recorded rather than asserted.
    observe('A9.16b', 'the treasury\'s share at the close of an auto-settled loan, against the stamped fee on the interest charged at the close',
      `treasury=${f18(toTreasuryOnClose)} stampedFeeOnRemainingInterest=${f18((interestDue * BigInt(settled.treasuryFeeBpsAtInit)) / 10_000n)} (${settled.treasuryFeeBpsAtInit}bps of ${f18(interestDue)})`);
    await expectPosition('A9.16c', 'the close changes the position to Repaid, on the loan and both position NFTs; the settled-interest record and the rest stand as they were',
      loanId, closePos, { status: STATUS.Repaid, ...bothNfts(NFT_STATUS.LoanRepaid) });
  }

  // Voluntary path: a second loan whose borrower pays the period themselves.
  // A partial repayment charges ALL interest accrued to now (to the second,
  // rounded down once, #3169) and then retires the principal amount named — so to
  // pay the period rather than buy down principal, the borrower names the
  // SMALLEST principal reduction the protocol accepts (the asset's
  // `minPartialBps` floor, or one unit if there is none). What it costs is
  // asserted exactly, not described.
  const second = await openLoan({ lender, borrower, amount: PRINCIPAL, collateralAmount: PLEDGE, durationDays: 90n, periodicInterestCadence: MONTHLY, allowsPartialRepay: true });
  await warpPastPeriodGrace(second.loanId);
  const due = await read(ABIS.repayPeriodic, 'previewPeriodicSettle', [second.loanId]);
  const secondLoan = await read(ABIS.loan, 'getLoanDetails', [second.loanId]);
  const { minPartialBps } = await read(ABIS.config, 'getAssetRiskParams', [lending]);
  const minPart = (secondLoan.principal * BigInt(minPartialBps)) / 10_000n;
  const part = minPart > 0n ? minPart : 1n;
  await mint(borrower, lending, '100000');
  await approveDiamond(borrower, lending);
  const pay = await simulate(DIAMOND, ABIS.repay, 'repayPartial', [second.loanId, part], borrower.address);
  if (!pay.ok) cannotContinue('A9.13 voluntary period payment', `repayPartial(${f18(part)}) -> ${pay.name}`);
  const stampBefore = secondLoan.lastPeriodicInterestSettledAt;
  const payPos = await positionOf(second.loanId);
  const beforePay = await snapshot(tokens, holders);
  const payReceipt = await tx(borrower, { address: DIAMOND, abi: ABIS.repay, functionName: 'repayPartial', args: [second.loanId, part] }, 'repayPartial(period)');
  const afterPayBal = await snapshot(tokens, holders);
  const paid = await read(ABIS.loan, 'getLoanDetails', [second.loanId]);
  const afterPay = await read(ABIS.repayPeriodic, 'previewPeriodicSettle', [second.loanId]);
  const payAt = BigInt((await pub.getBlock({ blockNumber: payReceipt.blockNumber })).timestamp);
  const accrualStart = BigInt(secondLoan.interestAccrualStart || secondLoan.startTime);
  // #3169 — interest accrued to the second.
  const payInterest = perSecondInterest(secondLoan.principal, secondLoan.interestRateBps, payAt - accrualStart);
  const payCut = (payInterest * BigInt(secondLoan.treasuryFeeBpsAtInit)) / 10_000n;
  expectLedger('A9.13', 'the voluntary period payment costs exactly the interest accrued to now plus the minimum principal reduction, to the lender\'s vault, the treasury fee on the interest only',
    beforePay, afterPayBal, {
      'lending.borrowerEOA': -(payInterest + part),
      'lending.lenderVault': payInterest - payCut + part,
      'lending.treasury': payCut,
    }, `seconds=${payAt - accrualStart} interest=${f18(payInterest)} principalReduction=${f18(part)} (minPartialBps=${minPartialBps}) periodDue=${f18(due[3])}`);
  // Exactly ONE period closes: the stamp lands on the period end the
  // pre-payment preview reported — not merely "later", which a jump past
  // several intervals would also satisfy while forgiving the ones skipped.
  check('A9.13b', 'that payment covers the period and closes EXACTLY that one — the settled-at stamp lands on the previewed period end, nothing sold',
    payInterest >= due[3] && BigInt(paid.lastPeriodicInterestSettledAt) === BigInt(due[1]) && paid.collateralAmount === secondLoan.collateralAmount,
    `settledAt ${stampBefore} -> ${paid.lastPeriodicInterestSettledAt} (previewed period end ${due[1]}) principal ${f18(secondLoan.principal)} -> ${f18(paid.principal)} ` +
    `nextDue=${Array.isArray(afterPay) ? afterPay[1] : '?'} dueNow=${Array.isArray(afterPay) ? afterPay[6] : '?'}`);
  await expectPosition('A9.13c', 'the voluntary payment changes the position exactly: principal down by the reduction, the period checkpointed, the accrual clock restarted (#3169: no remaining-day counter moves)',
    second.loanId, payPos, {
      principal: payPos.principal - part,
      // The period is checkpointed at its previewed end and the accrual clock
      // restarts at the payment. #3169 — the full-term minimum is derived
      // from the term, so no remaining-day field changes.
      lastPeriodicInterestSettledAt: due[1], interestAccrualStart: payAt,
    });
  const stampSim = await simulate(DIAMOND, ABIS.repayPeriodic, 'settlePeriodicInterest', [second.loanId, 0n, []], outsider.address);
  expectRefusal('A9.14', 'a stamp call after a voluntary payment is refused — the period is already closed', stampSim, 'PeriodicSettleNotDue');
}
