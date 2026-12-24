# The treasury's own vault: design for #3977

Status: approved by the owner on 23 December 2026, 03:47 UTC, with the treasury's own sale. The build follows the baseline plan. The code read for this design is the state of December 2026.

## 1. What this is, in short

Today the code lets the platform's own address be the treasury. Fees then rest beside money that belongs to people's loans, and only a counter tells the two apart. Changing fees into other tokens and paying salaries work only in that form.

The owner decided on 22 November 2026 that the treasury becomes a vault with its own code. This design says how:

- One contract on each network, outside the platform, holds the fees. Its address is fixed in the vault code.
- Money leaves it in **two ways only**: a program draws within an amount that governance set aside for it, or governance announces a payment and it waits in public.
- Every step that lets more leave waits. Every step that lets less leave works at once.
- The pauser can stop everything and can move nothing.
- The first two programs are a sale of fee tokens at a falling price, and regular payments (salaries and running costs).

## 2. What was decided, and where each point is met

| Point of 22 November 2026 | Met by |
| --- | --- |
| A separate contract built to the vault's rules, never the user vault's code | Section 3 |
| Address fixed in the vault code; governance changes its keys without changing the address | Section 3: owner and guardian change, the address does not |
| Every fee arrives measured, with a record that names the loan and the purpose | Section 4 |
| One way out; each outflow is a named class with its own limit | Section 5: an allotment for each program and asset, or an announced payment |
| Each program holds only its allocated budget, so a fault loses only that budget | Section 5: the limit is the same, and the money stays in the treasury until it is drawn |
| Anything else leaves only by governance after a long public delay | Section 5: the governance delay and then the treasury's own wait |
| The pauser stops it and cannot move anything | Section 6 |
| No user-vault features it does not need | Section 3: no recovery address, no escape withdrawal, no signature lock |
| Say how reward and keeper budgets are funded | Section 9 |
| Say whether a shared base makes sense | Section 10: no shared base, three shared pieces |

Changed since then: the backstop is retired (1 December 2026), so it is no longer a class. The class for a matcher's extra pay was dropped (1 December 2026). Neither is built.

## 3. The contract

`TreasuryVault`, one on each network.

- **Fixed code.** It is not upgradeable. An upgrade would be a second way out of the contract, and the only one without a stated amount. To replace it, governance registers vault code that names a new treasury (the vault code wait applies), and then moves the old balance by an announced payment. A vault pinned to older code keeps paying the older treasury (VLT-242), and governance can always move that balance on in the same way.
- **Owner:** the governance timelock. Ownership changes in two steps and can never be given up.
- **Guardian:** the pauser wallet.
- **What it knows:** the platform's address, for two reads only (the sanctions screen, and the vault code in force through the vault register) and for one delivery entry (section 8). These are fixed at construction. The deploy plan gives the same address on every network, so the order of deployment is not a problem.
- **What it does not have:** a call to an arbitrary address, a standing approval, a step that places money anywhere (PLT-010), a receiver for NFTs, a receiver for native coin. A plain send of native coin fails.
- **Reads, for each asset:** balance, what is left of each allotment, every announced payment with its date, and what is free (balance less allotments and announced payments, never below zero; when the sum is larger than the balance the read says so).

An asset with an unusual transfer rule needs no special step: the figure recorded is always what arrived.

## 4. Money coming in

Nothing changes in who pays and when. The one fee host stays the only door (`TreasuryFeeFacet`), and it still measures.

