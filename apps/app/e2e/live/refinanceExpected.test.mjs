/**
 * #2422 r2 — the complete expected payloads `live-refinance.mjs` arms its
 * write gate with. The live drive's happy path cannot exercise a refusal,
 * so the refusals that matter are pinned here: the Full VPFI tariff on the
 * signed acceptance terms, a field the builders do not name, and an accept
 * call whose terms differ from the ones signed.
 *
 * The fixture is loan 22 → request #45 as it really ran on Base Sepolia on
 * 2026-10-05; the same builders were checked against those transactions'
 * calldata with zero mismatches.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { acceptTypedData } from '@vaipakam/lib/acceptCommitment';
import { structMismatches } from './expectedPayload.mjs';
import {
  acceptStake,
  acceptTermsTypes,
  decodeTxForComparison,
  expectedAcceptOfferCall,
  expectedAcceptTerms,
  expectedAcceptTypedData,
  expectedCreateOfferCall,
  expectedRequestParams,
  expectedTx,
  afterAnchor,
  ANCHOR_LAG_SEC,
  ANCHOR_WINDOW_SEC,
  borrowerReserve,
  expectedPayoffPermitTypedData,
  graceSecondsFrom,
  lastFillableMoment,
  lateFeeAt,
  PAYOFF_PERMIT_TYPES,
  PERMIT2_ADDRESS,
  permitDeadlineWindow,
  REQUEST_WINDOW_SEC,
  refinancePlanSteps,
  SET_PAYOFF_PERMIT_SIGNATURE,
  TX_DEADLINE_SEC,
  ZERO_HASH,
} from './refinanceExpected.mjs';
import { createWritePlan } from './writePlan.mjs';
import { createWalletClient, custom, encodeFunctionData, erc20Abi, toFunctionSelector } from 'viem';
// The app's OWN permit builders and constants (#3295): the drive's expected
// objects are held to what the deployed code produces, not to a restatement.
import {
  lastFillableMoment as appLastFillableMoment,
  payoffPermitTypedData,
  setPayoffPermitCall,
} from '../../src/contracts/refinancePayoffPermit';
import { PERMIT2_ADDRESS as APP_PERMIT2_ADDRESS } from '../../src/contracts/usePermit2Signing';
import { TX_DEADLINE_SECONDS } from '@vaipakam/lib/txDeadline';
// The app's OWN commitment builders (#3379 B3 part 2c): the OfferPost the
// drive expects is held to what the app signs.
import { offerPostCommitment, offerStake, signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';

const DAY = 86_400n;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ABI = JSON.parse(
  fs.readFileSync(path.join(HERE, '../../../../packages/contracts/src/diamondAbi.json'), 'utf8'),
);
const DIAMOND = '0xd89fd7F787e4415460b23891E97570a4881fb995';
const LENDER = '0x1DAefA360ED370285f003Fa2d92DB75628088282';
const BORROWER = '0xC86BB89f8ddF703c34724Cf11137498bC69F039D';
const NOW = 1_791_190_612n;
const LOAN = {
  principalAsset: '0x4200000000000000000000000000000000000006',
  collateralAsset: '0xF2c65Cd941FE681B575Adc8DFc155Bf612675037',
  principal: 5_000_000_000_000_000n,
  collateralAmount: 10n ** 20n,
  collateralTokenId: 0n,
  collateralQuantity: 0n,
  collateralAssetType: 0,
  prepayAsset: '0x4200000000000000000000000000000000000006',
  useFullTermInterest: true,
  allowsPartialRepay: false,
  // The interest clock, as loan 22 carried it.
  startTime: 1_790_964_520n,
  durationDays: 29n,
  interestRateBps: 1000n,
  interestAccrualStart: 1_790_964_520n,
};
const TERMS_ARGS = {
  loan: LOAN,
  loanId: 22n,
  requestId: 45n,
  lender: LENDER,
  borrower: BORROWER,
  rateBps: 1200n,
  days: 30n,
  riskTermsHash: ZERO_HASH,
  // The accept deadline is anchored to chain time read when the lender's
  // submit starts; NOW − 6 s mirrors the real run (deadline = chainNow + 1800).
  anchor: () => NOW - 6n,
  // Loan 22's legs as checkLiquidity classifies them: the principal liquid,
  // the collateral illiquid.
  illiquidLegs: { lending: false, collateral: true },
};

/** The payoff-permit getters before any of their inputs exist (#3295). */
const NO_PERMIT_YET = {
  permitNeeded: true,
  permit2ShareBounds: () => null,
  borrowerPermit: () => null,
  signedPayoffPermit: () => null,
};

/** The borrower's vault, whose domain the OfferPost is signed in. */
const VAULT = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const POST_NONCE = 2n ** 180n + 77n;

/**
 * The eth_signTypedData_v4 request viem's wallet client sends for the APP's
 * OfferPost commitment (#3379 B3 part 2c), the request the gate judges from
 * it, and the proof the app then passes to createOffer. The stake is the
 * app's own rule: a refinance request always carries its collateral over.
 */
async function offerPostRequest({ params, deadline, sig, chainId = 84532, vault = VAULT, nonce = POST_NONCE, carryOver = true }) {
  const calls = [];
  const wallet = createWalletClient({
    account: BORROWER,
    transport: custom({
      async request({ method, params: p }) {
        calls.push({ method, params: p });
        return sig;
      },
    }),
  });
  const commitment = offerPostCommitment(params, offerStake(params, { carryOver }), { nonce, deadline });
  await wallet.signTypedData({ account: BORROWER, ...signatureProofTypedData(commitment, chainId, vault) });
  const call = calls.find((c) => c.method === 'eth_signTypedData_v4');
  return {
    params: call.params,
    actual: { signer: call.params[0], typedData: JSON.parse(call.params[1]) },
    proof: { proof: 1, nonce, deadline, sig },
  };
}

/** The acceptance terms request #45 was actually signed with. */
function signedTerms(over = {}) {
  const t = expectedAcceptTerms({ ...TERMS_ARGS, pinned: { nonce: 7n, deadline: NOW + 1_800n } });
  return { ...t, ...over };
}

