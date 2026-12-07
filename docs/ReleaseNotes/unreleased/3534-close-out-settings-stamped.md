## Lending — the liquidation handling fee and the liquidator incentive cap are fixed when a loan opens (#3534)

Each loan now records, at origination, the treasury's liquidation handling fee and the protocol cap on the liquidator's incentive, as it already records the treasury fee on interest and the discounted-liquidation discount. Every forced sale, partial liquidation and forced-sale plan reads the loan's own figures, so a later change to either setting applies to new loans only and never re-prices an open loan's close-out. A collateral's own incentive ceiling still lowers the cap where one is set. Both figures are on the loan record.

Closes #3534
