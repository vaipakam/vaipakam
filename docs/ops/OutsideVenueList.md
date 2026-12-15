# Outside venues: admission criteria and the venue list

A lender may hold waiting money in an outside venue from this list (design:
[`OutsideVenueHoldingDesign.md`](../DesignsAndPlans/OutsideVenueHoldingDesign.md),
4.1 and section 7). This page publishes the criteria a venue must meet and
each candidate's record against them. It is published before any admission
is proposed, and every admission goes through the timelock with its own low
cap. A venue is named here by what it is; naming it is not a recommendation
to any user.

Status of this page: **review of candidates, no venue admitted yet.** No
admission proposal has been queued. A record marked "to confirm on chain" is
not yet known and is not assumed.

## 1. The criteria

A venue is admitted for one asset on one network. More than one venue may be
admitted for the same asset on a network, so that lenders have a choice
(owner decision 2026-12-13); each venue still offers one asset.

| # | Criterion | How it is checked |
| --- | --- | --- |
| C1 | The venue follows the tokenized vault share standard (ERC-4626) and its underlying asset is exactly the lending asset | Checked by the admission step |
| C2 | The asset is one the instant market admits (the top-tier set a flash loan uses) | Checked by the admission step |
| C3 | Placing and bringing back are immediate: no queue, no waiting period, no lockup | Record; a withdrawal limited by the venue's free liquidity is stated as such |
| C4 | No fee on entry or exit, or a fee the record names and the margin covers | Record |
| C5 | Shares do not rebase and carry no transfer hook | Record |
| C6 | **The scheduled-change rule** (design 4.1, 2026-12-13, with security's conditions). The venue's code is fixed, or every change to it is scheduled on chain and takes effect 3 or more days later with no faster path. A change counts as scheduled only when the on-chain schedule names the new implementation address and its code hash. The 3 days count from when the schedule is on chain on the venue's own network; a schedule bridged from another network counts only if the venue's network has no faster path. This covers proxies, beacons and modules. No faster path means no role that can install code at once; a role that can only pause or cancel is fine. A forum or governance notice alone does not count. A proxy's implementation, its admin and every role over it are recorded | Record; the admitted code is checked at every placement and return, and the upgrade watch reads every scheduled change |
| C7 | Total assets and share supply above a stated floor | Checked at admission and at each placement |
| C8 | Reviewed by outside reviewers, and live for a stated time with a clean record of honouring withdrawals | Record |
| C9 | The measured gas of bringing money back is within the return gas, at most 600,000 | Measured by the gas suite before the proposal |
| C10 | Where the venue has a manager who can change where its money is placed (a curator, an allocator or an allocation list), every change that widens the placements (a new market, a raised limit) meets the same scheduled-change rule as C6, or the placements are fixed. A change that only narrows them (lowering a cap, removing a market) may be immediate | Record; the upgrade watch also reads scheduled placement changes, so a widening is seen while it waits |
| C11 | Every setting an admin can change at once that alters what a withdrawal returns (an exit fee, a withdrawal limit) stays within the lowest margin the venue has had since it was admitted, or waits like code under C6. The record lists each such setting, its bound and who can change it. When a count-again step finds terms above that margin, it sets a haircut that covers them in the same step. A withdrawal pause is allowed, and is watched | Record, per venue |
| C12 | The record names how the upgrade watch reads each change path (the schedule contract and the event or view it reads). A venue whose schedule the watch cannot read is marked not counted, and is not admitted | Record, per venue |

A venue built to take its depositors' money to cover losses as a backstop is
out, whatever else it meets: a stability pool that absorbs liquidations, a
safety or insurance module, a first-loss tranche. That is a different thing
from the ordinary credit risk of a lending venue, where a loss its own
borrowers leave unpaid (bad debt) falls on its depositors. A lending venue is
not excluded for that risk; each candidate's record states how its bad debt
falls on depositors (row "Bad debt"), so the lender who chooses the venue
sees it.

## 2. Candidates

The networks are the mainnet set: Ethereum, Base, Polygon, Arbitrum,
Optimism and BNB Chain. For every candidate, the venue address, the
implementation behind a proxy, the size against the floor (C7) and the
measured return gas (C9) are **to confirm on chain** before a proposal, and
are filled in here when they are.

### 2.1 Aave v3, through its ERC-4626 wrapper ("wrapped aToken", stataToken)

| Criterion | Record |
| --- | --- |
| C1 | Yes: the wrapper is an ERC-4626 vault over one aToken. Per asset and network, to confirm on chain |
| C3 | No queue. Bringing back is limited by the free liquidity of the Aave market; at full use a return fails and the fill skips that source |
| C4 | No entry or exit fee. Aave keeps a reserve share of the interest |
| C5 | The wrapper's shares do not rebase (the aToken underneath does) |
| C6 | **To confirm on chain against the scheduled-change rule.** The wrapper is an upgradeable proxy whose admin is Aave governance's Level 1 executor. In Aave governance a change is a payload registered on chain before the vote, so the new code is fixed when it is scheduled; a Level 1 change then waits a 1-day voting delay, a 3-day vote and a 1-day timelock, about 5 days. The wrapper qualifies only if the record confirms on chain, per network, that the proxy's admin is that executor, that the payload is fixed when scheduled, and that no other role (an emergency admin or guardian) can upgrade it; a guardian that can only cancel is fine |
| Networks other than Ethereum | Aave governance votes on Ethereum and its payload is carried to each network's own executor. By C6 the 3 days count from when the payload is on chain on that network, and only if that network has no faster path; to confirm per network |
| C8 | Formal verification of the wrapper is published; Aave v3 has run since 2022 |
| Networks | Aave v3 runs on all six; each wrapper address to confirm on chain |
| Bad debt | A loss the pool cannot recover from its borrowers is recorded as a deficit; what the Aave stakers' cover does not pay falls on the asset's suppliers, and so on the wrapper's share price |
| **Status** | **Candidate subject to the on-chain confirmation in C6.** Held until that record is filled in |

### 2.2 Morpho vaults (MetaMorpho v1.1)

| Criterion | Record |
| --- | --- |
| C1 | Yes: each vault is an ERC-4626 vault over one asset |
| C3 | No queue. Bringing back is limited by the free liquidity of the markets the vault lends to |
| C4 | No entry or exit fee. The vault owner may take a performance fee of up to 50% of the interest |
| C5 | Shares do not rebase |
| C6 | Met for the code: vaults are immutable instances. The vault's curator can change where money is lent: adding a market or raising a cap is submitted on chain with its parameters fixed and waits the vault's own timelock (1 day to 2 weeks, set per vault); lowering a cap is immediate. **Only a vault whose timelock is at least 3 days, and whose owner cannot shorten a pending change, is a candidate** (C10). The guardian can only revoke a pending change, which is fine. The allocator can move money at once among markets the timelock already admitted, within their caps; that stays inside the admitted set and is recorded as such |
| C8 | The vault code is reviewed by outside reviewers and formally verified; each vault's own time live and record to confirm |
| Networks | Ethereum and Base confirmed; Polygon, Arbitrum and Optimism are named by Morpho for vault deployments, to confirm on chain; BNB Chain not found |
| Bad debt | A loss a Morpho market cannot recover is deducted from that market's supply, so it falls on the vault's remaining depositors in proportion to their shares; the vault's markets and their collateral are recorded per vault |
| **Status** | **Candidate per vault.** No vault is picked yet. Each needs its curator, timelock, markets and size recorded before a proposal |

### 2.3 Euler v2 vaults (Euler Vault Kit)

| Criterion | Record |
| --- | --- |
| C1 | Yes: each vault is an ERC-4626 vault over one asset |
| C3 | No queue. Bringing back is limited by the vault's free liquidity |
| C4 | No entry or exit fee; an interest fee per vault to record |
| C5 | Shares do not rebase |
| C6 | Two separate checks under the scheduled-change rule. (a) The code: a vault is created upgradeable or immutable; an upgradeable vault's upgrade admin must act only through an on-chain timelock of at least 3 days with no faster path. (b) The governor, checked for every vault whether its code is immutable or not: a governor can change risk settings and install hooks that can stop withdrawals, so **only a vault whose governor has been given up (a finalised vault), or acts only through such a timelock, is a candidate.** A role outside that timelock may only pause or cancel, never install a hook or stop a withdrawal |
| C10 | The governor decides which collateral the vault lends against and at what loan-to-value; that is covered by (b) above, and the upgrade watch watches the governor's timelock for scheduled changes |
| Bad debt | A loss the vault cannot recover from its borrowers falls on its depositors through the share price |
| C8 | The vault kit is reviewed by outside reviewers; each vault's time live and record to confirm |
| Networks | To confirm on chain for each of the six |
| **Status** | **Candidate per vault.** No vault is picked yet |

### 2.4 Sky and Spark savings (USDS and DAI only)

| Criterion | Record |
| --- | --- |
| C1 | On Ethereum, sUSDS (over USDS) and sDAI (over DAI) are ERC-4626 vaults. On Base and Arbitrum, sUSDS is a plain bridged token with no ERC-4626 functions, and the Optimism savings deployment is withdrawal-only |
| C2 | Whether USDS and DAI are in the instant market's top-tier set is checked at admission; if not, there is nothing to admit |
| C3 | No queue on Ethereum |
| C4 | No entry or exit fee |
| C5 | Shares do not rebase |
| C6 | sUSDS is an upgradeable contract governed by Sky governance; whether its upgrades meet the scheduled-change rule (on chain, fixed, 3 or more days, no faster path) is to confirm. sDAI's upgradeability is to confirm |
| C8 | To record |
| Networks | Ethereum only. Out on Base, Polygon, Arbitrum, Optimism and BNB Chain |
| Bad debt | Depositors earn the savings rate set by Sky governance and do not lend to individual borrowers; the stablecoin's own backing is the risk, recorded as such |
| **Status** | **Candidate on Ethereum**, subject to C2 and C6 |

### 2.5 Compound III

Compound III's market token is not an ERC-4626 vault, so it is considered
only through a reviewed ERC-4626 wrapper. The wrapper published by Compound
(CometWrapper) is ERC-4626 and sits behind an upgradeable proxy governed by
Compound governance; its mainnet deployments are listed by its authors as
upcoming, and no outside review is named.

**Status: out until** a wrapper is deployed on a network, reviewed by
outside reviewers, and its upgrade path meets C6.

### 2.6 Not admissible

| Venue | Reason |
| --- | --- |
| Liquity stability pool | Deposits absorb liquidations, so a lender's money can be taken for another party's loss; not an ERC-4626 vault |

## 3. What happens next

1. On chain, for each candidate: the address, the proxy and implementation,
   the upgrade or vault timelock, the size against the floor, and the
   asset's tier. Each record also lists, for C6 and C10, every change
   path with the schedule that names the new implementation and its code
   hash, and, for a venue that places money in other markets, every inner
   market's upgrade path and delay; for C11, every instant setting that alters a withdrawal, its bound
   and who can change it; and for C12, how the watch reads each path. Each
   record above is filled in.
2. The gas suite measures the return gas of each candidate (C9).
3. Each venue that meets every criterion gets its own admission proposal
   through the timelock, with a low cap, published here before its delay
   starts.
4. On testnets the list holds a plain test venue over a test asset, named
   as a test venue.