describe('refinanceExpected — complete payloads, closed in both directions', () => {
  it('reads the AcceptTerms field list from the ABI, Full-tariff trio, integrator, the band acknowledgement, the stamp bound, the due-by date, then the settings version last', () => {
    const types = acceptTermsTypes(ABI);
    expect(types).toHaveLength(40);
    const names = types.map((t) => t.name);
    // The Full-tariff trio, the integrator the acceptor names (#3682), then
    // the acceptor's far-from-average acknowledgement (#3713), then the
    // borrower acceptor's bound on the opening stamp (#4475), then the
    // offer's due-by date (#4734), then the vault settings version.
    // not-a-source-region: the last nine field names of the signed struct.
    const lastNames = names.slice(-9);
    expect(lastNames).toEqual([
      'acceptorFull',
      'acceptorMaxCStar',
      'acceptorAllowFullDowngrade',
      'integrator',
      'rateFarFromAverageAcknowledged',
      'minLiquidationLtvBps',
      'maxLiqDiscountBps',
      'dueBy',
      'settingsVersion',
    ]);
    // Every expected-terms field is a typed field and vice versa.
    expect(Object.keys(expectedAcceptTerms(TERMS_ARGS)).sort()).toEqual(types.map((t) => t.name).sort());
  });

  it('acknowledges only the illiquid leg (#2728)', () => {
    const t = expectedAcceptTerms(TERMS_ARGS);
    expect(t.acknowledgedIlliquidLendingAsset).toBe('0x0000000000000000000000000000000000000000');
    expect(t.acknowledgedIlliquidCollateralAsset).toBe(LOAN.collateralAsset);
    const both = expectedAcceptTerms({ ...TERMS_ARGS, illiquidLegs: { lending: true, collateral: true } });
    expect(both.acknowledgedIlliquidLendingAsset).toBe(LOAN.principalAsset);
    const { illiquidLegs: _omit, ...noLegs } = TERMS_ARGS;
    expect(() => expectedAcceptTerms(noLegs)).toThrow(/illiquidLegs/);
  });

  it('accepts the genuine signed terms and refuses a Full-tariff opt-in', () => {
    const expected = expectedAcceptTerms(TERMS_ARGS);
    expect(structMismatches(expected, signedTerms())).toEqual([]);
    expect(
      structMismatches(expected, signedTerms({ acceptorFull: true, acceptorMaxCStar: 10n, acceptorAllowFullDowngrade: true })),
    ).toEqual([
      'acceptorFull: true (want false)',
      'acceptorMaxCStar: 10n (want 0)',
      'acceptorAllowFullDowngrade: true (want false)',
    ]);
  });

  it("expects the app's Accept commitment in the lender's vault, and refuses any other domain or field (#3379 B3 part 2c-2)", () => {
    const LENDER_VAULT = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';
    const exp = expectedAcceptTypedData({ abi: ABI, chainId: 84532, vault: () => LENDER_VAULT, signer: LENDER, terms: expectedAcceptTerms(TERMS_ARGS) });
    // The APP's own builder, for the terms it signed.
    const app = acceptTypedData(signedTerms(), 84532, LENDER_VAULT);
    const typedData = { domain: app.domain, types: app.types, primaryType: app.primaryType, message: app.message };
    expect(structMismatches(exp, { signer: LENDER, typedData })).toEqual([]);
    expect(Object.keys(app.message)).not.toContain('acceptor');
    // The old AcceptTerms signature in the Diamond's domain is refused.
    expect(
      structMismatches(exp, {
        signer: LENDER,
        typedData: { ...typedData, domain: { ...typedData.domain, verifyingContract: DIAMOND } },
      }),
    ).not.toEqual([]);
    expect(
      structMismatches(exp, { signer: LENDER, typedData: { ...typedData, message: { ...typedData.message, extra: '1' } } }),
    ).toEqual(['typedData.message.extra: unexpected field "1"']);
    // Unknown vault: the step matches nothing.
    expect(expectedAcceptTypedData({ abi: ABI, chainId: 84532, vault: () => null, signer: LENDER, terms: expectedAcceptTerms(TERMS_ARGS) })).toBeNull();
  });

  it('mirrors LibAcceptTerms.stake: only a borrower taking an ERC-20 lender offer sets aside its collateral', () => {
    const base = { offerType: 0, assetType: 0, collateralAsset: DIAMOND, collateralAmount: 5n, collateralTokenId: 9n, collateralQuantity: 3n };
    expect(acceptStake({ ...base, collateralAssetType: 0 })).toEqual({ asset: DIAMOND, tokenId: 0n, amount: 5n });
    expect(acceptStake({ ...base, collateralAssetType: 1 })).toEqual({ asset: DIAMOND, tokenId: 9n, amount: 1n });
    expect(acceptStake({ ...base, collateralAssetType: 2 })).toEqual({ asset: DIAMOND, tokenId: 9n, amount: 3n });
    expect(acceptStake({ ...base, offerType: 1, collateralAssetType: 0 }).amount).toBe(0n);
    expect(acceptStake({ ...base, assetType: 1, collateralAssetType: 0 }).amount).toBe(0n);
  });

  it('binds the accept CALL to exactly the signed terms and signature', () => {
    const signed = signedTerms();
    const sig = `0x${'ab'.repeat(65)}`;
    const exp = expectedTx({
      from: LENDER,
      to: DIAMOND,
      call: expectedAcceptOfferCall({ requestId: 45n, terms: signed, signature: sig }),
      chainId: 84532,
    });
    const encode = (terms, signature) => ({
      from: LENDER,
      to: DIAMOND,
      data: encodeFunctionData({ abi: ABI, functionName: 'acceptOffer', args: [45n, terms, signature] }),
    });
    const abiFor = () => ABI;
    expect(structMismatches(exp, decodeTxForComparison(encode(signed, sig), abiFor))).toEqual([]);
    expect(
      structMismatches(exp, decodeTxForComparison(encode({ ...signed, nonce: 8n }, sig), abiFor)),
    ).toEqual(['data.args.terms.nonce: 8n (want 7)']);
    // An envelope field the expected request does not name is refused too.
    expect(
      structMismatches(exp, { ...decodeTxForComparison(encode(signed, sig), abiFor), accessList: [] }),
    ).toEqual(['accessList: unexpected field []']);
  });

  it('builds the createOffer request over all 27 params, with the 0..ceiling band', () => {
    const deadline = NOW + TX_DEADLINE_SEC;
    const reviewed = expectedRequestParams({ loan: LOAN, loanId: 22n, rateBps: 1200n, days: 30n, anchor: () => NOW });
    const params = { ...reviewed, expiresAt: NOW + REQUEST_WINDOW_SEC };
    const message = JSON.parse(
      JSON.stringify({ nonce: 5n, deadline, setAsideAsset: '0x01', setAsideTokenId: 0n, setAsideAmount: 0n, ...params }, (_, v) =>
        typeof v === 'bigint' ? v.toString() : v,
      ),
    );
    const call = expectedCreateOfferCall({ signature: '0x12', params: ['0x01', JSON.stringify({ message })] });
    const fn = ABI.find((e) => e.type === 'function' && e.name === 'createOffer');
    expect(Object.keys(call.args.params).sort()).toEqual(fn.inputs[0].components.map((c) => c.name).sort());
    // #3412 — the transaction deadline, and (#3379 B3 part 2c) the vault
    // proof: the call's only other arguments, the deadline the signed one.
    expect(Object.keys(call.args).sort()).toEqual(fn.inputs.map((i) => i.name).sort());
    expect(call.args.validUntil).toBe(deadline);
    expect(call.args.proof).toEqual({ proof: 1, nonce: 5n, deadline, sig: '0x12' });
    // Exactly the terms that were signed.
    expect(structMismatches(call.args.params, params)).toEqual([]);
    // With nothing signed there is no call to allow.
    expect(expectedCreateOfferCall(null)).toBeNull();
    expect(call.args.params.interestRateBps).toBe(0n);
    expect(call.args.params.interestRateBpsMax).toBe(1200n);
  });

  it('the whole-drive plan accepts the posting once and refuses a duplicated createOffer', async () => {
    let requestId = null;
    let plan = null;
    plan = createWritePlan(
      refinancePlanSteps({
        abi: ABI,
        chainId: 84532,
        diamond: DIAMOND,
        loan: LOAN,
        loanId: 22n,
        borrower: BORROWER,
        lender: LENDER,
        rateBps: 1200n,
        days: 30n,
        riskTermsHash: ZERO_HASH,
        ...NO_PERMIT_YET,
        borrowerAnchor: () => NOW,
        lenderAnchor: () => NOW,
        illiquidLegs: TERMS_ARGS.illiquidLegs,
        requestId: () => requestId,
        signedAcceptTerms: () => null,
        borrowerVault: () => VAULT,
        lenderVault: () => VAULT,
        signedOfferPost: () => plan.steps().find((st) => st.id === 'b-post-sign' && st.status === 'consumed')?.record ?? null,
      }),
    );
    const params = {
      offerType: 1,
      lendingAsset: LOAN.principalAsset,
      amount: LOAN.principal,
      interestRateBps: 0n,
      collateralAsset: LOAN.collateralAsset,
      collateralAmount: LOAN.collateralAmount,
      durationDays: 30n,
      assetType: 0,
      tokenId: 0n,
      quantity: 1n,
      creatorRiskAndTermsConsent: true,
      prepayAsset: LOAN.prepayAsset,
      collateralAssetType: 0,
      collateralTokenId: 0n,
      collateralQuantity: 0n,
      allowsPartialRepay: false,
      amountMax: LOAN.principal,
      interestRateBpsMax: 1200n,
      collateralAmountMax: LOAN.collateralAmount,
      periodicInterestCadence: 0,
      expiresAt: NOW + 30n * 86_400n,
      fillMode: 1,
      allowsPrepayListing: false,
      allowsParallelSale: false,
      refinanceTargetLoanId: 22n,
      useFullTermInterest: true,
      lifecycleFlex: 0,
      integrator: '0x0000000000000000000000000000000000000000', // #3682: no integrator named
      linkKind: 0, // #3635 A — no market link
      linkMarginBps: 0,
      rateFarFromAverageAcknowledged: false, // #3713
      minLiquidationLtvBps: 0, // #4475 — no bound on the opening stamp
      maxLiqDiscountBps: 10_000,
      dueBy: 0n, // #4734
    };
    // #3379 B3 part 2c — the holder signs the commitment, then posts with it.
    const SIG_POST = `0x${'ab'.repeat(65)}`;
    const post = await offerPostRequest({ params, deadline: NOW + TX_DEADLINE_SEC, sig: SIG_POST });
    const createReq = decodeTxForComparison(
      {
        from: BORROWER,
        to: DIAMOND,
        data: encodeFunctionData({ abi: ABI, functionName: 'createOffer', args: [params, NOW + TX_DEADLINE_SEC, post.proof] }),
      },
      () => ABI,
    );
    // Caps, both approvals and the vault creation are optional — the app may
    // skip them. The createOffer cannot pass over the signature.
    plan.arm('borrower');
    expect(plan.offer('borrower', 'tx', createReq).ok).toBe(false);
    plan = null;
    plan = createWritePlan(
      refinancePlanSteps({
        abi: ABI,
        chainId: 84532,
        diamond: DIAMOND,
        loan: LOAN,
        loanId: 22n,
        borrower: BORROWER,
        lender: LENDER,
        rateBps: 1200n,
        days: 30n,
        riskTermsHash: ZERO_HASH,
        ...NO_PERMIT_YET,
        borrowerAnchor: () => NOW,
        lenderAnchor: () => NOW,
        illiquidLegs: TERMS_ARGS.illiquidLegs,
        requestId: () => requestId,
        signedAcceptTerms: () => null,
        borrowerVault: () => VAULT,
        lenderVault: () => VAULT,
        signedOfferPost: () => plan.steps().find((st) => st.id === 'b-post-sign' && st.status === 'consumed')?.record ?? null,
      }),
    );
    plan.arm('borrower');
    const signed = plan.offer('borrower', 'typed', post.actual);
    expect(signed.ok).toBe(true);
    plan.record(signed.index, { params: post.params, signature: SIG_POST });
    // A createOffer carrying another signature is not the signed commitment.
    const forged = decodeTxForComparison(
      {
        from: BORROWER,
        to: DIAMOND,
        data: encodeFunctionData({
          abi: ABI,
          functionName: 'createOffer',
          args: [params, NOW + TX_DEADLINE_SEC, { ...post.proof, sig: `0x${'ac'.repeat(65)}` }],
        }),
      },
      () => ABI,
    );
    expect(structMismatches(plan.steps().find((st) => st.id === 'b-create').expected(), forged).join('\n')).toMatch(/proof\.sig/);
    expect(plan.offer('borrower', 'tx', createReq).ok).toBe(true);
    // The identical request again is refused: the step is consumed.
    expect(plan.offer('borrower', 'tx', createReq).ok).toBe(false);
    // And the lender's steps cannot even be judged before the request id
    // is pinned — but the plan has latched anyway.
    requestId = 45n;
    expect(plan.offer('lender', 'typed', {}).why).toMatch(/already refused/);
  });

  it('refuses a lender signature before the request id is pinned', () => {
    const plan = createWritePlan(
      refinancePlanSteps({
        ...TERMS_ARGS,
        abi: ABI,
        chainId: 84532,
        diamond: DIAMOND,
        ...NO_PERMIT_YET,
        borrowerAnchor: () => NOW,
        lenderAnchor: () => null,
        requestId: () => null,
        signedAcceptTerms: () => null,
      }),
    );
    // Every borrower step is optional except createOffer, which a lender
    // request cannot pass over.
    plan.arm('lender');
    const r = plan.offer('lender', 'typed', {});
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/b-post-sign expects borrower typed/);
  });

  // #2422 r8 — the borrower role stays CLOSED through the position page's
  // load, the card checks and the review checks; it is armed only for the
  // confirmed submit. An approve(Permit2, 0) the page fires while loading
  // matches the plan's optional reset step exactly, so only the arming
  // keeps it from being consumed.
  it('refuses an approve(Permit2, 0) requested while the borrower role is closed', () => {
    const planArgs = {
      ...TERMS_ARGS,
      abi: ABI,
      chainId: 84532,
      diamond: DIAMOND,
      ...NO_PERMIT_YET,
      borrowerAnchor: () => NOW,
      lenderAnchor: () => NOW,
      requestId: () => null,
      signedAcceptTerms: () => null,
    };
    const reset = decodeTxForComparison(
      {
        from: BORROWER,
        to: LOAN.principalAsset,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [PERMIT2_ADDRESS, 0n] }),
      },
      () => erc20Abi,
    );
    const onLoad = createWritePlan(refinancePlanSteps(planArgs));
    const r = onLoad.offer('borrower', 'tx', reset);
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/CLOSED/);
    expect(onLoad.steps().find((st) => st.id === 'b-permit2-reset').status).toBe('pending');
    // Latched: the confirmed submit that follows cannot write either.
    onLoad.arm('borrower');
    expect(onLoad.offer('borrower', 'tx', reset).ok).toBe(false);
    // The same request, on a fresh plan armed for the submit, is the reset
    // step it was declared as — so the refusal above was the arming alone.
    const atSubmit = createWritePlan(refinancePlanSteps(planArgs));
    atSubmit.arm('borrower');
    expect(atSubmit.offer('borrower', 'tx', reset).ok).toBe(true);
    expect(atSubmit.steps().find((st) => st.id === 'b-permit2-reset').status).toBe('consumed');
  });

  it('judges stamped times against the chain anchor, not the local clock', () => {
    const exp = afterAnchor('x', () => 1_000_000n, 1_800n);
    expect(structMismatches({ t: exp }, { t: 1_000_000n + 1_800n + 40n * 60n })).toEqual([]); // inside +45 min
    expect(structMismatches({ t: exp }, { t: 1_000_000n + 1_800n + ANCHOR_WINDOW_SEC + 1n })).toHaveLength(1);
    expect(structMismatches({ t: exp }, { t: 1_000_000n + 1_800n - ANCHOR_LAG_SEC - 1n })).toHaveLength(1);
    expect(structMismatches({ t: afterAnchor('x', () => null, 0n) }, { t: 1n })).toHaveLength(1);
  });

  it('mirrors the app\u2019s default grace table and bucket walk', () => {
    expect([1n, 7n, 30n, 90n, 180n, 365n].map((d) => graceSecondsFrom([], d))).toEqual([
      3_600n, 86_400n, 259_200n, 604_800n, 1_209_600n, 2_592_000n,
    ]);
    const buckets = [
      { maxDurationDays: 10n, graceSeconds: 5n },
      { maxDurationDays: 0n, graceSeconds: 9n },
    ];
    expect(graceSecondsFrom(buckets, 3n)).toBe(5n);
    expect(graceSecondsFrom(buckets, 40n)).toBe(9n);
  });
});

