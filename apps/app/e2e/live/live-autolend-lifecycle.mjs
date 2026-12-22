// AUTO-LEND LIFECYCLE READINESS RUN (#4858) — one full Auto-lend lifecycle on
// one network, driven with the dev test wallets, judged from the Diamond's own
// logs.
//
// Why this drive exists. A network counts as automation-ready only after one
// full lifecycle has run on it (TestnetFreshDeployGuide §8 item 10): a keeper
// scan shows that the passes run, not that a lender's returned money is lent
// again. The Arbitrum Sepolia run of 2026-12-21 (loans 10 and 11) is the
// reference.
//
// WHAT IT DOES, in order. The lender and borrower steps are this drive's own
// transactions; the keeper steps are only waited for, never sent:
//   1. LENDER: sets an Auto-lend slot on the pair, turns "reinvest returns"
//      on, then adds FUNDING to its lending balance in the lending asset (the
//      slot first, so a refused slot leaves nothing funded).
//   2. BORROWER: posts borrow request 1 (REQUEST1, collateral COLLATERAL).
//   3. KEEPER: matches request 1 from the slot (IntentMatched) -> loan 1.
//   4. BORROWER: repays PARTIAL of loan 1.
//   5. KEEPER: re-commits the held payment to the slot (HeldRecommittedToIntent).
//   6. BORROWER: repays the rest of loan 1.
//   7. KEEPER: rolls loan 1's funds back into the slot (IntentLoanRolled).
//   8. BORROWER: posts borrow request 2 (REQUEST2), sized LARGER than what the
//      slot held just before the roll, so only the rolled funds can fill it.
//   9. KEEPER: matches request 2 from the slot -> loan 2.
// The verdict (`autolendLifecycle.mjs`) reads every stage from the logs, with
// the slot's balance after each keeper stage, and proves the reuse: loan 2 is
// larger than the pre-roll balance and the lender added nothing in between.
//
// FUNDS MOVED, all testnet tokens, printed with the actual figures before the
// first write: the lender's FUNDING leaves its wallet into its own vault as a
// lending balance; each request locks COLLATERAL from the borrower's wallet in
// the borrower's own vault; each loan pays its principal less the initiation
// fee to the borrower; the borrower's repayments of loan 1 (principal plus
// interest) go to the lender side and come back into the slot. Loan 2 is LEFT
// OPEN at the end, and its collateral stays locked until the borrower repays
// it. Each amount set aside (the lending balance, each request's collateral) is
// also signed for by its owner in that owner's own vault's domain, for that
// exact amount. Approvals are exact for each pull, and the repayment approval is set
// back to zero at the end. Gas is paid by both wallets.
//
// WHAT IT NEVER DOES. It never sends a keeper step (match, recommit, roll), so
// a green run proves the keeper did them. It never accepts the Terms for a
// wallet: a wallet that is not current is BLOCKED with the reason. It never
// writes a key or an RPC URL to the output or the evidence file.
//
// Run (from apps/app/e2e/live/):
//   CHAIN_ID=97 TESTNET_WALLETS_FILE=~/secrets/vaipakam-dev-wallets.json \
//     [BNB_TESTNET_RPC=…] node live-autolend-lifecycle.mjs          # plan only
//   … node live-autolend-lifecycle.mjs --run                         # writes
//
// MANUAL-ONLY (MANUAL_ONLY_DRIVERS): the batch skips it; run it by hand once
// per network after a fresh deploy.
//
// Knobs (all optional except CHAIN_ID): LENDER_ROLE (lender), BORROWER_ROLE
// (borrower), LENDING_SYMBOL (mUSDC), COLLATERAL_SYMBOL (mWETH, as in the
// reference run; WETH names the network's recorded `weth`), SLOT (0),
// FUNDING (200), REQUEST1 (120), PARTIAL (30), REQUEST2 (120), COLLATERAL
// (0.1, per request), RATE_BPS (605), MIN_RATE_BPS (500), DURATION_DAYS (7),
// MAX_LTV_BPS (4500, as in the reference run), MATCH_WAIT_MIN (180: covers the two-hour price
// checkpoint wait on a fresh Diamond), KEEPER_WAIT_MIN (45), INDEXER_ORIGIN,
// EVIDENCE_FILE (default: a new private folder in the OS temp folder; a
// given file must not exist yet), HELD_RECOMMIT_CONFIRMED (unset: set it to 1
// only after checking that the network's keeper has HELD_RECOMMIT_ENABLED on.
// The held re-commit runs inside the roll pass behind that own switch, which
// ships off and which /keeper/steps does not publish yet; without the word,
// or a published matcher/recommit row, the run is BLOCKED before any write).
//
// Exit: 0 = automation-ready; 1 = the run went wrong (a stage failed or the
// reuse is not proven); 2 = BLOCKED before or during the run, with the reason.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, erc20Abi, formatUnits, parseEventLogs, parseUnits, zeroAddress } from 'viem';
import { addressOf, CHAINS, clientsFor, indexerOrigin, requireSigningRole } from './driver.mjs';
import { redactUrl } from './redact.mjs';
import { importWithLib } from './sharedLib.mjs';
import { creatorVaultAddress } from './offerPostExpected.mjs';
import { keeperPreflight, lifecycleTerms, lifecycleVerdict, requestFitProblems, RUN_EVENTS, sizingProblems, slotLimits } from './autolendLifecycle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

