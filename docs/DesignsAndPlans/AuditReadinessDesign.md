# Audit readiness: the phase 1 scope, the change table and the audit pack

**Status:** design for the builders. The owner approved the three decisions on 2026-11-30. Design first, no code yet. Everything here feeds the refactor pass (#3926) and is built with it.
**Related:** `RefactorRulesDesign.md` (the order that settles a conflict between goals is its section 2, items 4 to 6), `CanonicalSpecDesign.md`, `VaultCentralImplementationDesign.md` (the vault code switch), `VaultOutflowPolicyDesign.md` (the registry), `GovernanceConfigDesign.md`.
**Base:** read on main at `788c5e26df`.

## 1. What was approved

1. **The refactor's order of goals:** security, then a simple structure that reads well, then gas where it costs no clarity. Written into `RefactorRulesDesign.md`.
2. **A phase 1 audit scope:** everything one lender and one borrower need for a complete loan on top-tier pairs, with its early exits, NFT rentals and the safety features, on top-tier assets only, in one review. Everything of the token follows as phase 2, in one review: hold discounts, recycling, fees paid in the token and the reward programme. Later features are left out of the deployed contracts, not switched off inside them. _Amended 2026-12-02 (owner decision): the two reviews are two passes of one engagement with one firm (section 7.1)._ _Amended 2026-12-15 (owner decisions): phase 1 takes every tier and NFT collateral, with each vault at the top-tier level until its owner raises it (section 4.7)._
3. **A change table with locking in steps:** everything that can change is listed once, in one of four classes, and the audit checks that nothing can change by a route the table does not list. The lending logic launches replaceable under a long published wait and is locked later by one-way steps that are already in the audited code.
4. **An audit pack** readable in ten minutes.

## 2. What the scout found

**Size.** `contracts/src` holds 372 Solidity files and 83,213 lines of code, counted without comments and blank lines: 141 facets (40,149), 127 libraries (27,447) and the standalone contracts. The November batch is not on main and is not in these figures.

**What cannot change today, by its own code**

- `VaultBeacon` (which code each vault runs) is not upgradeable. A new current version or a revoke is a proposal and an execution no sooner than 7 days later (`MIN_CODE_DELAY`). A vault's owner may pin a version; the pin delay is capped (`MAX_PIN_DELAY`, 30 days). The guardian can cancel a proposal, and only while the platform is paused can it revoke onto code already registered.
- `ProtocolRegistry` (the price guard pointer and the membership sets) is not upgradeable. A change that adds trust waits at least 3 days (`MIN_DELAY`), and a change of the price guard at least 7 (`PRICE_GUARD_MIN_DELAY`).
- `PositionNFT` is its own contract. Its replaceable components wait at least 3 days (`MIN_COMPONENT_DELAY`).
- `VaipakamTimelock` cannot lower its delay below the one it was deployed with, and an independent canceller can veto a queued operation.
- The treasury is the vault code's own fixed address.

**What can change today**

- **The Diamond's facets**, by a cut from its owner (the timelock after handover). A facet runs in the Diamond's storage, so one new facet can write any stored figure. Locking some facets and leaving the cut open therefore bounds nothing: this was ruled on 2026-11-19.
- **Settings**, by role-gated setters: about 260 role or owner checks across 47 facets. Many carry limits in the code; the limits are not listed in one place.
- **Switches**, in the same setters.
- **Thirteen upgradeable (UUPS) contracts**: the token and its cross-network contracts, the backstop vault, the aggregator adapter and the collateral listing executor. Of these, phase 1 carries the aggregator adapter's code and deploys no adapter at launch; phase 2 brings the token and its cross-network contracts; the collateral listing executor stays later; and the backstop vault is retired in the refactor (#4137), which leaves twelve.

**What does not exist yet**

- No one-way step that stops the vault code switch taking new versions, and none that closes the Diamond's cut. Because the beacon is not upgradeable, a lock step on it must be in its code before it is deployed.
- No single list of every route by which code, a pointer, a limit or a setting can change, and no check that such a list is complete. `contracts/permissionless-steps.json` does this for functions anyone may call; nothing does it for functions a role may call.
- No way to deploy a subset of features. Every facet is cut by `DeployDiamond`, the shared storage struct carries every feature's fields, and phase 1 code self-calls hosts of later features (the reward hooks, the tier record).

## 3. The refactor's order of goals

Recorded in `RefactorRulesDesign.md` section 2. In short: no change may weaken a guard whatever it saves; clarity outranks a saving; a gas change that costs clarity needs a measured saving on an action that is run often, and is never taken on a guard.

There is one codebase (owner decision 2026-12-01). A second copy written for gas was considered and not taken: only one copy is reviewed and deployed, and two copies drift with every later fix. Where a measured hot path is written for gas, a plain reference version of it is kept under test and a random run holds the two equal on every balance; the reference is never deployed. The gas suite's budgets name the first targets: instant borrow, the slot match, the offer match, loan acceptance, and the price reads they share.

## 4. The phase 1 audit scope

### 4.1 The rule

Phase 1 is everything one lender and one borrower need for a complete loan on top-tier pairs, plus the safety features. The owner decided on 2026-11-30 that phase 1 covers assets of the top tier only, and on 2026-12-01 that the token is reviewed whole, in its own round, and that phase 1 is widened, as a fixed scope, by fifteen features. Seven sit beside code already in it: six add no new kind of risk and the seventh, flash loans, is switched on at deployment with a fee that goes whole to the lenders (owner decisions 2026-12-02). Internal match joins on conditions and is deployed switched off, and the rate auction is built with the refactor. The last six, added later the same day, are standing instructions with auto-extension and auto-refinance, exit before liquidation, signed offers, aggregator adapters with none created at launch, and, both deployed switched off, limit-order intents for repay with collateral and floating rates (section 4.3). Amended 2026-12-02 (owner decision): floating-rate loans are not adopted for now and their parts on main are removed (#4173, #4174, #4175); the rate reference and the market link on fixed rates stay in phase 1:

- **Phase 1: the lending core**, with NFT rentals, the discounted liquidation route, consolidation, the borrower's offset route, the listed lender sale, the direct routes of repay with collateral, flash loans, internal match deployed switched off, the rate auction, standing instructions with auto-extension and auto-refinance, exit before liquidation, signed offers, aggregator adapters, and, deployed switched off, limit-order intents for repay with collateral. The rate reference and the market link on fixed rates are in it; floating-rate loans are not (amended 2026-12-02).
  Added 2026-12-02 (owner decision): waiting money held in an outside venue at the lender's own choice (`OutsideVenueHoldingDesign.md`, #4168). Phase 2 stays the token only.
- **Phase 2: the token.** Hold discounts, recycling, fees paid in the token, and the reward programme with its cross-network accounting.

There is no phase 1a and no phase 1b. Earlier drafts reviewed NFT rentals and the token's fee discounts as two additions; rentals are now inside phase 1 and the discounts are in phase 2, so phase 1 carries no token code and sends no cross-network message. Loans on collateral without a price, and every other feature, are later phases. _Amended 2026-12-14 and 2026-12-15 (owner decisions): basket loans, reset-period floating rates, every tier, collateral without a price, NFT collateral and the grace-period sale join phase 1 (section 4.7); paid notifications and priority routing are the only later feature._

### 4.2 The table

Lines of code on main today, by file, counted without comments and blank lines. A file is counted under one feature. The refactor redraws the files, so these are sizes to plan with; the pack's figures are regenerated from the phase manifest (section 4.6).

| Feature | Files | Phase 1 |
| --- | ---: | ---: |
| Core: the Diamond, roles, pause, settings, the batch entry, shared storage | 37 | 7,062 |
| Vaults, the outflow policy, liens and the Ready balance | 23 | 5,591 |
| Protected mode and recovery | 3 | 773 |
| Position token | 6 | 1,408 |
| Offers and loan opening | 33 | 6,304 |
| Auto-lend slots and the market ledger | 9 | 1,530 |
| Instant market and takeover at face value | 3 | 762 |
| Repayment, interest and claims | 16 | 3,319 |
| Borrower early close and refinance | 7 | 1,479 |
| Lender exit by direct sale | 7 | 1,175 |
| Default, liquidation and the fallback | 19 | 2,717 |
| Risk rules: loan-to-value, health factor, concentration, risk access | 6 | 1,151 |
| Prices and the unit of account | 20 | 3,841 |
| Fees, treasury and integrator share | 15 | 1,529 |
| Sanctions, Terms, profile and keeper approvals | 13 | 2,734 |
| Governance contracts | 7 | 1,434 |
| Read-only views and metrics | 4 | 1,869 |
| Discounted liquidation route (after the per-loan fee stamps of #3534) | 2 | 250 |
| Consolidation | 2 | 347 |
| Borrower offset route | 1 | 358 |
| Listed lender sale | 2 | 539 |
| Repay with collateral, the direct routes (full and part) | 2 | 538 |
| Flash loans (counted on the batch) | 2 | 480 |
| Internal match, deployed switched off (counted on the batch's second wave) | 3 | 800 |
| Rate auction (#4132; not built, an estimate) | 2 | 1,750 |
| Standing instructions, auto-extension and auto-refinance | 5 | 1,527 |
| Exit before liquidation (counted on the batch's second wave) | 2 | 780 |
| Signed offers | 3 | 891 |
| Limit-order intents for repay with collateral, deployed switched off | 5 | 824 |
| Rate link on fixed rates (floating-rate loans not adopted, 2026-12-02; the count is the link, as before) | 5 | 390 |
| Aggregator adapters, none created at launch | 5 | 801 |
| Waiting money held in an outside venue (#4168; not built, an estimate) | 5 | 1,300 |
| **Total** | **274** | **56,250** |

NFT rentals have no files of their own: their branches, estimated at 1,000 to 1,500 lines, are inside the rows above and are counted there.

Not yet on main and to be added when the batch lands: the lending balance, borrowing intents, and the batch's changes to the features above.

**Phase 2, one review**

| Feature | Files | Lines |
| --- | ---: | ---: |
| The token, hold discounts, the tier record and its message to other networks | 17 | 2,529 |
| Recycling: the recycle ledger, the return of the token to Base, buyback | 9 | 2,797 |
| Fees paid in the token (the full tariff), whose receipts are what recycling books | 2 | 358 |
| Reward programme, with its cross-network accounting | 48 | 19,699 |
| **Total phase 2** | **76** | **25,383** |

**Later phases**

| Feature | Files | Lines |
| --- | ---: | ---: |
| NFT as collateral: collection offers and collateral sales | 25 | 4,988 |
| Paid notifications and priority routing | 3 | 188 |
| **Total later** | **28** | **5,176** |

Loans on collateral without a price have no files of their own: they are branches inside offers, loan opening and default, and the refactor removes them from the phase 1 build and measures what that removes. _Amended 2026-12-15: those branches stay in the phase 1 build and are counted in the rows above, and NFT as collateral moves from the later table to phase 1 (section 4.7)._ Flash loans are built in the batch and counted in phase 1 at the batch's figures: the facet, its plan library, the vault's flash body and entry, and the entry lock in the Diamond. The rate auction is designed and not built.

### 4.3 The two additions

**The features phase 1 was widened by.** Each was weighed against three tests: its code already lives inside phase 1 files; or it is a safety net for a phase 1 loan; and in every case it adds no new kind of risk, meaning no collateral without a price or below the top tier, no treasury capital lent, and no second way for value to leave a vault. Flash loans are the one exception to the last test, taken by the owner's decision of 2026-12-01, and switched on at deployment by the decision of 2026-12-02, for the reasons given in their entry below.

- *NFT rentals.* A rental has no files of its own. About 800 lines in 20 phase 1 files name a rental, in three places: the vault (the renter writes and reads, the per-rental rows, the factory's route to them); repayment and early close (the daily deduction from the prepaid rent, the buffer, the renter reset); and default (the return of the rented token and the transfer of what is owed). The reviewers read those files in any case, and cutting the branches out to add them back later would have meant replacing reviewed code.
- *The discounted liquidation route.* The liquidator pays the whole debt and takes the collateral at a discount, so a loan can be closed when no swap route works. It is a safety net for every phase 1 loan. It joins after #3534 stamps its fee and incentive cap per loan.
- *Consolidation.* Its branches are already in 21 phase 1 files.
- *The borrower's offset route.* One facet, on the early-close rules already in phase 1.
- *The listed lender sale.* On the sale verdict and the solvency rule the direct sale already uses.
- *Repay with collateral, the direct routes.* The borrower sells collateral into the lending asset and repays in one transaction, in full or in part. It lets a borrower leave a loan before liquidation without outside funds. The two facets use the swap failover and the settlement rules already in phase 1, and they import neither the limit-order intent code nor the fill lock.
- *Flash loans (owner decisions 2026-12-01 and 2026-12-02).* The vault's flash outflow and the Diamond's entry lock sit in phase 1 files, so the reviewers read them in any case; the facet is the only code that calls them, and it is reviewed with them. This is the one outflow of a vault that is not booked to a loan. It is switched on at deployment at a fee of 5 basis points of the amount, all of it to the lenders whose balances were lent: the bounds on a lender's fee are settings of the admin and later of governance, and the platform's part is a separate setting that starts at 0 and is not raised before the legal question on a platform fee is answered. Each lender's consent per asset starts off and is the lender's own; the platform lends none of its own money. The borrowing contract is screened for sanctions and is not asked for the Terms. Because it is live from the first day, the conditions in `FlashLendingDesign.md` (amendment of 2026-12-02, point 4) are met before the freeze and it has a row in the launch check. One of them binds the change table: every feature switched on later is reviewed for what a flash loan can reach through it before its switch, and its row carries that condition.
- *Internal match, deployed switched off (owner decision 2026-12-01).* Two or three open loans whose collateral and lending assets mirror each other are settled against each other at the price guard's price, with no sale. It is a safety net: it closes a loan when no swap route works. Its states are already branches in 13 phase 1 files. Its fee (owner decision 2026-12-01, #4131): each leg pays the matcher 1.5% of the debt it clears, from the paying borrower's collateral. The rate is one setting, bounded 0 to 3%, set by the admin at first and by governance later. The lender is paid first, so the fee is reduced where the collateral cannot cover both. A flagged matcher or a party to a matched loan is paid nothing, and that fee is not taken. A match costs the borrower less than a sale at a discount, and the matcher carries no price risk, so a liquidator's rate is not needed. It is a phase 1 item once these are merged before the freeze: the interest-first build, the slice cap by the debt left, the rule that no leg pays the fallback bonus, #4127, #4131, and the security thread's read of the result. If they are not, it moves to a later phase and nothing else in phase 1 depends on it.
- *The rate auction (owner decision 2026-12-01).* A borrower of a large amount takes one rate from many lenders' bids (#3758, `RateAuctionDesign.md`). Value leaves a vault only as a loan opening, so it adds no new outflow. It is not built. Amended 2026-12-02 (owner decision, section 7): it is built before the baseline tag, on its own host on today's structure, from statements and a state model written first (#4132), so the tag carries it and the differential run covers it like every other feature. Before that amendment it was to be built once on the refactored structure, outside the tag.

- *Standing instructions, auto-extension and auto-refinance (owner decision 2026-12-01).* A borrower sets aside reserves in their own vault and lets anyone run the top-up of collateral, the interest payment and the repayment at the due date. A run that cannot go ahead is skipped with a stated reason and never reverts. It spends only the holder's own reserves and protects a loan from liquidation and default. Conditions before the freeze: the rule that a lock ends due-date plans (#3900) and #3935.
- *Exit before liquidation (owner decision 2026-12-01).* The borrower's instruction to sell collateral and repay, in full or in part, before the loan can be liquidated. It runs the bodies of the direct repay-with-collateral routes with the holder's own tolerance, behind a calm-price gate. It needs the standing instructions above. Condition: the security thread's line-by-line read of its two facets; its keeper pass ships disarmed.
- *Signed offers (owner decision 2026-12-01).* An offer agreed off the book becomes an ordinary on-chain offer at the moment it fills, through the creation rule already in phase 1; the new code is the signature, the fill ledger and the slice rules. Conditions: the fill-rule fix of the batch's second wave before the freeze, and co-signed fills stay refused by the apps until the co-signer (#3645) is built.
- *Limit-order intents for repay with collateral, deployed switched off (owner decision 2026-12-01).* The borrower's collateral is sold through an outside limit-order protocol and the proceeds repay the loan. Its fill lock is already in the Diamond, which flash loans share. It has the widest outside-callback surface of the features here, so it is deployed switched off and is switched on only after a rehearsal on a live testnet. A master switch is added if the build has none.
- *Floating rates (owner decision 2026-12-01, withdrawn 2026-12-02).* Floating-rate loans are not adopted for now. Nothing more of them is built, and the parts on main that exist only for them are removed before the tag: the cap and floor levels, the loan counts, the clamped sum and the keeping of several live series in the rate reference (#4173, about 355 lines), the request's kind field of the instant borrow (#4174) and the launch list row (#4175). What stays in phase 1 is the rate reference as the check against outside markets and the market link on fixed rates: the linked limit, the warning band, the term average and the match rate. The rate contracts stay in the handover gate and the launch check. Standard lending classes are defined on the market link (#4163). _Amended 2026-12-14 (owner decision): reset-period floating rates join phase 1 (#4549, section 4.7); the withdrawal stands for every other floating shape._

- *Aggregator adapters, none created at launch (owner decision 2026-12-01).* An adapter lets one outside lending product lend through the platform by a standard deposit interface. It serves one party only: one authorised depositor, shares that cannot be transferred, one vault and one Auto-lend slot, so nothing is pooled inside the platform's contracts. Governance creates each adapter, so none exists at launch. Conditions before the freeze: the security thread's four open conditions, the adapter's storage-layout root, and its upgrade route under the multisig and the timelock (#3279).

- *Waiting money held in an outside venue (owner decision 2026-12-02).* A lender may hold part of the amount they set aside to lend in a venue from a published list, as their own shares in their own vault, and a fill brings back exactly what the loan needs in the same transaction or skips that lender. It adds one new kind of outside call, a venue's own code, reached only through the vault's existing outcome-judged swap, so the vault's code does not change. Conditions before the freeze: the security review's conditions in `OutsideVenueHoldingDesign.md` (measured delivery, a skip on a failed or short return, no venue code in a view that feeds a decision, every venue call under the reentrancy guard, bringing back always open), the recovery routes of a secured vault settled for a holding, and a row in the launch check. A venue is admitted only through the timelock against published criteria, so the switch alone exposes nothing.

Features that stay later each fail the third test or carry an open condition: collateral without a price or below the top tier (owner decision 2026-11-30, confirmed 2026-12-01) and NFTs as collateral. _Amended 2026-12-15 (owner decisions): all three join phase 1 although they fail the third test; section 4.7 says what holds them instead._

**The backstop is retired (owner decision 2026-12-01, #4137).** Both roles are removed before the baseline tag (amended 2026-12-02; before that, in the refactor): the vault seeded with the platform's own money that fills an unmatched borrowing offer, and its takeover of a loan left in the fallback state. A backstop makes the platform choose pairs and become a party to loans, and puts treasury money at risk. A borrower with no lender is served by Auto-lend, the instant market, the rate auction and filling what fits; a loan left in the fallback state by the lender's claim in kind or retry, the internal match and the shortfall reserve. About 860 lines, the backstop vault, the absorb path in the claim facet and the keeper's fill step are removed, and no review phase carries them.

**Phase 2, the token.** One review of the token and everything that uses it: the hold discounts with the tier record and its message to other networks, the recycle ledger, the fees paid in the token, the return of the token to Base, buyback, and the reward programme with its cross-network accounting.

*Why one round.* Read from main on 2026-12-01: fifteen reward files call the recycle ledger, because rewards are paid from what recycling books; the fee paid in the token credits that ledger in the same step; and the tier message that carries a discount to networks other than Base is sent and received by the messenger that also carries the reward accounting. The hold discount alone makes no call into recycling, so it could have been reviewed apart, but only by building a separate sender for the tier message and by cutting the token's registration facet away from the reward holdings. The owner chose the plainer cut: the tier message stays on the shared messenger and is reviewed with it, and no separate sender is built.

*What phase 1 does not contain.* No token contract is deployed and none is registered with the Diamond. There is no deposit or withdrawal of the token as a tracked balance, no tier record, no lender entry reading, no fee paid in the token and no recycle ledger. No cross-network message is sent or received, and no messenger is deployed. Every fee is charged in the lending asset at its full rate.

*Where phase 1 code meets it.* Three places in phase 1 code reach this feature on main today:

1. the tier record refresh inside every tracked balance write;
2. the lender entry stamp on every mint and transfer of a lender position;
3. the discount read where a fee is sized, at acceptance and at settlement.

Each becomes a named extension point (section 4.6): "a tracked balance changed", "a lender position has a holder", and "the fee discount for this party". None is token code: the first two are calls that do nothing when nothing is installed, and the third answers zero. The third changes the size of a fee, so its bound is phase 1 code and class A: the answer is clamped to the coded ceiling whatever is installed. Keeping the first two as empty points, and not removing them, is what lets phase 2 arrive without replacing the vault's balance writers or the position token, which are reviewed phase 1 code.

One call cannot be an extension point, because it moves funds (section 4.6): the charge of a fee in the token at loan opening. It is absent from the phase 1 build, and phase 2 adds it by replacing the fee step of loan opening. That is a replacement of reviewed code; the phase 2 review covers it by name and it waits the long wait.

*Loans opened before phase 2.* A lender position that got its holder before phase 2 was installed has no entry reading, and the discount rule takes the lower of the reading at entry and the reading at settlement, so such a position earns no hold discount on that loan, whoever holds the token later. A borrower's discount is taken at acceptance, so a loan accepted before phase 2 had none and gets none afterwards. Confirmed by the owner on 2026-12-01. Reading an entry backwards would let a holder stake after the fact, which is what the entry rule exists to stop.

*What a loan keeps about itself from the first day.* Read from main on 2026-12-01: the loan record does not store the loan's value in the unit of account at opening, and it does not store the interest the loan has paid over its life. The total interest paid exists per asset only, and per loan it is the sum of the loan's interest events. The refactor adds one stored word per loan, written in phase 1 and counted under #4107: the gross interest the loan has paid so far (grown in the one place the per-asset total grows, and taken back where that is) and the loan's value in the unit of account at opening, each in half the word. The opening event carries the same opening value. Both are plain facts of a loan, free of any token, and the activity statement reads them. A loan that is refinanced keeps its figures on the old record, which is marked repaid and never deleted, and the new loan starts its own.

*No token before phase 2.* The token has no purchase surface, and the platform's only route from it to a user is the reward programme. Before phase 2 no token contract exists on any network the platform deploys to: the initial supply is minted when the token is deployed, which is a phase 2 step, so no user can hold any before then.

### 4.4 How a vault's risk access level is held on the chain

_Amended 2026-12-15 (owner decision): phase 1 takes every tier, and each vault stays at the top-tier level until its own owner raises it. Until then this section held phase 1 to the top tier by a coded ceiling at the default level and by leaving the lower-tier branches out of the build._

By the tier rule, never by a list of named assets. The code already gives every vault a risk access level whose default admits only top-tier legs, and decides "top tier" from the asset's standing: a quote asset of the price sources, the wrapped native asset, or an asset whose own depth earns the top liquidity tier. Phase 1 holds the level by four things:

- **The default:** every vault starts at the top-tier level, and the platform never raises a vault's level.
- **The owner's own step:** a vault owner raises their own level after seeing the facts and signing the published risk terms, and after the unlock wait. On a protected account a raise is a loosening, so it also waits the protected delay. The coded ceiling is the highest level.
- **Both sides of a loan:** the level is checked on the borrower's and the lender's vault at every step that opens or moves a loan position.
- **Collateral without a price** is used only where both parties consented for that loan (PLT-123), and a loan on it closes by the time default only, never by a health-factor liquidation.

An asset enters or leaves the top tier by the tier rule and its published grounds alone.

### 4.5 What the table leaves to decide

Placements the rule does not settle by itself, confirmed by the owner on 2026-12-01: interest by period stays in (it is inside the repayment files and a loan's terms may carry it); the split liquidation route stays in beside the single route because both sell through the one forced-sale host; partial withdrawal of collateral and adding collateral stay in as safety for the borrower; the lender exit (takeover at face value and the direct sale) moves into phase 1 from the earlier phase table, and, by the widening of section 4.3, the listed sale with it.

### 4.6 Left out means not deployed

A later feature is absent from the phase 1 contracts. It is not present and switched off. The refactor (#3926) arranges the code so that this holds:

1. **A phase manifest.** One file lists every contract and facet with its phase. The deploy script cuts only the facets of the phases named for the run. The audit scope, the line counts and the deploy all read this one file.
2. **Storage per feature.** A feature's stored figures live in its own namespace. The shared storage struct carries no field of a feature that is not deployed.
3. **No call into an absent feature.** A check reads the compiled bytecode of the phase 1 set and refuses a selector of a later-phase function, the way the numeraire host's consumers are found today. Where phase 1 code must notify a later feature (a reward hook, a tier record), it calls a named extension point. The list of extension points is short, is in the manifest, and each states what it does when nothing is installed. An extension point never moves funds and never gates a close-out. One may change the size of a fee, and then only inside a ceiling that is phase 1 code (section 4.3).
4. **Adding a later phase** is a cut through the timelock under the long wait, with its own audit. It adds facets and its own namespace, and changes no phase 1 facet. Where a later feature needs a change inside a phase 1 facet, that is a replacement of audited code and is treated as one: its own review and the long wait.
5. **A test per phase.** The whole test catalogue for phase 1 passes on a Diamond built from the phase 1 manifest alone.

### 4.7 Amended 2026-12-14 and 2026-12-15: what joined phase 1

Owner decisions:

- **2026-12-14:** basket loans, two or three ERC-20 collateral legs in one loan (#4537, `BasketCollateralDesign.md`), built before the tag behind their own switch.
- **2026-12-14:** reset-period floating rates (#4549, PLT-127): a rate-linked loan whose rate is reset every 7, 30 or 90 days inside its cap and floor, behind its own switch, off at mainnet launch until its rate reference is in force.
- **2026-12-15:** every tier and collateral without a price, under the opt-in of section 4.4; NFT as collateral; and the grace-period sale (#3334). Recorded with what must hold at launch in #4573.

| Feature | Lines | Source |
| --- | ---: | --- |
| Phase 1 as counted in section 4.2, with the 2026-12-02 amendments of section 7 (+9,000 new, -2,000 backstop, -355 rate reference) | about 62,900 | counted, then adjusted |
| NFT as collateral (from the later table) | 4,988 | on main |
| Lower tiers and collateral without a price | 0 | already in the rows of section 4.2 |
| Basket loans | 5,000 to 8,000 | not built, an estimate |
| Reset-period floating rates | 1,150 to 1,550 | not built, an estimate |
| Grace-period sale, ERC-20 and NFT | 1,200 to 1,800 | not built, an estimate |
| **Phase 1** | **about 75,000 to 79,000** | |

Paid notifications and priority routing (3 files, 188 lines) are the only later feature.

_Added 2026-12-22, a correction to the table and not a new decision._ Two features reached main on 6 December 2026, after the lines of section 4.2 were counted, and no table named them. Both are on at a mainnet's launch (#3824), so both are in the first pass:

- **The advance against a lender position** (`LenderCashOutDesign.md`, #3760): about 1,110 lines, in `LenderAdvanceFacet`, `LenderAdvanceRuleFacet`, `LenderSideFacet`, `LibLenderSide` and `LibAdvance`. The slot's own loan-to-value limit and the takeover of an advance (#4530) come on top.
- **The Auto-lend slot that buys loans, and the holder's sale instruction** (`SecondaryDebtMarketDesign.md`, #3667 and #3790): about 450 lines, in `LenderCashOutFacet`, `LibSlotSale` and `LibSaleInstruction`. The sale itself runs in the takeover's file, which is counted already.

With them phase 1 is about 76,500 to 80,500 lines. The phase manifest (#4111) gives the final count of every feature. The scope goes to the audit firm only with those figures.

**The grace-period sale.** Collateral below the top tier or without a price, and NFT collateral, may be sold in the grace period before a default. The sale is never below a floor: what the lender and the treasury are owed at the fill, late fee included, plus the listing buffer. It runs only under a loan term both parties agree in the offer, preset on for such collateral and never forced. ERC-20 collateral is sold through the limit-order route of repay with collateral; NFT collateral through the existing collateral listing. The borrower position's holder may offer it at any time until grace end. Anyone may offer the whole lot at the floor, but only inside grace. Every order ends before grace end. A sale is a repayment, and unsold collateral goes to the lender in kind, as before. The sale has its own switch: on at testnets, and on at mainnet after a live testnet rehearsal, the rule the limit-order intents carry.

**What holds the three new kinds of risk.** Collateral without a price, collateral below the top tier and NFT collateral with an outside marketplace's callbacks fail the third test of section 4.3. Each is held instead by:

- the per-vault opt-in of section 4.4;
- both parties' consent for an asset without a price (PLT-123);
- no health-factor liquidation of collateral without a price;
- the concentration caps per tier;
- the price-guard and asset-kind rules the security review named, which become launch-check rows (#4573).

The phase manifest (section 4.6) lists the NFT collateral files in phase 1; no extension point changes.

## 5. The change table

### 5.1 The four classes

Every thing that can change is in exactly one class.

| Class | Meaning | What a user is told |
| --- | --- | --- |
| **A. Fixed for good** | No call by anyone changes it. A different rule is a new deployment that users choose to move to. | It cannot change. |
| **B. Replaceable by a guarded step** | Code or a pointer that can be replaced only through a published proposal, a long wait, and a route to cancel. For vault code, the owner also chooses when their vault moves. | What can change, how long you have to react, and how to leave first. |
| **C. A setting inside limits written in the code** | A figure a role may set between a floor and a ceiling that are class A. | The range, the present value, and the wait before a change takes effect. |
| **D. A switch** | A feature or a route turned on or off. The first switch-on waits the long wait; a restart of something already started may be faster where the timelock's fixed list says so. | What each switch stops, and that close-outs and withdrawals have none. |

**A guarantee is only as strong as the code that holds it.** A limit written in a contract that can be replaced is fixed against every setter, but not against a replacement of that contract: a new facet, or the initialiser a cut may run, can write past it. So the table records, for every class A and class C row, **the contract that enforces it**, and the row's class is read together with that contract's own class:

- A limit enforced by a contract no one can replace is class A outright.
- A limit enforced inside replaceable code is **fixed against every setting and switch, and changeable only by replacing that code** under class B's proposal, long wait and cancel route. The table says exactly that, and the users' page does too. It becomes class A outright on the day the lock step for that code is taken.

### 5.2 Fixed from the first day

Enforced by contracts that are not upgradeable, so class A outright:

- The position token's core: who holds a position, and the rule that a payout follows the holder.
- The shortest wait before any code change: the floors in the vault code switch, the registry, the position token and the timelock.
- The vault code switch, the registry and the timelock's own rules.
- The owner's pin on their vault's code, within the limits the vault code switch fixes: new vault code cannot reach a pinned vault before those limits allow, so the owner has that time to withdraw their free balance under the code they know.
- The lock steps of section 5.4 that live in those contracts (steps 3 and 4), and the closing of the cut itself (step 5).

Enforced inside the lending logic or the vault code, so fixed against every setting and changeable only by a code replacement under the long wait, until that code is locked:

- The highest fee each fee setting can reach, and the limits of every other class C setting.
- The longest pause before the escape withdrawal opens.
- The rule that no role and no pause can stop an owner withdrawing what no loan or open commitment holds.

**The refactor moves what it can from the second list to the first.** For each limit in the second list the refactor design states whether it can be enforced at a point the lending logic cannot bypass (the vault code the owner has chosen, for anything that leaves a vault; a non-upgradeable limits contract read by that vault code, for a ceiling), and builds it there where it can. A fee ceiling enforced where the fee leaves the payer's vault holds whatever facet computes the fee. What cannot be moved stays in the second list and is stated as such. The security thread reads that list.

### 5.3 Replaceable under the long wait at launch

- The lending logic: the Diamond's facets, by a cut through the timelock.
- The vault code: a new version through the vault code switch, with the owner's pin.
- The price guard: through the registry.
- The position token's replaceable components.

### 5.4 Locking in steps

Each lock is a one-way step on the chain, with conditions published before launch. Each is part of the phase 1 audit, so locking later needs no new code. A lock step takes no argument that could widen anything, is callable only through the timelock under the long wait, and emits one event.

| Step | What it closes | Published condition |
| --- | --- | --- |
| 1. Narrow a setting | A class C limit moves inward (a ceiling down, a floor up), and no setter can widen it again. Offered per setting. | Any time; it only tightens. |
| 2. Retire a switch | A switch that is off can no longer be turned on, or a restriction that is on can no longer be turned off, by any setter. | When the feature is withdrawn, or the restriction is made permanent. |
| 3. Lock the vault code | The vault code switch takes no new version. Vaults keep the versions registered; the owner's pin still chooses among them. | A stated quiet period with no critical fix to vault code after the last audit phase that touches vaults. |
| 4. Lock the price guard pointer | The registry takes no new price guard. The guard's own sources stay under its own delayed changes and limits. | After the unit of account's guarded change has been exercised or declined for good. |
| 5. Lock the lending logic | The Diamond's cut is closed. | A stated quiet period after the last phase is live with no critical fix, restarting on each critical fix. |

**Steps 1 and 2 are as strong as where they are recorded** (section 5.1). A narrowing or a retirement recorded in the Diamond's own storage binds every setter at once, but a later cut could still write past it; it is permanent only once step 5 is taken. One recorded in a non-upgradeable contract and enforced at a point the lending logic cannot bypass (section 5.2) is permanent on the day it is taken. The table states which, per setting and per switch, and no published text calls a step 1 or step 2 "for good" before that is true.

Step 5 is whole or nothing, because a facet shares the Diamond's storage. It is therefore the last step, and it waits for the last phase. Two consequences the refactor must weigh, and report on before the structure is fixed:

- **The core should not wait for the last feature.** Where a later feature can live in its own contract, with a narrow, registry-listed power over the Diamond instead of a facet inside it, the lending core can be locked while that feature is still young. The refactor design states, per later feature, whether it can be built that way and what power it would need. The security thread reads that list.
- **What a locked Diamond still allows** is exactly classes C and D inside their class A limits, which is why step 1 and step 2 exist: by the time the cut closes, every limit has been narrowed to what the platform will live with.

The quiet period's length and the definition of a critical fix are published with the table. The earlier ruling stands: six months, restarting on a critical fix.

### 5.5 The table as a file, and its check

- **One file**, `contracts/change-table.json`, with one row per route by which anything can change: the contract, the function, who may call it, what it changes, its class, its wait, its cancel route, and for class C the constants that bound it.
- **Every row states its reach** as a set, one entry for each holder that can use the route independently, each entry one of five kinds with its own wait, so a reader sees at a glance what a set of signers can do without a wait: *through the timelock* (proposed by the administration wallet, takes effect after the row's wait, can be cancelled); *the administration wallet alone* (no wait); *the pause wallet alone* (no wait; each such row says what it stops or withdraws, and one of them does more than stop: while the platform is paused, the pause wallet can withdraw a vault code version at once, which moves vaults on it to a successor that is already registered and seasoned, never to new code); *no signer* (the route is open only to a named contract of the platform, or to an account's own owner for that account, such as an owner's request to pin their vault's code, which the vault code switch accepts only from the Diamond on the owner's signature; the row names which, and no wallet of the platform can use it); *anyone, once ready* (the route is open to any caller but can only apply something that was already proposed and has finished its wait, so it decides nothing: the timelock's execution of a ready operation, where the executor is open, and the application of an owner's matured pin request; the row names the route that proposed it and the wait that came before, and the check refuses the kind for a route that can start, choose or shorten anything). The kinds are the kinds of declared caller, so a route whose caller fits none of the five fails the check and gets a new kind by review; it is never forced into one that misdescribes it. A route that more than one holder can use on its own carries an entry for each. The timelock's cancel is the plain case: the administration wallet and the pause wallet each hold the cancelling role and each can cancel a queued operation without a wait, so the row carries both entries and appears in both groups. No entry is dropped because another holder also has the power, and none implies a wait its holder does not have. The reach is derived from the route's declared callers, checked below against every holder the chain shows, so it cannot say more or less than the code does. The rendered table groups rows by reach, a row appearing once in each group it has an entry for, and leads with the administration wallet's group, because that is the list a careful reader asks for first. The aim is that this group is empty for anything that changes code, a pointer, a limit or a fee; each row left in it carries its reason, and the launch check refuses a row found there that the file does not list.
- **The routes are found by the compiler, not by hand.** A script reads the AST of every contract in the phase manifest and lists: every function whose caller is restricted to a role, an owner or a named contract and that writes storage; every upgrade authorisation; every proxy, beacon or pointer whose target can be set; every `delegatecall` whose target is not fixed; every self-destruct. A route with no row fails the check. A row with no route fails it too.
- **Class A is checked, not claimed.** Every class A and class C row names the contract that enforces it. For each thing listed as fixed outright, the script shows there is no writer: no setter, no upgrade route on the enforcing contract, no initialiser that can run again, and no `delegatecall` from it to a target that can change. A row whose enforcing contract is replaceable is refused as class A outright and must carry the "until locked" form of section 5.1. For each class C row it shows the setter refuses a value outside the named constants.
- **Each route is checked against the caller its row declares.** The script reads the route's actual authorisation from the code (the role, the owner, or the named contract its guard admits) and refuses a row whose declared caller differs. A route restricted to a named contract, such as the position token's mint or the vault code switch's pin request, which only the Diamond may call, is correct when the row names that contract; its own change routes are the rows of the contract that calls it.
- **The wait is checked on the chain, by what each row declares.** Every row declares who holds its caller's place on a live network, and the launch check reads the contract on each network and refuses a holder that differs, a wait below the row's, or a current value outside its limits. Three kinds of row, each with its own rule:
  - *A change to a governed contract* (declared caller a role or an owner on any contract other than the timelock): the holder must be the timelock, so the change waits. The only exceptions are rows that declare a faster holder by name and whose effect the row states in full: a guardian's pause, a cancel, and the guardian's withdrawal of a vault code version while the platform is paused, which can move vaults only onto code already registered.
  - *The timelock's own control routes* (schedule, execute, cancel, and the grant of those roles): the holders are the ones the row declares, which are not the timelock for scheduling, executing and cancelling. A proposer is the governance multi-signature wallet, since something outside the timelock has to queue an operation. The check refuses any holder of those roles beyond the declared ones, a delay below the row's floor, and a role-granting power held by anything but the timelock itself.
  - *A route restricted to a named contract*: the address held must be that contract.
- The check runs in the pre-deploy gate beside the permissionless-steps check, with fixtures.

The security thread reads the generated list of routes when it is first drafted, before the classes are argued.

### 5.6 Words for users

The page that states this to users is generated from the file. It says, per part: what can change, who can propose it, how long users have to react, how a user leaves before it takes effect, and the condition under which the part becomes permanent. It never says a part is "immutable" without that sentence, and it never says the platform as a whole is. A limit held inside replaceable code is described as "cannot be changed by any setting; could change only with a code replacement, which waits the long wait", never as fixed for good, until the code that holds it is locked. A locked part says when it was locked, with the transaction.

## 6. The audit pack

One folder, generated, that a reader finishes in ten minutes and can go deeper from:

1. **One page:** what the platform is, the phase 1 rule, the size, what is fixed and what can change, and where everything else is.
2. **The scope:** the phase manifest rendered as the table of section 4.2, with line counts produced by one script at the audited commit, and the list of extension points.
3. **The change table**, rendered, with the lock steps and their conditions.
4. **A threat summary:** per domain, the count of threats and how each is answered (a never statement, a refusal, or a recorded acceptance). Ids and counts only.
5. **The specification:** the canonical folder, with the trace figures: statements, statements tested, paths covered.
6. **The test catalogue** and the gap table.
7. **The timeline** of section 7.
8. **The review record:** per unit of code, which of the four review marks it holds. Counts only; no finding is in the pack.
9. **How to build and run:** the commit, the toolchain pins, the commands.
10. **Team and key holding:** who can propose a change and who can stop one, stated as it is on the day the pack is built. For the administration multi-signature wallet: the number of signers and the threshold, the kind of key each signer holds, that the keys are kept apart, any relation between signers (signers who are related parties are stated as such, never left for a reader to find), whether any signer is outside the team, and the stated point at which an outside signer joins. For the pause role: that it is a separate wallet with separate holders, and exactly what it can do without a wait, taken from every change table row whose reach includes it and not from a summary. It can pause, cancel where a row gives it a cancel, and, while the platform is paused, withdraw a vault code version in favour of one already registered. Until an outside signer has joined, the pause wallet is held to pausing and cancelling only (owner decision 2026-12-01), so every fix waits the full wait; the change table row for the withdrawal carries that condition, the launch check refuses a network where the pause wallet can reach it before the condition is met, and the pack says which state holds on the day it is built. In either state it cannot register code or set a pointer, a limit or a fee. No one employed by a firm reviewing the code holds a key. The text comes from the owner's record and is published with the pack; until then it is not in the repository.

The pack is one document, reused unchanged for every funding programme and every review firm. It is built at the baseline tag after the refactor and rebuilt at every audited commit. Funding programmes read the exact scope with line counts, the maturity of the work and the timeline, so those three lead the first page. The register rows this adds are in `CanonicalSpecDesign.md` section 22, rows C1 to C5.

## 7. The timeline

Estimates on 2026-11-30, each with what it depends on. They are estimates and not commitments (owner decision 2026-11-30): a later date is acceptable, and no date is met by lowering quality. A point is reached when what it depends on is true, never because its estimated date has come. They are published in the pack with the same caveats and revised when a dependency moves.

| Point | Estimate | Depends on |
| --- | --- | --- |
| The baseline tag before the refactor | about May to mid June 2027 (amended 2026-12-15; was early to mid February) | Every wave of the November batch merged, every feature of the list below built and merged, the fresh testnet deploy and its rehearsal passing |
| The end of the refactor (phase 1) | about August 2027 (amended 2026-12-15) | About 75,000 to 79,000 lines rebuilt in a new structure under the differential run against the tag; no feature is built in it |
| The freeze | about early September 2027 (amended 2026-12-15) | The coverage pass and the register's tag rows closed on the refactored code |
| The start of the review of phase 1 (the first pass) | about late September to October 2027 (amended 2026-12-15) | The firm's calendar; phase 2 is rebuilt after phase 1 and does not hold its review |
| Mainnet launch of phase 1 | on the first pass's published report | Every finding of that pass closed or accepted in writing, and the launch check passing |
| The start of the review of phase 2 (the second pass, same engagement) | straight after the first pass | Phase 2 rebuilt and frozen at its own commit |
| The token live | about two to three months after launch | The second pass's published report; the cut through the timelock under the long wait |

**Amended 2026-12-02: every feature is built before the refactor (owner decision).** The estimates above replace those of 2026-11-30 (tag mid December 2026, refactor end late March to early April 2027, freeze mid to late April, review early to mid May). The owner's reason: the refactor rebuilds every rule in a new structure and proves it unchanged against the tag, so a feature that is in the tag has a reference and one built during the refactor has none. The rule is that anything that changes what a call does, refuses, pays or stores is built before the tag, and the refactor carries only structure: the shape of events and errors (#3925, #4107), names, the layout of facets, the gas shape of loan creation (#3851) and the lint renames.

What moves before the tag, with its card: the treasury as a vault with its own code (#3977); the rate auction (#4132); the confidence tier decided on chain (#4083); the exposure limit per asset (#4164); the unit of account changeable on a live deployment (#3991 to #4002, #4006); the launch list and its switch host (#3824); the vault and platform refusals of #3967 to #3976, #3982 and #3983; one price per asset per transaction (#3987) and the signed cross-check (#4009, #4010); the helper for pushes into a vault (#2624); the removal of the backstop (#4137); the standard lending classes and the waiting-since time (#4163); the pause ground list (#3978); the retail build without the two dormant switches (#3979); the instant borrow source bound (#3985); the lock steps (#4113); and the removal of the old consent marker (#3691). Three are built last because they touch the most call sites or change what stored figures mean: the strict pause (#3967), the refusal while the sanctions screen cannot be read (#3974) and the unit of account.

The line figures of section 4 were counted before this amendment. About 9,000 lines of new behaviour join phase 1 before the tag and about 2,000 leave with the backstop; the phase manifest (#4111) restates the counts at the tag.

**Amended 2026-12-02, later the same day (owner decisions).** Waiting money held in an outside venue joins phase 1 (#4168 to #4171, about 1,300 contract lines and two to three builder-weeks). Floating-rate loans are not adopted for now: the floating loan core, its Auto-lend part, make room and notice to leave are not built, which takes more out of the same builders' queue than the venue feature adds, and about 355 lines leave the rate reference with #4173. The estimate for the tag stays at early to mid February 2027.

**Amended 2026-12-14 and 2026-12-15 (owner decisions).** Basket loans (#4537), reset-period floating rates (#4549), every tier with collateral without a price, NFT collateral and the grace-period sale (#3334, #4573) join phase 1 before the tag (section 4.7). The owner accepted the estimates in the table on 2026-12-15:

- the tag moves to about May to mid June 2027;
- the first pass starts about late September to October 2027;
- the first pass is about 9 percent larger than with baskets and floating alone.

They replace the 2026-12-14 estimates: a tag about April to May 2027, and a first pass about mid August to mid September.

The largest uncertainty is the refactor: a rebuilt structure that fails the differential run in one area holds every date after it.

### 7.1 One engagement, two passes, and the funding applications

**One engagement with one firm covers both phases (owner decision 2026-12-02).** It is signed at the freeze and reviewed in two passes.

- **The first pass** is phase 1, the lending core, at the frozen commit. The platform launches on that pass's published report.
- **The second pass** is phase 2, the token and everything that uses it, at phase 2's own frozen commit. It starts straight after the first.
- **Why one engagement.** The reviewers of the second pass already know the core the token attaches to: the three extension points, and the fee step of loan opening that phase 2 replaces (sections 4.3 and 4.6). Two engagements would pay for that learning twice and wait for a second place in a calendar.
- **Why the token is not in the first pass.** Recycling and rewards are bookkeeping over fees already received, and at launch none have been received. About 25,400 lines would join the first review and move launch by an estimated two to three months. A reward programme is also better started on a platform that already has real use.

What the engagement states, so that one contract does not blur two reviews:

1. The scope of each pass is the phase manifest at a named commit. The second pass's commit is named when phase 2 freezes, inside a size range stated at signing.
2. Each pass has its own published report and its own review of the fixes. Launch depends on the first report only.
3. The second pass reads again every phase 1 file that phase 2 changes.
4. The second pass's start is tied to phase 2's freeze, not to a calendar date.
5. A finding of the second pass against code that is already live is handled as a finding on a live platform, by the incident runbook, and does not wait for that pass's report.

_Alternatives considered._ (a) Two engagements, one for each phase, possibly with two firms: refused by the owner for the reasons above. A second firm's reading of the core is not ruled out for a later round. (b) The token inside the first pass: refused, for the reasons above. (c) One review of both phases after both are built: refused, because launch would wait for the token. (d) One engagement in two passes (the decision).

**Funding applications on the timeline.**

Which programmes are applied to, and their terms, are in the owner's private record (register row C5). The pack and this design carry only the order and the rules, so the same text serves every application.

Every step is tied to an event, not to a date, so a later timeline moves the applications with it and none goes out on work that is not ready.

| Step | The event that opens it | Depends on |
| --- | --- | --- |
| First application: a programme that pays by milestones and accepts a project before launch. Proposed milestones: the baseline tag for the review, the published review report, the mainnet deployment on that programme's network | The baseline tag before the refactor, cut after the fresh testnet deploy | The first application's snapshot, below |
| A programme that pays part of the first review and starts about a month after approval | The freeze, about a month before the review starts. The review's start is booked to leave that month | The firm on that programme's list |
| A subsidy that pays a share of the review fee | The freeze | The firm on that subsidy's list |
| A programme that can cover later phases, where it is closed today | Its next opening, aimed at the second pass | The first pass under way |
| Partner discounts | The fallback | None |

**The first application's snapshot.** The pack of section 6 is generated on the refactored code, so it does not exist at the baseline tag, and the first application does not wait for it. It carries a snapshot made at that tag from the reports section 9 allows on today's tree: the phase manifest as a report (every contract placed in one phase, with line counts from the count script at the tagged commit), the scope table rendered from it, and the estimates of this section. The snapshot is labelled as taken before the refactor, says that the sizes are of the code as it stood then and that the review is of the refactored code at a later commit, and is replaced by the generated pack when that exists. It claims nothing the reports do not show: it has no change table and no results of the leave-out check, since both are built with the refactor. Register rows C1 and C4 stay tied to the tag the review is made at; the snapshot closes neither.

Every programme the platform qualifies for is applied to (owner decision 2026-11-30), under the rules below.

Rules, the same for every application:

- Every application states all other funding applied for or received.
- No cost is claimed twice. Where two programmes reduce the same fee, each is asked in writing whether it combines with the other; if they do not, the larger is taken.
- A firm is engaged only if it is on the list of every programme that is to pay toward its fee. With one engagement the firm is the same for both passes, so this is checked for both before signing.
- Before the engagement is signed, each programme that is to pay toward it is asked in writing whether an engagement in two passes counts as one first review, or whether only the first pass does. The answer decides how the fee is divided between the passes in the engagement. It never changes the scope of a pass.
- The firm is chosen on the quality of its review and its calendar. A programme's share reduces the fee where it applies; it is not a reason to choose a firm.
- No term may restrict the platform on any other network. A programme that asks for that is declined.
- Line counts and dates in an application are the pack's, at a named commit.

### 7.2 Networks

The launch set is six mainnet networks: Ethereum, Base, Polygon, Arbitrum, Optimism and BNB Chain (the sixth by owner decision on 2026-11-30). The contract code is the same on every one, so the scope table and its line counts do not depend on the network count. What differs per network is configuration, which the launch check reads: the price sources, whether a sequencer setting exists, the sale routes, the token lane to Base. The pack lists the networks and states that difference in one paragraph.

## 8. Tests

1. The line-count script: a fixture tree with known counts; a file in no phase fails; a file in two fails.
2. The leave-out check: a phase 1 facet calling a later-phase selector fails; an extension point passes only when listed.
3. The phase 1 Diamond: the phase 1 test catalogue passes on a Diamond built from the phase 1 manifest alone; every extension point is exercised with nothing installed.
4. The change-table check: a new role-gated setter with no row fails; a row whose function is gone fails; a class A row with a writer fails; a class C setter that accepts a value outside its constants fails.
5. Each lock step: callable only through the timelock; one-way (a second call and any reverse are refused); after it, the closed route is refused by name; nothing else changes.
6. The owner's reach: with every switch off, the platform paused past the escape period, and a code replacement proposed, an owner withdraws their free balance.
7. The users' page: every row of the file appears; the refused word check passes.

## 9. What is built, by whom

| Part | Card |
| --- | --- |
| The phase manifest, the line-count script and the leave-out check | #4111 |
| The change table file, the route finder and its checks | #4112 |
| The lock steps, in the vault code switch, the registry, the settings and the Diamond | #4113 |
| The audit pack and the users' page | #4114 |

All four are built with the refactor (#3926), except the lock steps (#4113), which are built before the tag (amended 2026-12-02, section 7). The manifest and the route finder can be started on today's tree as reports, like the refactor's five reports.

## 10. Alternatives considered

- **Audit everything at once.** More than 83,000 lines, a quarter of it the reward programme, which a first loan does not need. The cost and the time rise, and the first users wait for features they do not use.
- **Deploy everything and switch later features off.** A switched-off feature is still code in the audited contracts and still shares their storage. It has to be audited or trusted.
- **Make everything fixed at launch.** No fix is possible for a fault found in the first months, and the only remedy is asking every user to move.
- **Keep everything replaceable for good, behind the wait.** Users must trust the proposers for ever, and the wait only helps those who watch.
- **Lock facet by facet.** A facet shares the Diamond's storage, so a single open cut reaches everything. It reads as safety and gives none.
- **Hold "top tier only" by a list of approved assets.** That is asset gating, which the platform's principles refuse. The tier rule already decides it.
- **Review the hold discounts apart from the rest of the token (a phase 1b), or bring the token into phase 1.** The discounts alone are about 2,500 lines and call nothing in recycling, but their message to other networks rides the messenger that carries the reward accounting, so reviewing them apart means building a second sender first. The whole token in phase 1 adds about 25,400 lines to a 43,500-line review for features no loan needs. Refused for one round that covers the token whole.
- **Keep the discount, the tier refresh and the entry stamp in phase 1 behind a switch.** The code would be in the reviewed contracts and in every balance write. Three extension points are smaller and say what happens with nothing installed.
- **A hand-kept list of what can change.** It is wrong the first time a setter is added. The compiler finds the routes.
- **Write the lock steps when they are needed.** Then locking is itself a code change to audited contracts, and for the vault code switch it is impossible, since that contract cannot be replaced.

## 11. Recommendation

Scope phase 1 by the one-loan rule (amended 2026-12-15: on every tier, each vault at the top-tier level until its owner raises it, section 4.4), hold that by the tier rule, and leave later features out of the deployment, with the token as one later round. Generate the list of change routes from the compiler, class every row, and put the five lock steps into the phase 1 code. Have the refactor report, per later feature, whether it can live outside the Diamond so that the core's lock need not wait for it.

## 12. Open items

1. The security thread's read of the fifteen features phase 1 was widened by, the conditions on internal match, and the conditions listed per feature in section 4.3.
2. The measured size of the rental branches once the manifest counts them.
3. What must hold at launch for every tier and NFT collateral, with the security review's conditions (#4573), and the grace-period sale (#3334).
3. The quiet period for the vault code lock, and the wording of "critical fix".
4. Per later feature: inside the Diamond or its own contract (the refactor design, read by the security thread).
5. The generated list of change routes, read by the security thread before the classes are set.
