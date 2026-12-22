/**
 * WHICH VERDICTS EACH LIVE DRIVER SPEAKS.
 *
 * `run-live-batch.mjs` classifies a driver's exit code against this, and
 * the classification is only honest if the lists are right: an exit 2
 * from a driver in `THREE_VERDICT_DRIVERS` is reported as BLOCKED ("this
 * drive DID NOT COMPLETE, so its surfaces are not fully reviewed"), and
 * from any other driver as `FAIL (exit 2)`. Reading a BLOCKED off a
 * driver that never agreed to mean that by exiting 2 asserts something
 * about a surface nobody checked, which is why membership is opt-in and
 * stays opt-in. The same holds for exit 3: UNDETERMINED only from a driver
 * declared in `FOUR_VERDICT_DRIVERS`, FAIL from any other (`classifyExit`
 * is the one rule, #2434 r2).
 *
 * WHY THIS IS ITS OWN MODULE (#2099). The lists lived in the runner,
 * which executes the whole batch on import — so nothing could read them
 * without launching browsers against a live site, and the only guard
 * that could exist was a `console.log` at startup. That warning prints
 * on a batch run, which happens before a testnet release and not on a
 * pull request, so a driver could be added, reviewed, merged and run for
 * weeks with its BLOCKED reported as a product FAIL.
 *
 * The row is not SILENT about it — the runner appends "undeclared driver
 * — may be infrastructure" and repeats the point in its summary, and an
 * earlier draft here said the operator had no way to tell, which
 * overstated it. What is wrong is the VERDICT: a hedged claim that a
 * defect was found is still a claim that a defect was found, and a hedge
 * asks the reader to discount a verdict rather than giving them the
 * right one.
 *
 * Splitting the data out is what makes a check possible at all, and
 * `verdictContract.test.mjs` is the check: it fails on a driver nobody
 * has classified.
 *
 * BE PRECISE ABOUT ITS FORCE. That suite runs on every change and is
 * meant to be treated as blocking by reviewers, but it is not among the
 * checks that mechanically prevent a merge — `app-vitest.yml` says so in
 * its own header, and says not to describe it as a gate that does. So
 * this closes the gap of nobody NOTICING, which is what went wrong: a
 * warning that printed only during a release run. Making it mechanical
 * is a separate decision about which checks are required.
 *
 * The runner's CLASSIFICATION is untouched — an exit code still becomes
 * the same verdict it always did. Its REPORTING did change, and an
 * earlier draft of this comment claimed otherwise after the change had
 * been made: a declared opt-out is now named with its reason and no
 * longer carries the hedge meant for a driver nobody has looked at.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * Drivers that IMPLEMENT the three-verdict contract — 0 pass, 1 fail,
 * 2 blocked (a precondition failed, so the drive did not complete).
 *
 * NOTE what BLOCKED does and does not say. It means the drive did not
 * complete, so its surfaces are not fully reviewed. It does NOT mean the
 * drive observed nothing: a multi-role driver may pass every scenario
 * for one role and then hit a setup failure on the next, keeping those
 * results and its report while still exiting 2.
 */
