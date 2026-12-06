# Gas of one fill, step by step, and what to tighten after the temporary offers

**Status:** design, 2026-12-02. Asked for by the owner after the step breakdown of an instant borrow. Nothing here is built. Cards: #4184 (before the baseline tag), #4185 (with the token's phase), #4186 (a measurement, first).
**Related:** `SameCallLoanCreationDesign.md` (#3851, the temporary offers), `InstantMarketDesign.md`, `AuditReadinessDesign.md` (the phases).
**Base:** read on main at `70f84578bc`. The figures are from one trace on a fork at `a5fe40056b`.

**In one paragraph.** An instant borrow from two sources uses 14.67 million gas today, and the line the platform holds to on the tightest networks is 13.42 million. The temporary offers are 4.2 million of it and are removed by #3851. The largest step that #3851 does not touch is the fee-discount tier record, 2.28 million. Reading the code shows that almost all of that is written for nothing: the refresh at loan start changes no balance, and it fills up to 29 daily rows for each party all the same, including for a party who holds none of the token and on networks where the rows are never read. A short rule removes it. Every tier read stays what it is today, except in one sequence where today's result depends on an accident and the rule takes the stricter of today's two results (section 2.3, point 5). After both changes two sources are estimated at about 8.6 million. The two next largest steps need a finer measurement before any design.

## 1. The measurement

One `borrowInstant` that fills from two Auto-lend slots, traced call by call. Each call was assigned to one step, and a step's gas is its own work without the calls inside it.

| Step | Gas | Share | What removes or reduces it |
| --- | --- | --- | --- |
| Tier record of the two lenders and the borrower | 2.28M | 15.6% | **This design, section 2** |
| Loan record and running totals | 2.25M | 15.3% | Section 4, after a finer measurement |
| Temporary offer records | 2.03M | 13.9% | #3851 |
| Price reads | 1.22M | 8.3% | The price work still open on #3987, in part |
| Fee and delivery of the principal | 1.01M | 6.9% | Section 4, after a finer measurement |
| Match checks | 0.92M | 6.3% | #3851, in part |
| The loans' position tokens | 0.91M | 6.2% | #3851 stage 4 (packing a token's words), in part |
| Offer book entries | 0.82M | 5.6% | #3851 |
| The temporary offers' tokens | 0.73M | 5.0% | #3851 |
| Slot rule and fill bookkeeping | 0.67M | 4.6% | No |
| Collateral into the vault | 0.35M | 2.4% | No |
| Routing | 0.35M | 2.4% | No |
| Offer liens | 0.34M | 2.3% | #3851 |
| Retiring the temporary offers' tokens | 0.27M | 1.9% | #3851 |
| Market ledger | 0.20M | 1.4% | No |
| Opening checks | 0.17M | 1.2% | No |
| Loan-to-value and health factor | 0.13M | 0.9% | No |
| **Total** | **14.67M** | | |

The first source cost 8.12 million and the second 5.95 million. The first is dearer because the parties in the fixture were new: their first writes cost the most. A bound has to hold for new parties, so the first-time figures are the ones to design against.

**What the trace cannot show.** It counts a storage write and an event inside the step that makes it. Sections 2 and 3 rest on reading the code, which names every write of the tier record. Section 4 does not, and that is why it asks for a finer trace first.

## 2. The tier record

### 2.1 What happens today

Loan creation refreshes the tier record of the lender and of the borrower, with no change of balance, on the ground that time alone can change a tier. A refresh:

1. reads the balance that counts for the tier;
2. fills a daily row for every day since the party's last refresh, up to 29, with the balance held through those days;
3. writes today's row and the day of this refresh;
4. writes the projected expiry (a constant today);
5. queues the party for a push of their tier to the other networks at the end of the call.

Step 2 is the cost. Each row is a first-time storage write of about 22 thousand gas, and a party not refreshed in the last month gets 29 of them: about 0.65 million, plus the reads. In the trace the two lenders and the borrower each paid it once. The borrower's second refresh, in the second fill, was cheap, because a second refresh on the same day fills nothing. So "once for each transaction" is already the case for one party; the cost is the first refresh of each party.

### 2.2 What reading the code shows

- **A read never needs the filled rows.** Each tier read takes a day's balance from its row when the row is that day's, and otherwise extends the last recorded balance over the days after the last refresh. A refresh with no change therefore changes the result of no read. The rows are filled only so that a later write of a different balance does not lose the days before it.
- **A party with no stake reads as zero whatever the rows hold.** Every read returns zero first when the party has no current stake. For such a party the refresh writes 29 rows of zero that nothing will ever read.
- **A network that is not the token's canonical network never reads the rows.** The tier applied there is the one the canonical network last pushed. The local rows, the stake marker and the registry of holders are written and never read. On such a network the queue step also ends in an event that says the push was skipped.
- **The projected expiry is a constant,** written again on every refresh.
- **A day's lowest balance depends today on an accident.** The lowest-balance rule reads each day's lowest balance. When the first write of a day is a rise in balance, today's code records the new, higher balance as that day's lowest, although the party held the lower one from the start of the day. When any refresh happened earlier that day (a loan start is one), the row already holds the lower balance and the rise keeps it. So the same holding gets a different lowest balance for that day, by whether something happened to refresh it first. The functional specification asks for the day's lowest balance, which is the lower one.