// #2422 r8 — the borrower's top-up reserve comes from the LIVE remaining
// term (interestAccrualStart to the term's end, #3169, and the contract's
// payoff view), never from the loan's original durationDays.
describe('refinanceExpected — the borrower reserve', () => {
  const DAY = 86_400n;
  // The live term-rule settings (#3649); a 30-day new term is charged the
  // base rate, 20 bps.
  const LIF_TERMS = { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 50n, yearlyLimitBps: 10_000n };
  const HORIZON = 2n * 3_600n;

  it('loan 22: the reserve is exactly what the real accept took from the borrower wallet', () => {
    // calculateRepaymentAmount(22) at the pinned block, LIF 20 bps live.
    const r = borrowerReserve({ loan: LOAN, viewDue: 5_039_726_027_397_260n, asOf: NOW, horizonSec: HORIZON, lifTerms: LIF_TERMS, termDays: 30n });
    expect(r.payoff).toBe(5_039_726_027_397_260n);
    expect(r.lif).toBe(10_000_000_000_000n);
    // The borrower wallet's real delta across the accept was −49726027397260.
    expect(r.reserve).toBe(49_726_027_397_260n);
  });

  it('a partially repaid, re-anchored loan reserves its REMAINING term, not durationDays', () => {
    const t0 = 1_700_000_000n;
    const reanchored = {
      principal: 10n ** 18n,
      startTime: t0,
      durationDays: 60n,
      interestRateBps: 1000n,
      // A partial repayment on day 50 re-anchored the clock: 10 days left.
      interestAccrualStart: t0 + 50n * DAY,
    };
    const tenDays = (10n ** 18n * 1000n * 10n) / (365n * 10_000n);
    const sixtyDays = (10n ** 18n * 1000n * 60n) / (365n * 10_000n);
    const r = borrowerReserve({
      loan: reanchored,
      viewDue: 10n ** 18n + tenDays,
      asOf: t0 + 50n * DAY + 3_600n,
      horizonSec: HORIZON,
      lifTerms: LIF_TERMS, termDays: 30n,
    });
    expect(r.interestShare).toBe(tenDays);
    expect(r.reserve).toBe(tenDays + 2_000_000_000_000_000n);
    // The retired durationDays figure would have demanded 6× the interest.
    expect(r.reserve).toBeLessThan(sixtyDays);
  });

  it('takes the contract view when it is the larger figure', () => {
    const r = borrowerReserve({ loan: LOAN, viewDue: 5_100_000_000_000_000n, asOf: NOW, horizonSec: HORIZON, lifTerms: LIF_TERMS, termDays: 30n });
    expect(r.payoff).toBe(5_100_000_000_000_000n);
  });

  it('charges the new loan the fee AT ITS TERM, by the day (#4226)', () => {
    const at = (termDays) => borrowerReserve({ loan: LOAN, viewDue: 0n, asOf: NOW, horizonSec: 0n, lifTerms: LIF_TERMS, termDays }).lif;
    expect(at(30n)).toBe((LOAN.principal * 20n) / 10_000n);
    expect(at(7n)).toBe((LOAN.principal * 20n * 7n) / (30n * 10_000n));
    expect(at(365n)).toBe((LOAN.principal * (20n * 365n + 50n * 335n)) / (365n * 10_000n));
    expect(at(180n)).toBeGreaterThan(at(30n));
  });

  it('reserves for the per-second accrual inside the horizon (#3169)', () => {
    // A 3-day loan four days in: past its minimum, interest grows by the
    // second, so the horizon's two hours are reserved too. It is past
    // maturity as well, so the late fee at each moment is part of the share.
    const start = 1_700_000_000n;
    const l = { ...LOAN, interestAccrualStart: start, startTime: start, durationDays: 3n };
    const asOf = start + 4n * DAY - 60n;
    const now = borrowerReserve({ loan: l, viewDue: 0n, asOf, horizonSec: 0n, lifTerms: { ...LIF_TERMS, firstPeriodBps: 0n, yearlyBps: 0n }, termDays: 30n });
    const later = borrowerReserve({ loan: l, viewDue: 0n, asOf, horizonSec: HORIZON, lifTerms: { ...LIF_TERMS, firstPeriodBps: 0n, yearlyBps: 0n }, termDays: 30n });
    const interestFor = (secs) => (l.principal * l.interestRateBps * secs) / (365n * DAY * 10_000n);
    expect(now.interestShare).toBe(interestFor(4n * DAY - 60n) + lateFeeAt(l, asOf));
    expect(later.interestShare).toBe(interestFor(4n * DAY - 60n + HORIZON) + lateFeeAt(l, asOf + HORIZON));
    expect(later.interestShare).toBeGreaterThan(now.interestShare);
  });
});

