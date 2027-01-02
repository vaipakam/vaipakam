# Release Notes — 2027-01-01

These notes cover the changes merged on 1 January 2027. The tenth contract release now runs on the three test networks, from a fresh deploy whose planned settings were read back from the live networks and matched. The main app can now help the owner of an account whose key is lost or may be in other hands: lock the account, move it to a new wallet, or send what is free in it to its recovery address. A wallet that manages a moved account can repay its loans, collect what they pay, and see that account's notices.

A withdrawal says when the platform is paused and when it could leave. On the operations side, the service that proposes sanctions delistings clears a lapsed proposal away by itself and makes it again only if the published files still support it. Pull requests into a shared wave branch now run the short checks, and the long tests run on that branch at night.

## Thread — The app can recover an account: lock it, move it to a new wallet, or send its balance to its recovery address (#5097)

An owner who has lost their key, or thinks somebody else may have it, can now open "Recover an account" from the vault page or the protection page. A signer can open it for an account they protect. The page says what the connected wallet may do for that account and which steps are open to any wallet.

The lock comes first. It needs one signature, moves nothing and can be undone. The page then says when the account could be unlocked at the earliest, and whether a known signer can cancel an unlock. An account without protection has no recovery address to send to, but its owner can lock it here too, and the page says that the owner's own withdrawals then wait for the unlock as well.

If the signers can move the account to a new wallet, that choice comes before the final one, with the earliest date of every step. Only the named wallet completes the move. The account's loans and offers follow in a second part: the new wallet asks for them, waits, and then any wallet can send the step that moves them, only to the new wallet. The page shows one step at a time and names each position that can't move and why. If the key is only lost and nobody else can have it, the page says the lock isn't needed.

The final step sends what is free in the vault to the recovery address in force, and to no other address. Before it, the page lists what will be sent, what stays and why, and asks the user to confirm that the recovery wallet's key is still in the right hands. The send carries the address the user confirmed, and the vault refuses it if another one is in force by then. It can't be undone: the account stays locked, and anything it receives later can go only to that address. If the step isn't possible now, the page says why.

Money the account had set aside, for lending, for a loan or behind an offer that is open or expired, can be brought back into the account's own vault and then sent on. Any wallet can take these steps; it pays only the network fee.

After each transaction the page names each token and amount from the transaction's own record. If it can't read that record, it says so.

A new check lists every step the vault's protection, recovery and position contracts offer an owner, with the page that has it or the reason none does. The settings still missing from the app are in #5111. Texts that are new or changed show in English until they are translated. No contract changes.

> Caveat: a recovery address can't ask for the account itself in the app yet. That is a later part of #5097.

_Committed 2027-01-01 23:03 UTC (ac5c916af)._
<!-- assembled-fragment: 5097-recover-an-account.md sha256=78702f72395a421b11723628d075eca168b809b2154aa58b6032feced8d1d0f4 -->

## Thread — The app lets a wallet repay and collect for an account it manages (#5123)

When an account is moved to a new wallet, its loans and offers stay in the account until they can be moved too, and for good on an account sent to its recovery address. A loan can fall due in that time. The wallet that manages the account now can act on those loans in the app.

The loan page asks the chain who manages the account that holds the position, the same question the contracts ask. A wallet that manages it can repay the loan in full or in part, add collateral, and collect what the loan pays. The page says so at the top and again before each signature: the payment leaves the connected wallet, and what the position pays goes to the account's vault, not to that wallet.

The Positions page lists the loans and open offers of every account the wallet manages, under that account's own heading, and its offers can be cancelled there. If the app can't read them, it says so and reminds the user that a loan may still fall due. The account recovery page links to this list.

A wallet whose account was moved is told which wallet manages it now, and is no longer offered steps the contracts would refuse. If the app can't read who manages an account, it offers no step.

Selling, refinancing, closing early, taking collateral back and standing instructions are not offered for a managed account yet; the page says which it offers. No contract changes.

> Caveat: this is the main app only. The same change for alpha05 is part of #5123.

_Committed 2027-01-01 23:03 UTC (ac5c916af)._
<!-- assembled-fragment: 5123-act-for-an-account-you-manage.md sha256=e8370bcc70ab8a1486dfd7c4c14f184cb2b0b5d3d242e411fe44b23600d06fd4 -->

## Thread — The app shows a manager the notices of the accounts they manage (#5123)

When an account is moved to a new wallet, its loans stay in the account, and so do the notices about them: a loan falls due, a repayment came in, a loan ended. Those notices are addressed to the account. The wallet that manages it now had to open the Positions page to learn of them.

The bell in the main app now reads both: the notices of the connected wallet, and those of every account it manages. A managed account's notice names the account, and a tap opens the loan, where the manager can repay or collect. The app asks the chain which accounts a wallet manages, so the list is right as soon as an account is moved, and it includes the account's earlier notices.

If the app can’t read which accounts a wallet manages, or one account’s notices, the bell says that some may be missing. What was read is kept for each account on its own, so an account’s earlier notices are new until the manager has opened them, and notices that could not be shown are never counted as read.

