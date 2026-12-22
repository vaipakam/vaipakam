## Launch list — basket loans stay off until every step works

A basket loan is backed by two or three collateral assets. Some steps on an open one are not built yet: repaying it in full or in part in the lending asset, adding or withdrawing collateral by hand, closing it early, the lender selling it directly or by listing, and paying from the reserve. Eleven public reads also fail once a basket loan is open: six for the whole network, two for the wallet and three for the position.

The launch list now has a row for this. It is on only when the deployed code states that all the steps and reads work, so repayment alone does not turn it on. A main network needs the row on, so the launch check refuses mainnet until then.

Test networks keep the basket switch off as well. The testnet settings file writes it as off with the reason, so a fresh testnet deploy does not switch baskets on. While the switch is off, no basket offer or Auto-lend slot can be created and no basket loan can open by acceptance, matching, a signed offer or a slot. Tests now cover each of those routes.

Advances #4537.