// Output hygiene first: an RPC URL may carry a provider key, and viem embeds
// request URLs in its errors. Every console line is scrubbed.
const SECRET_URLS = Object.values(CHAINS).map((c) => c.rpc).filter(Boolean);
for (const k of ['log', 'error', 'warn']) {
  const orig = console[k].bind(console);
  console[k] = (...args) =>
    orig(...args.map((a) => (typeof a === 'string' ? SECRET_URLS.reduce((s, u) => s.split(u).join(redactUrl(u)), a) : a)));
}

const BLOCK = (why) => {
  console.error(`\nBLOCKED: ${why}`);
  process.exit(2);
};
const FAIL = (why) => {
  console.error(`\nFAIL: ${why}`);
  process.exit(1);
};

let calls;
try {
  calls = await importWithLib(() => import('./autolendCalls.mjs'));
} catch (err) {
  BLOCK(`cannot load the shared commitment builders (@vaipakam/lib through tsx): ${err.message}`);
}
const { balanceAddArgs, balanceAddCommitment, borrowRequestCommitment, borrowRequestParams, createOfferArgs, randomCommitmentNonce, signProof } = calls;

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const CHAIN_ID = Number(env('CHAIN_ID', ''));
if (!CHAINS[CHAIN_ID]) BLOCK(`CHAIN_ID must be one of ${Object.keys(CHAINS).join(', ')}`);
const RUN = process.argv.includes('--run');
const LENDER_ROLE = env('LENDER_ROLE', 'lender');
const BORROWER_ROLE = env('BORROWER_ROLE', 'borrower');
if (LENDER_ROLE === BORROWER_ROLE) BLOCK('LENDER_ROLE and BORROWER_ROLE must be different wallets');
const SLOT = Number(env('SLOT', '0'));
// A lender has 8 slots per pair (LibVaipakam.MAX_INTENT_SLOTS).
if (!Number.isInteger(SLOT) || SLOT < 0 || SLOT > 7) BLOCK('SLOT must be 0..7 (a lender has 8 slots per pair)');
const DURATION_DAYS = Number(env('DURATION_DAYS', '7'));
if (!Number.isInteger(DURATION_DAYS) || DURATION_DAYS < 1) BLOCK('DURATION_DAYS must be a whole number of days, at least 1');
// The slot's and the requests' terms, from one builder: what the preflight
// checks is what is sent.
const TERMS = lifecycleTerms({ rateBps: BigInt(env('RATE_BPS', '605')), minRateBps: BigInt(env('MIN_RATE_BPS', '500')), durationDays: DURATION_DAYS });
const FIT = requestFitProblems(TERMS.slot, TERMS.request);
if (FIT.length) BLOCK(`the keeper would never match these requests from this slot:\n  - ${FIT.join('\n  - ')}`);