export const THREE_VERDICT_DRIVERS = new Set([
  // Exits 2 for a failed precondition only: keeper steps not armed, Terms or
  // a risk level or pair consent missing, sizes that cannot prove reuse, or a
  // step the chain refuses in simulation. A keeper that does not act in time,
  // or a run the events do not prove, is FAIL.
  'live-autolend-lifecycle.mjs',
  'live-alerts-link.mjs',
  // Exits 2 for a bad role selector, a browser/profile setup failure, or
  // an unreachable site — all PRECONDITIONS, not product regressions.
  // Without this entry the batch relabels those BLOCKED exits as FAIL and
  // points the operator at the product during an infrastructure problem.
  'live-role-journeys.mjs',
  'live-collateral-precheck.mjs',
  // Speaks BLOCKED through the SHARED HARNESS — an unreachable site, a
  // missing credential, no browser — and through none of its own
  // checks, which are all assertions against a page that was served.
  //
  // That took three review rounds to establish, and the audit comment
  // here was wrong twice on the way (#2099 r1-r3). It first said the
  // driver reached `blockedSync` at four sites and called all four
  // preconditions; each round moved another one to FAIL, until none was
  // left. Registering a driver that never agreed to mean BLOCKED by
  // exiting 2 is the dishonesty this set exists to prevent — and a
  // rationale that has drifted from the driver is the same failure with
  // an extra step, since it is what the next reader will trust instead
  // of reading the code.
  'live-connect-telemetry.mjs',
  'live-desk-i18n-capture.mjs',
  'live-dryrun-review.mjs',
  'live-killswitch-regression.mjs',
  // Exits 2 only on a build mismatch, an unreadable indexer, a wallet with no
  // loans to judge, or the shared harness failing — preconditions; every row
  // it reads is judged PASS/FAIL (#2467).
  'live-desk-history-terms.mjs',
  'live-position-observe.mjs',
  'live-rate-desk.mjs',
  'live-pwa.mjs',
  // Exits 2 when Chromium cannot start or the site cannot be loaded at
  // all: nothing about the worker or the manifest was observed (#2687).
  'live-analytics-recycling.mjs',
  // Watch-only, no wallet file. Exits 2 when the feed cannot be read, a page
  // never settles on the scan it rendered, or the run did not exercise both
  // halves of the rule (an admitted row rendered AND a named-only one left
  // out): nothing the claim needs was compared (#2703).
  'live-activity-participants.mjs',
  // Exits 2 when Chromium cannot start, the site cannot be loaded, the page
  // is not English, or the page's indexer requests got no answer: nothing
  // was compared (#1956).
  'live-recover.mjs',
  // Exits 2 when the deployments bundle, a mock artifact or a reuse address
  // is missing or malformed, a setup transaction (mock deploy or mint into
  // the vault) fails, the Diamond cannot be read, or it has no sanctions
  // oracle: nothing the adoption claim needs was compared (#3096).
  'live-recover-nft.mjs',
  // Exits 2 when a locale bundle lacks a key it is asked to assert —
  // a missing PRECONDITION in the repo, not a product regression. It
  // is auto-discovered by the sweep, so without this entry the batch
  // would relabel its BLOCKED as `FAIL (exit 2)` and claim the driver
  // predates the contract, contradicting the driver's own report of the
  // same run (Codex #1590 r3).
  'live-recover-locales.mjs',
  'live-risk-access.mjs',
  // (live-refinance.mjs is NOT here: it also exits 3 = UNDETERMINED, so it
  // is declared in FOUR_VERDICT_DRIVERS below — #2434 r2.)
  // (live-internal-match-claim.mjs is NOT here either: with CLAIM=1 it can
  // exit 3 after its claim lands, so it is in FOUR_VERDICT_DRIVERS below.)
  // Read-only: exits 2 only when REFI_REQUEST_ID does not name a standing
  // refinance request of an Active loan, the build differs, or the read-only
  // session cannot be set up — preconditions; every review check is PASS or
  // FAIL. Also MANUAL-ONLY — see MANUAL_ONLY_DRIVERS below.
  'live-refinance-lender-review.mjs',
  // Read-only, keyless: exits 2 only when the site cannot be reached or the
  // committed `_headers` policy cannot be read — preconditions; every
  // served response is judged PASS or FAIL (#2089).
  'live-robots-headers.mjs',
  'live-rpc-audit.mjs',
  // Exits 2 when the chain is not in the state its EXPECT mode needs (the
  // operator's flag/clear write on the test list not done, or the Diamond
  // not screening against the recorded list): a missing precondition, never
  // a banner defect. Also MANUAL-ONLY — see MANUAL_ONLY_DRIVERS below.
  'live-sanctions-banner.mjs',
  'live-signed-book.mjs',
  'live-support-ticket.mjs',
  'live-ux-sweep.mjs',
]);

