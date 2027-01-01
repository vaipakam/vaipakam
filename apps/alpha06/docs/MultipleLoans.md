# Comparing several loans on Home and Markets

## Decision

Keep one amount and one APR limit. Compare full combinations without asking users to split amounts manually. Each loan must pass the rate limit individually. For example, borrowing 200 using 100 at 5% and 100 at 7% gives a principal-weighted APR of 6%. A 6% ceiling rejects that combination. A 7% ceiling can admit it. The loans still have separate collateral, fees, deadlines, repayment and liquidation risk. A lower APR can cost more over a longer term.

## What the protocol does

- The functional specifications in docs/FunctionalSpecs/Alpha06ConnectedApp.md (Review and execution), LendingBalances.md (Discovery and execution) and KeeperOperations.md (ordinary matching and fresh offers) distinguish immediate execution from posted liquidity.
- apps/keeper/src/matcher.ts and the external keeper's offerMatcher.ts walk candidates with bounded work. The platform matcher submits matchOffers for a pair and matchIntent for an eligible rule. The ordinary pass precedes the intent pass. Repeated fills can produce several loans if the remaining amount, minimum fill, timing, rate, collateral, risk settings and live switches allow it. There is no price-time guarantee or automatic all-or-nothing sweep.
- LibOfferMatch and RateLinkFacet.matchRate choose the midpoint of overlapping effective rate ranges for matched orders. Direct acceptance and instant quotes have their own pricing. A posted rate or rule floor is not a promised execution rate.
- InstantMarketFacet and InstantFillFacet apply live permission and network limits. Alpha06 instant.ts checks the quote and supports one exact direct leg with one consenting instant slot under stricter conditions. Ordinary Auto-lend estimates after posting do not prove instant availability. Never add these estimates to direct liquidity or count a shared lender balance twice.
- Alpha06 routing.ts, atomic.ts and Allocation.tsx already support a borrower reviewing up to three whole direct offers, together or separately. The atomic route is borrower-specific. There is no equivalent verified lender batch in Alpha06.

## Interaction

1. Keep individual orders visible. When a complete combination exists, show the number of loans, principal, weighted APR and the contribution and terms of each order. Use the same result components on both pages. Keep details expandable on narrow screens.
2. Borrowers compare direct routes by estimated interest plus fees using existing Markets preferences. Home defaults to cost. Respect the collateral total and minimum time on every leg. Use existing reviews and never submit on discovery. Offer the optional live instant comparison separately. Preserve the posted-request Auto-lend estimate, its freshness checks and its separate consent.
3. For lenders compare whole requests under the maximum duration and above the APR floor. Respect any per-request collateral floor. Show an exact two or three request combination from a bounded sample, highest weighted APR first, fewer loans on a tie. This is an illustration, not a reservation or projected yield. Each request gets a separate review. Never chain signatures or imply the entered amount is a persistent spending limit. Recheck balances and orders between loans. Auto-lend remains the way to share one balance across future requests.
4. Do not create a new order type or change matching, approvals, network caps, keeper settings or contracts. A stale or failed preview must not turn into another funding route automatically.

## Verification

Test exact coverage, per-leg bounds, duplicate IDs, missing inputs, own orders, expiry, collateral and timing. On a fresh local deployment exercise both wallets at 390 and 1366 px in light and dark. Check that comparisons cause no signing, inspect screenshots and verify transaction reviews independently. Live keeper priority and public matching are outside local verification.

## Root check

The shared rule for direct eligibility is planning.ts exclusion via matches. Keep it unchanged. A missing lender date means Infinity in Trade.Ticket and a blank APR means zero, removing the corresponding filter. Validate actual order durations even in this mode. Home still requires complete inputs. Strict exact principal belongs at the combination level, since applying it to each part would exclude every split.

Two selection functions are needed because the sides have different objectives and execution rights. routing.allocate already handles borrower costs, aggregate collateral and full coverage. Reuse it. multiLoan.requestBundle is the single host for lender combinations, including optional filters, the 48-request bound and exact rate weighting. Both use matches and routing.summarize. No page implements its own eligibility or pricing algorithm.

Caller inventory from source searches for matches, allocate, requestBundle, routeStep and route consumers in apps/alpha06/src

| Path | Compatibility |
| --- | --- |
| SimpleOrder → quickMatches and Trade.Ticket → directSearch → matches | Individual results work unchanged. Home and Markets add a sibling comparison. |
| planning.depth, alternatives and smallerLoan → matches | Unchanged. They keep their existing search overrides. No combination is added to depth. |
| SimpleOrder → HomeRoutes and Trade.Ticket → allocate → Allocation | Home adds the shared plan and collapsible summary. Markets retains preferences and review actions. |
| Allocation → routeStep → main → AtomicDialog → atomic.ts, or ReviewDialog → protocol.prepare → routeBlocker | Unchanged. Atomic preparation reconstructs each step. Separate confirmation advances through main only after review. |
| Both pages → InstantBorrow → InstantReview | Home adds the existing optional check. The Markets comparison and instant quote checks stay unchanged. HomeFunding projections remain independent. |
| HomeRoutes and Trade.Ticket → Requests → requestBundle → matches | New shared lender illustration. Each button passes one existing take to main → ReviewDialog → protocol.prepare. No atomic route, persistent budget or chained submission. |

