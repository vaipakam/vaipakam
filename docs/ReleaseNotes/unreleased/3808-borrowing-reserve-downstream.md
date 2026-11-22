## Indexer, agent and app — the downstream half of Borrowing A (#3808)

Borrowing A moves a borrower's reserves, limits and standing instructions from the single loan to the borrowing, a group of one owner's loans that share them. The connected app now follows that model. A reserve deposit from a loan page names the loan, which funds the borrowing the loan is in or opens one for it. The borrower's automatic-extension limits are saved through the borrowing-first setter. A withdrawal names the borrowing and the kind of reserve.

The loan page's reserve panel now states two different figures. One is the borrower's whole reserve for the borrowing. The other is what this loan's next extension may draw from it now. That second figure can be lower: payments the standing instructions owe now are kept back first, and only the borrowing's earliest-due loan draws on it for an extension. When other loans share the reserve, the panel says so. Before this change one figure stood for both, which the contract no longer supports.

The Claims page lists reserves by borrowing and kind, with the loans in each. That includes a collateral reserve, which the old per-loan list never showed. A reserve with no loan left in its borrowing is listed as one nothing will draw. The app no longer refuses a reserve deposit under a per-asset pause, matching #3887.

On a protected account whose borrowing carries an exit instruction, adding a loan to the borrowing waits the account's delay. That queued change now gets an inbox row like other delayed changes on a protected account. It names the loan and the borrowing, lists what the borrowing's settings will switch on for the loan (read live from the chain), says when the change can take effect and who scheduled it, and offers Cancel while the chain still shows it waiting. The same row updates when the loan joins, when the change is cancelled, or when a later change replaces it. A lock or replacement of the protected vault cancels every gather still waiting, and the row says so. When an account already holds the most waiting changes of one kind, the app explains the refusal. Activity shows a waiting exit-instruction change cancelled by a lock, and one recorded as in force once due. An immediate addition is recorded in Activity only. Wherever the app first explains a borrowing, it now says what one is: your loans on one pair, managed as one.

The indexer allowlists the other borrowing membership events with reasons, since it does not model borrowings yet. The shared activity rules file the borrowing events under the wallets they name. The Activity page labels them in all ten locales.

Advances #3808. Follow-up: an indexer table for borrowings and their loans (BorrowingDesign §236), tracked in #4027.

> Caveat: the live auto-extend drive is updated but cannot run until a testnet carries Borrowing A.
