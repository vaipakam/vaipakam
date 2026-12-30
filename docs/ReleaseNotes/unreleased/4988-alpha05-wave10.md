## Thread — alpha05 follows the new contracts: NFTs are sent, settings are named, repayments wait (PR #5309)

An NFT is no longer approved for the protocol to pull. Wherever a flow sets an NFT aside (as collateral, for rent, or simply added to the vault), the wallet sends it to the owner's own vault, and that one send names exactly what it is for. An NFT that already rests free in the vault is set aside by a signature instead; a protected account always sends. If something stops the flow after the NFT has arrived, the page says so: it rests in the vault, set aside for nothing, and can be withdrawn.

Every step that adds to a vault now states the version of the account's settings the owner was shown. If the account was loosened in between, the step stops once with plain words before anything is asked of the wallet.

Repayment stays open while a loan can't default because a price is missing, and the pages say so. A claim can be collected in parts when a token refuses one of them. The fee texts follow the yearly limit and announced rises, and the loan page states a very small opening fee as such instead of calling it unrecorded.

"Run it yourself" carries the keeper's four new steps, and the guide describes all of the above.

The app also says less when it knows less. A finished step calls a part "not done" only when something shows it: the transaction failed, its own record says otherwise, or the chain still shows the old value; a missing record alone is "not known". A step's review and result now belong to one network and one wallet, so the same loan number on another network never shows them. Contacts, shared lists and alert settings kept in the browser that can't be read are said to be unreadable and are never written over; starting a new list is its own confirmed step. When a network doesn't answer while a passkey account is looked up, the app says that instead of "no account".

A withdrawal stops before the wallet when the protocol's own test run would send it somewhere else than the review said. Any second signer may co-sign a waiting payout, also after another one has. A contract wallet may now take back an asset it sent straight to its vault.

An NFT behind an overdue loan can be sold on its loan's page where the borrower allowed it: anyone starts the sale, and any wallet buys at the falling price, stating the most it takes. An NFT that its own contract kept in an ended listing's locker is shown with the step that brings it home. A secondary signer can sign an approval or a cancel of a waiting payout and pass it as a link for any other wallet to send. A waiting change of the Ready period can be cancelled, and a new vault's first higher risk level is shown as counting at once.

Before an NFT leaves the wallet, the app works out the vault's address from its own record of the network and stops when a node names another one. Withdrawals name the least that must arrive, and a payout that would deliver less is cancelled and asked for again.

Advances #4988.
