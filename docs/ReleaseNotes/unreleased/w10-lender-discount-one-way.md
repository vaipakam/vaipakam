## Thread — A lender's interest-fee discount is always a lower fee (PR #5309)

A lender who has earned a discount on the platform's fee on interest now always receives it the same way: the fee taken in the lending asset is lower, and the difference stays with the lender. The second way, in which part of the fee was paid in VPFI from the lender's vault once an operator had set a VPFI price, is removed.

No VPFI leaves a lender's vault for a discount any more, and the platform needs no VPFI price to give one. Whether VPFI can be moved at that moment has no effect on repaying, closing, selling or liquidating a loan.

How large the discount is does not change: it is still the tier earned by holding VPFI, for a lender who agreed to use it, plus the added part for a loan opened in the full mode, up to the same limit.

Each time a discount lowers a fee, the platform records one event with the loan, the holder of the lender position, the asset, the full fee and the amount it was lowered by. The records that described the VPFI payment are gone.

The operator settings, the deploy step and the deploy environment values for the VPFI price are removed with it. A deployment has nothing to set for this any more.
