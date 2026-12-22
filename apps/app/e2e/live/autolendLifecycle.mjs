// Pure rules for the Auto-lend lifecycle readiness run (#4858).
//
// A network counts as automation-ready only after one full Auto-lend
// lifecycle has run on it: the keeper matches a borrow request against a
// lender's slot, a partial repayment is re-committed to the slot by the
// keeper, the full repayment is rolled back into the slot by the keeper,
// and the keeper opens a second loan from the slot that needs the rolled
// funds, with no new lender funding in between. `live-autolend-lifecycle.mjs`
// drives the run; everything it JUDGES lives here, so the rules are tested
// without a chain.
//
// Inputs are plain data: the keeper's public `/keeper/steps` answer, and the
// Diamond's decoded logs over the run, normalised to
// `{ eventName, args, txHash, blockNumber, logIndex }` with bigint numbers and
// lower-case addresses. Nothing here reads a chain, a file or the clock.

/** The stages of one lifecycle, in the order they must happen. */
export const STAGES = Object.freeze(['match1', 'partial', 'recommit', 'repay', 'roll', 'match2']);

/** The keeper steps the run depends on, as `/keeper/steps` publishes them.
 *  Every row here must be published and running. The keeper publishes one
 *  row for this lifecycle today, `matcher/roll`. */
export const KEEPER_STEPS = Object.freeze([
  { pass: 'matcher', step: 'roll' },
]);

/** The held re-commit runs inside the roll pass but behind its OWN switch,
 *  HELD_RECOMMIT_ENABLED (`matcher.heldRecommit`, ships off), so a running
 *  roll row does not show it is on. When the keeper publishes a row for it
 *  the row decides; until then the operator must confirm the switch (env
 *  HELD_RECOMMIT_CONFIRMED=1) or the run is BLOCKED before any write. */
export const RECOMMIT_STEP = Object.freeze({ pass: 'matcher', step: 'recommit', switch: 'HELD_RECOMMIT_ENABLED' });

/** Keeper work the run needs that has no row, and what stands in for one.
 *  Reported as a note, never as a pass. */
export const UNPUBLISHED_STEPS = Object.freeze([
  'matcher match: no row of its own; the run proves it when the keeper matches request 1 and request 2',
]);

/** The named refusal reasons a row's `reason` field carries when the step
 *  cannot price its fee (#4855; the row's `armed` is false whenever a reason
 *  is set). Any other non-empty reason also blocks; these are listed so the
 *  report can say what each means. */
export const GAS_REASONS = Object.freeze({
  GAS_TOKEN_UNCONFIGURED: 'the network has no wrapped gas token configured, so the keeper cannot value its fee',
  FEE_MODEL_UNSUPPORTED: 'the network has no fee model the keeper supports',
  GAS_PRICE_UNAVAILABLE: 'the keeper cannot read a current price for the gas token',
});

const lc = (a) => (typeof a === 'string' ? a.toLowerCase() : a);

/** The refusal reason a published row carries in its `reason` field
 *  (null or absent when the step may run). */
function rowReason(row) {
  return typeof row?.reason === 'string' && row.reason !== '' ? row.reason : null;
}

/** Why a published row does not show its step running, or null. */
function rowProblem(row, want) {
  if (lc(row.diamond) !== lc(want.diamond)) return `reported for another Diamond (${row.diamond}), not this deployment`;
  const reason = rowReason(row);
  if (reason) {
    const meaning = GAS_REASONS[reason];
    return `refused, ${reason}${meaning ? ` (${meaning})` : ''}`;
  }
  if (row.armed !== true) return 'not armed';
  if (row.running !== true) return 'armed but no recent scan';
  return null;
}

/**
 * Whether the keeper is in a state to run the lifecycle on this network.
 * Read before ANY write, so a run never strands a test loan that no keeper
 * step would carry forward.
 *
 * @param {unknown} answer  The parsed JSON of `GET /keeper/steps?chainId=N`.
 * @param {{ chainId: number, diamond: string }} want
 * @param {{ recommitConfirmed?: boolean }} [opts]  The operator's confirmation
 *   that HELD_RECOMMIT_ENABLED is on, used only while no recommit row is published.
 * @returns {{ blockers: string[], notes: string[] }}
 */
