# Waiting money held in an outside venue: design

**Status:** owner decisions 2026-12-02: a lender may choose to hold their own waiting money in an outside lending venue, and it is brought back when a loan needs it. It is a phase 1 feature, built before the baseline tag. The owner also approved that the first build covers the lending balance only (not a posted offer's backing) and that it includes the standing plan run by a keeper. The security review's conditions of the same day are built in (4.4, 4.5, 4.7, 4.8, 6, 13); its condition on marking down is met by having no mark down that an outsider can cause (4.3, 4.8). Design first, no code yet. **Owner decision 2026-12-13:** more venues, so lenders have a choice. Every venue that meets the published criteria may be admitted at launch, several for one asset, each through the timelock with its own low cap; and each lending balance uses one venue at a time, with no split across venues in the first build (2, 4.1, 4.2, 4.7, 4.12). Reaches a chain by fresh deploy. Cards: #4168 (contracts), #4169 (keeper passes), #4170 (indexer and app), #4171 (venue list, admission and launch row).
**Related:** `LendingBalanceDesign.md` (the one lending balance), `StandardLendingClassesDesign.md` (turn-taking), `InstantMarketDesign.md`, `RateAuctionDesign.md`, `FlashLendingDesign.md`, `VaultOutflowPolicyDesign.md`, `AuditReadinessDesign.md`.
**Base:** read on main at `1e20e8ce66`.

**What this changes in an earlier rule.** The rule of 2026-11-19, "idle money leaves a vault only in a loan that returns in the same transaction", gains one exception: money its owner chose to hold in an outside venue. Nothing else changes. The platform still places no one's money anywhere by its own choice, holds no two users' funds together, and takes nothing from a venue.

## 1. The question

A lender's money that is set aside to lend earns nothing while it waits for a borrower. May the lender hold it somewhere that pays in the meantime, and still have it lent the moment a borrower comes?

The lender could do this by hand today: withdraw, place the money in a venue, watch for a borrower, bring it back, add it again. By then the borrower is served by someone else, and the lender has lost their place in line. The feature is that the lender's own vault holds the lender's own share of the venue, and a fill brings back exactly what the loan needs in the same transaction, before the loan opens. A loan is still paid from the lender's vault to the borrower's vault.

## 2. The rule

1. **The lender chooses, per lending asset.** Nothing is chosen for them and nothing is pre-selected. Off until chosen.
2. **The venue comes from a public list.** Each venue is admitted for one asset on one network by a governed, delayed step against published criteria. Several venues may be admitted for one asset, so the lender has a choice. A user never supplies a venue address.
2a. **One venue at a time.** A lender's lending balance in one asset is held in at most one venue at a time. Moving to another venue is one step. There is no split of one balance across venues in the first build.
3. **The lender's own vault holds the lender's own shares.** No contract of the platform holds two lenders' shares, and no figure of one lender's holding is ever read for another's fill.
4. **Only the lending balance may be placed.** Not free balance, not Ready balance, not collateral, not a reserve, not a posted offer's backing, not a bid's held funds.
5. **A fill brings back exactly what it needs, and measures it.** If the venue does not return that amount in that transaction, that lender's money is skipped with the reason stated. A fill is never made up from anyone else's money, and never from the platform's.
6. **What counts toward a fill is a stored figure, never a figure the venue reports at that moment.** It is what the lender placed, less a margin, and it only ever falls until the lender places more.
7. **Bringing money back is always open to the lender**: while the platform is paused, while the asset is paused, for a stopped or removed venue, and on a closing network.
8. **The platform takes nothing.** No fee on placing or bringing back, no referral code, no commission from any venue.
9. **Under its own master switch**, off in the contract until a deployment's configuration switches it on.

## 3. What exists today that this builds on

| Part | Where | Used for |
| --- | --- | --- |
| One lending balance per lender and asset, under one lien, with two writers | `LendingBalanceFacet`, `LibEncumbrance` (#3811) | The money that may be placed, and where it returns |
| The draw of a fill from that balance | `LibIntentFill.drawAndMaterialize`, `InstantTakeoverFacet` | The one place a fill asks for money, so the one place it is brought back |
| The vault's outcome-judged swap: measure, call out, measure, refuse on the result, with the allowance opened and closed inside the call | `VaipakamVaultImplementation.swapOut` (#3431) | Both movements. No new way out of a vault is added |
| A source that refuses is skipped and reported | `InstantMarketFacet.borrowInstant`, the standard class line's head check | What a fill does when a venue does not return |
| Standing instructions run by anyone, skipped with a reason and never reverting | `StandingInstructionFacet` (#3681) | The model for the lender's standing plan |
| The opening rule (network open, Terms current), the sanctions screen, the pauses | `LegalFacet.requireMayOpen`, `LibVaipakam` | Who may place |
| A reader of a share's rate on the standard share interface | `Erc4626RateReader` (#3683) | The same interface, already read by the platform |

## 4. Design

### 4.1 The venue list

A venue is a contract that follows the tokenized vault share standard (ERC-4626) over the lending asset. The list is per network: `(venue, asset)`, with the venue's settings.

**Admission** is a governed step through the timelock, the same delay as other risk settings. The proposal records, and the admission step checks what it can on the chain:

- The venue's underlying asset is exactly the lending asset (checked).
- The asset is one the instant market admits (checked): the same top-tier set a flash loan uses.
- Placing and bringing back are immediate: no queue, no waiting period, no lockup.
- No fee on entry or exit, or a fee the record names and the margin covers.
- Its shares do not rebase and carry no transfer hook.
- **Its code is fixed, or every change to it is scheduled on chain and waits.** A change counts as scheduled when the schedule on chain names the new implementation's address and its code hash. It may take effect no sooner than 3 days after the schedule is on chain on the venue's own network, and the venue has no faster path (an emergency role that can only pause or cancel is allowed; one that can install code at once is not). A schedule made on another network and carried across counts only where the venue's own network has no faster path. The rule covers every way the code can change: a proxy's implementation, a beacon, and modules or hooks the venue calls. The admission records whether the venue is a proxy, the implementation behind it, the path and the delay of a change, and every role on that path, because a check of the venue's own code does not see a change behind a proxy (4.4).
- **A venue that places into other markets** has the same rule for what it may place into: adding a market or raising a limit is scheduled on chain and waits as a code change does, or it cannot change at all. Moving money between the markets and within the limits it already has is its ordinary running, and the admission record says how it is done. **The code rule covers those markets too**, whether or not they are on the list: a withdrawal from the venue runs their code, so each one's code is fixed or its changes are scheduled and wait in the same way, and the admission records each one's path and delay as it does the venue's own. The admission records the set of markets the venue may place into, which must be known and bounded; it changes only by the scheduled step above. A venue whose set of markets cannot be read, or reads other than recorded, is marked "not counted" until it matches.
- **Settings that change what a withdrawal returns.** Any setting a venue's admin can change at once that alters what a withdrawal returns (an exit fee, a withdrawal limit) is bounded so that it stays within the lowest margin the venue has had since its admission, or it is scheduled and waits as a code change does. The lowest, not the current: a holding keeps the margin it was placed under (4.3), so raising the margin later protects only later placements. The same lowest margin is the bound when the venue counts again after a scheduled change; where the venue's new withdrawal terms take more than it, governance sets a haircut that covers the difference (4.3) in the same step, before the venue counts. That haircut is lowered later only through the timelock, as any haircut is. A pause of withdrawals is allowed: a return then fails and the source is skipped (4.5), and the pause is a watched event.
- Its total assets and its share supply are above a stated floor (checked at admission and again at each placement), so the first-placement price attack has no room.
- It has been reviewed by outside reviewers and has been live for a stated time with a clean record of honouring withdrawals.
- The measured gas of bringing money back from it is within the allowance of 5.

The criteria and each venue's record against them are published before the proposal's delay starts. The list of venues is published with them, each venue named factually.

**When a scheduled change is seen.** The keeper's watch (#4169) covers every change of 4.1: the code, a beacon or module, what a venue may place into, a setting that alters a withdrawal, and a pause of withdrawals. It reads each venue at most an hour apart and fails loudly: a missed or failed run alerts the operator, and a venue whose schedule cannot be read is marked "not counted" until it can. A change scheduled in a market a venue places into is a change of that venue, whether or not the market is on the list. On a scheduled change it alerts the operator at once, and **every lender holding in that venue, or in any venue that places into it, gets an alert naming the venue and when the change takes effect**, which the app also shows on the holding (8). Before the change can take effect the pauser stops the venue and marks it "not counted", so no fill ever runs or relies on what was not admitted. Holders bring their money back whenever they choose. After the change takes effect, the venue counts again only through the timelock, with the new implementation or market recorded and the venue's tests run again (4.12). The 3 days are the time for the watch, the pauser and the holders to act. They need not match the platform's own delay, because nothing the change does reaches a fill once the venue is not counted.

**Several venues for one asset.** Every venue that meets the criteria may be admitted at launch, each through its own timelock proposal and with its own low cap. Three limits keep the list bounded:

- **A venue appears once per asset** (checked): an entry that repeats a venue already listed for that asset is refused.
- **At most 8 venues per asset per network**, bounded in code, so the keeper's readings and every walk over the list stay bounded.
- **At most 8 venues per asset in one vault**, bounded in code: the venues a vault holds shares in for one asset, through its lending balance's holding, an offer's holding or a detached holding (`OutsideVenueOfferBackingDesign.md` 4.6), counting a venue that has since left the list. The count comes from the platform's own holding records, never from the vault's balance of a venue's shares, so shares an outsider sends to a vault never block a placement, and shares the owner has released are not counted. A placement that would make a ninth is refused by name until the owner brings one back. A holding that detaches stays in the venue it was in, so an offer's end never adds a venue and is never refused by this bound. Every walk over one vault's holdings (a recovery route, a lender's statement) is then bounded, however often venues join and leave the list.
- **A venue that places money into another venue on the list** says so in its admission record, and the list records the link. The share-of-venue bound counts only what the platform's lenders placed directly, so governance sets both caps with the combined amount in view. **A step that protects a fill passes along the link.** Marking a venue "not counted" (for a scheduled change, a schedule that cannot be read, or by the pauser's choice) marks every listed venue recorded as placing into it "not counted" in the same step, A stop set by the pauser or the admin, or caused by a fall in a venue's reading (4.8), stops them too. A stop caused only by a rise of the share price stays with that venue and is not passed along, since a rise can be bought with a gift (4.8). A venue stopped or marked "not counted" through the link resumes or counts again only through its own timelock step, and only once every listed venue it places into does.

**Settings of a venue**, each bounded in code:

| Setting | Meaning | Bound |
| --- | --- | --- |
| Cap | The most that all lenders together may have counted in the venue | Any figure; lowering it never cuts a holding |
| Share of the venue | A placement is refused where the platform's lenders together would pass this share of the venue's total assets. The figure for all lenders together is a counter: it holds no funds and is never read for one lender's fill | At most 20% |
| Margin | Taken off a placement to get the figure that counts (4.3) | 0.1% to 5%, default 0.5% |
| Smallest placement | Below it a placement is refused | Above zero |
| Return gas | The gas a return at a fill is handed (5) | At most 600,000 |
| Rise bound | The most the share price may rise in a day between two readings (4.8) | 0.01% to 2% |
| Haircut | A share taken off every counted figure in the venue (4.3). Raised at once by the pauser or the admin; lowered through the timelock | 0% to 100%, default 0% |
| Returns in a transaction, and sources in a transaction that has a return | The bounds of 4.5, set per network from the gas suite (5) | At least 1 each |

**Tightening is immediate, loosening is delayed.**

- **Stop** (the pauser or the admin, at once): no new placement. Everything else goes on.
- **Not counted** (the pauser or the admin, at once): holdings in the venue count for nothing at a fill, and no return is attempted. Bringing back and releasing stay open.
- **Haircut** (the pauser or the admin, at once): every counted figure in the venue is read less the stated share. It is the same power as "not counted" in a finer step, for a venue that has lost part of its value.
- **Remove** (the admin, at once): both of the above, and the venue leaves the list.
- **Resume, count again, re-admit, raise a cap, lower a margin or lower a haircut**: through the timelock. The one exception is a stop caused only by a rise of the share price, which lifts by itself (4.8).

The platform can never stop a lender from bringing money back, and has no step that could.

### 4.2 What a lender can do

All steps are the owner's own, or a signer's where the account has signers.

| Step | What it does |
| --- | --- |
| Place | Moves an amount of the lender's lending balance into an admitted venue. The vault receives the shares. |
| Bring back | Turns shares back into the asset, into the lender's vault, into the lending balance it came from. Any amount, at any time. |
| Move | Brings the whole holding back from its venue and places the amount the lender states in another venue, in one transaction. What is not placed stays in the lending balance. If any part is refused (a short bring back, or a placement the new venue or the opening rule refuses), the whole Move reverts and nothing changes: the holding stays where it was, and bringing it back or releasing it stays open. |
| Release the shares | Takes shares out of the holding and leaves them in the vault as the owner's free balance of the share token. From there the owner's ordinary withdrawal applies. This is the way out when a venue does not honour withdrawals. |
| Set or clear a standing plan | 4.7. |

- **One venue at a time.** A lending balance in one asset has at most one holding, in one venue. A placement into a second venue while a holding in another is open is refused by name; Move is the way to switch. Where the old venue does not return, the lender releases the shares first: the holding is then zero, and a placement in another venue is open.
- **Placing is an opening step.** It asks the opening rule (the network is open and the Terms are current), the sanctions screen for the owner and the caller, the platform's pause, the asset's pause, and a lock on the account. It is refused while the screen cannot be read. A lock on the account also ends the standing plan (4.7).
- **Bringing back and releasing ask none of those.** A flagged owner's money still returns to the vault, where the rules for a flagged wallet hold it.
- The choice is per lending asset, not per slot, because a slot holds no money (#3811).

### 4.3 The record of a holding

Per owner and asset the platform keeps one holding: its venue and three figures:

- **Shares**: the shares of this holding in the owner's vault, as measured when they arrived.
- **Placed**: the amount that went in, for the owner's own record.
- **Counted**: what a fill may rely on.

Rules:

1. **At a placement,** counted rises by the amount placed less the venue's margin in force. A holding keeps the margin it was placed under; a later change of the margin applies to later placements only.
2. **Counted never rises in any other way.** What the venue earns is the lender's, and it is in the shares, but it is not counted until it is brought back.
3. **When shares leave** (a return for a fill, a bring back, a release), placed and counted fall in the proportion of the shares that left, rounded so that what remains is never overstated.
4. **Nothing an outsider can do lowers a counted figure.** There is no step, open to anyone, that marks a holding down from a reading: a share price can be moved for one transaction, and a reading taken then, or two taken a while apart, would prove nothing about a lasting loss. A venue that has really lost value is handled in three ways, none of which an outsider controls:
   - the venue's **haircut**, set at once by the pauser or the admin, lowers what every holding in it counts for;
   - a return at a fill is **measured**, so a holding that cannot give its counted figure is skipped, and the shares that leave are capped at the holding (4.4), so no more is ever drawn than the holding has;
   - the lender's own bring back writes the measured result.
5. **Fillable** is the lender's lending balance plus, where the lender's holding in that asset is in a venue not marked "not counted", its counted figure less the venue's haircut. It is computed from stored figures only.

The margin exists because a venue's exit can round, charge a named fee, or return slightly less than a preview says. With it, a holding whose venue is sound always covers its counted figure.

### 4.4 How the money moves

No new way out of a vault is added. Both movements use the vault's existing outcome-judged swap, with a small adapter that speaks the share standard:

- **The adapter** is one contract per network, with no owner, no settings and no storage. It takes the venue's address from the platform (which takes it from the list) and never from a user. **It keeps nothing**: before each call returns, any asset or share left in it goes back to the vault, and any allowance it gave the venue is set back to zero. So a venue that pulls less than the amount on a placement leaves nothing behind, and the vault books what it measured as spent.
- **Placing**: the vault opens an exact allowance of the asset to the adapter, the adapter makes the standard's `deposit` with the vault as receiver, and the vault closes the allowance. The vault measures what it spent and the shares that arrived. It refuses an outcome where it spent more than the amount, or received fewer shares than the floor the platform computed from the venue's last stored reading.
- **Bringing back**: the vault opens an allowance to the adapter of no more than that holding's shares, the adapter makes the standard's `withdraw` (an exact amount of the asset) or `redeem` (an exact number of shares) with the vault as owner and receiver, and the vault closes the allowance. The vault measures the shares that left and the asset that arrived, and refuses an outcome below the amount asked.
- **Shares out are capped at the holding.** The shares that leave at a return or a bring back are measured, and the movement is refused where they are more than the holding's shares. A vault may also hold shares of the same venue that its owner released (4.2), which are the owner's free balance; no return and no bring back ever spends those.
- **Booking**: the platform takes the amount off the record before the venue is called, and writes the measured result after. The figure booked is always the measured one.
- **One record per movement** (4.11).
- **The code check.** A placement checks that the venue's code is the code that was admitted, and that its total assets and supply are above the floor; a venue whose code changed is stopped by that check. A return at a fill makes the same code check before it calls the venue, and a mismatch skips that source: a fill never runs venue code that differs from what was admitted. The check does not see a change behind a proxy, so for a venue that is a proxy the recorded implementation is checked as well where the proxy exposes it by the standard slot, a keeper pass watches for a scheduled upgrade and alerts (#4169), and the pauser marks the venue "not counted" before the upgrade takes effect.

Every step runs under the Diamond's one reentrancy guard, so a call back into the platform from a venue during a movement is refused.

### 4.5 At a fill

There is one place where a fill asks a lender's balance for money. Today it reads "take the amount from the lending balance, or refuse". It becomes:

1. If the lending balance covers the amount, nothing else happens. A lender with no holding pays no more gas than today.
2. Otherwise the shortfall is brought back from the lender's one holding in that asset, asked for no more than its counted figure and handed no more than its venue's return gas. A source makes at most one return.
   - **Before each return the fill checks the gas it has left.** Where less remains than the venue's return gas plus the cost of finishing the fill, the whole call reverts with a named error and no source is skipped. Otherwise whoever sends the transaction could choose which lender is passed over by setting the gas, and in a class line could spend a head's looks at will. A skip is only ever the venue's own answer with its full return gas in hand.
   - **The fill's prices are read first.** The one price read per asset of the transaction (#3987) is taken before the first venue call, so venue code cannot move a price the fill reads afterwards. The liquidity probe still reads live state, which is why admission requires fixed or delayed venue code.
3. If the shortfall arrived in full, measured, it joins the lending balance and the fill goes on exactly as today.
4. If it did not, the draw is refused by name, naming the lender, the asset, the venue and the shortfall. Nothing of the attempt stays: the vault's own check undoes a short return.

What a refused draw means depends on the route, and is what each route already does with a source that refuses:

| Route | A venue that does not return |
| --- | --- |
| Instant borrow, several sources | That source is skipped and reported; the borrow goes on with the others, and reverts only below the borrower's stated least |
| A keeper's fill of one slot, a takeover | The call is refused by name |
| A standard class line | The head is passed over, which uses one of the fill's three looks. It is **not** removed from the line (6) |
| A slot's bid in a rate auction | The bid is not placed. A bid already placed holds its funds in the vault and needs nothing from a venue |

- **The fill is never made smaller to fit what is in the vault.** A source whose venue does not return is skipped whole.
- **Returns in one transaction are bounded** per network from measured gas (5), by two figures: how many returns a transaction may make, and how many sources a transaction that makes a return may fill. A source outside either bound is skipped with that reason, so the app and the keeper order sources accordingly. On the networks with the smallest transaction limit both start at 1: a borrow that needs money back from a venue is a borrow from one source there.
- **Previews say so.** Every preview that sizes a fill reads fillable from stored figures, calls no venue, and marks a source whose fill needs money back from a venue, so a borrower sees which part of a quote depends on a venue answering.

### 4.6 What counts where

| Reader | Uses |
| --- | --- |
| A fill's sizing, the instant borrow preview, the match preview | Fillable |
| A standard class line: the smallest amount to join and to stay | Fillable |
| The keeper feed's listing floor | Fillable |
| The ledger's Available figure | Fillable in place of the balance |
| The ledger's Set aside figure | The lending balances, as today. A new figure, **Held outside**, states the sum of counted per asset |
| A flash loan | The lending balance only (4.10) |
| The owner's withdrawal | The lending balance only. To withdraw money held outside, bring it back first |

- **Waiting time and place in line.** Placing, bringing back and a return for a fill do not change a lender's waiting time or their place in a class line. The money was set aside to lend throughout.
- A lender at exactly a class's smallest amount who places everything falls below it by the margin. The app says so before the placement.

### 4.7 The standing plan

Without a plan, money that comes back from a repaid loan waits in the vault until the lender places it again by hand.

- A lender may set, per asset, **a plan**: one venue and an amount to keep in the vault. Setting a plan whose venue differs from an open holding's venue is refused by name; the owner moves the holding first.
- **Anyone may run it** (`runVenuePlan(owner, asset)`): it places what the lending balance holds above the kept amount, in the plan's venue. It runs at most once an hour for one lender and asset, and only when there is at least a venue's smallest placement to place.
- **A run that cannot go ahead is skipped with a reason and never reverts**: the venue is stopped, not counted or removed, a cap is reached, the owner is flagged, the Terms are not current, the platform or the asset is paused.
- **A lock on the account ends the plan**, as it ends priced settings. A lock usually means a key is suspected, and a plan set by that key must not start again by itself when the lock lifts. The owner sets it again.
- **The plan never moves money between venues, never changes its venue and never brings money back.** Only the owner does that.
- **It never runs inside a repayment, a claim or any close-out.** No step that ends a loan calls a venue. Money returns to the vault, and the plan is a separate transaction that the keeper sends.
- On a protected account, setting a plan or changing it so that more can be placed waits the account's own delay. Clearing it is immediate.

### 4.8 Readings, and when a venue stops by itself

- `readVenue(venue)` stores the venue's price of one share and the time, at most once every 15 minutes. Anyone may call it; a keeper pass does.
- **A reading below the last one, or above it by more than the rise bound for the time passed, stops the venue** for new placements, at once. A fall is a loss or a fault. A rise that large is not interest. Stopping takes nothing from a lender and changes no counted figure, so one reading is enough for it.
- **A reading does nothing else.** It is used for the floor of shares at a placement and for this stop. No counted figure is lowered from a reading (4.3), because a reading can be produced by whoever moves the share price for one transaction, however many readings are asked for and however far apart.
- **A stop caused only by a rise lifts by itself** after two readings in a row inside the band. A rise can be bought with a gift to the venue, so a lift through the timelock would hand anyone a cheap way to keep a venue stopped.
- **A fall also stops the venues that place into it.** A stop caused by a fall stops, at once, every listed venue recorded as placing into the one that fell (4.1), whatever their own readings say. Marking the fallen venue "not counted" marks them "not counted" too (4.1).
- **A stop caused by a fall is lifted through the timelock.** The keeper alerts the operator on it, and the pauser decides whether the venue needs a haircut or "not counted".

### 4.9 Conditions

| Step | Paused | Asset paused | Owner or caller flagged | Screen cannot be read | Terms not current | Account locked | Closing network |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Place, and a run of the plan | Refused | Refused | Refused | Refused | Refused | Refused | Refused |
| Bring back | Open | Open | Open: it stays in the vault | Open | Open | Open | Open |
| Release the shares | Open | Open | Open: the withdrawal that follows has its own rules | Open | Open | Open | Open |
| A return at a fill | As the fill | As the fill | As the fill | As the fill | As the fill | As the fill | As the fill |
| A reading | Open | Open | Open | Open | Open | Open | Open |
| Set or loosen a plan | Refused | Open | Refused | Refused | Refused | Refused, and the lock ends a plan in place | Refused |
| Clear a plan | Open | Open | Open | Open | Open | Open | Open |

### 4.10 Flash lending

- Money held outside is not in the vault, so it cannot be lent for one transaction. `maxFlashLoan` and the flash walk read the lending balance only, as today.
- The flash path never calls a venue and never brings money back.
- A flash loan lasts one transaction. Inside it, the Diamond's entry lock refuses every step of this design to the flash borrower's own calls, and the vault's swap refuses while a flash is running on that vault. No flash loan stands in the way of another transaction: a bring back and a release in any other transaction are open as always, also for a lender whose vault lent in a flash loan a moment before.
- A lender who places money outside therefore lends less for one transaction. The app shows both figures side by side where the lender chooses.

### 4.11 Records and reads

- **One event for each movement**: the owner, the asset, the venue, the kind (placed, brought back, returned for a fill, released), the amount of the asset measured, the shares, the figures after, and the loan or fill it belongs to.
- One event each for a plan set, cleared and skipped (with its reason), for a reading, and for every change to the list or to a venue's settings (with who and why).
- Views: a holding's three figures; a lender's holdings; the list with each venue's settings, state and last reading; fillable. A display view may ask the venue what the shares would fetch now. It is marked as an estimate, and no rule reads it.

### 4.12 Several venues, and what each one costs

One venue per lending balance keeps everything a fill does as it was designed for one venue: a source makes at most one return, the record is one holding per owner and asset, and the gas bounds of 5 hold as measured. Several venues for one asset add no code. The holding host, the list, the adapter and the return are the same for every venue, and a fill asks only the venue of the source it fills, so the number of venues on the list changes nothing a fill reads or pays.

What each venue added does cost, per network:

| Part | Cost per venue | Who |
| --- | --- | --- |
| The admission record | The published record against each criterion of 4.1: outside reviews, time live and its withdrawal record, proxy, implementation and upgrade delay, its fee and rounding against the margin, the supply floor, and the measured return gas on a fork of the network. Then one timelock proposal and one settings row. Estimate: one to two days of governance work | Governance (#4171) |
| The watch | Read off chain at most an hour apart; a missed or failed run alerts the operator. A scheduled change alerts every holder in the venue | Keeper (#4169), with the alert through the user notices |
| Readings | One `readVenue` when due: every 15 minutes for a venue with holdings, hourly for one without. Estimate 50,000 to 120,000 gas a reading, by the venue's own cost; at the 15-minute pace, at most 96 a day. Small on the rollups; on Ethereum it is the line to watch, and the keeper's pace there is a setting | Keeper (#4169) |
| Failed-return alerts | One alert stream per venue | Keeper (#4169) |
| Tests | A fork test per venue: place, bring back, a return at a fill within its return gas, an exit at the margin's edge; and its gas-suite row, from which its return gas is set. Repeated when the venue's implementation changes | Contracts (#4168), governance runs it for admission |
| The app and the indexer | A list row with the venue's own rate source and time, its terms link, and a check of its brand rules before its name or any logo appears | Indexer and app (#4170) |
| Operations | The pauser's runbook names each venue's stop, haircut and "not counted" steps | Governance |

**Not per venue:** the contracts, the audit scope (one standard interface, one adapter), a fill's gas and reads, and the lender's record.

## 5. Gas

Estimates from today's measured figures. The gas suite measures them before the bound of any network is set, and the bound follows the measurement.

- **A fill that needs nothing from a venue costs what it costs today**, plus one comparison. A source makes at most one return (one venue per lending balance), however many venues the list holds.
- **A return at a fill** costs the platform's own part, about 100,000 to 130,000 gas (the call to the host, the vault's swap with its four balance reads and two allowances, the adapter, the two record writes and the event), plus the venue's own withdrawal. A simple lending venue withdraws for about 150,000 to 300,000; a venue that spreads money over several markets costs more. Admission requires a measured return within the venue's return gas, which is at most 600,000.
- **Against the budgets.** The gas rule is the suite's own: the measured cost of the route, plus the 500,000 of one price read kept in hand, must be within 80% of the smallest transaction limit, which is 13,421,772 on the networks with a limit of 16,777,216. A return adds its full return gas, because the fill must hold it in hand before the call (4.5), plus the platform's own part.
  - **Two sources:** 12,621,000 + 500,000 leaves about 300,000. No return fits, at any admissible venue.
  - **One source:** 7,047,000 + 500,000 + one return at the largest return gas (600,000 + about 130,000) is about 8.28 million. It fits, and so would more than one.
  - So on those networks a transaction that makes a return fills **one source**, and the bound on returns starts at 1 until the suite has measured more. Where the limit is 32 million, two sources with a return each fit, and both bounds are set from measurement.
  - The gas check script gains this rule beside the one it has, so a budget change that breaks it fails the check. The source cap of 2 per transaction is unchanged for a borrow that needs no return.
- **A keeper's fill of one slot** is budgeted at 5.6 million; with a return it stays under 6.4 million.
- **Placing and bringing back by the owner** are single movements: about 250,000 to 450,000 each with the venue's own cost.
- New gas-suite rows: an instant borrow with one return, a slot fill with one return, a return that fails early (venue not counted), a return that fails at the venue, a placement, a bring back, a plan run.

## 6. What can go wrong, and what is done about it

| Case | Answer |
| --- | --- |
| The venue loses money | The loss is the lender's, as stated when they chose. The pauser sets the venue's haircut or marks it "not counted", and every return is measured; nothing is made up by the platform or by another lender |
| The venue cannot pay at the moment of a fill (fully lent out, paused, faulty) | That lender's money is skipped for that fill. The lender keeps their place in a class line |
| Someone empties the venue's liquid funds for one transaction to make a lender's return fail | The lender is passed over for that one fill and keeps their place. This cannot be prevented from the platform's side, because the venue's liquidity is not the platform's. It is stated to the lender as a risk. It is the reason a failed return never removes anyone from a line: a removal would be something an outsider could cause |
| A venue fails for days, and its lenders sit at the head of a class line using up the three looks | The pauser marks the venue "not counted". Its lenders then fall below the class's smallest amount where the vault part does not cover it, and leave the line by the ordinary ground. A keeper alert fires on repeated failed returns from one venue |
| A share price pushed up by a gift to the venue | Nothing counts above what was placed, so no fill relies on it. A large rise stops new placements, and that stop lifts by itself after two readings inside the band |
| The first-placement price attack | A venue below the supply floor is not admitted and takes no placement; every placement has a floor of shares; a placement that gives no shares is refused |
| A venue's code is replaced | A placement and a return at a fill check the code admitted; a mismatch refuses the placement and skips the return. A change behind a proxy is watched by a keeper pass in the venue's own delay, and the pauser marks the venue "not counted" before it takes effect |
| The sender of a fill gives too little gas so that a venue's return fails | The fill checks the gas in hand before each return and reverts whole where it is short. Nobody is skipped by a sender's choice of gas |
| A share price pushed down for one transaction and stored as a reading, once or again and again | The venue stops for new placements, which harms no holding. No reading lowers a counted figure, so nobody is pushed under a class's smallest amount this way |
| A venue that calls back into the platform | Refused by the reentrancy guard. The record is written from measured balances after the call |
| Fills keep being sized against a venue that has lost value, until the pauser acts | Each such fill is skipped on the measured return and costs the sender a look, never a lender's money. The keeper alerts on a fall and on repeated failed returns |
| Bringing back adds the venue's earnings to the lending balance without the lender going to the back of a line | True, and bounded by what the venue earned on that lender's own money. Stated |
| The platform's lenders together are too large a part of a venue | The share-of-venue bound refuses the placement |
| Several venues for one asset | A fill asks only the venue of the source it fills, so one venue failing never touches a lender in another. Each venue has its own cap, haircut, stop and readings |
| A venue that places money into another venue on the list | Its admission record says so, the list records the link, and governance sets both caps with the combined amount in view. A fall reading on the inner venue stops it and every venue recorded as placing into it (4.8), and marking it "not counted" marks them too; an outer venue counts again only once the inner one does. A change of what a venue may place into, and a change of the code of any market it places into, listed or not, waits as a code change does and is watched (4.1) |
| A venue whose code or markets change under its own governance | The change must be scheduled on chain at least 3 days ahead, naming the new code's address and hash, with no faster path (4.1). The watch alerts the operator and every holder, the pauser stops the venue and marks it not counted before it takes effect, and it counts again only through the timelock after its tests run again |
| A venue's admin raises an exit fee or lowers a withdrawal limit at once | Admission requires such a setting to stay within the margin or to wait like code (4.1). A pause of withdrawals makes returns fail, so those sources are skipped, and the watch alerts |
| The watch itself stops or cannot read a venue | A missed or failed run alerts the operator, and a venue whose schedule cannot be read is marked not counted until it can |
| More venues to watch | The list is bounded at 8 per asset per network. Each venue has its own readings, upgrade watch and alerts (4.12) |

**What stays true.** After any sequence of placements, returns, bring backs and releases: each vault's shares of a venue are at least the sum of its holdings' shares; no holding's counted figure is above what was placed in it; nothing rests in the Diamond or in the adapter; no counted figure points at shares the vault no longer holds, whatever route they left by (13); and no lender's holding changed in a transaction that was not that lender's own step, that lender's own fill, or a run of that lender's own plan.

## 7. Size, time, who builds, and the switch

- **Size (estimate).** About 1,250 lines of contract (one venue per lending balance takes the split across venues and its order out): the holding facet with its internal return, the list and settings facet, one library, the adapter, storage, and the changes at the draw, the previews, the ledger and the feed. That is about 2.4% on top of the phase 1 scope. No change to the vault's code.
- **Time (estimate).** Two to three weeks for the contracts with their tests and review rounds. The keeper passes, the indexer and the app run beside it.
- **The baseline tag.** By itself this feature adds two to three builder-weeks before the tag. The owner's decision of the same day that floating-rate loans are not adopted for now takes more than that out of the same builders' queue (the floating loan core, its Auto-lend part, make room and notice to leave), so the estimate for the tag stays at early to mid February 2027.
- **Who builds.** The contracts: the Auto-lend builder, who owns the lending balance and the slot fill. The two keeper passes: the keeper builder. The lender's screens and the holdings in the statement: the indexer and app builder. The published criteria, the admission proposals and the launch row: governance.
- **The switch.** Recommended: **on at mainnet**, with the contract's own default off so a deployment that misses its configuration fails closed, and a row in the launch check. The switch alone does nothing: a network offers the choice only where a venue has been admitted through the timelock against the published criteria. Every venue that meets the criteria may be admitted, each with a low cap that governance raises. On a testnet the list holds a plain test venue over a test asset, named as a test venue.

## 8. What the app must say

These are rules for the app and the user guide, part of the definition of done of #4170.

1. Name the venue where the lender chooses, link its own terms, and say: the money will be held in that venue under the venue's own terms, and the platform does not run or control it.
2. Show the venue's rate only as the venue's own figure, with its source and the time it was read. Never as the platform's rate, and never as a promise.
3. State four risks plainly, before the choice: the venue can lose money; withdrawals can stop when it is fully lent out or paused; the lender's money is then passed over until it can come back; the platform makes up no loss.
4. Show, for each holding: the shares, what was placed, what counts toward a fill, and what the shares would fetch now, marked as an estimate with its time.
5. Show what the choice costs: the margin, and the smaller amount available for a loan of one transaction.
6. Venues are named factually and never as partners. No venue's logo without its brand rules allowing it.
7. Nothing is pre-selected: no venue and no plan.
8. The lender's copy never says "deposit", "yield" or "pool". It says where the money is held, under whose terms, and what was received.
9. **The list of venues for an asset** shows every admitted venue as facts: its name, its rate as its own figure with source and time, its terms link, the four risks, and the room left under its cap. It is in a neutral order (by name), and the lender may sort by a column. No venue is marked best, recommended or default, and none is put first by the platform's choice.
10. A lender with an open holding is offered Move, not a second placement, and the app says that a lending balance uses one venue at a time.
11. **A scheduled change of a venue, or of a market it places into,** shows on every holding in that venue, naming the change and when it takes effect, with Bring back offered beside it. The lender also gets it as an alert.

## 9. Statements

Drafted for the owner's approval, as text, in the specification drafts. In summary:

- **The platform's rule on outside venues** gains a second exception beside the loan of one transaction: an amount set aside to lend that its owner chose to hold in a venue from the published list, as the owner's own shares in the owner's own vault.
- **The principle that no user's funds rest with another's** gains a line under what it does not say: inside a venue the owner chose, the venue holds the money as the venue's terms say, and on the platform the shares stay in the owner's own vault.
- **New vault statements**: what may be placed; the two movements and their measured outcome; that bringing back is always open; the record of each movement.
- **Lending statements owed with that domain**: counted and fillable; the draw and the skip; that a failed return never removes a lender from a line; the plan and its skips; the venue list, its settings and who may change each.

## 10. Tests

1. A placement: the vault's asset falls by the amount, the shares arrive, the three figures are written from measured values, and the lending balance falls by the amount.
2. A placement that would give no shares, one below the smallest placement, one above the cap, one above the share-of-venue bound, one into a stopped venue, one into a venue whose code changed: each refused by name.
3. A gift to the venue before a lender's first placement does not lower what that lender's shares are worth below the floor, or the placement is refused.
4. A fill whose balance covers it makes no call to a venue.
5. A fill with a shortfall brings back exactly the shortfall, measured, and opens the loan; the holding's figures fall in proportion.
6. A venue that reverts on withdrawal, one that returns short, one that charges a fee on exit, one that uses up its full return gas: the source is skipped with the reason, and no state of the attempt remains. A fill sent with too little gas for a return reverts with a named error, and no source is skipped.
7. The share price falls between a placement and a fill: the return fails or succeeds on the measured result alone, and never more shares leave than the holding has. A haircut set by the pauser lowers fillable for every holding in the venue at once and writes to no holding; lowering it needs the timelock.
8. Two lenders in one venue: a fill, a failed return and a bring back of one never change the other's shares or figures.
9. A venue that calls back into the platform during a placement and during a return: refused.
10. A flash loan sized against a lender with money held outside lends the vault part only; `maxFlashLoan` counts the vault part only; no venue is called on the flash path; every step of this design is refused while a flash loan is open.
11. A class line whose head has its money in a venue that does not return: the head is passed over, keeps its place, and the next member is filled.
12. A venue marked "not counted": its lenders' fillable falls, no return is attempted, a member below the class's smallest amount leaves the line by the ordinary ground, and bringing back still works.
13. Bringing back works while the platform is paused, while the asset is paused, for a flagged owner, for a stopped venue, for a removed venue and on a closing network.
14. Releasing the shares lowers the holding in proportion and leaves the shares as the owner's free balance.
15. A plan run places what is above the kept amount in the plan's one venue; a second run within the hour is skipped; each skip reason is reached, including a plan's venue that is stopped, not counted or removed; a run never reverts. A plan whose venue differs from an open holding's venue is refused.
16. A reading below the last one stops the venue; a rise above the bound stops it; a rise within the bound does not. No reading, and no sequence of readings, changes any counted figure, and no step open to anyone lowers one. A stop caused by a rise lifts after two readings inside the band; one caused by a fall does not.
17. The two bounds: on a network where both are 1, a second source after a return, and a source needing a return after another source was filled, are each skipped with that reason; a borrow from one source with one return fills.
18. The balance statement of section 6 holds after a random sequence of every step.
19. The gas rows of section 5, each within its budget.
20. A return and a bring back never spend released shares of the same venue held in the same vault: the shares out are at most the holding's, and a venue that would take more is refused.
21. A venue whose `deposit` pulls less than the amount leaves nothing in the adapter and no allowance from it, and the vault books the measured spend.
22. A venue whose code differs from the code admitted is skipped at a fill and refused at a placement.
23. Each recovery route of a secured vault that moves shares out of the vault leaves the holding at zero for those shares.
24. A lock on the account ends the plan; after the lock lifts no run places anything until the owner sets a plan again.
25. A bring back and a release succeed in the transaction after a flash loan that drew from the same vault.
26. One venue at a time: a placement into a second venue while a holding is open is refused by name. Move brings the whole holding back and places the stated amount in the new venue in one transaction, and a short bring back reverts the whole Move. After a release of the shares, a placement in another venue is open.
27. Two venues for one asset, one lender in each: a fill of one lender asks only that lender's venue, and a failed return from one venue never touches the other lender.
28. The list: an entry that repeats a venue already listed for the asset is refused, and so is a ninth venue for one asset on the list.
29. A refused Move (a short bring back, a stopped, capped or not counted new venue, a placement the opening rule refuses) leaves the holding exactly as it was, and a bring back and a release of it both succeed in the next transaction.
30. A venue recorded as placing into another listed venue: a fall reading on the inner venue, or a stop the pauser sets on it, stops both for new placements, and the outer one resumes only through its own timelock step once the inner one has; a rise on the inner venue stops only the inner one, and its stop lifts by itself as in 4.8.
31. A venue whose scheduled change takes effect while it is not counted: no fill calls it, a bring back and a release work, and it counts again only after the timelock step.
32. The keeper's watch (#4169), on a fork or a test venue: a scheduled upgrade, beacon change, market change and withdrawal-setting change each raise the operator alert and an alert to every holder in the venue, naming the venue and the time; a missed run and a schedule that cannot be read each alert the operator, and the unreadable venue is marked not counted.
33. The app (#4170): a holding in a venue with a scheduled change shows it with its time and offers Bring back.
34. A venue whose set of markets reads other than recorded, or cannot be read, is marked not counted until it matches. A venue placing into a market whose change is scheduled, listed or not: the watch alerts the operator and the holders of that venue, and the venue is marked not counted before the change lands. Marking a listed inner venue not counted marks every listed venue placing into it not counted in the same step, and an outer venue counts again only once the inner one does.
35. A withdrawal setting raised within the current margin but above the lowest margin the venue has had since admission is outside the bound; at a count-again step, new withdrawal terms above that lowest margin need a covering haircut set in the same step.
36. A vault holding in 8 venues for one asset, one of them removed from the list: a placement into a ninth is refused by name; shares of a ninth venue sent to the vault by an outsider, and shares the owner released, do not count toward the 8; an offer's end that detaches its holding is never refused; after the owner brings back the removed venue's holding, a placement into a new venue is open.

## 11. Alternatives considered

1. **A later phase with its own review.** The first recommendation made to the owner. He decided phase 1: phase 2 is for the token only.
2. **One integration written for each venue**, including balances that grow by themselves. Each is a separate piece of code to review, and vaults refuse tokens whose balance changes by itself. One standard interface is reviewed once, and a venue is then a list entry.
3. **A contract of the platform that holds every lender's shares** and keeps a ledger of who owns what. Cheaper in gas. Refused: it holds users' funds together on the platform.
4. **A new entry on the vault for venue calls.** Refused in favour of the existing outcome-judged swap with an adapter: the vault's code does not change, and the vault already checks exactly what is needed, what it spent and what arrived.
5. **Count a holding by what the venue says it is worth at the fill.** Refused: a venue's figure can be moved inside one transaction, and no preview or view that feeds a decision should run a venue's code.
5a. **A mark down from readings that anyone may run**, on one low reading or on two a window apart. Refused: each reading can be produced by moving the share price for one transaction, so no number of them proves a lasting loss, and the step would let an outsider lower another lender's figure. The pauser's haircut and the measured return do the same work without it.
6. **Remove a lender from a class line when their venue does not return.** Refused: an outsider can make a venue fail for one transaction, so it would be a way to push others out of a line.
7. **Fill the part that is in the vault when the venue fails.** Refused: the source is skipped whole, so a fill is always what its preview said or nothing.
8. **Place returning money again inside the repayment.** Refused: a venue's code would run inside a close-out, and the repayer would pay its gas.
9. **Cover a posted lender offer's backing as well.** Not in the first build (owner, 2026-12-02): each posted offer has its own lien, and its accept path sits in a facet with no room left. A lender who wants this lends through a slot, which serves the same borrowers.
10. **Take a referral fee or a share of what the venue pays.** Refused: the platform would then earn from where a user's money is held.
11. **Let the lender name any venue.** Refused: a user-supplied address is a call to unknown code from inside a fill.
12. **At most one venue per asset per network at launch** (the earlier recommendation). Replaced by the owner's decision of 2026-12-13: more venues give lenders a choice. Each venue adds the costs of 4.12, not code.
13. **Split one lending balance across several venues** (the earlier design allowed two, with a plan stating each part). Not in the first build (owner, 2026-12-13): a source would make more than one return, a fill would need an order across venues, and the record would hold several holdings per asset. A lender switches venue with Move.

## 12. Recommendation

Build it as designed: one standard interface, the lender's own shares in the lender's own vault, a stored counted figure with a margin, the return at the one draw with a skip on failure, and a standing plan run by a keeper. Switch it on at mainnet with every venue that meets the published criteria, several for one asset where they qualify, each admitted through the timelock with its own low cap, and one venue at a time for each lending balance.

## 13. Settled with the security review, and what stays open

1. **Recovery routes of a secured vault (settled).** A holding is treated as the lending balance it came from: it is brought back first, and where the venue does not return it the shares move with the vault's other assets. Whatever the route, the holding record ends at zero for any shares that leave the vault, so a counted figure never points at shares the vault no longer holds. Each route is tested (test 23). The wording goes into the vault's recovery statements before the contracts merge.
2. **A lock on the account (settled).** A lock ends the plan (4.7).
3. **Posted offers** (alternative 9) stay out of the first build. If the owner wants them covered later, it is a separate card.
4. **Several venues (settled 2026-12-13).** The security conditions were read against several venues for one asset. Each was already per venue or per movement, and none assumed a single venue. Two follow from the change and are built in: the bounds of 8 venues per asset, on the list and in one vault (a venue that has left the list still counted in the vault's), keep every walk over the list and over a vault's holdings bounded, including a recovery route's, with the detached holdings of `OutsideVenueOfferBackingDesign.md` kept one per owner, asset and venue (its 4.6); and a venue that places into another listed venue is named in its admission record (4.1). One venue per lending balance removes the case of several returns from one source. The same review added that a change of what a venue may place into waits like a code change and is watched, that a fall in an inner venue stops the venues placing into it (4.1, 4.8), and that a refused Move leaves bringing back and releasing open (4.2; tests 29 to 31). A venue whose code changes under its own governance needs the change scheduled on chain at least 3 days ahead, naming the new code's address and hash, with no faster path, in place of a delay as long as the platform's own (4.1). With that rule the review added: an alert to every holder of a venue with a scheduled change, shown on the holding; a watch at most an hour apart that fails loudly and marks a venue it cannot read not counted; the rule covering beacons, modules and settings that change what a withdrawal returns; and a withdrawal pause as a watched event (4.1, 8; tests 32, 33). Review of the design added three more (4.1; tests 34 to 36): the code rule and the watch cover the markets a venue places into, listed or not, and "not counted" passes along a recorded link; settings that change what a withdrawal returns are bounded by the lowest margin the venue has had, since older holdings keep theirs; and the vault's own bound of 8 venues per asset counts venues that have left the list. The review then added that the set of inner markets is recorded and bounded, and a venue whose set cannot be read or differs is not counted; that a covering haircut, like any, is lowered only through the timelock; and that the vault's count comes from the platform's holding records, never from share balances, so sent or released shares do not count.
