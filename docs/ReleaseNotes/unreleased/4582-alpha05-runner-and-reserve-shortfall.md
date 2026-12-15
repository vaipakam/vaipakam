## alpha05 — is the runner on, and how short a reserve is (PR #4583)

A borrower's loan page in alpha05 now says whether the platform's automatic runner for standing instructions is switched on, switched off, or not known on this network. It does the same for exit instructions. The answer comes from the capability service's keeper report, the same source the other runner lines in the app use, and the page shows when that report was made. Every line also says that each step stays open to anyone, so nobody reads "on" as a promise that the step will run.

A new facts section, "Standing instructions on this borrowing", shows the owner's payment reserve and collateral reserve. Beside each one it shows what the protocol's own plan would pay or move from that reserve now. Every step the plan skips now is listed with its reason, and called still owed rather than "nothing due". For a repayment, the section shows how much the reserve is short, using the figure the protocol gives. For an empty reserve the protocol gives no figure, so the section says the reserve is empty and states no amount. It also says that the protocol sizes payments and top-ups only once they can run, which is why later amounts are not shown. When the payment reserve holds less than an interest payment, the plan pays what the reserve holds and the rest stays owed, and the section says that too.

A recorded skip in the result of a step the borrower sends now gives the shortfall amount when the reserve is short.

Until the keeper's health report is connected to the capability service, every runner line reads "not known", which is the honest default.

Closes #4582