/**
 * Drivers that implement the three-verdict contract PLUS a fourth code —
 * 3 UNDETERMINED — each with its reason (#2434 r2).
 *
 * UNDETERMINED means the drive WROTE to the chain, or cannot rule out that
 * its wallet did, and could not establish its claims either way: nothing was
 * observed wrong (that would be 1), and the drive cannot show it stopped
 * before writing (that would be 2). The second case is a drive whose write
 * plan sent nothing but whose wallet nonce moved, could not be read, or read
 * below its startup baseline: a send by that wallet cannot be ruled out (or,
 * for a moved count, is certain but unattributed — likely another user of
 * the same dev wallet), so it can claim neither "nothing was written" nor a
 * result (noWriteSettlement.mjs, #2505 r33, r37). A third case writes
 * nothing, provably: the page did not do what the drive expected and showed
 * nothing that says why (a missing row, a button that never came up, a page
 * that sent nothing after its button was clicked). Something outside the
 * page may explain it, so the claim is not established rather than failed
 * (#2505 r48). A failure the page already showed stays a FAIL whatever the
 * nonce reads. It is NOT
 * a pass and keeps the batch red, but it is reported as what it is rather
 * than as a product FAIL. Exit 0, 1 and 2 mean what they mean for
 * `THREE_VERDICT_DRIVERS`.
 *
 * Opt-in, like BLOCKED: an exit 3 from a driver NOT declared here is a FAIL,
 * because reading UNDETERMINED off a driver that never agreed to mean it is
 * the same dishonesty the three-verdict opt-in prevents.
 */
export const FOUR_VERDICT_DRIVERS = new Map([
  [
    'live-refinance.mjs',
    // Exits 2 only BEFORE its first write (no REFI_LOAN_ID, site build
    // mismatch, chain facts that differ from an eligible loan, short
    // balances, an open request, missing credentials, a browser session that
    // could not be set up). After the first write it FAILs only on a chain
    // read contradicting an outcome claim or a gate escape; any other stop is
    // 3. Also MANUAL-ONLY — see MANUAL_ONLY_DRIVERS below.
    'after its first write, a stop that no chain read shows to be a defect is ' +
      'UNDETERMINED (exit 3), with the touched-state ledger printed (#2431, #2434)',
  ],
  [
    'live-seller-claim.mjs',
    // Exits 2 when the build differs from the reference deploy, or LOAN_ID
    // carries no seller claim for the role with something waiting that the
    // chain would pay now: a missing precondition, never a card defect.
    // Also MANUAL-ONLY — see MANUAL_ONLY_DRIVERS below.
    'with WITHDRAW=1, after the withdrawal was sent the shared runVerdict ' +
      'FAILs only when a chain read contradicts the payout or what is left ' +
      'waiting; anything else is UNDETERMINED (exit 3) (#1209). In any mode, ' +
      'a run whose plan sent nothing but whose wallet nonce moved or cannot be ' +
      'established, with no failure already observed, is UNDETERMINED too, as ' +
      'is a page that did not do what was expected and showed nothing that says why',
  ],
  [
    'live-internal-match-claim.mjs',
    // Exits 2 when the build differs from the reference deploy, or LOAN_ID is
    // not an internally matched loan with a stamped record whose lender
    // position the role holds: a missing precondition, never a card defect.
    // Also MANUAL-ONLY — see MANUAL_ONLY_DRIVERS below.
    'with CLAIM=1, after the claim was sent the shared runVerdict FAILs only ' +
      'when a chain read contradicts the payout or the lifecycle; anything else ' +
      'is UNDETERMINED (exit 3) (#2427). In any mode, read-only included, a run ' +
      'whose plan sent nothing but whose wallet nonce moved or cannot be ' +
      'established, with no failure already observed, is UNDETERMINED too: a ' +
      'send by that wallet cannot be ruled out or attributed (#2505 r33, r37); ' +
      'so is a page that did not do what was expected and showed nothing that ' +
      'says why, even when the nonce proves nothing was sent (#2505 r48)',
  ],
  [
    'live-lender-close-out.mjs',
    // Exits 2 when the build differs from the reference deploy, or LOAN_ID is
    // not an Active, past-grace loan whose lender position the role holds, or
    // the Diamond lists no enabled adapter: a missing precondition, never a
    // card defect. Also MANUAL-ONLY — see MANUAL_ONLY_DRIVERS below.
    'with CLOSE=1, the app is judged where it asks to sign: the gate previews ' +
      'the exact request and FAILs unless it sells. After the send nothing ' +
      'FAILs: a receipt showing the sale (cleared or fallen back) PASSes, and ' +
      'any other receipt (a revert, an internal match, an in-kind branch) is an ' +
      'inclusion race and UNDETERMINED (exit 3), as is any later stop (#2463, #2481 r6). ' +
      'In any mode, a run whose plan sent nothing but whose wallet nonce moved ' +
      'or cannot be established, with no failure already observed, is ' +
      'UNDETERMINED too (#2505 r33, r37), as is a page that did not do what ' +
      'was expected and showed nothing that says why, even when the nonce ' +
      'proves nothing was sent (#2505 r48)',
  ],
  [
    'live-auto-extend.mjs',
    // Exits 2 only BEFORE its first write (build mismatch, LOAN_ID not an
    // Active cadence-0 ERC-20 loan held by the two roles with no reserve
    // standing, the switch off or the protocol paused, Terms not accepted,
    // short balances, credentials, browser setup). Also MANUAL-ONLY — see
    // MANUAL_ONLY_DRIVERS below.
    'after its first write it FAILs only on a page or chain read that ' +
      'contradicts a claim, or a nonce showing a send the gate never allowed; ' +
      'any other stop is UNDETERMINED (exit 3), with the write plan and what ' +
      'is left standing (a reserve, an approval) printed (#2814)',
  ],
  [
    'live-seed-illiquid-loan.mjs',
    // Exits 2 only BEFORE its first write (build mismatch, chain facts that
    // would not yield a refinance fixture, short balances, a covering Permit2
    // approval the plan does not cover, Terms not accepted, credentials, a
    // browser session that could not be set up). Also MANUAL-ONLY — see
    // MANUAL_ONLY_DRIVERS below.
    'after its first write, a stop that no chain read shows to be a defect is ' +
      'UNDETERMINED (exit 3), with what was sent and what is left standing ' +
      '(an open request holding the collateral, a leftover approval) printed',
  ],
]);