A notice about an account's reward has no link, because the claims page it would open lists the connected wallet's own rewards.

> Caveat: this is the bell in the main app. Telegram and push messages still follow the wallet that set them up.

_Committed 2027-01-01 23:03 UTC (ac5c916af)._
<!-- assembled-fragment: 5123-notices-for-an-account-you-manage.md sha256=0de2c2f2bf0e6aed25cf984407532469cb05d8dd9ce90294010e8a3afc02452d -->

## Thread — A withdrawal says when the platform is paused

While the platform is paused, nothing can leave a vault, so the app says that, keeps the withdrawal off and gives the date the emergency exit opens, if one will open. An account with protection on can still ask for a withdrawal, because that only puts it in the account's queue; the app says that it is paid no sooner than the pause ends or the emergency exit opens.

_Committed 2027-01-01 23:03 UTC (ac5c916af)._
<!-- assembled-fragment: APP-withdrawal-while-paused.md sha256=94b9e990ca1778fd91d31638a8cc82b75c60dba4dcbee77eedbd5b63441cda6d -->

## Checks for pull requests into a wave branch, and nightly long tests

From the next wave on, each task merges as a small pull request into one wave branch, and the wave goes to main as one. Until now the checks ran only for pull requests into main, so a small one would have had none.

A pull request into a wave branch now runs the short checks: the contract build with its sizes and routing, the generated files, the deploy scenarios, the test suites the change can reach (at most 50; what is left out is named), the type checks and the unit tests. They carry their own names, so they can't stand in for the checks main asks for.

On nights when a wave branch moved, the full contract regression, the normal checks and the browser and keeper scenarios run on its tip, one branch at a time. A red night opens one issue, which closes itself after a green night.

The check that a change of behaviour names its statements, and carries a release note, now also runs on the pull request before it merges. It still only warns.

> Caveat: the suites are picked by the names a change can reach. One that reaches a changed contract only through another contract can be missed until the night.

_Committed 2027-01-01 18:24 UTC (dc4733f64)._
<!-- assembled-fragment: ci-wave-branch-checks.md sha256=7b80a483e659898ea43137d2b4ccf414c691613c91a865b98e4124509f23b6d1 -->

## Thread — A lapsed delisting proposal is cleared away and made again

A proposal to take an address off the sanctions list can be applied for fourteen days after its waiting time. The service that makes these proposals noticed when one had passed that date, said so, and left it there. The old proposal kept its addresses reserved, so a wallet that OFAC had already taken off its list stayed on ours until a person cleared the proposal by hand.

The service now clears a lapsed proposal away itself, whoever made it and whatever else is true of it. A later run proposes the addresses again if OFAC's files still support it, with a new waiting time in full, so the Safe has the same chance to stop it as before. A veto stays in force, and an address the clearance check flags is still left to the Safe. The operations chat is told each time, because a lapse means something kept the proposal from being applied.

_Committed 2027-01-01 14:36 UTC (3235beffe)._
<!-- assembled-fragment: sanctions-lapsed-proposals.md sha256=f5ada06b801b1238b669253eeeb36c4d0ba90ecd0d502c79ca454d2203a05668 -->

## Thread — Fresh testnet deploy of wave 10 on Base Sepolia, Arbitrum Sepolia and BNB testnet

A fresh deploy of every contract, from commit b57594faaa, on the three
testnets. All three Diamonds sit at 0x97D17D210a41A919485d055C6cBa5777E2D3Cbf1
with 205 facets. The position NFT, the vault beacon, the platform token and the
timelock also have one address on all three. The earlier Diamonds are recorded
in the archive manifest, so the indexer starts a new epoch on each network. This
change carries the new records and the deployments bundle the apps and Workers
read.

After the last step every planned setting was read back from the live networks
and compared with the desired-state file: 337 of 337 rows are in order.

The run stopped at its very last check on BNB testnet, which only reads, because
one answer from the network's node did not arrive. All sending was finished by
then. The rest of that check was done by hand and is clean.

Each network now also has two test NFT collections that support rental, listed
under the test assets in the deployment records, beside the multi-token
collection.

Four new contracts are classified for the watched-contracts list: the record of
platform pauses and the three that carry a vault's withdrawal limit, its owner's
own limits and the replacement of its owner wallet.

Alpha06 recognises a test token by its address and a fingerprint of its code. Its
list now names the nine new test tokens, read from the three live networks; the
wrapped tokens are the same as before. The Arbitrum and BNB test tokens share
their addresses this time, so the test that keeps networks apart now picks a
network whose tokens differ.

> Caveat: the arb-sepolia and bnb-testnet provenance stamps read "(dirty)" because the phases ran one after another and the first chain's uncommitted records counted; the source tree was clean.

_Committed 2027-01-01 14:35 UTC (cf6f494fd)._
<!-- assembled-fragment: testnet-fresh-deploy-wave10.md sha256=24bc00df1979a5be2aa3db57dde3e7eddefc042ebd35dee75e53486ec35375ff -->