Five of the six launch networks are not the canonical one.

### 2.3 The rule (#4184)

1. **A network that is not the canonical one keeps no tier history.** The refresh returns at once: no rows, no markers, nothing queued, no event.
2. **On the canonical network, a refresh with no change writes nothing.** Where the balance now equals the last balance recorded, no row and no marker is written.
3. **A refresh that changed nothing, for a party with no stake and no tier ever pushed, queues no push.** All three must hold. Any refresh in which the balance changed queues the party exactly as today, and that includes the change that ends a holding: the refresh that takes a balance to zero is the one call that both writes the change and queues the push that lowers the tier on the other networks, so it is never skipped. A party who has had a tier pushed before is still queued when nothing changed, so that a lowering not yet delivered on some lane is tried again as today; for a party with no stake that step is cheap, since the tier read returns at once. A party with a stake is still queued, because time alone can raise a tier, and the push step already sends only when the tier it would send differs from the one last sent.
4. **Where the balance did change, the days since the last refresh are filled exactly as today.**
5. **The first write of a day counts the balance carried into the day.** For a holding that continues, the day's lowest balance is the lower of the balance carried into the day and the new balance. For a holding that starts with this write, it is the new balance, as today. This is what today's code records whenever a refresh came first that day; the rule makes it hold always. Without this point, skipping an unchanged refresh (point 2) would lose the lower balance in exactly the case where today's code keeps it, and the party would reach the higher tier a day sooner.
6. **A holding that starts writes no rows for the days before it.** Where the balance recorded before this write is zero, the days since the last refresh are not filled; only today's row is written. Today's code fills up to 29 rows with zero for a first-time holder, about 0.6 million gas (measured, #4186), and no read ever looks at them: both look-backs start at the first day of the current holding. Point 4 therefore applies to a holding that continues.

**What stays equal, exactly.** For every history of balance changes and refreshes, the rows this rule leaves behind give the same result, for every tier read, as today's code gives when a refresh is run just before each change of balance. That is the reference the fuzz run compares against: the effective tier and its discount, the explanation view and the lender's entry reading. Against today's code driven without those refreshes, the result is equal or stricter, never more generous, and it differs only in the one sequence of point 5 (a rise that is the first write of its day), by at most one day of the look-back.

Point 5 is a change of behaviour toward what the functional specification already says, so no line of the specification changes. It is recorded as a divergence found and closed.

**Does time alone ever lower a tier?** Not after this rule any more than before it. A fall in balance is a change, so it is written and pushed when it happens, and the lowest-balance rule caps the tier at once at what the new balance earns. A stale tier on another network can therefore be too low until the next push, never too high for longer than the push already allows.

### 2.4 What it saves

On the tightest networks, which are not canonical, the step falls from about 0.74 million for each party to a few thousand: about 2.2 million of the 2.28 million in a two-source borrow. On Base, the canonical network, a party who holds none and never had a tier pushed costs the same few thousand, and a party with a stake whose balance did not change costs the tier read of the push step (an estimated 0.13 million) and no write.

### 2.5 The phases

In the phase 1 build no token contract is deployed and the tier record is not part of the build: the three places where lending code meets it are extension points that do nothing (`AuditReadinessDesign.md`, sections 4.3 and 4.6). So at the launch of phase 1 this step costs nothing whether or not #4184 is built. #4184 still matters for three reasons: the baseline tag carries the whole platform, and the differential run and the gas suite are measured against it; the testnets run the whole platform until then; and phase 2 brings the step back on every network.

### 2.6 What is left on the canonical network (#4185)

After the rule above, the cost that remains is a real change of balance after a quiet stretch: up to 29 rows on the canonical network. It lands on any step that moves the token for a party: a deposit or a withdrawal, a fee paid in the token, a close-out that freezes or releases an amount. A settlement leg that runs under a fixed gas allowance already defers the refresh to its caller for this reason.

The root fix is to write a day only when the balance changed on it, and to bridge a quiet stretch with one row: the day before the change is written once with the balance held through the stretch, and a read of an unwritten day takes that row's balance. A change then writes at most three rows whatever the stretch. The read rule changes shape, so it is proved equal to today's over random histories against the baseline tag. It is structure with identical results, and it belongs to the rebuild of the token's phase, where the deferral in settlement legs can be removed with it if nothing else needs it.

## 3. What the two changes give together

Estimates from the one trace, until measured:

| | Two sources | A third source |
| --- | --- | --- |
| Today | 14.67M used, about 15.0M needed | does not fit |
| After #3851 stage 2 | about 10.8M needed | does not fit |
| After #3851 stage 2 and #4184 | about 8.6M needed | about 3.1M more, so about 11.7M |
| The line on the tightest networks | 13.42M | 13.42M |

So two sources hold with about 4.8 million to spare for what joins the fill path before the tag (standard class fills, a return from an outside venue, the rate auction's walk), and a third source becomes possible there on the measured figure. The bound is restated from measurement, never from this table.

## 4. The loan record, the lists and the fee legs, from the per-write trace

The trace by storage write, event and vault call (#4186, same borrow, same commit) gives each write a figure. A slot written for the first time costs about 22,000; a slot written again costs a few hundred to 5,000. So the cost of opening a loan is, almost entirely, the count of new slots.

| Part | New slots a loan | Gas a loan | Finding |
| --- | --- | --- | --- |
| Loan record | 16 | 344,000 | Small values each hold a whole slot; the loan's id is stored under its own key |
| Lists and lookups | 13 to 16 | 271,000 to 331,000 | Most repeat a fact the chain already holds |
| Counters and totals | 11 the first time, 1 after | 220,000, then 21,000 | A first-time cost of the platform, not of a loan |
| Collateral lien and pledged total | 3 or 4 | 65,000 to 84,000 | Needed |
| Interest ledger | 2 | 44,000 | Needed |
| Fee entitlement | 5 | 106,000 | Left as it is |
| Working value of the fee charge | 1 a fill | 20,000 | Used only inside the call |
| Calls into user vaults | 97 calls a borrow | 438,000 and 244,000 | Falls with #3851; measure again |

**The test for every candidate:** it removes a write, never a fact that a party, a keeper or the app must read from the chain.

### 4.1 Lists and lookups

Read against the code, list by list:

- **A wallet's loans** (`userLoanIds`, its membership map and its marker for older loans; 5 new slots a loan). The position tokens are enumerable by holder, each token carries its loan id, and one dashboard read already walks them. The wallet list repeats that and is the less truthful of the two: it only grows, so it goes on naming a wallet whose position has moved, and position moves append to it to keep up. **Remove, together with one complete list of a vault's assets.** A wallet's open loans are read from its tokens. The wallet list has one more reader that must keep a chain source: the app finds what may sit in a vault, and which approvals to show, by walking every loan the wallet was ever a party to, because a position that moved away can leave an asset in the old holder's vault that the deposit record's asset list does not name. The fix for that reader is at its root: the vault's asset list (`getDepositoryAssets`) becomes complete, recording an asset the first time it is credited to the vault by any route, a loan's collateral, a delivered principal and a claim included. That is one new slot for each new asset in a vault, not five for each loan, and the app then needs no loan history to find a vault's assets. The wallet list goes only in the same change that makes that list complete and moves both app readers to it. Closed history as a record of events comes through the indexer, as the statement does today.
- **Token to loan** (`loanIdByPositionTokenId`; 2 new slots a loan). The token's own record holds the loan id. **Remove the copy.**
- **Open loans by asset pair** (2 new slots a loan). **Keep.** A liquidation, a default and a lender's claim each try an internal match first, with no candidate named by the caller: the settlement path asks the chain for an opposing loan, and that read scans this list. Without it the scan would run over every open loan and grow with the platform, or the paths would miss matches. It is an on-chain reader, so the list passes the test.
- **All open loans, with each loan's place** (2 new slots a loan). **Keep.** The liquidation and default passes must find open loans from the chain alone, and three settlement paths read a loan's place as "is open".
- **Offer to loan.** Kept for a stored offer; not written at all for a loan built in the call (#3851).
- **The first-borrow marker.** One slot once for each borrower; the referral rule reads it. Keep.

Seven new slots a loan go, about 0.15 million.

### 4.2 The loan record

The loan's own id is not stored. The offer id, the two token ids, the start time, the term, the rate, the two risk figures stamped at opening and the fee's term origin share slots. The target is at most 9 new slots for a loan of one token against another, from 16: about 0.15 million a loan. Every reader of the record is touched and no answer changes. Only a field with a bound the code already enforces is narrowed (a counter-issued id, a timestamp, a term in days, a rate or a ratio in basis points under its ceiling); the build design states each field's width beside the bound that makes it safe, and an amount is never narrowed.

### 4.3 The fee entitlement and the working value

The entitlement's figures are kept at full width today and only the reward cap is deliberately capped. None of them has a coded ceiling: the kept fee is in the lending asset's own units, where a token of up to 36 decimals passes half a slot at an ordinary amount, and the two priced figures follow a principal that has no ceiling either. Packing any of them would cut a valid figure or refuse a valid loan, for a gain of one slot. **Left as it is.** The entitlement belongs to the token's reward rules, so in the phase 1 build it is an extension point that writes nothing.

The fee charge leaves the loan id it charged for in storage for loan creation to read and clear in the same call. Stage 1 of #3851 passes figures between hosts as arguments, so this value travels the same way and the stored slot goes: about 20,000 a fill, with no shared slot, transient or stored, left behind.

### 4.4 The vault calls

A two-source borrow makes 97 calls into user vaults. Many belong to the temporary offers (liens placed and lifted, tokens) and go with #3851. What remains repeats small reads in each fill: the vault's platform address three times, the treasury address twice, the protection checks four times, about 25,000 a fill. Reading each once is a change to the outflow policy's call shape, the most security-sensitive seam on the platform, for a small gain. It is not proposed. The two checked moves of a fill (fee to the treasury, principal to the borrower) cost 34,000 for a returning party; joining them is not worth touching that seam either.

### 4.5 Where each lands

- **Before the tag:** the tier record's point 6 (in #4184) and the working value (in #3851 stage 1).
- **In the refactor (#4198):** the wallet lists, the token copy and the loan record, as targets its differential run and gas suite check: at most 9 new slots in a loan's record, and no wallet list or token copy written. About 14 fewer new slots a loan, about 0.31 million.
- **Measured again (#4199)** after #3851 stage 2 and #4184 are on main, for one, two and three sources, with the vault calls broken out. The source cap is restated from that.

With all of it, two sources come to an estimated 8.0 million and each further source to about 2.8 million.

## 5. Alternatives considered

1. **Leave the tier record until the refactor or the token's phase.** Refused: the root cause is removed by a short rule, and the tag and the gas suite are measured against the code as it stands.
2. **Defer every refresh to the end of the transaction.** Refused: the same rows are written, once for each party.
3. **One refresh for each transaction.** Already the case for a party refreshed twice on a day. The cost is the first refresh of each party.
4. **Remove the refresh at loan start.** Not taken now. With the rule of section 2.3 it writes nothing, and what is left is the queue for a push when time has raised a tier. Removing that too would make a time-only rise reach other networks only when the party or a keeper refreshes it. It can be weighed again in the token's phase.
5. **Shrink a daily row.** Refused: a first-time write costs the same whatever it holds.
6. **Write nothing when nothing changed, and nothing where nothing is read (section 2.3).**
7. **Pack the loan record and drop the repeated lists before the tag.** Not taken: every reader of the loan record and every dashboard read changes, which is the refactor's own work, and after #3851 and #4184 the fill is under the line with room. Carded as refactor targets (#4198).
8. **Serve every list from the indexer.** Refused for the list of all open loans: a keeper that needs the indexer to find a loan to liquidate stops when the indexer does. Refused for the list by pair: settlement reads it on-chain.
9. **Join the fee and the principal into one vault move, or cache the vault's repeated reads.** Refused: a small gain at the most sensitive seam.
10. **Keep the fee charge's working value in transient storage.** Works, but a value passed as an argument leaves no shared slot at all, which is the rule #3851 already set.

## 6. Recommendation

Build #4184 before the baseline tag: it is small, it changes a read only in the one sequence of point 5 and only toward the stricter result, and with #3851 it brings two sources to about 8.6 million against a line of 13.42 million. The finer trace (#4186) is in and section 4 is designed from it: the repeated lists and the loan record are targets for the refactor (#4198), the fee charge's working value goes with #3851 stage 1, and the vault's call shape is left alone. Measure again once #3851 stage 2 and #4184 are merged (#4199). Build the bridging row (#4185) with the token's phase.

**Order and owner.** #4184 is in the token's tier facet and does not touch the fill path's own code, so it does not wait for #3851 and does not block it; the proposed owner is the builder of the price read work on the same path. #4186 is a measurement for the local testing work. #4185 waits for the token's phase.

## 7. Security notes

- The tier record decides a fee discount. The rule of section 2.3 must be shown equal to the reference of that section by the fuzz comparison, and never more generous than today's code in any history, and it gets the usual adversarial review as a change on a fee path. The fuzz histories include a refresh with no change followed by a rise on the same day, a rise as the first write of a day, a fall as the first write of a day, and a first stake.
- Point 1 of the rule must key on the same setting the tier read keys on, so that no network both skips the history and reads it.
- Point 3 must not stop a push that lowers a tier. A lowering follows a change of balance or of consent. A change of balance is written and queued by the same refresh call, which point 3 never skips, because point 3 applies only where nothing changed. A change of consent is pushed on its own path. The acceptance has a test across networks for each: a holder with a tier on another network withdraws the whole balance, and the other network receives the zero tier; the same with the first delivery failing and a later refresh trying again.
