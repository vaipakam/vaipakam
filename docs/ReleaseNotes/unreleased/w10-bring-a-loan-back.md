## Thread — A loan just below its line is brought back, not closed

When a loan's health falls below 1 but stays at or above 0.95, a liquidation now sells only the part of the collateral that brings its health back to 1.05. The loan stays open, and the rest of the collateral stays with it. The whole loan is closed when its health is below 0.95, when it owes a very small amount, when a part sale cannot bring it back or would leave a very small amount, or when its grace period has ended.

The platform decides which of the two it is before anything is sold, and one read says so with the reason. The person who sends the liquidation does not choose. The rule is the same for a loan with one collateral asset, for a basket, for a sale over several venues and for a match between two loans. The route where a liquidator pays the whole debt and takes the collateral at a discount is refused while a part sale can bring the loan back.

After a part sale the health is read again, and the step is undone if it is not at the target. A part sale that fails is recorded, but the loan does not go to the lender in kind while its health is at or above the line and its grace runs.

One event states how the proceeds of a part sale were divided: principal, interest, late fee, the lender's part, the treasury's part, the handling fee and the reward of the sender. It is the same event for one collateral asset and for a basket. The separate partial liquidation, whose sender chose the size, is gone, with its settings.

An open loan keeps the line and the target it opened with.