1. **The record names the loan.** The basis that every fee call hands to the host gains the loan's id. A fee of no loan (a paid alert, a one-transaction loan) gives zero and its own purpose. The kind that is only "other" today becomes one purpose for each use: a rental share, a handling fee, the treasury's share of a close-out in kind, a paid alert, a one-transaction loan. About 24 places build a basis today and each of them knows its loan.
2. **One event for each fee,** where the transfer happens: loan, purpose, asset, who paid, the treasury's part, the reserve's part, and what arrived. It replaces `TreasuryFeeSplit` and the platform's own accrual event. This is the treasury's share of #4107.
3. **A refused transfer keeps its loan and its purpose.** The share waits in the vault it came from, under a lien, and anyone can release it, as today (`TreasuryParkFacet`). What changes is the record. Today every share that waits in one vault in one asset is added to one sum, so the loan and the purpose are lost. From now on a row is kept for each loan, purpose, vault and asset. A second refused share of the same row adds to it. The row keeps the amount and the treasury's part of it, fixed when the share was set aside. The event of setting aside names the row. A release names one row and moves that row alone, and its fee event states the loan, the purpose, whose vault paid and what arrived. The sum for a vault and an asset stays readable.
4. **The platform keeps nothing.** `treasuryBalances` and every branch that asks "is the platform the treasury" go. On a network where the platform was the treasury, a share that it holds from a settlement now moves by one more token transfer.
5. **The history of fees is read from the event.** Today the platform also keeps a list of every fee with its value, a sum since the start and a sum for each day, and three reads show them (`getTreasuryMetrics` and both forms of `getRevenueStats`). The three stores and the three reads go together: a read without its writer would show zero, or an old figure, as if it were true.
   - The indexer keeps the sums from the fee event, for each asset in its own units: since the start, the last day, the last 7 days, and any number of days up to 365.
   - Where a page shows one total in the unit of account, each fee counts at the platform's own last hourly price before it. Fees without such a price stand on a line of their own.
   - Both apps read the history there and say up to which time it is complete. When the index can't be read, they say so and show no figure.
   - What the treasury holds now comes from the chain, from the treasury's own reads (section 3).
6. **The platform's outflow room** counts a fee once, when it leaves a vault for the treasury (VLT-720). What the treasury pays later is not counted again. Its own waits are its brake.

## 5. Money going out

### 5.1 An allotment for a program

- An allotment is a program, an asset and an amount. A program can draw up to what is left of its own allotment and no more.
- The asset stays in the treasury until it is drawn. A program holds nothing between two steps.
- **A draw names its receiver.** The treasury has two steps that a program can call, and each charges that program's own allotment in the same call. *Pay an address*: the lot goes to its buyer, and the wrapped coin goes to the payments contract, which unwraps it in the same step. *Pay into a person's vault*: the treasury itself calls the delivery entry of section 8. A step that fails charges nothing.
- A program is a contract with fixed code. There is no separate list of programs: having an allotment is what makes a contract a program.
- **The chain can't prove that code is fixed** when a contract hands its calls to another one. So each first allotment is announced together with the program's source, and that source is compared with the code at the address before the wait ends. The governance runbook has the step, the daily check repeats it, and a program that hands calls on to a changeable address is never given an allotment.
- **A first allotment or an addition waits** 7 days after governance has executed it. Anyone may then apply it. Governance or the guardian may cancel it before.
- **Taking an allotment back is immediate,** by governance or by the guardian, for one program without stopping the others.
- An allotment is a ceiling, not a reservation. Fees arrive over time, so governance may allow more than the balance of the day. The read in section 3 shows it.

### 5.2 An announced payment

- Governance announces an asset, an amount, a payee and a purpose in plain words. The purpose is public for ever, so it never holds a person's details.
- The payment waits 7 days on top of the governance delay (7 days on a main network). Anyone may then run it. Governance or the guardian may cancel it before.
- The payee is screened when it runs. A flagged payee is refused, and while the screen cannot be read the payment waits (PLT-065). One payee needs no screen: the treasury that the vault code in force names at the moment the payment runs, when that is not this treasury itself. So a balance can move to a new treasury even while the platform is broken.
- The payee is a wallet or a contract that supplies something. Nothing that a loan owes a person is ever paid from here (PLT-001).

### 5.3 One wait, one rule