const deployment = readJson('packages/contracts/src/deployments.json')[String(CHAIN_ID)];
if (!deployment?.diamond) BLOCK(`no deployment recorded for chain ${CHAIN_ID}`);
const DIAMOND = deployment.diamond;
const ABI = readJson('packages/contracts/src/diamondAbi.json');
const BEACON_ABI = readJson('packages/contracts/src/abis/VaultBeacon.json');

const { pub, wallet } = clientsFor(CHAIN_ID);
requireSigningRole(LENDER_ROLE);
requireSigningRole(BORROWER_ROLE);
const LENDER = addressOf(LENDER_ROLE);
const BORROWER = addressOf(BORROWER_ROLE);

const read = (functionName, args = [], address = DIAMOND, abi = ABI) => pub.readContract({ address, abi, functionName, args });

/** Find a token by symbol among the network's recorded test tokens and its `weth`. */
async function mockBySymbol(symbol) {
  const found = [];
  // The recorded test tokens, and the network's wrapped gas token (`weth`),
  // which the Arbitrum Sepolia reference run pledged as collateral.
  const candidates = { ...(deployment.testnetMocks ?? {}), weth: deployment.weth };
  for (const [key, addr] of Object.entries(candidates)) {
    if (typeof addr !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
    const sym = await read('symbol', [], addr, erc20Abi).catch(() => null);
    if (sym === symbol) found.push({ key, address: addr });
  }
  if (found.length !== 1) BLOCK(`expected one recorded test token with symbol ${symbol} on chain ${CHAIN_ID}, found ${found.length}`);
  const decimals = await read('decimals', [], found[0].address, erc20Abi);
  return { symbol, address: found[0].address, decimals };
}

/** A revert as its decoded name, never a URL. */
function why(err) {
  const data = err?.cause?.data ?? err?.data ?? err?.cause?.cause?.data;
  if (data?.errorName) return `${data.errorName}(${(data.args ?? []).join(', ')})`;
  if (typeof data === 'string') {
    try {
      const d = decodeErrorResult({ abi: ABI, data });
      return `${d.errorName}(${(d.args ?? []).join(', ')})`;
    } catch {
      /* fall through */
    }
  }
  return String(err?.shortMessage ?? err?.message ?? err).split('\n')[0].slice(0, 300);
}

/** Simulate, then send, then wait; one line per step. */
async function send(role, label, req) {
  const w = wallet(role);
  let sim;
  try {
    sim = await pub.simulateContract({ account: w.account, ...req });
  } catch (err) {
    BLOCK(`${label}: the chain refuses it: ${why(err)}`);
  }
  // Headroom over the estimate: the Diamond's nested self-calls keep only
  // 63/64 of the gas at each level, so a limit at the bare estimate can run
  // out inside a deep call (seen on a fork for `matchIntent`).
  const gas = ((await pub.estimateContractGas({ account: w.account, ...req })) * 5n) / 4n;
  const hash = await w.writeContract({ ...sim.request, gas });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') FAIL(`${label}: transaction ${hash} reverted`);
  console.log(`  ✓ ${label}  ${hash}`);
  return { hash, receipt, result: sim.result };
}

const diamondCall = (functionName, args) => ({ address: DIAMOND, abi: ABI, functionName, args });
const tokenCall = (address, functionName, args) => ({ address, abi: erc20Abi, functionName, args });

async function approveExact(role, token, amount, label) {
  const owner = addressOf(role);
  const current = await read('allowance', [owner, DIAMOND], token.address, erc20Abi);
  if (current === amount) return;
  if (current !== 0n) await send(role, `${label}: reset approval`, tokenCall(token.address, 'approve', [DIAMOND, 0n]));
  if (amount !== 0n) await send(role, `${label}: approve ${formatUnits(amount, token.decimals)} ${token.symbol}`, tokenCall(token.address, 'approve', [DIAMOND, amount]));
}

// ── Logs ────────────────────────────────────────────────────────────────
const LOG_CHUNK = 2000n;
async function logsBetween(from, to) {
  const out = [];
  for (let a = from; a <= to; a += LOG_CHUNK) {
    const b = a + LOG_CHUNK - 1n < to ? a + LOG_CHUNK - 1n : to;
    const raw = await pub.getLogs({ address: DIAMOND, fromBlock: a, toBlock: b });
    for (const l of parseEventLogs({ abi: ABI, logs: raw, eventName: RUN_EVENTS, strict: false })) {
      const args = {};
      for (const [k, v] of Object.entries(l.args ?? {})) args[k] = typeof v === 'string' ? v.toLowerCase() : v;
      out.push({ eventName: l.eventName, args, txHash: l.transactionHash, blockNumber: l.blockNumber, logIndex: l.logIndex });
    }
  }
  return out;
}

/** Wait until `pred` holds for a log after `fromBlock`; returns it. */
async function waitFor(label, fromBlock, minutes, pred) {
  const until = Date.now() + minutes * 60_000;
  let scanned = fromBlock - 1n;
  process.stdout.write(`  … waiting for the keeper: ${label} (up to ${minutes} min)`);
  while (Date.now() < until) {
    const head = await pub.getBlockNumber();
    if (head > scanned) {
      const hit = (await logsBetween(scanned + 1n, head)).find(pred);
      scanned = head;
      if (hit) {
        console.log(`\n  ✓ keeper: ${label}  ${hit.txHash}`);
        return hit;
      }
    }
    await new Promise((r) => setTimeout(r, 15_000));
    process.stdout.write('.');
  }
  console.log('');
  return null;
}

/**
 * The role's own commitment to what the next call sets aside, signed in its
 * vault's domain and good for ten minutes of chain time. The vault is the one
 * the Diamond records, or the address the call itself will create it at.
 */
async function proveInVault(role, commitmentFor) {
  const vault = await creatorVaultAddress({ pub, diamond: DIAMOND, diamondAbi: ABI, beaconAbi: BEACON_ABI, owner: addressOf(role) });
  const deadline = (await pub.getBlock()).timestamp + 600n;
  return signProof({ account: wallet(role).account, chainId: CHAIN_ID, vault, commitment: commitmentFor({ nonce: randomCommitmentNonce(), deadline }) });
}

async function postRequest(lending, collateral, amount, collateralAmount, label) {
  const now = (await pub.getBlock()).timestamp;
  await approveExact(BORROWER_ROLE, collateral, collateralAmount, label);
  const params = borrowRequestParams({
    lendingAsset: lending.address,
    collateralAsset: collateral.address,
    amount,
    collateralAmount,
    terms: TERMS.request,
    expiresAt: now + 86_400n,
  });
  const proof = await proveInVault(BORROWER_ROLE, (window) => borrowRequestCommitment(params, window));
  const { receipt } = await send(BORROWER_ROLE, `${label}: post borrow request for ${formatUnits(amount, lending.decimals)} ${lending.symbol}`, diamondCall('createOffer', createOfferArgs(params, proof)));
  // The id comes from the confirmed transaction's own OfferCreated, never
  // from the simulation: another offer created in between takes that id.
  const created = parseEventLogs({ abi: ABI, logs: receipt.logs, eventName: 'OfferCreated', strict: false }).filter(
    (l) => l.address.toLowerCase() === DIAMOND.toLowerCase() && l.args.creator?.toLowerCase() === BORROWER.toLowerCase(),
  );
  if (created.length !== 1) FAIL(`${label}: the transaction ${receipt.transactionHash} carries ${created.length} OfferCreated events for the borrower, not one`);
  const id = created[0].args.offerId;
  console.log(`    request id ${id}`);
  return { id, block: receipt.blockNumber };
}

// ── Main ────────────────────────────────────────────────────────────────
/** The pair this run uses, resolved once in `main`. */
let PAIR = null;
async function main() {
  console.log(`Auto-lend lifecycle readiness run — chain ${CHAIN_ID}, Diamond ${DIAMOND}`);
  console.log(`  lender ${LENDER} (${LENDER_ROLE}), borrower ${BORROWER} (${BORROWER_ROLE}), slot ${SLOT}`);
  console.log(`  mode: ${RUN ? 'RUN (writes)' : 'plan only (no writes; pass --run to write)'}`);

  // 1. Keeper first: never strand a test loan no keeper step would carry.
  const origin = indexerOrigin();
  let answer = null;
  try {
    const res = await fetch(`${origin}/keeper/steps?chainId=${CHAIN_ID}`, { headers: { accept: 'application/json' } });
    answer = await res.json();
  } catch {
    /* judged below */
  }
  const kp = keeperPreflight(answer, { chainId: CHAIN_ID, diamond: DIAMOND }, { recommitConfirmed: process.env.HELD_RECOMMIT_CONFIRMED === '1' });
  for (const n of kp.notes) console.log(`  · ${n}`);
  if (kp.blockers.length) BLOCK(`the keeper is not ready on chain ${CHAIN_ID}:\n  - ${kp.blockers.join('\n  - ')}`);
  console.log('  ✓ keeper steps: roll is armed and scanning');

  // 2. Platform switches and both wallets' standing.
  if (await read('paused')) BLOCK('the Diamond is paused');
  // The keeper's own operational pause: its match pass stands down while it
  // is set, though its roll pass still scans and the roll row stays fresh.
  if (await read('keepersPaused')) BLOCK('keepers are paused on this network (keepersPaused = true), so the keeper matches no request');
  if (!(await read('isLenderIntentEnabled'))) BLOCK('Auto-lend is switched off on this network (isLenderIntentEnabled = false)');
  // Every slot fill goes through the partial-fill match, which refuses while
  // this switch is off, whatever the keeper's own steps report.
  if (!(await read('getPartialFillEnabled'))) BLOCK('slot matching is switched off on this network (getPartialFillEnabled = false), so no request can be matched');
  for (const [role, who] of [[LENDER_ROLE, LENDER], [BORROWER_ROLE, BORROWER]]) {
    if (!(await read('isTermsCurrent', [who]))) BLOCK(`${role} ${who} has not accepted the current Terms; accept them in the app first (this drive never accepts for a wallet)`);
  }

  const lending = await mockBySymbol(env('LENDING_SYMBOL', 'mUSDC'));
  const collateral = await mockBySymbol(env('COLLATERAL_SYMBOL', 'mWETH'));
  PAIR = { lending, collateral };

  // The risk access gate applies to BOTH parties of a match, so a wallet
  // below the pair's level would leave the lender's funds committed and the
  // request unmatched. Read it before any write.
  if (await read('getRiskAccessGateEnabled')) {
    const pairId = { lendAsset: lending.address, lendType: 0, lendTokenId: 0n, collAsset: collateral.address, collType: 0, collTokenId: 0n, prepayAsset: zeroAddress };
    const required = await read('pairRequiredRiskLevel', [pairId]);
    for (const [role, who] of [[LENDER_ROLE, LENDER], [BORROWER_ROLE, BORROWER]]) {
      // Keyed by the account, not its vault: the setter records msg.sender.
      const tier = Number(await read('getEffectiveRiskTier', [who]));
      if (tier < Number(required)) {
        BLOCK(`${role} ${who} is at risk level ${tier}, below the ${lending.symbol}/${collateral.symbol} pair's level ${required}; raise it in the app first (it takes effect after its wait)`);
      }
      // An illiquid pair (level 2) also needs each party's own consent to
      // that pair, and it is theirs to give: this drive never gives it.
      if (Number(required) === 2 && !(await read('hasIlliquidPairConsent', [who, pairId]))) {
        BLOCK(`${role} ${who} has no effective consent to the illiquid ${lending.symbol}/${collateral.symbol} pair; give it in the app first (it takes effect after its wait)`);
      }
    }
  }
  const u = (k, d, t) => parseUnits(env(k, d), t.decimals);
  const funding = u('FUNDING', '200', lending);
  const request1 = u('REQUEST1', '120', lending);
  const partial = u('PARTIAL', '30', lending);
  const request2 = u('REQUEST2', '120', lending);
  const collateralEach = u('COLLATERAL', '0.1', collateral);
  const maxLtvBps = Number(env('MAX_LTV_BPS', '4500'));
  const fmt = (v, t = lending) => `${formatUnits(v, t.decimals)} ${t.symbol}`;

  const intent = await read('getLenderIntent', [LENDER, lending.address, collateral.address, SLOT]);
  if (intent.active) BLOCK(`slot ${SLOT} on ${lending.symbol}/${collateral.symbol} is already active for the lender; pick a free SLOT so the evidence is this run's alone`);
  const startBalance = await read('getLendingBalance', [LENDER, lending.address]);
  const { minPartialBps } = await read('getAssetRiskParams', [lending.address]);
  const problems = sizingProblems({ startBalance, funding, request1, partial, request2, interestMargin: request1 / 100n, minPartialBps: BigInt(minPartialBps) }, (v) => `${formatUnits(v, lending.decimals)} ${lending.symbol}`);
  if (problems.length) BLOCK(`these sizes cannot prove reuse:\n  - ${problems.join('\n  - ')}`);

  // The slot asks each request for the collateral its loan-to-value limit
  // implies (MAX_LTV_BPS), and a liquid pair refuses that below the health
  // factor floor (`MinCollateralBelowFloor`). Check both before any write,
  // from the same price reads, so the run cannot fund a slot that cannot fill.
  const [priceL, decL] = await read('getAssetPrice', [lending.address]);
  const [priceC, decC] = await read('getAssetPrice', [collateral.address]);
  const byLtv = (amount) =>
    (amount * priceL * 10n ** BigInt(decC) * 10_000n * 10n ** BigInt(collateral.decimals)) /
    (priceC * 10n ** BigInt(decL) * BigInt(maxLtvBps) * 10n ** BigInt(lending.decimals));
  for (const [name, amount] of [['REQUEST1', request1], ['REQUEST2', request2]]) {
    const asked = byLtv(amount);
    const [floor] = await read('initRiskBounds', [lending.address, collateral.address, amount, collateralEach]);
    if (asked < (floor * 101n) / 100n) {
      BLOCK(`at MAX_LTV_BPS ${maxLtvBps} the slot would ask about ${fmt(asked, collateral)} for ${name} ${fmt(amount)}, under the pair's floor ${fmt(floor, collateral)}; lower MAX_LTV_BPS`);
    }
    if (asked > collateralEach) {
      BLOCK(`at MAX_LTV_BPS ${maxLtvBps} the slot would ask about ${fmt(asked, collateral)} for ${name} ${fmt(amount)}, more than COLLATERAL ${fmt(collateralEach, collateral)}; raise COLLATERAL`);
    }
  }

  // Adding to the lending balance draws the lender's spendable free vault
  // funds first and takes only the rest from the wallet (LendingBalanceFacet
  // `_fund`), so read both, as that rule does, before sizing the wallet's part.
  const lenderVault = await read('getUserVaultAddress', [LENDER]);
  let vaultSpendable = 0n;
  if (lenderVault !== zeroAddress) {
    const held = await read('balanceOf', [lenderVault], lending.address, erc20Abi);
    const free = await read('getFreeBalance', [LENDER, lending.address, 0n, held]);
    const ready = await read('readySpendable', [LENDER, lending.address]);
    vaultSpendable = ready < free ? ready : free;
  }
  const fromVault = vaultSpendable < funding ? vaultSpendable : funding;
  const fromWallet = funding - fromVault;
  const lenderWallet = await read('balanceOf', [LENDER], lending.address, erc20Abi);
  const borrowerCollateral = await read('balanceOf', [BORROWER], collateral.address, erc20Abi);
  if (lenderWallet < fromWallet) BLOCK(`the lender's wallet holds ${fmt(lenderWallet)}, less than the ${fmt(fromWallet)} of FUNDING ${fmt(funding)} its vault cannot cover (use the faucet)`);
  if (borrowerCollateral < 2n * collateralEach) BLOCK(`the borrower's wallet holds ${fmt(borrowerCollateral, collateral)}, less than ${fmt(2n * collateralEach, collateral)} for two requests (use the faucet, or wrap gas tokens for WETH)`);
  const borrowerLending = await read('balanceOf', [BORROWER], lending.address, erc20Abi);
  // Loan 1 pays the borrower its principal less the opening fee, and the two
  // repayments take the principal plus interest, so the borrower's wallet
  // must already hold the fee and the interest. The quote is the fee before
  // any discount, so this asks for at least what the run can need.
  const [fee1] = await read('quoteLoanInitiationFee', [request1, BigInt(DURATION_DAYS)]);
  const borrowerNeeds = fee1 + request1 / 100n;
  if (borrowerLending < borrowerNeeds) {
    BLOCK(`the borrower's wallet holds ${fmt(borrowerLending)}, less than ${fmt(borrowerNeeds)} (loan 1's opening fee ${fmt(fee1)} plus an interest allowance of 1%) that repaying loan 1 needs beyond what it pays out; add the difference (use the faucet)`);
  }

  console.log('\nMoney this run moves (testnet tokens):');
  console.log(`  - to the lender's lending balance: ${fmt(funding)} (balance now ${fmt(startBalance)}): ${fmt(fromVault)} from free funds already in its vault, ${fmt(fromWallet)} from its wallet into its own vault`);
  console.log(`  - borrower wallet -> its own vault, locked as collateral: ${fmt(collateralEach, collateral)} per request, two requests`);
  console.log(`  - loan 1 ${fmt(request1)} and loan 2 ${fmt(request2)} paid to the borrower, less the initiation fee`);
  console.log(`  - borrower repays loan 1 in two parts (${fmt(partial)} first, then the rest with interest); borrower holds ${fmt(borrowerLending)} now`);
  console.log('  - loan 2 is LEFT OPEN; its collateral stays locked until the borrower repays it');
  console.log('  - gas from both wallets');
  if (!RUN) {
    console.log('\nPlan only: nothing was sent. Re-run with --run to perform it.');
    process.exit(0);
  }

  const startBlock = await pub.getBlockNumber();
  console.log('\nLender:');
  // The slot is set before any money moves, so every refusal of its terms
  // stops the run with nothing funded; it cannot fill before a request exists.
  const limits = slotLimits({ request1, request2 });
  const now = (await pub.getBlock()).timestamp;
  await send(
    LENDER_ROLE,
    `set Auto-lend slot ${SLOT}`,
    diamondCall('setLenderIntent', [
      lending.address,
      collateral.address,
      SLOT,
      limits.maxExposure,
      TERMS.slot.minRateBps,
      maxLtvBps,
      TERMS.slot.maxDurationDays,
      limits.minFill,
      TERMS.slot.requiresKeeperAuth,
      // Lend-until must leave room for a whole loan term after the second
      // match: the term plus a week covers the keeper waits.
      now + BigInt(Math.max(30, DURATION_DAYS + 7)) * 86_400n,
      TERMS.slot.acceptsProRata,
      true,
      { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false },
      now + 600n,
    ]),
  );
  await send(LENDER_ROLE, 'turn reinvest returns on', diamondCall('setRelendReturns', [lending.address, collateral.address, SLOT, true]));
  await approveExact(LENDER_ROLE, lending, fromWallet, 'lender');
  const add = { lendingAsset: lending.address, amount: funding };
  const proof = await proveInVault(LENDER_ROLE, (window) => balanceAddCommitment(add, window));
  await send(LENDER_ROLE, `add ${fmt(funding)} to the lending balance`, diamondCall('addLendingBalance', balanceAddArgs(add, proof)));

  console.log('\nBorrower and keeper:');
  const r1 = await postRequest(lending, collateral, request1, collateralEach, 'request 1');
  const matchOf = (id) => (e) => e.eventName === 'IntentMatched' && e.args.counterpartyOfferId === id && e.args.lender === LENDER.toLowerCase() && Number(e.args.slot) === SLOT;
  const m1 = await waitFor('match request 1', r1.block, Number(env('MATCH_WAIT_MIN', '180')), matchOf(r1.id));
  if (!m1) return judge(startBlock, r1.id, null, 'the keeper did not match request 1 in time');
  const loan1 = m1.args.loanId;

  const owed = await read('calculateRepaymentAmount', [loan1]);
  await approveExact(BORROWER_ROLE, lending, owed + owed / 100n, 'repayments');
  const p = await send(BORROWER_ROLE, `repay ${fmt(partial)} of loan ${loan1}`, diamondCall('repayPartial', [loan1, partial]));
  const keeperWait = Number(env('KEEPER_WAIT_MIN', '45'));
  const rc = await waitFor(`re-commit loan ${loan1}'s held payment`, p.receipt.blockNumber, keeperWait, (e) => e.eventName === 'HeldRecommittedToIntent' && e.args.loanId === loan1);
  if (!rc) return judge(startBlock, r1.id, null, 'the keeper did not re-commit the partial payment in time');
  const full = await send(BORROWER_ROLE, `repay the rest of loan ${loan1}`, diamondCall('repayLoan', [loan1]));
  await approveExact(BORROWER_ROLE, lending, 0n, 'repayments');
  const roll = await waitFor(`roll loan ${loan1}`, full.receipt.blockNumber, keeperWait, (e) => e.eventName === 'IntentLoanRolled' && e.args.loanId === loan1);
  if (!roll) return judge(startBlock, r1.id, null, 'the keeper did not roll the repaid loan in time');

  const beforeRoll = roll.args.newBalance - roll.args.rolledAmount;
  if (request2 <= beforeRoll || request2 > roll.args.newBalance) {
    return judge(startBlock, r1.id, null, `REQUEST2 ${fmt(request2)} would not prove reuse: balance before the roll ${fmt(beforeRoll)}, after ${fmt(roll.args.newBalance)}`);
  }
  const r2 = await postRequest(lending, collateral, request2, collateralEach, 'request 2');
  const m2 = await waitFor('match request 2 from the rolled funds', r2.block, keeperWait, matchOf(r2.id));
  return judge(startBlock, r1.id, r2.id, m2 ? null : 'the keeper did not match request 2 in time');
}

async function judge(startBlock, request1, request2, stopped) {
  const head = await pub.getBlockNumber();
  const events = await logsBetween(startBlock, head);
  const amt = (v) => `${formatUnits(v, PAIR.lending.decimals)} ${PAIR.lending.symbol}`;
  const v = lifecycleVerdict(
    { lender: LENDER, borrower: BORROWER, lendingAsset: PAIR.lending.address, collateralAsset: PAIR.collateral.address, slot: SLOT, request1, request2 },
    events,
    amt,
  );
  console.log('\nVerdict:');
  for (const s of v.stages) console.log(`  ${s.ok ? '✓' : '✗'} ${s.stage.padEnd(8)} ${s.detail}${s.balanceAfter !== null ? `; slot balance ${amt(s.balanceAfter)}` : ''}${s.txHash ? `  ${s.txHash}` : ''}`);
  console.log(`  ${v.reuse.ok ? '✓' : '✗'} reuse    ${v.reuse.detail}`);
  const evidence = {
    kind: 'autolend-lifecycle-readiness',
    chainId: CHAIN_ID,
    diamond: DIAMOND,
    deployBlock: deployment.deployBlock ?? null,
    lender: LENDER,
    borrower: BORROWER,
    slot: SLOT,
    fromBlock: String(startBlock),
    toBlock: String(head),
    ready: v.ready,
    stoppedBecause: stopped,
    stages: v.stages,
    reuse: v.reuse,
  };
  // The default goes in a fresh private folder (mkdtemp), never a guessable
  // name in the shared temp folder; the file is created new, owner-only.
  const file =
    process.env.EVIDENCE_FILE || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'autolend-lifecycle-')), `evidence-${CHAIN_ID}.json`);
  fs.writeFileSync(file, JSON.stringify(evidence, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 2), { flag: 'wx', mode: 0o600 });
  console.log(`\nEvidence: ${file}`);
  if (v.ready) {
    console.log(`\nPASS: chain ${CHAIN_ID} is automation-ready (one full Auto-lend lifecycle, reuse proven).`);
    process.exit(0);
  }
  FAIL(stopped ?? 'the lifecycle did not complete; see the verdict above');
}

main().catch((err) => BLOCK(`the drive stopped: ${why(err)}`));
