/**
 * A5 — the three gates, and what each one does when it bites.
 *
 * Sanctions screening is ON for retail once an oracle is wired; the retail
 * build carries no identity-tier or country-pair surface at all. The
 * illiquid-asset path is neither a gate nor a refusal — it is a dual-consent
 * requirement, and the loan it produces reports NO health factor rather than
 * inventing one from a price it does not have.
 */
import { toFunctionSelector } from 'viem';
import { ADMIN, DIAMOND, ERC20, MOCKS, OWNER, POSTURE, VENUE_ROUTE, borrower, f18, lender, outsider, parseUnits, pub, rpc, tx } from '../lib/chain.mjs';
import { ABIS, FORCED_SALE_KIND, approveDiamond, txValidUntil, simulateCreateOffer, acceptOffer, createOffer, forcedSaleQuote, mint, offerParams, read, loanGraceSeconds } from '../lib/flow.mjs';
import { sendAs, warpDays } from '../lib/impersonate.mjs';
import { simulate } from '../lib/errors.mjs';
import { check, observe, expectRefusal } from '../lib/report.mjs';

// A stub oracle whose runtime is "return 1 for any call" — every address
// reads as sanctioned. Injected with the fork's setCode cheatcode because
// this container has no Solidity compiler; the Diamond is untouched.
const ALWAYS_SANCTIONED = '0x00000000000000000000000000000000000aaa01';
const ALWAYS_TRUE_RUNTIME = '0x600160005260206000f3';
const UNSET = '0x0000000000000000000000000000000000000000';

export async function run() {
  // The sanctions oracle's setter is gated on Diamond OWNERSHIP and goes
  // through the live owner. Capture the fork's current oracle (the
  // deployment's own value is in POSTURE), then start from the retail
  // posture (no oracle) whatever is set — the fixture's loan needs it —
  // exactly as A9 does for its switch. It is put back afterwards, even on an
  // abort: the runner's snapshot revert also restores it, and this makes the
  // file correct on its own.
  const initialOracle = await read(ABIS.profile, 'getSanctionsOracle');
  try {
    if (initialOracle !== UNSET) await sendAs(OWNER, { address: DIAMOND, abi: ABIS.profile, functionName: 'setSanctionsOracle', args: [UNSET] });
    await runGates();
  } finally {
    await sendAs(OWNER, { address: DIAMOND, abi: ABIS.profile, functionName: 'setSanctionsOracle', args: [initialOracle] });
  }
}