/**
 * Drivers that DELIBERATELY do not implement it, each with its reason.
 * Membership here is a decision, and the reason is what makes it one.
 *
 * This list is why the check below is not simply "every driver must be
 * registered". Auto-registering would be the easy fix and the wrong one:
 * the opt-in is what makes BLOCKED mean something. What was missing was
 * never registration — it was the DIFFERENCE between a driver that opted
 * out and one nobody had got to yet, which a single list cannot express
 * and a startup warning cannot enforce.
 */
export const TWO_VERDICT_DRIVERS = new Map([
  // (empty today: every driver in this directory honours the contract)
]);

/**
 * Drivers the batch runner SKIPS — run by hand, one deliberate invocation
 * at a time — each with its reason.
 *
 * This is NOT a verdict contract and does not replace the ones above: a
 * manual-only driver is still declared in exactly one of them,
 * because an operator running it by hand reads its exit code the same
 * way. What this list answers is a different question — whether a
 * release batch should launch it at all. A driver belongs here when an
 * unattended run cannot be green: it consumes the on-chain state it
 * drives (a one-shot refinance closes its loan), so after its first
 * success every batch would show it BLOCKED, and a batch that is red by
 * construction trains people to ignore red.
 *
 * Skipping is never silent: the runner prints each skipped driver with
 * its reason before the batch and again in the summary, so a reviewer
 * reading a green batch can see what it did not cover.
 */