export function keeperPreflight(answer, want, opts = {}) {
  const blockers = [];
  const notes = [];
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.steps)) {
    return { blockers: ['the keeper steps answer is not readable, so whether the keeper runs is unknown'], notes };
  }
  if (Number(answer.chainId) !== want.chainId) {
    blockers.push(`the keeper steps answer is for chain ${answer.chainId}, not ${want.chainId}`);
    return { blockers, notes };
  }
  const find = (need) => answer.steps.find((r) => r?.pass === need.pass && r?.step === need.step);
  for (const need of KEEPER_STEPS) {
    const row = find(need);
    const problem = row ? rowProblem(row, want) : 'not published, so whether it runs is unknown';
    if (problem) blockers.push(`${need.pass}/${need.step}: ${problem}`);
  }
  const recommit = find(RECOMMIT_STEP);
  if (recommit) {
    const problem = rowProblem(recommit, want);
    if (problem) blockers.push(`matcher/recommit: ${problem}`);
  } else if (opts.recommitConfirmed === true) {
    notes.push(`held re-commit: no row published; ${RECOMMIT_STEP.switch} is on by the operator's word (HELD_RECOMMIT_CONFIRMED=1), not by the keeper's`);
  } else {
    blockers.push(
      `held re-commit: runs inside the roll pass behind its own switch ${RECOMMIT_STEP.switch} (off by default), which no published row shows; ` +
        'confirm it is on for this network and set HELD_RECOMMIT_CONFIRMED=1',
    );
  }
  notes.push(...UNPUBLISHED_STEPS);
  return { blockers, notes };
}

/**
 * The terms the drive gives its slot and its two requests, built in ONE
 * place so the preflight checks exactly what is later sent (Codex #4862 r7).
 *
 * @param {{ rateBps: bigint, minRateBps: bigint, durationDays: number }} c
 */
export function lifecycleTerms(c) {
  const slot = {
    minRateBps: c.minRateBps,
    maxDurationDays: Math.max(30, c.durationDays),
    requiresKeeperAuth: false,
    acceptsProRata: true,
  };
  const request = {
    interestRateBps: c.rateBps,
    interestRateBpsMax: c.rateBps,
    durationDays: BigInt(c.durationDays),
    allowsPartialRepay: true,
    useFullTermInterest: false,
  };
  return { slot, request };
}

/**
 * Why the keeper would never match `request` from `slot`, or [] when it may.
 * The same conditions as the keeper's borrower pre-filter
 * (`borrowerFitsIntent` in apps/keeper/src/matcher.ts: term, the lifecycle
 * rule, rate overlap); the asset and self-trade parts hold by construction
 * here. Read before any write, so a mismatch is a configuration blocker and
 * never a keeper timeout with funds committed.
 */
export function requestFitProblems(slot, request) {
  const out = [];
  if (Number(request.durationDays) > slot.maxDurationDays) {
    out.push(`the request's term (${request.durationDays} days) is longer than the slot allows (${slot.maxDurationDays} days)`);
  }
  if (!request.useFullTermInterest && !slot.acceptsProRata) out.push('the request pays interest by time but the slot does not accept that');
  if (request.useFullTermInterest && request.allowsPartialRepay) out.push('partial repayment needs interest by time, not full-term interest');
  if (slot.minRateBps > request.interestRateBpsMax) {
    out.push(`the slot's least rate (MIN_RATE_BPS ${slot.minRateBps}) is above the request's highest rate (RATE_BPS ${request.interestRateBpsMax})`);
  }
  return out;
}

/**
 * The sizes the run uses, and whether they can prove fund reuse. The second
 * request must be LARGER than what the slot holds just before the roll, and
 * no larger than what it holds after, so only the rolled funds can fill it.
 *
 * Before the roll the slot holds: what it held at the start, plus the
 * funding, less the first loan, plus the re-committed partial payment (and a
 * little interest). The interest is small and only raises the figure, so the
 * check keeps a margin for it.
 *
 * @param {{ startBalance: bigint, funding: bigint, request1: bigint,
 *           partial: bigint, request2: bigint, interestMargin: bigint }} s
 * @param {(v: bigint) => string} [fmt] how to show an amount in a reason
 * @returns {string[]} why the sizes cannot prove reuse; empty when they can
 */
