/** Lender forced close-out of an overdue loan (`triggerDefault`).
 *
 *  The capability was on-chain from the start and had no surface, so
 *  the regression this guards is INVISIBILITY: a lender whose borrower
 *  stopped paying seeing nothing to press. A spec that only checked the
 *  card exists once, on a loan already past grace, would not catch the
 *  card silently freezing in one state — so this drives the SAME loan
 *  across the grace boundary and asserts it changes.
 *
 *  Two preconditions are asserted from the chain rather than assumed,
 *  and both fail the test loudly if the harness moves:
 *
 *  - the loan really was LIQUID AT OPENING on both legs (the loan's
 *    stored `collateralLiquidity` / `principalLiquidity`, which the
 *    default's route rule reads since #4474) and its pair is PRICED after
 *    the warp (`getAssetPriceStatus`), which is what makes
 *    `ready-needs-route` the correct expectation here. `flows.ts` posts
 *    against `MOCKS.liquidToken`; if that ever changes to an illiquid
 *    asset, or a feed goes stale across the warp, the card lands on
 *    another arm, and this test must fail rather than quietly assert the
 *    wrong one.
 *  - the loan really is defaultable after the warp
 *    (`isLoanDefaultable`), so a grace bucket longer than the warp
 *    fails here instead of downstream as a confusing UI mismatch.
 *  - there is NO internal-match candidate for the loan
 *    (`hasInternalMatchCandidate`). The contract dispatches such a
 *    match before the swap branch, so a fork carrying an opposing
 *    position would legitimately put the card on the internal-match
 *    arm — WITH a button — and every assertion below would fail on a
 *    wording mismatch instead of naming the reason.
 *
 *  It also DRIVES the close-out (#2463): the fixture registers the
 *  testnet `MockSwapAdapter` and records it in the deployment bundle, so
 *  the app builds a one-venue route from the Diamond's own adapter list
 *  and sends `triggerDefault(loanId, sellAmount, [route])`. The chain must then show
 *  the loan no longer Active.
 *
 *  What this does NOT cover, and the attempt that established why: the
 *  in-kind SUBMIT path, the case where the app sends
 *  `triggerDefault(loanId, 0, [])`. Reaching it needs unpriced collateral.
 *  A test
 *  posting against `MOCKS.illiquidToken` got as far as the LENDER
 *  successfully publishing the offer, then failed on CI at the
 *  BORROWER's accept: "Borrow this now" never enabled inside
 *  `consentAndWaitEnabled`'s 60s, so it is not the late-disclosure
 *  re-consent reset that helper already handles.
 *
 *  `canSign` in `OfferFlow.tsx` is the gate, and `securityGateOk`
 *  (`securityBlocked.length === 0`) is the likeliest of its conjuncts to
 *  reject a bare faucet mock — stated as the leading suspect, NOT as a
 *  diagnosis: the run proves the button stayed disabled, not which
 *  conjunct held it. Whether an illiquid-collateral offer should be
 *  acceptable in-app at all is a product question, not a test bug, and
 *  it is tracked rather than worked around here.
 */
import { test, expect } from '../lib/wallet-fixture';
import {
  postLenderOffer,
  acceptAsBorrower,
  newestOfferIdFor,
  newestLoanIdFor,
} from '../lib/flows';
import { toFunctionSelector } from 'viem';
import { anvilRpc, increaseTime, mine, setBalance } from '../lib/anvil';
import { callDataMatching, failRpcCalls } from '../lib/rpcFault';
import { pub, DIAMOND, DIAMOND_ABI_VIEM, MOCKS, WETH } from '../lib/chain';
import { BOUNDED_LISTING_SELECTOR } from '@vaipakam/lib/saleHold';

/** The read the page uses to ask whether this deployment has bounded sale
 *  listings — the capability half of its sale-hold check (#2089). */
const FACET_ADDRESS_SELECTOR = toFunctionSelector('function facetAddress(bytes4)');
// The capability selector is the app's OWN (`@vaipakam/lib/saleHold`), not a
// copy: the fault below must fail exactly the read the page makes, and a
// hand-kept copy went stale when #3412 reshaped `createLoanSaleOffer`.