// #3295 — the borrower's half of the plan on the payoff-permit route
// (#1558 / #3042): the Permit2 approval, createOffer, the payoff permit
// signature and the attach call. The requests are produced by the APP's own
// builders (`payoffPermitTypedData`, `setPayoffPermitCall`) and, for the
// signature, serialised by viem's own wallet client exactly as the injected
// wallet receives it — so a drift between the drive's expected objects and
// what the deployed app sends fails here, not on a funded wallet.
describe('refinanceExpected — the payoff-permit route (#3295)', () => {
  const CHAIN = 84532;
  const ANCHOR = NOW;
  const GRACE_END = LOAN.startTime + LOAN.durationDays * DAY + DAY;
  const REQUEST_ID = 46n;
  // The app's own chain read lands 2 s after the drive's anchor.
  const EXPIRES_AT = ANCHOR + 2n + REQUEST_WINDOW_SEC;
  const DEADLINE = lastFillableMoment(EXPIRES_AT, GRACE_END);
  // The wallet share the contract reports at that deadline (loan 22's
  // interest share plus the 0.2% LIF on the new principal).
  const SHARE = 49_726_027_397_260n;
  const NONCE = 2n ** 200n + 12_345n;
  const SIG = `0x${'cd'.repeat(65)}`;

  const tx = (to, abi, functionName, args) =>
    decodeTxForComparison({ from: BORROWER, to, data: encodeFunctionData({ abi, functionName, args }) }, (a) =>
      a.toLowerCase() === DIAMOND.toLowerCase() ? ABI : erc20Abi,
    );
  const approve = (spender, amount) => tx(LOAN.principalAsset, erc20Abi, 'approve', [spender, amount]);
  const REQUEST = {
        offerType: 1,
        lendingAsset: LOAN.principalAsset,
        amount: LOAN.principal,
        interestRateBps: 0n,
        collateralAsset: LOAN.collateralAsset,
        collateralAmount: LOAN.collateralAmount,
        durationDays: 30n,
        assetType: 0,
        tokenId: 0n,
        quantity: 1n,
        creatorRiskAndTermsConsent: true,
        prepayAsset: LOAN.prepayAsset,
        collateralAssetType: 0,
        collateralTokenId: 0n,
        collateralQuantity: 0n,
        allowsPartialRepay: false,
        amountMax: LOAN.principal,
        interestRateBpsMax: 1200n,
        collateralAmountMax: LOAN.collateralAmount,
        periodicInterestCadence: 0,
        expiresAt: EXPIRES_AT,
        fillMode: 1,
        allowsPrepayListing: false,
        allowsParallelSale: false,
        refinanceTargetLoanId: 22n,
        useFullTermInterest: true,
        lifecycleFlex: 0,
        integrator: '0x0000000000000000000000000000000000000000', // #3682: no integrator named
        linkKind: 0, // #3635 A — no market link
        linkMarginBps: 0,
        rateFarFromAverageAcknowledged: false, // #3713
        minLiquidationLtvBps: 0, // #4475 — no bound on the opening stamp
        maxLiqDiscountBps: 10_000,
        dueBy: 0n, // #4734
  };
  // The app's chain read at the send, 2 s after the anchor (#3412).
  const TX_DEADLINE = ANCHOR + 2n + TX_DEADLINE_SEC;
  /** The OfferPost signature request (#3379 B3 part 2c), signed with SIG. */
  const postRequest = (over = {}) => offerPostRequest({ params: REQUEST, deadline: TX_DEADLINE, sig: SIG, chainId: CHAIN, ...over });
  const createOffer = (proof = { proof: 1, nonce: POST_NONCE, deadline: TX_DEADLINE, sig: SIG }) =>
    tx(DIAMOND, ABI, 'createOffer', [REQUEST, TX_DEADLINE, proof]);

  /** The eth_signTypedData_v4 request viem's wallet client sends for the
   *  app's permit typed data, and the request the gate judges from it. */
  async function permitRequest(over = {}) {
    const calls = [];
    const wallet = createWalletClient({
      account: BORROWER,
      transport: custom({
        async request({ method, params }) {
          calls.push({ method, params });
          return SIG;
        },
      }),
    });
    const data = payoffPermitTypedData({
      chainId: CHAIN,
      diamond: DIAMOND,
      token: LOAN.principalAsset,
      maxAmount: SHARE,
      nonce: NONCE,
      deadline: DEADLINE,
      loanId: 22n,
      offerId: REQUEST_ID,
      ...over,
    });
    await wallet.signTypedData({ account: BORROWER, ...data });
    const call = calls.find((c) => c.method === 'eth_signTypedData_v4');
    return { params: call.params, actual: { signer: call.params[0], typedData: JSON.parse(call.params[1]) } };
  }
  const attach = (over = {}) => {
    const c = setPayoffPermitCall(REQUEST_ID, { maxAmount: SHARE, nonce: NONCE, deadline: DEADLINE, signature: SIG, ...over });
    return tx(DIAMOND, ABI, c.functionName, c.args);
  };

  /** A plan armed for the borrower, with the figures the drive's
   *  `prepareBorrowerPermit` would have read; `known` controls which. */
  function borrowerPlan({ bounds = { floor: SHARE - 10n, cap: SHARE + 10n }, permit = { offerId: REQUEST_ID, deadline: DEADLINE, maxAmount: SHARE }, permitNeeded = true } = {}) {
    let plan = null;
    plan = createWritePlan(
      refinancePlanSteps({
        ...TERMS_ARGS,
        abi: ABI,
        chainId: CHAIN,
        diamond: DIAMOND,
        borrowerAnchor: () => ANCHOR,
        lenderAnchor: () => NOW,
        permitNeeded,
        permit2ShareBounds: () => bounds,
        borrowerPermit: () => permit,
        signedPayoffPermit: () => plan.steps().find((st) => st.id === 'b-permit' && st.status === 'consumed')?.record ?? null,
        requestId: () => null,
        signedAcceptTerms: () => null,
        borrowerVault: () => VAULT,
        lenderVault: () => VAULT,
        signedOfferPost: () => plan.steps().find((st) => st.id === 'b-post-sign' && st.status === 'consumed')?.record ?? null,
      }),
    );
    plan.arm('borrower');
    return plan;
  }
  /** Offer a request and keep what the drive's gate keeps with the step. */
  function offer(plan, kind, req) {
    const r = plan.offer('borrower', kind, req.actual ?? req);
    if (r.ok) plan.record(r.index, kind === 'typed' ? { params: req.params, signature: SIG } : { call: (req.actual ?? req).data, hash: '0x01' });
    return r;
  }

  it('holds its constants to the app and the contract', () => {
    expect(PERMIT2_ADDRESS).toBe(APP_PERMIT2_ADDRESS);
    const fn = ABI.find((e) => e.type === 'function' && e.name === 'setRefinancePayoffPermit');
    expect(toFunctionSelector(fn)).toBe(toFunctionSelector(SET_PAYOFF_PERMIT_SIGNATURE));
    // The drive's type list IS the app's (which the app's own test holds to
    // the contract's WITNESS_TYPE_STRING).
    const app = payoffPermitTypedData({ chainId: CHAIN, diamond: DIAMOND, token: LOAN.principalAsset, maxAmount: 1n, nonce: 1n, deadline: 1n, loanId: 1n, offerId: 1n });
    expect(PAYOFF_PERMIT_TYPES).toEqual(app.types);
    // And it encodes the contract's witness type string, read from source.
    const sol = fs.readFileSync(path.join(HERE, '../../../../contracts/src/libraries/LibRefinancePayoff.sol'), 'utf8');
    const decl = sol.match(/WITNESS_TYPE_STRING\s*=\s*((?:\s*"[^"]*")+)\s*;/);
    const witness = [...decl[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
    const fields = (t) => PAYOFF_PERMIT_TYPES[t].map((f) => `${f.type} ${f.name}`).join(',');
    // Permit2's fixed stub, then the witness type string the Diamond hands it.
    const stub = 'PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,';
    const encoded =
      `PermitWitnessTransferFrom(${fields('PermitWitnessTransferFrom')})` +
      `RefinancePayoff(${fields('RefinancePayoff')})TokenPermissions(${fields('TokenPermissions')})`;
    expect(encoded).toBe(`${stub}${witness}`);
  });

  it('derives the deadline as the app does: the request’s last fillable moment', () => {
    for (const [e, g] of [
      [EXPIRES_AT, GRACE_END], // clamped to the grace end (loan 22)
      [1_000n, 5_000n], // the request ends first
      [5_001n, 5_000n], // expiry − 1 = grace end
      [0n, 5_000n], // no expiry of its own
    ]) {
      expect(lastFillableMoment(e, g)).toBe(appLastFillableMoment(e, g));
    }
    expect(DEADLINE).toBe(GRACE_END);
    const w = permitDeadlineWindow(1_000_000n, 10n ** 12n);
    expect(w.earliest).toBe(1_000_000n - ANCHOR_LAG_SEC + REQUEST_WINDOW_SEC - 1n);
    expect(w.latest).toBe(1_000_000n + ANCHOR_WINDOW_SEC + REQUEST_WINDOW_SEC - 1n);
    expect(permitDeadlineWindow(1_000_000n, 2_000_000n)).toEqual({ earliest: 2_000_000n, latest: 2_000_000n });
    expect(permitDeadlineWindow(null, 1n)).toBeNull();
  });

  it('accepts the app’s whole borrower sequence, in order, once', async () => {
    const plan = borrowerPlan();
    expect(plan.steps().map((st) => `${st.id}${st.optional ? '?' : ''}`)).toEqual([
      'b-caps?',
      'b-permit2-reset?',
      'b-permit2-set?',
      'b-post-sign',
      'b-create',
      'b-permit',
      'b-attach',
      'l-sign',
      'l-approve-reset?',
      'l-approve-set?',
      'l-accept',
    ]);
    expect(offer(plan, 'tx', approve(PERMIT2_ADDRESS, 0n)).ok).toBe(true);
    expect(offer(plan, 'tx', approve(PERMIT2_ADDRESS, SHARE)).ok).toBe(true);
    const post = await postRequest();
    expect(structMismatches(plan.steps()[3].expected(), post.actual)).toEqual([]);
    expect(offer(plan, 'typed', post).ok).toBe(true);
    expect(offer(plan, 'tx', createOffer()).ok).toBe(true);
    const permit = await permitRequest();
    expect(structMismatches(plan.steps()[5].expected(), permit.actual)).toEqual([]);
    expect(offer(plan, 'typed', permit).ok).toBe(true);
    expect(offer(plan, 'tx', attach()).ok).toBe(true);
    expect(plan.steps().filter((st) => st.role === 'borrower').map((st) => st.status)).toEqual([
      'skipped',
      'consumed',
      'consumed',
      'consumed',
      'consumed',
      'consumed',
      'consumed',
    ]);
    // A second attach is refused: the step is consumed.
    expect(offer(plan, 'tx', attach()).ok).toBe(false);
  });

  it('skips the Permit2 approval when the allowance already covers the share', async () => {
    const plan = borrowerPlan();
    expect(offer(plan, 'typed', await postRequest()).ok).toBe(true);
    expect(offer(plan, 'tx', createOffer()).ok).toBe(true);
    expect(offer(plan, 'typed', await permitRequest()).ok).toBe(true);
    expect(offer(plan, 'tx', attach()).ok).toBe(true);
  });

  it('refuses the retired approval of the Diamond', () => {
    const r = offer(borrowerPlan(), 'tx', approve(DIAMOND, SHARE));
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/spender/);
  });

  it('bounds the Permit2 approval by the share at the earliest and latest deadline', () => {
    const bounds = { floor: SHARE - 10n, cap: SHARE + 10n };
    expect(offer(borrowerPlan({ bounds }), 'tx', approve(PERMIT2_ADDRESS, bounds.floor - 1n)).ok).toBe(false);
    expect(offer(borrowerPlan({ bounds }), 'tx', approve(PERMIT2_ADDRESS, bounds.cap + 1n)).ok).toBe(false);
    expect(offer(borrowerPlan({ bounds }), 'tx', approve(PERMIT2_ADDRESS, bounds.floor)).ok).toBe(true);
    // Unread bounds refuse rather than guess.
    expect(offer(borrowerPlan({ bounds: null }), 'tx', approve(PERMIT2_ADDRESS, SHARE)).ok).toBe(false);
  });

  it('refuses a reset that is not followed by its set', async () => {
    const plan = borrowerPlan();
    expect(offer(plan, 'tx', approve(PERMIT2_ADDRESS, 0n)).ok).toBe(true);
    expect(offer(plan, 'typed', await postRequest()).ok).toBe(false);
  });

  // #3379 B3 part 2c — the OfferPost commitment and the post that carries it.
  it('signs in the borrower\u2019s vault domain with no vault-creation step before it', async () => {
    const plan = borrowerPlan();
    // The post creates a missing vault itself, so a separate creation is
    // not one of the app's steps.
    expect(offer(plan, 'tx', tx(DIAMOND, ABI, 'getOrCreateUserVault', [BORROWER])).ok).toBe(false);
    const plan2 = borrowerPlan();
    expect(offer(plan2, 'typed', await postRequest()).ok).toBe(true);
    expect(offer(plan2, 'tx', createOffer()).ok).toBe(true);
  });

  it('pins the OfferPost to the borrower\u2019s vault, the request, the carried-over stake and the window', async () => {
    const otherVault = offer(borrowerPlan(), 'typed', await postRequest({ vault: LENDER }));
    expect(otherVault.why).toMatch(/domain\.verifyingContract/);
    const otherChain = offer(borrowerPlan(), 'typed', await postRequest({ chainId: 1 }));
    expect(otherChain.why).toMatch(/domain\.chainId/);
    // A stake set aside afresh is not the carry-over the request is.
    const fresh = offer(borrowerPlan(), 'typed', await postRequest({ carryOver: false }));
    expect(fresh.why).toMatch(/message\.setAsideAmount/);
    // A deadline a day out is not the app's chain-time window (#3412).
    const late = offer(borrowerPlan(), 'typed', await postRequest({ deadline: ANCHOR + DAY }));
    expect(late.why).toMatch(/message\.deadline/);
    const otherTerms = offer(borrowerPlan(), 'typed', await postRequest({ params: { ...REQUEST, interestRateBpsMax: 1300n } }));
    expect(otherTerms.why).toMatch(/message\.interestRateBpsMax/);
    // An unread vault refuses rather than guesses.
    let plan = null;
    plan = createWritePlan(
      refinancePlanSteps({
        ...TERMS_ARGS,
        abi: ABI,
        chainId: CHAIN,
        diamond: DIAMOND,
        borrowerAnchor: () => ANCHOR,
        lenderAnchor: () => NOW,
        permitNeeded: false,
        permit2ShareBounds: () => null,
        borrowerPermit: () => null,
        signedPayoffPermit: () => null,
        requestId: () => null,
        signedAcceptTerms: () => null,
        borrowerVault: () => null,
        signedOfferPost: () => null,
      }),
    );
    plan.arm('borrower');
    expect(plan.offer('borrower', 'typed', (await postRequest()).actual).why).toMatch(/b-post-sign cannot be judged yet/);
  });

  it('binds the createOffer to exactly the signed nonce, deadline and signature', async () => {
    for (const [proof, field] of [
      [{ proof: 1, nonce: POST_NONCE + 1n, deadline: TX_DEADLINE, sig: SIG }, /proof\.nonce/],
      [{ proof: 1, nonce: POST_NONCE, deadline: TX_DEADLINE, sig: `0x${'ee'.repeat(65)}` }, /proof\.sig/],
      [{ proof: 3, nonce: POST_NONCE, deadline: TX_DEADLINE, sig: SIG }, /proof\.proof/],
    ]) {
      const plan = borrowerPlan();
      expect(offer(plan, 'typed', await postRequest()).ok).toBe(true);
      const r = offer(plan, 'tx', createOffer(proof));
      expect(r.ok).toBe(false);
      expect(r.why).toMatch(field);
    }
    // And a validUntil other than the signed deadline.
    const plan = borrowerPlan();
    expect(offer(plan, 'typed', await postRequest()).ok).toBe(true);
    const r = offer(plan, 'tx', tx(DIAMOND, ABI, 'createOffer', [REQUEST, TX_DEADLINE + 1n, { proof: 1, nonce: POST_NONCE, deadline: TX_DEADLINE, sig: SIG }]));
    expect(r.why).toMatch(/validUntil/);
  });

  it('binds the createOffer to exactly the signed terms, inside the window too', async () => {
    const send = (params) =>
      tx(DIAMOND, ABI, 'createOffer', [params, TX_DEADLINE, { proof: 1, nonce: POST_NONCE, deadline: TX_DEADLINE, sig: SIG }]);
    for (const [change, field] of [
      [{ expiresAt: REQUEST.expiresAt + 1n }, /params\.expiresAt/],
      [{ expiresAt: REQUEST.expiresAt - 1n }, /params\.expiresAt/],
      [{ interestRateBpsMax: 1201n }, /params\.interestRateBpsMax/],
    ]) {
      const plan = borrowerPlan();
      expect(offer(plan, 'typed', await postRequest()).ok).toBe(true);
      const r = offer(plan, 'tx', send({ ...REQUEST, ...change }));
      expect(r.ok).toBe(false);
      expect(r.why).toMatch(field);
    }
  });

  /** A plan advanced to the permit signature. */
  async function atPermit(opts) {
    const plan = borrowerPlan(opts);
    expect(offer(plan, 'typed', await postRequest()).ok).toBe(true);
    expect(offer(plan, 'tx', createOffer()).ok).toBe(true);
    return plan;
  }

  it('pins the permit to the request, the deadline and the contract’s share, exactly', async () => {
    const wrongRequest = offer(await atPermit(), 'typed', await permitRequest({ offerId: 45n }));
    expect(wrongRequest.ok).toBe(false);
    expect(wrongRequest.why).toMatch(/witness\.offerId: "45" \(want 46\)/);
    const short = offer(await atPermit(), 'typed', await permitRequest({ maxAmount: SHARE - 1n }));
    expect(short.why).toMatch(/permitted\.amount/);
    const early = offer(await atPermit(), 'typed', await permitRequest({ deadline: DEADLINE - 1n }));
    expect(early.why).toMatch(/message\.deadline/);
    const spender = offer(await atPermit(), 'typed', await permitRequest({ diamond: LENDER }));
    expect(spender.why).toMatch(/message\.spender/);
    const token = offer(await atPermit(), 'typed', await permitRequest({ token: LOAN.collateralAsset }));
    expect(token.why).toMatch(/permitted\.token/);
    const otherLoan = offer(await atPermit(), 'typed', await permitRequest({ loanId: 23n }));
    expect(otherLoan.why).toMatch(/witness\.loanId/);
    const chain = offer(await atPermit(), 'typed', await permitRequest({ chainId: 1 }));
    expect(chain.why).toMatch(/domain\.chainId/);
  });

  it('refuses the permit while its figures are unknown, and requires it after the request', async () => {
    const r = offer(await atPermit({ permit: null }), 'typed', await permitRequest());
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/b-permit cannot be judged yet/);
    // The attach cannot pass over the signature, and the lender cannot pass
    // over either borrower step.
    expect(offer(await atPermit(), 'tx', attach()).ok).toBe(false);
    const plan = await atPermit();
    plan.arm('lender');
    expect(plan.offer('lender', 'typed', {}).why).toMatch(/b-permit expects borrower typed/);
  });

  it('binds the attach call to exactly the signed permit', async () => {
    const plan = await atPermit();
    expect(offer(plan, 'typed', await permitRequest()).ok).toBe(true);
    const r = offer(plan, 'tx', attach({ nonce: NONCE + 1n }));
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/data\.args\.nonce/);
    const plan2 = await atPermit();
    expect(offer(plan2, 'typed', await permitRequest()).ok).toBe(true);
    expect(offer(plan2, 'tx', attach({ signature: `0x${'ee'.repeat(65)}` })).why).toMatch(/data\.args\.signature/);
  });

  it('carries no Permit2 step when the wallet share is zero, and needs that stated', () => {
    const plan = borrowerPlan({ permitNeeded: false });
    expect(plan.steps().map((st) => st.id)).toEqual(['b-caps', 'b-post-sign', 'b-create', 'l-sign', 'l-approve-reset', 'l-approve-set', 'l-accept']);
    expect(offer(plan, 'tx', approve(PERMIT2_ADDRESS, 1n)).ok).toBe(false);
    const { permitNeeded: _omit, ...args } = { ...TERMS_ARGS, ...NO_PERMIT_YET };
    expect(() =>
      refinancePlanSteps({ ...args, abi: ABI, chainId: CHAIN, diamond: DIAMOND, borrowerAnchor: () => ANCHOR, lenderAnchor: () => NOW, requestId: () => null, signedAcceptTerms: () => null }),
    ).toThrow(/permitNeeded/);
  });

  it('expects the permit’s nonce to be random, any uint256', async () => {
    const exp = expectedPayoffPermitTypedData({ chainId: CHAIN, diamond: DIAMOND, signer: BORROWER, token: LOAN.principalAsset, maxAmount: SHARE, deadline: DEADLINE, loanId: 22n, offerId: REQUEST_ID });
    expect(structMismatches(exp, (await permitRequest({ nonce: 0n })).actual)).toEqual([]);
    expect(structMismatches(exp, (await permitRequest({ nonce: 2n ** 256n - 1n })).actual)).toEqual([]);
  });
});

describe('refinanceExpected — the transaction deadline window (#3412)', () => {
  it('restates the shared window exactly', () => {
    expect(TX_DEADLINE_SEC).toBe(BigInt(TX_DEADLINE_SECONDS));
  });

  // #3379 B3 part 2c — the window is judged on the signed commitment; the
  // call then carries exactly the signed deadline.
  it('refuses a commitment whose deadline is not the app\u2019s chain-time window', async () => {
    const steps = refinancePlanSteps({
      ...TERMS_ARGS,
      abi: ABI,
      chainId: 84532,
      diamond: DIAMOND,
      ...NO_PERMIT_YET,
      permitNeeded: false,
      borrowerAnchor: () => NOW,
      lenderAnchor: () => NOW,
      requestId: () => null,
      signedAcceptTerms: () => null,
      borrowerVault: () => VAULT,
      signedOfferPost: () => null,
    });
    const exp = steps.find((st) => st.id === 'b-post-sign').expected();
    const params = {
      ...expectedRequestParams({ loan: LOAN, loanId: 22n, rateBps: 1200n, days: 30n, anchor: () => NOW }),
      expiresAt: NOW + REQUEST_WINDOW_SEC };
    const sig = `0x${'ab'.repeat(65)}`;
    expect(structMismatches(exp, (await offerPostRequest({ params, deadline: NOW + TX_DEADLINE_SEC, sig })).actual)).toEqual([]);
    // A deadline a day out is not the reviewed window.
    expect(structMismatches(exp, (await offerPostRequest({ params, deadline: NOW + DAY, sig })).actual)).not.toEqual([]);
  });
});