async function runGates() {
  // ------------------------------------------------------------ sanctions
  // Configuration, not a protocol property: retail is meant to wire an
  // oracle once one exists on-chain, so the starting value is observed.
  // Reported from POSTURE — the value the runner read before the run.
  observe('A5.1', 'the deployment\'s own sanctions posture (oracle unset = the documented fail-open window)',
    `getSanctionsOracle=${POSTURE.sanctionsOracle}${POSTURE.sanctionsOracle === UNSET ? ' (unset)' : ''}`);

  // Open a loan BEFORE arming, so the Tier-2 close-out paths have something
  // to act on while the flag is live.
  const { loanId } = await (await import('../lib/flow.mjs')).openLoan({ lender, borrower });

  await rpc('hardhat_setCode', [ALWAYS_SANCTIONED, ALWAYS_TRUE_RUNTIME]);
  await sendAs(OWNER, { address: DIAMOND, abi: ABIS.profile, functionName: 'setSanctionsOracle', args: [ALWAYS_SANCTIONED] });
  const armed = await read(ABIS.profile, 'getSanctionsOracle');
  check('A5.2', 'the admin can arm the sanctions oracle', armed.toLowerCase() === ALWAYS_SANCTIONED.toLowerCase(), `oracle=${armed}`);

  const params = await offerParams({ amount: parseUnits('10', 18), collateralAmount: parseUnits('0.02', 18) });
  const tier1Create = await simulateCreateOffer(lender, params);
  expectRefusal('A5.3', 'Tier-1 createOffer refuses a flagged wallet', tier1Create, 'SanctionedAddress');

  const tier1Vault = await simulate(DIAMOND, ABIS.vaultFactory, 'getOrCreateUserVault', [outsider.address], outsider.address);
  expectRefusal('A5.4', 'Tier-1 getOrCreateUserVault refuses a flagged wallet', tier1Vault, 'SanctionedAddress');

  const tier2Repay = await simulate(DIAMOND, ABIS.repay, 'repayLoan', [loanId], borrower.address);
  check('A5.5', 'Tier-2 repayLoan stays OPEN under a blanket flag, so the unflagged side can be made whole',
    tier2Repay.ok, tier2Repay.ok ? 'simulates clean' : tier2Repay.name);

  // A time-based default past term + grace, with a route and a funded venue.
  // The stub flags everyone, so the sender is flagged and is refused
  // (PLT-066: the sender picks the sale route). The same call goes through
  // once the sender reads clean (A5.5c), so the refusal is the flag's alone.
  await tx(outsider, { address: MOCKS.liquidToken2, abi: ERC20, functionName: 'mint', args: [MOCKS.mockSwapAdapter, parseUnits('1000000', 18)] }, 'fund venue');
  const loan = await read(ABIS.loan, 'getLoanDetails', [loanId]);
  const graceSeconds = await loanGraceSeconds(loanId);
  await warpDays(Number(loan.durationDays) + graceSeconds / 86_400 + 1);
  // Quoted from the published plan (#2796): a sale quoted outside its range is
  // refused before the sanctions posture is even reached.
  const { sellAmount: defaultQuote } = await forcedSaleQuote(loanId, FORCED_SALE_KIND.TimeBasedDefault);
  const flaggedDefault = await simulate(DIAMOND, ABIS.defaulted, 'triggerDefault', [loanId, defaultQuote, VENUE_ROUTE], outsider.address);
  expectRefusal('A5.5b', 'triggerDefault refuses a flagged sender', flaggedDefault, 'SanctionedAddress');

  await sendAs(OWNER, { address: DIAMOND, abi: ABIS.profile, functionName: 'setSanctionsOracle', args: [UNSET] });
  const cleanDefault = await simulate(DIAMOND, ABIS.defaulted, 'triggerDefault', [loanId, defaultQuote, VENUE_ROUTE], outsider.address);
  check('A5.5c', 'the refused default stays open to a sender who is not flagged',
    cleanDefault.ok, cleanDefault.ok ? 'simulates clean, past term + grace' : cleanDefault.name);
  // Fresh params: A5.5b warped the chain past the first set's expiry.
  const freshParams = await offerParams({ amount: parseUnits('10', 18), collateralAmount: parseUnits('0.02', 18) });
  const restored = await simulateCreateOffer(lender, freshParams);
  check('A5.6', 'disarming the oracle restores permissionless access', restored.ok,
    restored.ok ? 'createOffer clean again' : restored.name);

  // ------------------------------------------------- identity / country
  // The retail build carries no identity-tier or country-pair
  // surface. Every selector of it (the list LibRetiredSelectors holds, which
  // the launch check also refuses) must be unrouted on the Diamond.
  const retired = [
    'setUserCountry(string)', 'getUserCountry(address)', 'updateKYCStatus(address,bool)', 'isKYCVerified(address)', 'setTradeAllowance(string,string,bool)',
    'updateKYCTier(address,uint8)', 'getKYCTier(address)', 'meetsKYCRequirement(address,uint256)',
    'updateKYCThresholds(uint256,uint256)', 'getKYCThresholds()', 'setKYCEnforcement(bool)',
    'isKYCEnforcementEnabled()', 'KYC_ADMIN_ROLE()', 'defaultKycAdmission(uint256)',
    'getCompatibleOffers(address,uint256,uint256)', 'calculateTransactionValueNumeraire(uint256,uint256)',
    'basketTransactionValue(uint256,uint256)', 'getLiquidNumeraireValue(address,uint256)', 'getLiquidLoanValue(uint256)',
  ];
  const routed = [];
  for (const sig of retired) {
    const host = await read(ABIS.loupe, 'facetAddress', [toFunctionSelector(sig)]);
    if (host !== UNSET) routed.push(sig);
  }
  check('A5.7', 'the retail build routes no identity-tier or country-pair selector', routed.length === 0,
    routed.length === 0 ? `${retired.length} selectors unrouted` : `still routed: ${routed.join(', ')}`);

  // -------------------------------------------------------------- illiquid
  const illiquid = MOCKS.illiquidToken;
  const priced = await read(ABIS.oracle, 'tryGetAssetPrice', [illiquid]);
  const illiquidStatus = await read(ABIS.oracle, 'checkLiquidity', [illiquid]);
  check('A5.11', 'an illiquid asset has no usable price and reads Illiquid',
    Array.isArray(priced) && priced[0] === false && Number(illiquidStatus) === 1,
    `tryGetAssetPrice=${JSON.stringify(priced, (_, v) => (typeof v === 'bigint' ? String(v) : v))} checkLiquidity=${illiquidStatus}`);

  await mint(borrower, illiquid, '100000');
  await approveDiamond(borrower, illiquid);
  const illiquidOffer = await createOffer(lender, {
    amount: parseUnits('100', 18),
    collateralAmount: parseUnits('5000', 18),
    collateralAsset: illiquid,
    collateralAmountMax: parseUnits('5000', 18),
  });
  const withoutConsent = await acceptOffer(illiquidOffer.offerId, illiquidOffer.offer, borrower, lender);
  expectRefusal('A5.12', 'accepting illiquid collateral WITHOUT the explicit acknowledgement is refused', withoutConsent, 'IlliquidAssetNotAcknowledged');

  const withConsent = await acceptOffer(illiquidOffer.offerId, illiquidOffer.offer, borrower, lender, {
    acknowledgedIlliquidCollateralAsset: illiquid,
  });
  check('A5.13', 'the explicit acknowledgement is the gate — with it, the accept succeeds',
    withConsent.ok, withConsent.ok ? `gas=${withConsent.gas}` : withConsent.reason);

  if (withConsent.ok) {
    const active = await read(ABIS.metrics, 'getUserActiveLoans', [borrower.address]);
    const illiquidLoan = active[active.length - 1];
    const hf = await simulate(DIAMOND, ABIS.risk, 'calculateHealthFactor', [illiquidLoan], borrower.address);
    expectRefusal('A5.14', 'an illiquid-collateral loan reports NO health factor rather than inventing one', hf, 'IlliquidLoanNoRiskMath');
  }
}
