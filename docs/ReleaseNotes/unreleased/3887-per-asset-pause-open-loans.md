## Thread — The per-asset pause on open loans (PR #4096)

The per-asset pause now applies one rule to loans that are already open. While an asset is paused, on any open loan whose principal asset or collateral asset it is, a step that lets backing leave the loan or opens a new term on it is refused by name (the existing asset-paused error), and a step that adds backing or pays the loan down stays open. Repayment, default, liquidation, claims and every other close-out stay open as before.

What stays open under the pause: adding collateral by hand, funding either of the loan's reserves, the standing instructions that top up collateral and pay interest or the due repayment from those reserves, and repaying in full or in part (including from collateral). Before this change the pause refused the first four, which only held borrowers back from lowering their own risk. Only the protocol-wide pause skips the standing instructions now.

What is refused under the pause: a partial collateral withdrawal (its size is worked out from the loan's two prices, and a paused asset's price may be the thing that is wrong), the in-place extension (it starts a new term), and the obligation handover to a new borrower. The sizing view for a withdrawal reads zero while the pause stands. Refinance and offset were already refused through offer creation and acceptance; tests now pin each route.

The extension window read now also names the paused asset that blocks an extension, so the keeper can skip the loan without a failed transaction and the app can show why. A pause ends nothing: both sides' extension limits stay, no due date or grace end moves, and the extension runs as usual if the pause lifts before grace ends.

Separately, a borrower whose positions are held by a vault lock (a retired account, a locked protected vault, or a holder lock without protected mode) can no longer sell collateral to repay through either swap-to-repay route or the limit order, and an order committed before the lock does not fill while it stands. A protected holder under the payout delay is unaffected. The rule is the same one a position handover already applies, now written once.

> Caveat: the pause never stops liquidation, default or repayment, so it gives no protection against a price that reads falsely low; that case relies on the price guard and the protocol-wide pause.
