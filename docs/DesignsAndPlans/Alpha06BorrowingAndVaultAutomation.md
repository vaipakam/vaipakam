# Vaipakam · Borrowing and vault automation

**Functional design notes · Alpha06**

**Review status.** Alpha06 supports direct batches, eligible instant borrowing and a limited **Due on** request. The agreed cross-day design uses whole days and a due-by limit. It still needs protocol support. Sections 4 and 5 describe the intended experience. See [Vault automation permissions](VaultAutomationPermissions.md) for the narrower contract draft, examples, open decisions and safety checks. Both new permissions are on hold.

> **Decisions 2026-12-20.** Where the text below differs, these decisions and the cards they name govern.
>
> - **Due dates stay on whole days.** There is no common repayment timestamp across funding days. (Owner.)
> - **One reminder per borrowing**, listing its loans, and **Repay all parts** as one step in the app through the existing multicall. A borrowing holds at most 16 loans, so one step always covers it. (Owner.)
> - **The draft [#4722](https://github.com/vaipakam/vaipakam/issues/4722) is rebuilt in parts, then closed.** It stays a reference only. (Owner.)
> - **Claim to vault after full repayment** is its own, separately revocable permission, built under [#4736](https://github.com/vaipakam/vaipakam/issues/4736). Its rules are vault statements VLT-036 and VLT-046 in the [canonical specification](../CanonicalSpec/vault.md).
> - **Refill a collateral reserve is not a second feature.** It is folded into [#4534](https://github.com/vaipakam/vaipakam/issues/4534), whose bridge already funds a borrowing's reserve from the owner's free vault balance: the refill is that same movement, run under the owner's bounded rule. Its bound is an owner-signed reserve row in the vault ([#3379](https://github.com/vaipakam/vaipakam/issues/3379)), so it lands after that work, behind its own switch that ships off. Inside the top-up walk it comes after the existing reserve and before any draw from other loans' spare collateral. (Design review.)

### Alpha06 execution decisions · 20 December

For [#4735](https://github.com/vaipakam/vaipakam/issues/4735), compare complete funding plans for the same principal. Show the estimated opening fees plus interest through each scheduled maturity, before discounts and network charges. Rank by that cost. Prefer Auto-lend only on a tie. Show each source, principal, APR, collateral and actual term. For example, a higher APR over ten days can cost less than a lower APR over thirty.

Direct acceptance uses the posted term. A lender allowing interest by time can also supply a shorter whole-day term through the instant matching path. Include compatible Auto-lend slots up to their maximum term there too. Require explicit instant access, current previews and a successful final simulation. Keep keeper-only liquidity indicative. Fixed-interest shorter fills await protocol support. Describe search limits and keep the original amount and date if a check fails.

For direct batches every call must succeed. For instant borrowing set a separate principal floor and rate ceiling for each leg. On Base Sepolia each instant request takes one source. Pair at most one slot with one exact direct acceptance in a strict multicall when both can use wallet collateral alone. Two independent instant requests can exceed the network gas ceiling. The direct leg requires a separate terms signature and uses its full posted term. Recheck both legs and the complete transaction. Stop if gas headroom is insufficient. Each leg opens a separate loan. Do not assume shared borrowing membership. Review wallet and vault contributions separately. One execution can still require a separate approval. Verify the resulting loans from the receipt. Group only by verified borrowing membership, show the earliest deadline with every part, and retain individual repayment alongside **Repay all parts**.

The goal is to let a borrower choose a useful repayment date, know how much will arrive, and keep a loan protected without having to watch the site. A lender should know the latest scheduled maturity and decide whether returns can be lent again. One market per asset pair stays visible throughout.

## Decisions at a glance

| User goal | Recommended first release | What needs to change |
|---|---|---|
| Borrow the whole amount now | Offer **All or nothing** for compatible direct offers when a combined simulation succeeds. | Alpha06 can use the existing Diamond batch facility. |
| Borrow directly from Auto-lend | Show **Borrow now** only for eligible pairs and lenders that opted in. | Use the existing instant market within network limits. Otherwise offer a matching request. |
| Be due on a specific day | Use **Due on** for funding within one UTC day. | Cross-day fills require a signed due-by limit and a whole-day term calculated at each fill. |
| Collect proceeds automatically | Offer **Claim to vault after repayment** separately for each side. | A new limited permission and execution path are needed for ordinary positions. |
| Keep reserves funded | Show a low-reserve reminder first. Then offer **Refill from free vault balance** with limits. | A new vault-to-reserve operation and a bounded standing instruction are needed. |

### What the borrower should see

In the Base Sepolia test, two lenders offered 13 mUSDC at 4.75% for three days and 17 mUSDC at 5.25% for four days. The borrower saw 30 mUSDC at 5.03% weighted APR, with 0.03 mWETH collateral. Show both due dates. The preview estimated 29.9928667 mUSDC after opening fees and 0.0148562 mUSDC interest at maturity. Total estimated cost was 0.0219895 mUSDC plus gas. Both loans were repaid early.

An exact principal amount and an exact amount received are different promises. Label the field **Loan amount** and show **You receive after fees** before review. Never promise a particular net payout unless the transaction enforces it.

### Rollout and measurement

Start with strict direct batches and a clear fallback. Measure complete fills, failed simulations, cost per successful route and unwanted partial outcomes. Add fixed dates after testing every loan clock. Introduce automatic claims and reserve refills independently, with separate off switches. Track aggregate outcomes without storing new wallet profiles.

## 1 · Atomic multi-order execution in Alpha06

**Why it matters.** A borrower who needs 30 mUSDC may have no use for 13 alone. With sequential transactions, losing the second offer leaves a smaller debt, a fee and locked collateral. An all-or-nothing route lets independent lenders collectively fund the requested principal without exposing the borrower to that outcome.

**In Alpha06.** Open a market, choose Borrow and Best match, then enter the principal, collateral and maximum APR. When two or three compatible direct offers cover the amount, choose **Review all or nothing**. A single offer keeps the ordinary review. Auto-lend estimates do not enter this route.

**User promise.** “Borrow the full amount in this transaction, or open no loans.” Keep **Review separately** as an explicit alternative when a route is too expensive or the user accepts partial completion.

### Direct orders

Build an ordered list of exact offers. Show gross principal, net proceeds, total collateral, weighted APR, fees, gas and every due date. Obtain the required acceptance signatures and exact aggregate token approval. Submit the selected acceptances in one Diamond multicall with failure disallowed on every item. Simulate the complete call from the actual borrower immediately before submission. Reject routes above the chain gas limit or without a safe margin.

A stale offer, access failure, shared collateral limit or failed later loan reverts the entire batch. The wallet may still charge gas. A separate token approval can remain after failure. Show **Review allowance** and an option to revoke it. A single execution transaction can still require several signatures. Never silently switch to sequential execution.

**Fewer wallet prompts.** If a single signature is needed, add a protocol action that accepts one signed route. Bind it to the borrower, chain, contract, exact orders and terms, maximum total collateral and fees, minimum net proceeds, expiry and a single-use authorization number. Requote if any limit changes. Token approval can still be separate.

**Base Sepolia validation.** On 19 December 2026, orders 44 and 45 from different lenders opened loans 23 and 24 in [one transaction](https://sepolia.basescan.org/tx/0xc08fa3bba0eebcd957f8cdc82d12a69b35957e530faf817e3b25c62d583262d3) using 11,536,910 gas. A replay with a duplicate second order reverted. This build adds 15% headroom to the estimate and declines batches exceeding the block or transaction limit.

**Acceptance tests.** Test a failed second acceptance, expired terms, a wallet change, an excessive gas estimate and a rejected signature. A failed execution must open no new loans. Confirm each loan ID from the same receipt and refresh every affected order.

### One borrowing, one action

Rank direct orders by estimated interest at maturity plus opening fees per unit. Compare complete routes by total estimated cost before gas, then fewer loans and lower collateral. Check all singles and pairs. Search triples among the 512 lowest unit costs. Unfilled amounts require another explicit choice.

Opening several loans together does not establish shared borrowing membership. Verify the borrower, asset pair and complete counted loan set at one block. Show remaining principal, principal-weighted APR and current total payoff. Use the earliest known interest or maturity deadline for one payment reminder. Preserve independent health alerts and individual actions when grouping cannot be verified.

For **Repay all parts**, review every included loan and a wallet approval ceiling. Check membership, loan terms, ownership and amounts again after approval. Simulate a strict batch of full repayments. A failed leg reverts all repayments. Approval and gas are separate. A loan added after review is outside the signed list. An exact execution-time membership guarantee would require a contract assertion over the reviewed set. Never auto-gather loans because that can change which reserve and standing instructions apply.

## 2 · Instant Auto-lend execution for eligible markets

**Why it matters.** A borrower can see a suitable rate while the underlying balance is shared between several markets. Waiting for a keeper adds uncertainty and can leave collateral committed to a request. A lender who opts in can make compatible funds immediately accessible within existing limits.

**User promise.** “Check what I can borrow now, then let me decide whether to borrow immediately or wait for matching.”

### Proposed journey

1. From **Borrow → Best match**, show an instant quote separately from the direct order route. Label remaining potential funds **Available for matching**. Do not add both views of a shared balance.
2. Show what can be funded now, source count, maximum APR, expected fees, collateral split, proceeds and quote expiry. Explain that the lender used may change within the signed limits.
3. If the full amount cannot be funded, offer a fresh quote or an explicit request for matching. Never submit a smaller borrowing automatically.
4. In lender settings show the immediate-fill permission, activation time and how to disable future fills. Existing loans keep their original terms.

### Eligibility and execution

The existing instant market can draw from approved Auto-lend slots and eligible standing offers. Check the pair, live limits, lender consent and its activation delay, available shared balance and access rules. Rank compatible sources by expected cost. Use the protocol preview and simulate the exact call. For full funding, set the minimum total equal to the requested gross principal. Individual sources may be skipped, but the transaction reverts if the minimum is missed. Use a short quote expiry and an APR ceiling.

Instant loans use free vault collateral first, then approved wallet funds. Show the split. Each successful fill remains a separate loan in a borrowing group. Never count a lender’s shared balance twice. A quote does not reserve liquidity.

**Base Sepolia observation.** The instant switch was on. The network allowed two sources to be tried and one successful fill. All six directed pairs among mUSDC, mWETH and tLIQ failed the two-blue-chip eligibility rule. Changing the user interface cannot lift those restrictions. Use eligible test assets or a controlled test deployment. Keep the existing risk classifications intact.

**Fallback.** Offer **Request matching** for unavailable instant liquidity. Explain that the request locks collateral and can fill later. For compatible open slots, evaluate a user-triggered match against an existing request, subject to solver authorization, capacity and the live preview. Never predict an order number to combine creation and matching.

**Acceptance tests.** Verify that one failing leg rolls back every loan, fee and collateral movement. Test gas refusal, exhausted shared balances, revoked slot consent, a changed price, expiry and an eligible fallback source. Verify confirmation from receipts before marking a route funded.

## 3 · Absolute borrower maturity dates

**Why it matters.** A term that starts at funding can move repayment past payday or the end of a budget period. Separate fills can create multiple reminders. Fixing the date allows a single repayment plan while keeping compatible lenders in one book.

**Agreed cross-day promise.** “Each part is scheduled for repayment on or before your chosen date.” Funding times can produce different deadlines. Show the earliest payment prominently.

**Available in Alpha06.** A borrower can choose **Set rate → Due on**. The request accepts funding only during the remaining part of the current UTC day, with an optional earlier cutoff. Two fills at 09:00 and 16:00 UTC can fall due on the same UTC date at different hours. The local dates may differ. A later funding day requires a new request.

**Underlying clock.** A one-time order specifies whole days from funding. A request posted on 1 June for 29 days and funded on 4 June is scheduled for 3 July. The order expiry controls how long someone can fill it. The lender’s Auto-lend cutoff controls the latest scheduled maturity the lender accepts. Neither field fixes the borrower’s date.

**Protocol requirement.** Store the borrower's optional due-by limit independently of the last permitted funding time. At each fill compute the remaining whole days, rounding down. Reject a fill below the minimum duration. Apply the normal pricing, fees, grace and extension rules for that term. Preview both local and UTC time. Confirm the protocol's exact UTC cutoff convention before exposing this option.

For example, with a deadline of 30 June at 18:00 UTC, a fill on 4 June at 09:00 UTC can run for 26 days. A fill on 9 June at 20:00 UTC can run for 20 days. They mature on 30 June at 09:00 and 29 June at 20:00 respectively. A borrower needing a minimum duration should still choose that duration.

**Wider lender terms.** A lender must explicitly allow shorter terms on a fixed offer. Check the signed duration range, the lender's minimum rate and borrower maximum at execution. Quote the actual shorter term. Keep existing fixed offers exact unless their signed terms permit flexibility. Until supported, show only the original direct terms. Test shorter fills at and below the rate floor and reject fills beyond the allowed duration.

**Exceptions.** Show the original schedule and any effective deadline changed by protocol pause credit. Require explicit authority for an extension, including the lender’s cutoff. A due date cannot guarantee the lender receives funds on that date. Late payment, default and settlement can delay collection.

**Acceptance tests.** Cover fills on different days, the last permissible second, time zones, leap days, a pause, early payoff, stale quotes and a lender cutoff one second too early. A rejected fill must leave no new loan or collateral lock.

## 4 · Optional automatic claim to vault

**Why it matters.** Users expect repayment to free collateral and make returns usable. A second manual visit can leave idle funds reserved. A scoped claim permission reduces this delay without granting permission to withdraw.

**User promise.** “When a normal loan is fully repaid, make my funds available in my vault.” The borrower and lender make independent choices.

**Today.** A standard repayment can leave collateral and proceeds reserved for the position holder. A vault can contain tokens that are still unavailable to spend. The position NFT determines the right to claim. A manual claim releases or credits eligible funds to the entitled vault. A wallet withdrawal is a separate action subject to account protection. Auto-lend already has a specialised path for eligible returns to be committed again.

### Proposed journey

1. Leave automatic claiming off until the holder opts in. Start with a single position. Offer a separate default for future positions only after the user sees its scope.
2. Preview the asset, destination vault and outcome. Let the user choose whether eligible Auto-lend proceeds should stay available or be reinvested. Do not consume the same proceeds twice.
3. On ordinary full repayment, show **Repaid · Claim pending**. An authorized execution can run after settlement. On success show **Available in vault** and the credited amount. Keep **Claim now** available while pending.
4. If a retry is needed, explain why and show when it can be attempted again. Do not block repayment because a claim cannot finish.

### Ownership and safety

Bind consent to the holder, position, side and ownership period. Recheck the current NFT owner or recognized vault custody, account controller, freezes, sanctions and claim eligibility at execution. Invalidate previous permissions on transfer, even if ownership later returns to the same wallet. If custody cannot be resolved, require manual review.

The executor cannot choose a recipient, withdraw to a wallet, change protection, swap assets or spend funds. Record one successful settlement per claimable entitlement. A duplicate manual or automated attempt cannot pay again. A protected withdrawal still follows the existing queue and waiting period.

Start with fully repaid, standard token loans. Keep defaults, disputed or frozen proceeds, fallback sales, partial payments, special collateral and ambiguous ownership outside the initial automation. Recheck the separate Auto-lend return permission before using it. If routing is unclear, leave the claim available and notify the holder.

**Acceptance tests.** Cover both sides independently, wallet and vault custody, transfer before execution, revocation, recovery, duplicate retries, a protected account and a competing reinvestment. An unavailable keeper must never prevent manual collection.

## 5 · Automatic replenishment of collateral reserves

**Why it matters.** After a first price drop, the reserve can be empty even when the borrower has funds available in the vault. A second drop can then leave the loan unprotected. A bounded refill keeps protection available without consuming funds set aside for other purposes.

**User promise.** “If my reserve runs low, refill it from funds I have already made available, within limits I choose.”

**Today.** Automatic collateral top-up moves funds from a borrowing’s dedicated reserve into a loan when its health falls. Funding that reserve currently takes an approved deposit from the wallet. Claimable collateral and ordinary free vault balances are distinct from the dedicated reserve. Existing top-up permission does not authorize refilling the reserve.

### Proposed journey

In **Borrowing → Protection**, show free vault funds, funds awaiting claim, the collateral reserve and collateral already pledged. Display the last top-up, the current coverage and whether the keeper can act. Offer **Notify me when low** without requiring spending permission.

For automatic refill, require the user to choose the borrowing, collateral token, lower trigger, target balance, minimum free balance to retain, per-refill maximum, rolling 24-hour limit, cooldown and expiry. Preview a concrete amount and ask for one scoped authorization. Make pausing and revoking easy.

**Example.** A reserve falls to 0.03 mWETH, below the 0.05 trigger. The target is 0.10. The vault has 0.09 free and the user wants to keep 0.04 free. The remaining daily allowance is 0.03. With a per-refill limit of 0.04, move only 0.03. The reserve becomes 0.06 and 0.06 remains free. Display the shortfall from target.

### Execution rules

Ship only after the vault limit checks are in place. Both automatic claim and refill must default to off and require separate review and activation. Enforce cooldown and budget across concurrent calls. Use only the same asset in the same owner’s spendable vault balance. Limit each refill to the smallest of the target gap, free balance above the protected minimum, per-action cap and remaining rolling budget. Recheck at execution. Give each balance one use. Exclude unclaimed proceeds, pending withdrawals, repayments, lending commitments, other reserves and pledged collateral. Never pull from an external wallet or perform a swap under this permission.

When a top-up is urgent, use the existing reserve first. Refill if permitted, then reassess health before any further top-up. A refill alone does not improve loan health. Stop repeated attempts at a depleted budget, notify the user and show the next available time. Competing borrowings must share an account-wide spending ceiling. Do not refill a closed borrowing.

**Protocol change.** Add a bounded internal transfer from free vault balance to the borrowing’s collateral reserve. Bind it to the current controller and respect protection and recovery restrictions. Make the action independently revocable. Keep the existing manual funding and release paths. Show a warning that rapid price moves, outages and liquidation can outrun automation.

**Acceptance tests.** Cover simultaneous borrowing requests, exhausted limits, pending claims, insufficient free funds, protected withdrawals, stale prices, revocation and duplicate keeper runs. Confirm the account balance reconciles after every move.

## Protocol references

- Timing and eligibility — LibIntentTerms, LibLoanClock, LibOfferMatch and LibNewLoanRisk.
- Execution — MulticallFacet, OfferAcceptFacet, InstantMarketFacet, InstantFillFacet, IntentPreviewFacet and OfferMatchIntentFacet.
- Settlement — ClaimFacet, LenderIntentFacet, VaultDepositoryFacet and the position ownership checks.
- Reserves — BorrowingFacet, StandingInstructionFacet, StandingInstructionPlanFacet and LibEncumbrance.

These notes describe product decisions and proposals. Approval of the design does not authorize a contract deployment or enable automation.