/** How far past maturity to step, and how many steps to allow.
 *
 *  The first version of this spec warped a flat 2 days on the reasoning
 *  that a 9-day loan draws the compiled 1-day bucket. `isLoanDefaultable`
 *  was still false, so that reasoning was wrong somewhere. It ran against
 *  a fork of live Base Sepolia at the time, whose `s.graceBuckets` need
 *  not match the compiled ladder, which is the likely cause; the run
 *  proved the warp insufficient, not why. The chain is now built from
 *  source (#2334), and the stepping stays because it does not depend on
 *  knowing.
 *
 *  Which is the point of stepping instead of computing — the loop is
 *  correct under either explanation, and if the loan is somehow not
 *  Active at all it exhausts and fails on the same clear assertion. The
 *  precondition caught this rather than letting the UI assertions run
 *  against a still-in-grace loan, which is what it was put there for.
 *
 *  Reading the buckets and reimplementing `gracePeriod`'s walk here
 *  would put a second copy of that rule in the test — the exact mistake
 *  the production code refuses to make. So the spec steps forward and
 *  asks `isLoanDefaultable` after each step, which is the chain's own
 *  answer. The ceiling covers the longest compiled bucket (30 days) with
 *  room to spare; beyond it the assertion below fails loudly. */
const WARP_STEP_SECONDS = 86_400;
const MAX_WARP_STEPS = 40;

/** The card names the block its facts were read at (#2098, #2131). A
 *  named block has to be a real one: a positive integer no higher than
 *  the chain's head at the moment of reading, since `block.number` of an
 *  executed aggregate cannot exceed the height the chain has reached.
 *  `toHaveAttribute` first, so a card that has not yet published the
 *  block is waited for rather than read once and failed. */
async function expectDeclaredBlock(
  card: import('@playwright/test').Locator,
  client: typeof pub,
) {
  await expect(card).toHaveAttribute('data-forced-close-block', /^[1-9]\d*$/, {
    timeout: 30_000,
  });
  const declared = BigInt((await card.getAttribute('data-forced-close-block'))!);
  const head = await client.getBlockNumber({ cacheTime: 0 });
  expect(declared).toBeLessThanOrEqual(head);
}