Every step that lets more leave has the same wait: a first allotment, an addition, a payment. Whether an announced step also runs out some days after its wait is one rule for every contract that keeps announced changes. This one follows it.

## 6. Who can do what

| Who | Can | Cannot |
| --- | --- | --- |
| Governance (timelock) | Propose an allotment or a payment, take an allotment back, cancel, stop, resume, name the guardian | Move anything at once |
| Guardian (pauser wallet) | Stop every way out, cancel anything that waits, take an allotment back | Move anything, resume, propose |
| A program | Draw within its own allotment | Name a new asset, raise its amount, approve |
| Anyone | Apply an allotment or run a payment whose wait has ended, open a lot, buy it, end it when it can't be sold | Choose the amount or the payee |

A stop holds both ways out. Fees keep arriving: an arrival runs no code of the treasury.

A pause of the platform does not stop a payment by governance. It stops the sale, because a wrong price may be the reason for the pause, and it stops a payment into a vault, because deliveries into vaults are closed then (PLT-040).

## 7. Program one: the sale of fee tokens

It replaces the present conversion, where an administrator starts a swap through a chosen route.

- Governance names a pair (the token sold and the token wanted), the size of a lot, and the allotment.
- **A lot is opened first.** Opening is a step open to anyone, and our keeper runs it. It needs a full lot in the treasury within the allotment, a price that the guard vouches for, and a calm market for the pair (the same check that the tight floor of a forced sale asks for). For the last lot, "full" means what is left, and never less than a smallest lot.
- **The price falls from the moment of the opening.** It starts 3% above the price guard's price, and falls in a straight line over 2 hours to 1% below it. It stays there until somebody buys. The price of the moment is read from the guard at every purchase, by the strict read that a forced sale uses, and the market must be calm then too. No price, or a market that is not calm, means no sale. A pause of the platform or of either asset means none either.
- **An opening ends** at the purchase, at a pause of the platform, at a stop of the treasury, and 24 hours after it began. The opening keeps the number of the platform's pauses, and each purchase reads that number itself. It refuses when the number has changed, when it can't be read, and while the platform is paused. The number rises at every pause, an automatic one included, and never repeats. Anyone may also end it while the price is missing or the market is not calm. The next opening starts at the top again. So a lot is never sold at the floor only because nobody was looking for a while.
- **One purchase takes one whole lot.** The next lot can be opened 15 minutes later.
- **The buyer pays first.** The wanted token goes from the buyer straight to the treasury and is measured. If less arrives than the price asks for, nothing is sold. Then the treasury sends the lot.
- Anyone who is not flagged may buy (PLT-065: "buys from the platform").
- No swap route, no approval, no list of traders, no operator. The keeper only opens and ends lots, and anyone else can do the same.
- A read shows the lot, the price of the moment, when the next lot opens, and the reason when there is no sale.

Why this and not a swap: a swap leaves the choice of route and moment to a key and pays whatever the route gives above a floor. Here buyers compete and the treasury usually sells near the market price, above the floor. The owner's decision of 9 November 2026 already keeps an outside treasury away from plain public swaps, and a falling price is one of the forms that decision allows.

A token without a price is never sold here. It can leave only by an announced payment.

## 8. Program two: regular payments

The salary streams of `PayrollFacet` move out of the platform into their own contract. The rules stay:

- A payment builds up by the second at a rate that governance set. A new rate never changes what built up before it.
- It is paid up to what governance set aside for that payment.
- No fee ever becomes a salary by itself. Only governance adds to it. This is unchanged.

Two things are new:

- **The money rests in the treasury,** under the program's allotment. Today it rests inside the platform.
- **Two kinds.** A person's payment goes into that person's own vault as a free balance, when that person asks. A payment for running costs (the keepers' network fees) goes to a named wallet of the platform's own services, and anyone may run it, so a keeper wallet that ran dry can still be filled. Such a wallet needs the network's own coin. So this payment draws the wrapped coin, unwraps it and sends the coin, in one step. If the wallet refuses it, the whole step fails and nothing is drawn. The program accepts the network's coin from the wrapping contract and from nobody else.

**The delivery entry.** One new entry of the platform credits a payee's vault from the caller's own balance. Only the treasury and the reserve that the vault code in force names may call it. The payments contract never calls it. It asks the treasury to pay into the person's vault (section 5.1), and the treasury then does four things in one call: it charges the payments contract's allotment, approves the exact amount, calls the entry, and checks that nothing of the approval is left. So the money goes from the treasury straight into the vault. The entry pulls from its caller and from nobody else. **The payee must have a vault, and must not be flagged.** Without a vault the payment is refused with that reason, and the person creates one first. A flagged payee is refused, and while the screen cannot be read the payment waits. Nothing is lost by either: the payment keeps building up. The reserve needs the same entry for its payouts, so it is built once.

## 9. Rewards, keeper pay and the token

- Nothing here buys, holds back or prices the platform's token. Whether the token phase has treasury purchases at all is a decision of that phase.
- **If not:** no program for it is ever added. The reward and keeper budgets come from tokens that people used on the platform, and not from the treasury.
- **If yes:** purchases, reward budget and keeper budget become three later programs, each with its own allotment. The treasury does not change for that.
- In both cases `creditBuybackBudget` goes before the tag, because it spends the balance that no longer exists.
- The first mint of the token pays `TREASURY_ADDRESS` in the deploy script. The token phase names that receiver by itself. It must not follow the treasury of this design without a decision.

## 10. The reserve (#3641)

The reserve is a different thing with different rules (rounds, records, payouts to lenders). **No shared base contract.** A base would tie the audit of one to the changes of the other. Three pieces are shared:

1. the small library for a change that waits, is cancelled, is applied and runs out;
2. the delivery entry of section 8;
3. the sale of section 7: the same code, a second instance bound to the reserve, which may sell only what is not set aside for a round.

**Order: the reserve comes whole, or not yet.** The reserve's own design (`ShortfallReserveDesign.md`, section 8) already says that the vault code names it from the first loan, and that the interim count goes then. This design keeps that:

1. Build the treasury first, then the whole reserve with its rules (#3641), and register **one** version of the vault code that names both. Then the fee host sends each part to its owner and the count `reservePartHeldByTreasury` goes.
2. Until that version is in force the count stays as it is today. The treasury's page shows that amount as set aside for the reserve and not as free, and it moves to the reserve by the first announced payment.
3. No placeholder contract that only receives. With fixed code it could never get its rules, and the money in it would need a way out of its own.
4. A launch on a main network is refused while the vault code names no reserve.

The reserve's design lets governance upgrade the reserve. The reasons of section 3 for fixed code hold there too, so #3641 looks at that point again before it is built.

## 11. Alternatives considered

1. **An outside multi-signature wallet as the treasury.** This works today without new code. Refused: it has no limit for each use, no wait and no public reason, and the owner decided on an own vault.
2. **An ordinary user vault owned by governance.** Refused on 22 November: a treasury needs different ways out, and the user vault's code would carry rules for one owner in every vault.
3. **An upgradeable treasury.** Easier to extend. Refused: every balance would then hang on the upgrade key. Programs give the same freedom, each within a limit.
4. **Money moved into each program ahead of its use.** Refused: the same loss at most in a fault, but more balances to watch, and taking a budget back would need the program's help.
5. **Keep the swap through chosen routes.** Refused: a key picks route and moment, the routes need approvals, and the list of routes is one more setting to guard. The owner chose the sale.
6. **No sale at all; governance pays fee tokens to a wallet that sells them.** Refused as the standard way: it needs a trusted person each time and shows no price. It stays possible by an announced payment.
7. **No regular payments, only announced ones.** Less code by about 250 lines. Refused: each salary would need a new governance step 14 days ahead, and a keeper that needs network fees would wait as long.
8. **One contract for treasury and reserve,** or a placeholder for the reserve. Both refused in section 10.
9. **A price that starts to fall by itself 15 minutes after the last purchase.** This was the first draft. Refused: after a quiet time the first lot would sell at the floor.
10. **The wait only in the timelock.** Refused: a lower delay there, or a role given by mistake, would open the treasury at once. The other contracts that hold such power have their own wait for the same reason.

## 12. Recommendation

Build sections 3 to 8 as written, before the baseline tag, in two parts: first the vault with its two ways out and the end of the platform as treasury, then the sale and the regular payments. The whole reserve (#3641) follows, and one version of the vault code names both.

**The owner's decisions (23 December 2026, 03:47 UTC):**

- *How fee tokens become other tokens:* the treasury's own sale at a falling price, open to anyone. The other choice was the way of today: an administrator swaps through a listed route.
- *Figures.* The wait before more can leave: 7 days after the governance delay (3 to 14 were weighed). The sale: starts 3% above, ends 1% below, over 2 hours, next lot after 15 minutes. Lot sizes are set for each token before launch.

## 13. Statements

New statements go to the fees domain (FEE). Drafts, to be numbered when the domain is entered. The owner approved the words on 23 December 2026, 03:47 UTC.

- **FEE-a, rule.** *Who:* the platform. *When:* at any time. "Each network has one treasury: a contract with its own code, apart from the platform. Its address is fixed in the vault code (VLT-240). Vault code that names no treasury, or that names the platform itself, cannot be registered."
- **FEE-b, rule.** *Who:* whoever pays a fee. *When:* the fee is paid. "What arrives is measured, and that figure is the one recorded. The record names the loan, the purpose, who paid, the treasury's part and the reserve's part. A fee that belongs to no loan says so."
- **FEE-c, never.** *Who:* anyone. *When:* at any time. "An asset leaves the treasury in two ways only: a program draws it within an allotment (FEE-d), or it is an announced payment (FEE-e). No other step moves it or approves it."
- **FEE-d, rule.** *Who:* governance. *When:* it sets money aside for a program. "An allotment names a program, an asset and an amount. The program never draws more than what is left of it. Until then the asset rests in the treasury. A first allotment or an addition waits [PRM-144]. Taking one back is immediate."
- **FEE-e, rule.** *Who:* governance. *When:* it pays anything else. "The payment is announced with its asset, amount, payee and purpose. It waits [PRM-144] after governance's own delay. Then anyone may run it. A flagged payee is refused. The treasury named by the vault code in force is not screened."
- **FEE-f, right.** *Who:* the pauser. *When:* at any time. "The pauser may stop both ways out, cancel what waits and take back an allotment. It moves nothing. Only governance resumes. Fees keep arriving."
- **FEE-g, rule.** *Who:* anyone who is not flagged. *When:* they buy from the treasury's sale. "Anyone may open a lot once a full lot is there. From then its price falls from above the guard's price to a floor below it [PRM-145 to PRM-147]. One purchase takes one lot. The buyer pays first, and the payment is measured. Without a vouched price or a calm market nothing is sold, and nothing while either asset is paused. A pause of the platform, a stop or a day without a buyer ends the opening."
- **FEE-h, rule.** *Who:* the person or service named in a regular payment. *When:* it is paid. "It builds up over time at the rate governance set, and is paid up to what was set aside for it. A person is paid into their own vault, which must exist. A service of the platform is paid at its wallet, in the network's own coin where it needs that. A flagged payee is refused. A new rate changes nothing that built up before."
- **FEE-i, view.** *Who:* anyone. *When:* at any time. "For each asset anyone can read the balance, what is left of each allotment, each announced payment and what is free."
- **VLT-042 and VLT-212:** their two "owed" notes become references to FEE-a and FEE-c. No other word changes.
- **PLT-010, PLT-065, VLT-240, VLT-242, VLT-243, VLT-720:** unchanged, and met.
- **Position tokens (POS, owed):** "A position token cannot be moved to the treasury, the reserve or the platform's own address."

Parameters: PRM-144 the wait before more can leave, 7 days, fixed in code. PRM-145 the start above the guard's price, 3%, 0 to 10%. PRM-146 the floor below it, 1%, 0 to 3%. PRM-147 the time of the fall, 2 hours, 30 minutes to 12 hours (so that a lot stands at its floor for at least half of the 24 hours of an opening). PRM-148 the time between a purchase and the next opening, 15 minutes, 5 minutes to 24 hours. An opening lasts 24 hours, fixed. PRM-149 the size of a lot, for each asset.

## 14. Root check and build notes

**The root.** One fact, "who is the treasury", is allowed to be the platform itself. Every branch, counter and special step follows from that. The fix at the root is that vault code naming the platform (or nobody) can't be registered: one check in `VaultBeacon._register`, beside the layout check. The register is the only door for vault code, so no path can bring the case back.

**Downstream, read from the code:**

| Path | Verdict |
| --- | --- |
| `TreasuryFeeFacet` (three collect entries, `_split`) | Changes: basis with the loan id, one event, no "nothing moves" branch |
| `LibFacet.recordTreasuryAccrual`, `accrueTreasuryFee`, `treasuryBalances`, `feeLedger`, `feeLedgerTotal`, `treasuryAccrualByDay` | Removed. The indexer builds the sums from the event (section 4) |
| `TreasuryParkFacet` (`treasuryShareOrPark`, `releaseParkedTreasury`, `getParkedTreasury`) | Changes: a row for each loan, purpose, vault and asset in place of one sum; the event and the release name the row (section 4). The keeper step that releases (#3669), the indexer's statement rows and both apps' activity texts follow |
| `TreasuryFacet.claimTreasuryFees`, `convertTreasuryAsset`, `setTreasuryConvertMaxTranche`, `creditBuybackBudget`, `getTreasuryBalance`; `ConfigFacet` conversion targets, thresholds and `getTreasuryConvertConfig` | Removed, with every reader: `apps/alpha05` (`figures.ts`, `VpfiToken.tsx`), `apps/indexer` (`configSnapshot.ts`, `stateHistory.ts`), `packages/lib/src/activityParticipants.ts`, and the deploy, flow and check scripts under `contracts/script` |
| `PayrollFacet` | Removed from the platform; its rules move to the program. `claimAll.ts` and `claimAllRead.ts` in alpha05 follow |
| `LibRewardCustody.creditDiamondTreasury`, `RewardCustodyFacet` sweeps | The credit goes. Sweeps already pay the treasury's address |
| `VaultAssetRepayFacet:538` (keeps a share when the platform is the treasury) | The branch goes |
| `MetricsFacet.getTreasuryMetrics`, both `getRevenueStats` and their two sum helpers | Removed with the stores they read. What reads them moves to the indexer's sums and the treasury's own reads: `apps/alpha05/src/shared/analytics/figures.ts`, `apps/app/src/data/onChainTransparency.ts` and `ChainFigures.tsx` |
| `LibTreasury` | `current`, `currentOrZero`, `ofVault` stay; `isDiamond` goes |
| `VaultFactoryFacet._requireMayCreate` | Unchanged for the treasury; the reserve joins the refused addresses |
| `LibPositionMoveVerdict` | One more refusal: treasury, reserve and platform as receivers. Path fix: the move check is where receivers are judged |
| Vault code (`TREASURY`, outflow class check) | Unchanged; the reserve's address beside it |
| Launch check (`_vaultEndpoints`) | Stricter: treasury has code, is not the platform, its owner is the timelock, its guardian the pauser wallet, its allotments are the published ones |
| Deploy script, address plan | New rows: treasury, sale, regular payments. `TREASURY_ADDRESS` is no longer an input |
| Outflow limiter | Unchanged |

**Off chain.** No reader of a removed function or event stays: the build searches the apps, services, shared library and scripts for each name on the removal list, and the change is done when nothing is found. Keeper: the watcher's treasury ledger check, the upkeep reads, opening and ending lots, and the two running-cost payments. alpha05: claim-all's salary leg, the public figures page (fee history from the index), the settings list. The main app: transparency page (the same) and two test flows. Shared library: one settings row. Indexer: the fee event with its sums (section 4), allotments, payments, sales, regular payments, and the retired settings.

**Every movement, stated.**

| Movement | Event | Payer | Receiver | Figure |
| --- | --- | --- | --- | --- |
| Fee | Fee collected (host) | Vault or wallet named | Treasury, reserve | Measured, both parts |
| Draw by a program | Paid under an allotment (treasury) | Treasury | Named | Sent and measured |
| Announced payment | Announced, then paid or cancelled | Treasury | Named, with the purpose | Sent and measured |
| Lot sold | Lot sold (sale) with the guard's price | Buyer, then treasury | Treasury, then buyer | Both measured |
| Regular payment | Paid (program) | Treasury | Person's vault or service wallet | Measured |

**Tests.** Each statement above gets a test with its number. Beyond those: a program draws one unit more than is left; two programs, one stopped; an addition cancelled on the last day; a payment to a payee flagged after the announcement; the screen unreadable, then readable; a move to a new treasury while the platform answers nothing; a token that takes a fee on transfer, on both sides of a sale; a token that calls back during a sale; a lot bought twice in one block; a purchase without an opening; an opening with less than a full lot; an opening, then a pause, a stop, a missing price, a market that is not calm and a day without a buyer, each followed by a new opening at the top; a pause and its end between the opening and a purchase, by hand and by the watcher; a pause number that can't be read; a pause of each asset alone; a keeper wallet with no coin at all that is filled, and one that refuses the coin; a salary to a person without a vault and to a flagged one; a payment to this same treasury, which is screened like any other; a pinned vault that pays the older treasury; refused shares of two loans of one owner in one asset, and of two purposes of one loan, each released alone with its own loan, purpose and measured figure; a payment into a person's vault that the entry refuses, after which the allotment and the approval are as before; the payments contract calling the delivery entry itself, refused; the indexer's sums for one asset equal to the sum of what arrived, a released share counted once, on the day it arrived; vault code naming the platform is refused at registration; a fee step on every route leaves the platform's balance where it began (the invariant suites change from "the platform holds fees" to "the platform holds none"). About 60 test files use the platform as the treasury today; the shared helper deploys a real treasury instead, and one small reader replaces the old balance read.

**Size, estimated.** New: treasury 280 lines, waiting library 90, sale 290, regular payments 290, delivery entry 60, rows for refused shares 60, checks and deploy 200. The reserve is sized on its own card. Removed: about 1,000. Tests about 1,800 new lines. Every facet that builds a fee basis grows by one word; `OfferAcceptFeeFacet`, `RiskFacet` and `DefaultedFacet` are close to the size limit, so check them first.

**Documents to correct with it.** Main 2493, 3674 and 4149 to 4154; Token 1192, 1568 to 1574; `TreasuryAndFounderDistribution.md`, `TreasuryFunctionalSpec.md`, `TreasuryExplainer.md`; `RefusedSettlementLegDesign.md` 88 and 193; `AnalyticalGettersDesign.md` 3.2; whitepaper 203; the advanced guide in ten languages; settings page 1512 to 1557; governance runbook 648, 1238 and 3199 to 3470 (a closing network returns its balance by an announced payment); deployment runbook 86, 135, 1526, 1711, 1759, 1793; the "Moving the treasury" part of the upgrade guide.

---