export const MANUAL_ONLY_DRIVERS = new Map([
  [
    'live-autolend-lifecycle.mjs',
    'without --run it only plans, and with --run it funds a slot, opens two ' +
      'loans and waits hours for the keeper; it is run by hand once per network ' +
      'after a fresh deploy (#4858), never as a batch PASS',
  ],
  [
    'live-lender-close-out.mjs',
    'needs LOAN_ID naming a real Active loan past its grace period whose lender ' +
      'position ROLE holds, and with CLOSE=1 it closes that loan out, which ends ' +
      'the card it checks — run it by hand (#2463)',
  ],
  [
    'live-seller-claim.mjs',
    'needs LOAN_ID naming a sold and repaid loan with a seller claim waiting ' +
      '(set up by contracts/script/BaseSepoliaSellerClaim.s.sol), and with ' +
      'WITHDRAW=1 it withdraws, which ends the row it checks — run it by hand (#1209)',
  ],
  [
    'live-internal-match-claim.mjs',
    'needs LOAN_ID naming a real internally matched loan (set up by ' +
      'contracts/script/BaseSepoliaInternalMatch.s.sol), and with CLAIM=1 it ' +
      'claims, which ends the card it checks — run it by hand (#2427)',
  ],
  [
    'live-refinance.mjs',
    'one-shot on-chain refinance: a success closes the loan it drives, and it ' +
      'needs REFI_LOAN_ID naming a fresh eligible loan — run it by hand',
  ],
  [
    'live-auto-extend.mjs',
    'writes to the testnet: it sets both sides\' auto-extend limits on LOAN_ID ' +
      'and funds and withdraws an extension reserve, so it needs a named fixture ' +
      'loan and two funded dev wallets — run it by hand (#2814)',
  ],
  [
    'live-seed-illiquid-loan.mjs',
    'writes to the testnet to originate ONE loan — the fixture live-refinance.mjs ' +
      'consumes — so an unattended batch would open a loan on every run; run it ' +
      'by hand right before the refinance review',
  ],
  [
    'live-refinance-lender-review.mjs',
    'needs REFI_REQUEST_ID naming a STANDING refinance request (one a run of ' +
      'live-refinance.mjs or the app posted), which no batch can supply — run it by hand (#2421)',
  ],
  [
    'live-sanctions-banner.mjs',
    'observes a wallet the operator flags and clears on the test list ' +
      '(owner-only setFlagged writes it never makes) and needs EXPECT naming ' +
      'that state — run it by hand around those writes (#2439)',
  ],
]);

/** The drivers a batch run actually launches: everything on disk minus
 *  the manual-only ones. */
export function batchDrivers(names = driversOnDisk()) {
  return names.filter((n) => !MANUAL_ONLY_DRIVERS.has(n));
}

/** Every driver on disk, the way the batch runner discovers them. */
export function driversOnDisk(dir = HERE) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('live-') && f.endsWith('.mjs'))
    .sort();
}

/**
 * Drivers in NO list — added without anyone saying which verdicts
 * they speak, so the batch will report their BLOCKED as a product FAIL.
 *
 * A hand-maintained list against an auto-discovered directory is the
 * shape this repo has been bitten by repeatedly — the facet selector
 * lists, the regression runner's subdirectories — and in each case the
 * fix was a check that fails, not a reminder to remember.
 */
export function undeclaredDrivers(names = driversOnDisk()) {
  return names.filter((n) => declarationsOf(n) === 0);
}

/** How many of the three verdict declarations name `n`. */
function declarationsOf(n) {
  return [THREE_VERDICT_DRIVERS.has(n), FOUR_VERDICT_DRIVERS.has(n), TWO_VERDICT_DRIVERS.has(n)].filter(Boolean).length;
}

/**
 * The batch verdict for one driver's exit code — the ONE place the runner's
 * classification lives, so it can be tested without launching a batch.
 *
 *   0 → PASS, from any driver.
 *   2 → BLOCKED only from a driver that honours the contract (three- or
 *       four-verdict); otherwise FAIL.
 *   3 → UNDETERMINED only from a FOUR_VERDICT_DRIVERS driver; otherwise FAIL.
 *   anything else (1, a crash's null, an invented code) → FAIL.
 */
export function classifyExit(script, code) {
  if (code === 0) return 'PASS';
  if (code === 2 && (THREE_VERDICT_DRIVERS.has(script) || FOUR_VERDICT_DRIVERS.has(script))) return 'BLOCKED';
  if (code === 3 && FOUR_VERDICT_DRIVERS.has(script)) return 'UNDETERMINED';
  return 'FAIL';
}

/**
 * Drivers declared in MORE THAN ONE list — two contracts for one driver, which
 * is worse than none.
 *
 * The way in is converting a driver: add it to the opt-out list, forget
 * to remove it from the other. Nothing here refuses that on its own,
 * and the two readers then DISAGREE ABOUT THE SAME RUN — the runner
 * announces it as deliberately two-verdict at startup and then reads its
 * exit 2 as BLOCKED, because that classification asks
 * `THREE_VERDICT_DRIVERS` directly (#2099 round 2).
 *
 * Exactly one declaration per driver, or the lists are not a contract.
 */
export function doublyDeclaredDrivers() {
  const all = new Set([...THREE_VERDICT_DRIVERS, ...FOUR_VERDICT_DRIVERS.keys(), ...TWO_VERDICT_DRIVERS.keys()]);
  return [...all].filter((n) => declarationsOf(n) > 1).sort();
}