No keeper pass, Diamond self-call or indexer handler calls these client functions. No change to their interfaces is needed. Routing tests exercise per-leg limits and the freshCombination browser cases exercise both consumers.

## Alternatives considered

A single cross-side transaction builder would incorrectly reuse borrower approval and collateral checks for lenders. Summing all posted Auto-lend estimates with individual orders could double-count one deposit. A keeper priority change would require separate protocol work and could not guarantee a pending transaction's final order.

## Recommendation

Use the existing immediate and posted paths with separate consent. Compare costs for borrowers and rates for lenders. Show the exact loan terms again before every signature.

## Follow-up design and root check

A confirmed direct lender take consumes the principal from the current search. SimpleOrder and Trade.Ticket pass the same scoped review callback to individual and combined request buttons. ReviewDialog invokes that callback only after successful execution of a loan. Approval resets, access setup, abandoned reviews and other wallets cannot spend this draft. A fully spent Markets budget must stop results until explicitly edited, since an empty Markets limit ordinarily means unrestricted search. Never resize an existing Auto-lend rule. Other ReviewDialog callers stay unchanged.

orderBook.ts hosts the suggested minimum. Keep the familiar four-part suggestion for standing Auto-lend rules and existing tickets. Add an explicit eight-part alternative to SimpleOrder and Trade for ordinary flexible orders only. Round up and respect the protocol floor. More parts incur separate management and transaction costs. The app has no reliable conversion for future gas, so do not invent a gas estimate or change consent silently. Direct acceptance can close a flexible request at its minimum. Match-only residuals remain available to the protocol matcher.

The lender batch shares the strict send path in atomic.ts with borrower acceptance. Check every signed nonce, size principal approval by total, simulate all items together, verify each receipt and keep activation confined to isolated tests until protocol clearance. AtomicDialog remains borrower-only. No production wallet or user setting can select the test path.

instant.ts is the shared execution boundary for HomeRoutes and Trade via InstantBorrow. In addition to the existing direct plus instant fallback, rank native source lists at a single block under the three live limits. Use a joint preview to account for shared deposits. Require full principal, no skips and per-fill APR protection. Revalidate the same plan and simulate the actual transaction. A native list is one borrowing. Existing separate direct acceptance and single-source checks stay intact. The UI must distinguish discovery from guaranteed funding.

Native fills must share one reviewed APR. The contract accepts one ceiling, so unequal rates could reprice between simulation and inclusion. Filter before ranking, recheck the joint preview and enforce the shared rate when sending. Keep separately bounded routes available. Use the 32 million transaction limit on Arbitrum Sepolia and 16,777,216 elsewhere. Check the block and live protocol limits too.

### Alternatives considered and recommendation

Keep keeper execution outside the frontend. Improve candidate allocation in the app by considering exact cover and bounded combinations before splitting across more sources. A separate keeper change would need replay and operator checks in its own repository scope. Never send automatically, silently relax limits or sum independent previews. Prefer the cheapest qualifying route including fees, with the existing preference for fewer loans available in Markets.

### Root check for route comparison

HomeRoutes and Trade previously kept a single winner from allocate and another from quoteInstant. Preserve the best direct plan per count and the first fully checked instant plan per source class and count from one snapshot. Rank the resulting full-amount choices by interest at maturity plus opening fees with the existing loan-count preference. Show execution gas separately. A posted request still awaits matching and cannot compete as a confirmed quote. For lenders compare weighted APR at equal principal, without promising duration, reinvestment or a return. No automatic switching during review. Recheck only the selected instant route before execution.

The app has no reliable conversion of future network fees into every loan asset. A user can enter an estimated per-loan cost in the loan token. Ten basis points is a visible calculation assumption. The proposed minimum is the maximum of the protocol floor, one eighth rounded up and one thousand times that estimate. Only explicit application changes the draft. Auto-lend rules, keeper priorities and contract behavior stay unchanged.

The protocol team confirmed that the signed native call does not bind per-source amounts. Keep the exact simulation before signature. For a mined native receipt validate the ordered sources and reported skips, distinct loans, one borrowing, exact principal and collateral, wallet ceiling and the common APR. Reproduce InstantFillFacet rounding with the remainder on the last fill. Display the actual lender, amount, APR and collateral. Retain exact individual checks for separate calls.

## Recovering an instant submission

Home and Markets use the same pending hash per network, deployment and wallet across pairs. Hide direct alternatives as soon as the wallet returns a hash. Check the record again during direct review and immediately before sending a direct or combined borrow. Recheck reads the previous receipt without submitting a new order. A mismatched receipt or transport error keeps the hold. If the network explicitly returns no receipt and the mined transaction count has advanced past the recorded nonce, show the existing wallet and Portfolio warning without claiming success. The browser record cannot protect a different device or survive cleared storage.

For posted orders the fee estimate covers later actions such as repayment or claiming. The sender pays for submitting the match. This guidance changes neither the minimum calculation nor transaction parameters.