test('the close-out card tracks the grace boundary for the lender', async ({
  launchWallet,
}) => {
  const lender = await launchWallet('lender');
  await postLenderOffer(lender.page);
  const offerId = await newestOfferIdFor(lender.account.address);
  await lender.ctx.close();

  const borrower = await launchWallet('borrower');
  await acceptAsBorrower(borrower.page, offerId);
  const loanId = await newestLoanIdFor(borrower.account.address, 'borrower');
  await borrower.ctx.close();

  // Precondition 1 — the loan was liquid at opening on both legs, so
  // the default sells (#4474): the contract will demand a swap try-list.
  const opened = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getLoanDetails',
    args: [loanId],
  })) as {
    collateralLiquidity: number;
    principalLiquidity: number;
    collateralAsset: `0x${string}`;
    principalAsset: `0x${string}`;
  };
  expect(Number(opened.collateralLiquidity)).toBe(0); // 0 = Liquid
  expect(Number(opened.principalLiquidity)).toBe(0);

  // ---- Before the grace period expires ----
  const beforeWarp = await launchWallet('lender', { advanced: true });
  await beforeWarp.page.goto(`/positions/${loanId}`, {
    waitUntil: 'domcontentloaded',
  });
  const cardBefore = beforeWarp.page.getByTestId('forced-close-card');
  await expect(cardBefore).toBeVisible({ timeout: 30_000 });
  // Visible but explicitly NOT actionable, and not claiming the loan is
  // overdue when it is not.
  await expect(
    cardBefore.getByText(/borrower still has time/i),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    beforeWarp.page.getByTestId('forced-close-submit'),
  ).toHaveCount(0);
  // The card STATES its decision and the block it was made at (#2098,
  // #2131) rather than leaving both to be inferred from copy. The
  // state is the resolver's own name for it; the block is `block.number`
  // of the aggregate that read the facts, so it must be a real height
  // this chain has reached — never a placeholder and never absent once
  // the copy above has settled.
  await expect(cardBefore).toHaveAttribute('data-forced-close-state', 'not-yet');
  await expectDeclaredBlock(cardBefore, pub);
  await beforeWarp.ctx.close();

  // ---- Warp past maturity AND grace ----
  const loan = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getLoanDetails',
    args: [loanId],
  })) as { startTime: bigint; durationDays: bigint };
  const endTime = loan.startTime + loan.durationDays * 86_400n;
  const now = (await pub.getBlock()).timestamp;
  // Step to maturity first, then one day at a time until the CHAIN says
  // the loan is closable. Asking beats recomputing: this cannot drift
  // from `gracePeriod` because it never models it.
  await increaseTime(Number(endTime - now) + 60);

  const readDefaultable = () =>
    pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'isLoanDefaultable',
      args: [loanId],
    }) as Promise<boolean>;

  let defaultable = await readDefaultable();
  for (let i = 0; i < MAX_WARP_STEPS && !defaultable; i++) {
    await increaseTime(WARP_STEP_SECONDS);
    defaultable = await readDefaultable();
  }

  // Precondition 2 — the loan really is closable now. A grace schedule
  // longer than the ceiling above fails HERE, with an obvious cause,
  // rather than downstream as a puzzling UI mismatch.
  expect(defaultable).toBe(true);

  // Precondition 3 — NO internal-match candidate for this loan.
  //
  // Added by an adversarial self-review of the round 31 change rather
  // than by a failure, which is the point of stating it: the assertions
  // below expect the `ready-needs-route` arm, and `triggerDefault`
  // dispatches an internal match BEFORE it ever reaches the swap
  // branch. So a chain carrying an opposing position for this pair would
  // put the card on the internal-match copy WITH a submit button, and
  // the two assertions below would fail on a wording mismatch and a
  // stray button — telling the next reader nothing about the cause.
  //
  // Earlier specs in the run open loans on this same chain, so whether
  // such a counterparty exists is not something this spec controls. It
  // asks the chain the same question the contract asks, and fails here
  // with a named reason if the answer ever changes.
  const [matchCandidate] = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'hasInternalMatchCandidate',
    args: [loanId],
  })) as readonly [boolean, bigint];
  expect(matchCandidate).toBe(false);

  // Precondition 4 — both legs still priced after the warp (#4474). A
  // leg without a price sends the default into the fallback without a
  // sale, which is a different card arm.
  for (const asset of [opened.collateralAsset, opened.principalAsset]) {
    const [priceStatus] = (await pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getAssetPriceStatus',
      args: [asset],
    })) as readonly [number, bigint, number];
    expect(Number(priceStatus), asset).toBe(0); // 0 = Priced
  }

  // ---- After grace: the same card, a different answer ----
  const afterWarp = await launchWallet('lender', { advanced: true });
  // The Positions row says so too (#2463 follow-up): "Past grace" on the
  // chain's `isLoanDefaultable`, not on a client-side grace ladder.
  await afterWarp.page.goto('/positions', { waitUntil: 'domcontentloaded' });
  await expect(
    afterWarp.page
      .locator(`a[href="/positions/${loanId}"]`)
      .getByTestId('loan-row-state'),
  ).toHaveAttribute('data-state-key', 'pastGrace', { timeout: 30_000 });
  // Its explanation is on the row itself, not only in a hover title.
  await expect(
    afterWarp.page
      .locator(`a[href="/positions/${loanId}"]`)
      .getByTestId('loan-row-past-grace'),
  ).toBeVisible();
  // With the chain's answer in hand, the "still checking" line is gone.
  await expect(
    afterWarp.page
      .locator(`a[href="/positions/${loanId}"]`)
      .getByTestId('loan-row-grace-unread'),
  ).toHaveCount(0);

  // ---- While the sale-hold check cannot be answered (#2089) ----
  //
  // The card must stay ON SCREEN, declaring `unknown` with no block and no
  // button, rather than unmounting: a lender whose RPC fails the one read
  // that says whether a sale is linked would otherwise lose the whole
  // close-out surface, which reads as "nothing to do here". Only that read
  // is failed — the deployment-capability probe for bounded sale listings,
  // `facetAddress(BOUNDED_LISTING_SELECTOR)` — so
  // every other fact behind the card still answers.
  const saleHoldFault = await failRpcCalls(
    afterWarp.page,
    callDataMatching(FACET_ADDRESS_SELECTOR, [BOUNDED_LISTING_SELECTOR.slice(2)]),
  );
  await afterWarp.page.goto(`/positions/${loanId}`, {
    waitUntil: 'domcontentloaded',
  });
  const cardHeld = afterWarp.page.getByTestId('forced-close-card');
  await expect(cardHeld).toBeVisible({ timeout: 30_000 });
  await expect(cardHeld).toHaveAttribute('data-forced-close-state', 'unknown', {
    timeout: 30_000,
  });
  // The read was made and failed more than once — the app retried it and
  // still holds — so `unknown` here is the unanswered check, not the
  // first moments of a page whose reads have not landed yet.
  await expect
    .poll(() => saleHoldFault.failed(), {
      message: 'the sale-hold capability read was never made, or never retried',
      timeout: 60_000,
    })
    .toBeGreaterThanOrEqual(2);
  await expect(cardHeld).toBeVisible();
  await expect(cardHeld).toHaveAttribute('data-forced-close-state', 'unknown');
  await expect(cardHeld).not.toHaveAttribute('data-forced-close-block', /.+/);
  await expect(afterWarp.page.getByTestId('forced-close-submit')).toHaveCount(0);
  await saleHoldFault.remove();

  await afterWarp.page.goto(`/positions/${loanId}`, {
    waitUntil: 'domcontentloaded',
  });
  const cardAfter = afterWarp.page.getByTestId('forced-close-card');
  await expect(cardAfter).toBeVisible({ timeout: 30_000 });
  // The lender's grace-over banner (#2484) promises no automatic
  // close — the keeper pass is a per-deployment setting the app cannot
  // read — and defers to this card for whether the lender can act.
  const graceBanner = afterWarp.page
    .locator('.banner-danger[role="alert"]')
    .filter({ hasText: /grace period has ended/i });
  await expect(graceBanner).toBeVisible({ timeout: 30_000 });
  await expect(graceBanner).toContainText(/may be switched off on this deployment/i);
  await expect(graceBanner).toContainText(/overdue-loan card on this page/i);
  await expect(graceBanner).not.toContainText(/normally happens automatically/i);

  // The state actually moved — the waiting line is gone.
  await expect(
    cardAfter.getByText(/borrower still has time/i),
  ).toHaveCount(0);
  // Liquid collateral: the card says the position is closable and that
  // the collateral is sold on an exchange, priced when the lender
  // confirms (#2463). The button exists because the Diamond lists a
  // venue the app can ask — here the fixture's testnet mock.
  await expect(
    cardAfter.getByText(/sold on an exchange/i),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    cardAfter.getByText(/exchanges it can reach among those the protocol uses/i),
  ).toBeVisible({ timeout: 30_000 });
  const submit = afterWarp.page.getByTestId('forced-close-submit');
  await expect(submit).toBeVisible({ timeout: 30_000 });
  // Never promises exclusivity — a keeper may close it first.
  await expect(
    cardAfter.getByText(/anyone can close out an overdue loan/i),
  ).toBeVisible({ timeout: 30_000 });
  // The declared state moved with the copy, and the block moved with the
  // chain: the facts were re-read after the warp, so the block the card
  // names must be one the warp produced, not the pre-warp height.
  await expect(cardAfter).toHaveAttribute(
    'data-forced-close-state',
    'ready-needs-route',
  );
  await expectDeclaredBlock(cardAfter, pub);

  // The match-race sentence agrees with the deployment's switch (#2082).
  // `ready-needs-route` is a state a match could still overtake, so the
  // card says so — unless internal matching is switched off here, when
  // it says THAT instead, since the possibility is foreclosed. Asked of
  // the chain rather than assumed, so a fixture that flips the switch
  // moves the expectation with it instead of failing on wording.
  const [matchingOn] = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getInternalMatchConfigBundle',
  })) as readonly [boolean, bigint, bigint, boolean];
  const shown = matchingOn ? 'forced-close-match-may-appear' : 'forced-close-matching-off';
  const hidden = matchingOn ? 'forced-close-matching-off' : 'forced-close-match-may-appear';
  await expect(cardAfter.getByTestId(shown)).toBeVisible({ timeout: 30_000 });
  await expect(cardAfter.getByTestId(hidden)).toHaveCount(0);
  // The matcher-incentive line exists only where a match can happen.
  await expect(cardAfter.getByTestId('forced-close-match-race-incentive')).toHaveCount(
    matchingOn ? 1 : 0,
  );
  // #4131 — the reader holds the lender position, so it is a party to any
  // match and the line says the fee is never theirs; it never promises it.
  if (matchingOn) {
    await expect(cardAfter.getByTestId('forced-close-match-race-incentive')).toContainText(
      'never paid to a party to the match',
    );
  }

  // ---- The lender closes it out, with a route the app built ----
  //
  // Precondition 4 — the venue can PAY in the lent asset. The fixture's
  // `MockSwapAdapter` pays proceeds from its own balance and is seeded
  // with the faucet tokens only, not with the canonical WETH this loan
  // lends. Without this the sale reverts inside the adapter and the
  // close-out lands in the protocol's fallback instead, which is the
  // outcome the card discloses but not the one this spec is proving.
  // The first run of this spec found exactly that (FallbackPending).
  const lent = (
    (await pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getLoanDetails',
      args: [loanId],
    })) as { principalAsset: `0x${string}` }
  ).principalAsset;
  expect(lent.toLowerCase()).toBe(WETH.toLowerCase());
  const venue = MOCKS!.mockSwapAdapter as `0x${string}`;
  expect(venue).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await setBalance(venue, 1_000n * 10n ** 18n);
  await anvilRpc('anvil_impersonateAccount', [venue]);
  await anvilRpc('eth_sendTransaction', [
    {
      from: venue,
      to: WETH,
      value: `0x${(500n * 10n ** 18n).toString(16)}`,
      data: '0xd0e30db0', // WETH9.deposit()
    },
  ]);
  await anvilRpc('anvil_stopImpersonatingAccount', [venue]);

  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.click();
  const confirm = cardAfter.getByTestId('confirm-receipt-confirm');
  await expect(confirm).toBeEnabled({ timeout: 30_000 });

  // ---- When this browser refuses to store the submission record (#2089) ----
  //
  // The card keeps a device-local record of a sent close-out so a reload
  // still holds the button; a private window or a full quota refuses it,
  // and the card must SAY so while the transaction is pending, because a
  // reload would then offer the button again. Only that record's key is
  // refused, so nothing else about this submit changes. Automine is off
  // until the note is seen, which keeps the transaction pending and the
  // card holding — the only window in which the note exists.
  await afterWarp.page.evaluate((prefix) => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (String(key).startsWith(prefix)) {
        throw new DOMException('refused by the e2e storage fault (#2089)', 'QuotaExceededError');
      }
      return set.call(this, key, value);
    };
  }, 'app.forcedCloseSubmit');
  await anvilRpc('evm_setAutomine', [false]);
  try {
    await confirm.click();
    await expect(cardAfter.getByTestId('forced-close-not-stored')).toBeVisible({
      timeout: 60_000,
    });
  } finally {
    await anvilRpc('evm_setAutomine', [true]);
    await mine(1);
  }
  // The chain is the judge, not the copy. Defaulted (2) when the mock's
  // sale meets the protocol's minimum; anything else — FallbackPending
  // (4) above all — means the route was sent but the sale did not take,
  // which this fixture's prices should never produce.
  await expect
    .poll(
      async () =>
        Number(
          (
            (await pub.readContract({
              address: DIAMOND,
              abi: DIAMOND_ABI_VIEM,
              functionName: 'getLoanDetails',
              args: [loanId],
            })) as { status: number }
          ).status,
        ),
      { timeout: 120_000 },
    )
    .toBe(2);
  await afterWarp.ctx.close();

  // ---- The borrower is not offered their own default ----
  const borrowerView = await launchWallet('borrower', { advanced: true });
  await borrowerView.page.goto(`/positions/${loanId}`, {
    waitUntil: 'domcontentloaded',
  });
  // Wait for the page to settle on something before asserting absence,
  // so an empty shell cannot pass as "correctly hidden".
  await expect(
    borrowerView.page.locator('section.card').first(),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    borrowerView.page.getByTestId('forced-close-card'),
  ).toHaveCount(0);
  await borrowerView.ctx.close();
});

