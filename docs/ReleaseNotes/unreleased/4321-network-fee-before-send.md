## Indexer, agent and app — network fee before you send (PR #4330)

On Ethereum, a step in the connected app that opens or changes a loan now stops once before the wallet prompt on a short card. The card states the loan amount and the step's estimated network fee three ways: in the network's coin, in the unit of account, and as a share of the loan amount. It says nothing has been sent yet, that the figure is an estimate at the current fee level which can change before the transaction is confirmed, and it checks the estimate again every 30 seconds while it stays open. Continue goes on to the wallet; Cancel sends nothing.

The estimate is taken from the exact transaction about to be sent, after any token approval and, for an accept, after the user has signed the terms, because the network refuses to estimate a step whose approval or signature is still missing. For an accept the card also says the signature works only from the user's own wallet and only until its stated time, so stopping there leaves nothing to undo. When the network refuses the estimate (the offer was taken, the price moved), the card shows the reason and no fee, and Continue stays unavailable. A part it cannot read (the coin's value, the share) is said to be unread, never filled in.

Whether the card shows is a per-network setting in the app's chain list: on for Ethereum, off elsewhere, where the fee is small and the card would only add a tap; there the wallet shows the fee as before. The Help page lists the setting for every network. Where the card shows on a network that also charges a data fee for posting to Ethereum, it says the figure leaves that fee out. The card states facts only and suggests no other network, size or timing.

The steps covered are the accepts (including a signed order fill and a rental), a desk match, repay and partial repay, adding and withdrawing collateral, early close, obligation handover, offset, the periodic-interest settlement, the direct loan sale, the default trigger and the batch close-out. Funding or withdrawing a loan's payment reserve moves the user's own money and is not covered.

> Caveat: there is no Ethereum deployment yet, so the card is proved by component tests on chain 1 and by a test with the setting off; the live review happens on the first Ethereum deploy.

Advances #4321 (the two app rows; the launch-wave row is governance's).
