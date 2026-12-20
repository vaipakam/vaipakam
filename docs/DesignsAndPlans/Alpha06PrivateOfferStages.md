# Phase 6 · Widen access to a lending offer over time

Protocol integration proposal, dependent on the [Phase 5 format and deployment checks](Alpha06PrivateOfferLists.md).

## Problem and outcome

A lender may want to give a known wallet first choice without leaving funds idle indefinitely. Separate offers introduce duplicate exposure and require manual cancellation. Sign one offer and one schedule with a single fill limit. Only eligibility widens. The rate, collateral, term rules and original expiry still apply. No loan opens just because a time is reached.

## Lender and borrower views

Ask **Who can take this offer?** Offer three optional steps in order, **One wallet**, **Selected wallets**, **Everyone**. The first enabled step starts immediately. Each further step needs a start time. Show exact local date, time, time zone and UTC before signing. Reject ambiguous or nonexistent local times until resolved. Show the timeline, earliest permitted acceptance and final expiry. Warn explicitly before terms can become public. Changing recipients or dates requires cancellation and a new signature.

The borrower sees whether they can accept now, the next relevant opening, and expiry. Recheck chain time, state and eligibility when opening the link, at each transition, on return to the tab and immediately before signing. Never auto-submit. A named wallet stays eligible throughout. A list wallet stays eligible after its step starts. Each receives only its own link. Verify the active wallet after a switch.

## Valid combinations

A is the named wallet, R is the list root, L is list start, P is public start. Omitted fields are zero. Times are UTC chain seconds.

| Access | Signed restrictions |
| --- | --- |
| Everyone immediately | None |
| One wallet only | A |
| List immediately | R |
| One wallet then everyone | A, P |
| List then everyone | R, P |
| One wallet then list | A, R, L |
| One wallet then list then everyone | A, R, L, P |

Require nonzero later starts in strictly increasing order before expiry. A and R together require L. Reject delayed public-only access, dates with no matching step and attempts to narrow access. Apply whole-day due-by eligibility independently. Never extend the offer to reach a later step.

## Agreed publication rules and pending deployment checks

- Confirm inclusive start boundaries at the chain timestamp, expiry comparison, minimum lead time, and named refusal codes in the ABI and error catalogue. Preview and execution must agree at each boundary. The client clock alone grants no access.
- Keep offers private by default. When the lender sets an Anyone from date, preselect scheduling and allow manual publication instead. A checked box is never authorization. Require a separate lender signature under the deployment domain covering the offer hash and release time. Verify smart accounts through their signature check. Send only signed terms and consent to the restricted store. Never submit wallet lists or proofs. Manual publication is available only once public eligibility starts.
- A signed withdrawal before release permanently stops the schedule. After release it permanently removes the listing. Both are irreversible for this hash. Reject replayed consents. Link holders remain eligible under the signed terms. Only a confirmed on-chain cancellation stops future fills. To change dates or list again, review a new draft, cancel the old offer, wait for confirmation and sign the replacement separately.
- Treat the offer hash as a bearer credential for publication status. Do not log, cache, forward to analytics or expose it in navigation. Read publication state alone from the indexer. Keep eligibility, remaining principal and funding distinct. Read the fill record and spendable Ready balance at one chain block and display that block. Funding can change. The current contract marks both cancellation and final fill as consumed, so show the ambiguity unless independently resolved.
- Await the signed consent and withdrawal formats, status endpoint, deployment capability and drill evidence. Keep all publication requests disabled until then.
- Exclude restricted rows from every public read, aggregate, cache and matcher until public access starts. On release recheck remaining capacity, cancellation, expiry, funding and eligibility. Suppress consumed or expired rows. Reconcile reorgs and delayed jobs without relisting consumed offers.
- Test every combination one second before, at and after each boundary, with invalid schedules, clock skew, proof reuse, changing accounts, competing cancellations and fills across transitions. Check that all paths share one limit and that sanctions checks apply to every taker.
- Require local fork coverage and a testnet rehearsal of the complete timeline with independent wallets before enabling it per deployment. Leave the current single-wallet flow available only where its signed format is supported.