export function sizingProblems(s, fmt = String) {
  const out = [];
  for (const k of ['startBalance', 'funding', 'request1', 'partial', 'request2', 'interestMargin']) {
    if (typeof s[k] !== 'bigint' || s[k] < 0n) out.push(`${k} must be a non-negative whole amount`);
  }
  if (out.length) return out;
  const available = s.startBalance + s.funding;
  if (s.request1 === 0n || s.request1 > available) out.push('the first request must be more than zero and fit the slot');
  if (s.partial === 0n || s.partial >= s.request1) out.push('the partial repayment must be more than zero and less than the first loan');
  const beforeRoll = available - s.request1 + s.partial + s.interestMargin;
  if (s.request2 <= beforeRoll) {
    out.push(
      `the second request (${fmt(s.request2)}) must be larger than the slot's balance just before the roll (about ${fmt(beforeRoll)}), ` +
        'or it could be filled without the rolled funds',
    );
  }
  if (s.request2 > available) out.push('the second request must fit the slot after the roll');
  // The asset's least partial repayment (`minPartialBps` of the principal):
  // below it the partial repayment is refused after loan 1 is already open.
  const minPartialBps = s.minPartialBps ?? 0n;
  if (s.partial * 10_000n < s.request1 * minPartialBps) {
    out.push(
      `the partial repayment (${fmt(s.partial)}) is below this asset's least partial repayment, ` +
        `${Number(minPartialBps) / 100}% of the first loan (${fmt((s.request1 * minPartialBps + 9_999n) / 10_000n)})`,
    );
  }
  return out;
}

/**
 * The slot's own limits, from the two requests and nothing else, so they fit
 * whatever balance the lender already holds: the cap on live principal covers
 * both loans, and the least fill is the smaller request.
 *
 * @param {{ request1: bigint, request2: bigint }} s
 * @returns {{ maxExposure: bigint, minFill: bigint }}
 */
export function slotLimits(s) {
  return { maxExposure: s.request1 + s.request2, minFill: s.request1 < s.request2 ? s.request1 : s.request2 };
}

function ordered(events) {
  return [...events].sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );
}

const after = (e, mark) =>
  mark === null || e.blockNumber > mark.blockNumber || (e.blockNumber === mark.blockNumber && e.logIndex > mark.logIndex);

/**
 * The verdict of one run, from the Diamond's logs alone.
 *
 * @param {{ lender: string, borrower: string, lendingAsset: string,
 *           collateralAsset: string, slot: number,
 *           request1: bigint, request2: bigint }} run
 * @param {Array<{ eventName: string, args: Record<string, unknown>,
 *                 txHash: string, blockNumber: bigint, logIndex: number }>} events
 * @returns {{ ready: boolean, stages: Array<{ stage: string, ok: boolean,
 *            txHash: string|null, by: string|null, balanceAfter: bigint|null,
 *            detail: string }>, reuse: { ok: boolean, detail: string } }}
 */
