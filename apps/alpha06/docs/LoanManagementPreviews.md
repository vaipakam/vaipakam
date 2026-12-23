# Loan management data for the protocol team

## Gaps to confirm before extending the interface

1. A lender may acquire a position mid-term. The interest ledger reports current holder earnings, and the held balance is a separate record. Neither establishes total receipts or net interest for the current holder. Please confirm a read or provide a loan and holder breakdown of interest, fees, prior holder claims, advance deductions, payments to date and net proceeds at settlement. Include units, block and unavailable reasons. Test after a sale, a partial payment and an advance. Alpha06 will keep the records separate until verified.
2. The full payoff includes settlement interest and late charges. Please confirm a single-block itemized full payoff including the source of any discounts. The partial payment preview already provides a breakdown. Do not infer accrued interest from the full payoff less principal.
3. The funded balance directory and owner slots support a paged search. Please confirm coverage of all advance providers, including any unlisted slots. Every candidate needs an individual advance preview. A page with no results says nothing about the entire market.
4. A failed extension plan does not always identify the missing party, limit or funding condition. A read-only verdict with a named refusal and any reopening time would let the interface distinguish these. Until then it reports only the verified window and whether a plan is available.

## Existing reads

Loan deadlines include pause credit. The opening liquidation line belongs to the loan. Health and LTV come from the live risk views. The collateral release limit is a snapshot, with final eligibility checked by simulation. Listing proceeds use the seller bounds for the requested rate and expiry. The sale instruction percentage is an exact price against remaining principal. It is not the listing APR. All estimates can change before execution.