export function lifecycleVerdict(run, events, fmt = String) {
  const lender = lc(run.lender);
  const borrower = lc(run.borrower);
  const slot = Number(run.slot);
  const evs = ordered(events);
  const stages = [];
  let mark = null;
  let loan1 = null;
  const fail = (stage, detail) => stages.push({ stage, ok: false, txHash: null, by: null, balanceAfter: null, detail });
  const pass = (stage, e, by, balanceAfter, detail) => {
    stages.push({ stage, ok: true, txHash: e.txHash, by, balanceAfter, detail });
    mark = e;
  };
  const isKeeper = (who) => who !== lender && who !== borrower;
  const matchFor = (requestId) =>
    evs.find(
      (e) =>
        after(e, mark) &&
        e.eventName === 'IntentMatched' &&
        lc(e.args.lender) === lender &&
        lc(e.args.lendingAsset) === lc(run.lendingAsset) &&
        lc(e.args.collateralAsset) === lc(run.collateralAsset) &&
        Number(e.args.slot) === slot &&
        e.args.counterpartyOfferId === requestId,
    );

  const m1 = matchFor(run.request1);
  if (!m1) fail('match1', 'no keeper match of the first request from this slot');
  else if (!isKeeper(lc(m1.args.matcher))) fail('match1', 'the first request was matched by a party to the loan, not the keeper');
  else {
    loan1 = m1.args.loanId;
    pass('match1', m1, lc(m1.args.matcher), null, `loan ${loan1} opened for ${fmt(m1.args.fillAmount)}`);
  }

  const next = (stage, pred, describe) => {
    if (stages.some((s) => !s.ok)) return fail(stage, 'not reached: an earlier stage failed');
    const e = evs.find((x) => after(x, mark) && pred(x));
    if (!e) return fail(stage, describe.missing);
    return describe.ok(e);
  };

  next('partial', (e) => e.eventName === 'PartialRepaid' && e.args.loanId === loan1, {
    missing: 'no partial repayment of the first loan',
    ok: (e) => pass('partial', e, lc(e.args.payer), null, `${fmt(e.args.amountRepaid)} repaid; principal now ${fmt(e.args.newPrincipal)}`),
  });
  next(
    'recommit',
    (e) => e.eventName === 'HeldRecommittedToIntent' && e.args.loanId === loan1 && lc(e.args.owner) === lender,
    {
      missing: 'the held partial payment was not re-committed to the slot',
      ok: (e) =>
        isKeeper(lc(e.args.roller))
          ? pass('recommit', e, lc(e.args.roller), e.args.newBalance, `${fmt(e.args.amount)} re-committed`)
          : fail('recommit', 'the held payment was re-committed by a party to the loan, not the keeper'),
    },
  );
  next('repay', (e) => e.eventName === 'LoanRepaid' && e.args.loanId === loan1, {
    missing: 'the first loan was not repaid in full',
    ok: (e) => pass('repay', e, null, null, 'repaid in full'),
  });
  let roll = null;
  next('roll', (e) => e.eventName === 'IntentLoanRolled' && e.args.loanId === loan1 && lc(e.args.owner) === lender, {
    missing: 'the repaid loan was not rolled back into the slot',
    ok: (e) => {
      if (!isKeeper(lc(e.args.roller))) return fail('roll', 'the loan was rolled by a party to the loan, not the keeper');
      roll = e;
      return pass('roll', e, lc(e.args.roller), e.args.newBalance, `${fmt(e.args.rolledAmount)} rolled back`);
    },
  });
  let m2 = null;
  if (stages.some((s) => !s.ok)) fail('match2', 'not reached: an earlier stage failed');
  else {
    m2 = matchFor(run.request2);
    if (!m2) fail('match2', 'no keeper match of the second request from this slot after the roll');
    else if (!isKeeper(lc(m2.args.matcher))) fail('match2', 'the second request was matched by a party to the loan, not the keeper');
    else pass('match2', m2, lc(m2.args.matcher), null, `loan ${m2.args.loanId} opened for ${fmt(m2.args.fillAmount)}`);
  }

  let reuse = { ok: false, detail: 'not reached' };
  if (roll && m2 && stages.every((s) => s.ok)) {
    const beforeRoll = roll.args.newBalance - roll.args.rolledAmount;
    const funded = evs.filter(
      (e) => e.eventName === 'LendingBalanceAdded' && lc(e.args.owner) === lender && lc(e.args.lendingAsset) === lc(run.lendingAsset) && after(e, m1) && !after(e, m2),
    );
    // The lending balance is shared by every slot of the lender in this asset,
    // so another loan's money coming back after the roll could fund the second
    // loan too. Count it: the second loan proves reuse only if it is larger
    // than everything the balance held without this loan's roll. (A held
    // re-commit names no lending asset; counting all of the lender's is the
    // cautious side.)
    const otherReturns = evs.filter(
      (e) =>
        after(e, roll) &&
        !after(e, m2) &&
        e.args.loanId !== roll.args.loanId &&
        lc(e.args.owner) === lender &&
        ((e.eventName === 'IntentLoanRolled' && lc(e.args.lendingAsset) === lc(run.lendingAsset)) || e.eventName === 'HeldRecommittedToIntent'),
    );
    const otherIn = otherReturns.reduce((t, e) => t + (e.eventName === 'IntentLoanRolled' ? e.args.rolledAmount : e.args.amount), 0n);
    const without = beforeRoll + otherIn;
    const others = otherIn > 0n ? ` plus ${fmt(otherIn)} other loans returned after the roll` : '';
    if (funded.length) reuse = { ok: false, detail: `the lender added funds during the run (${funded.map((e) => e.txHash).join(', ')})` };
    else if (m2.args.fillAmount <= without) {
      reuse = { ok: false, detail: `the second loan (${fmt(m2.args.fillAmount)}) fits the balance before the roll (${fmt(beforeRoll)})${others}, so it does not prove reuse` };
    } else {
      reuse = { ok: true, detail: `the second loan (${fmt(m2.args.fillAmount)}) is larger than the balance before the roll (${fmt(beforeRoll)})${others} and no funds were added` };
    }
  }
  return { ready: stages.every((s) => s.ok) && reuse.ok, stages, reuse };
}

/** The Diamond events the run reads, by name. */
export const RUN_EVENTS = Object.freeze([
  'IntentMatched',
  'PartialRepaid',
  'HeldRecommittedToIntent',
  'LoanRepaid',
  'IntentLoanRolled',
  'LendingBalanceAdded',
]);
