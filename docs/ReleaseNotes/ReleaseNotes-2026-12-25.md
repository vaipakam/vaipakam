# Release Notes — 2026-12-25

The three test networks, Base Sepolia, Arbitrum Sepolia and BNB testnet, were deployed fresh with the wave 9 contracts, and every planned setting was read back and found in order. The daily launch check now reaches a verdict and compares more of what a network should look like, including the hash that every vault address comes from. The scripted deploy checks follow the platform's current rules and no longer show a skipped check as passed. Nobody can charge a wallet for a notification at launch, because the role that could is held by no one.

For users, the services can now send Telegram alerts about a loan a wallet watches but does not hold, keep a wallet's own goals, and list the tokens that have arrived in a vault. Alpha05 shows each of these sections only when the service behind it is part of the same release. The Alerts card now says what linking Telegram does and since when a chat has been linked. The indexer also records which vault holds what for a rate auction, ready for the keeper's vault checks.

## Thread — Token arrivals in a vault, for "Unrecognised items" (PR #5212)

The indexer can now say which tokens have arrived in a vault, whatever sent them. It reads the token contracts' own ERC-20, ERC-721 and ERC-1155 transfer records whose receiver is the vault, from the block the vault was created, and keeps one candidate per asset, standard and token id with the first and last block it was seen. It keeps nothing a token says about itself, and no sender or amount. The new route is `/vaults/<chainId>/<owner>/unrecognised`; the app decides which candidates the protocol's own records already explain.

The read is lazy. A vault is first read when its page asks, a fixed number of block ranges per request, and the indexer's scheduled pass keeps it current for 30 days after it was last asked about. Each answer states the block range read so far and whether it is complete. Only one read runs per vault at a time, reads stop at the chain's settled head so a reorganised block is never recorded (while a network names no settled block, nothing is read and the answer is not called complete), the route is limited per caller, and only an owner whose vault the Diamond reports can be asked about. A vault keeps at most 1,000 candidates (the oldest dropped first, and the answer says so), served 200 per page.

Reading by receiver means asking the provider for logs from any contract, which many public providers refuse or limit to a few dozen blocks. The scan starts at 10,000 blocks per range and halves on a range refusal, logs the size the provider accepted, and keeps it per vault. Each new scan tries twice the kept size once, so one refusal does not slow a vault for good.

Closes #3435. The vault page in alpha05 already reads this route.

> Caveat: how quickly a long-lived vault's first complete answer arrives depends on the provider's range limit for logs from any contract, which is not known from the repository; the indexer logs it on first refusal.

_Committed 2026-12-25 16:43 UTC (562321adf)._
<!-- assembled-fragment: 3435-vault-arrivals-feed.md sha256=51fa90c0132e581b7c194be4c9544667fc9343270b199e5b614194ade07ca092 -->

## Thread — Alerts for a loan the wallet does not hold (PR #5209)

A wallet can now watch any active loan by its id and get Telegram alerts about it on the chat it linked for that network. It is told when the health level falls into a worse band, when the final due date is three days away or has passed, and when the loan is repaid or otherwise closed, which also ends the watch. A loan waiting in settlement is still open, so its watch stays until the loan ends. Every message says the wallet is watching and holds no position in the loan. A wallet that holds a side of the loan is refused, because its own holder alerts already cover it.

Watching, stopping and listing are three new agent routes. Each is signed by the wallet over a message naming the action and the loan, and accepted once. A request signed before a newer one for the same loan is refused, so an old "watch" cannot start again what a newer "stop" ended. The list is private to the wallet, and a contract wallet's approval covers the signed network only.

The limits are configuration: 10 watched loans and 20 changes a day for each wallet by default. The alerts are checked every ten minutes, on a minute of their own; the vault code change alerts, which had that minute, now run every ten minutes instead of every five. Each event is recorded once Telegram has taken it, so one that was not taken is sent again without repeating the others.

> Caveat: a loan with no health level (an NFT side, or a missing price) gets the due date and closing alerts only. Periodic interest checkpoints and partial repayments are not covered, and the messages are in English. A wallet with no linked chat is told so when it adds the watch.

Design: `docs/DesignsAndPlans/FeaturesOverExistingPartsDesign.md` section 9.

Closes #3769

_Committed 2026-12-25 14:35 UTC (b18b49b12)._
<!-- assembled-fragment: 3769-watched-loan-alerts.md sha256=a85c2adf39a008967b6664637903b63a724ad91c3c9019a115cd384c97df5b9d -->

## Thread — A wallet's goals are kept by the agent (PR #5209)

The agent now keeps a wallet's goals. A goal is a name, a target amount of one asset and a date, attached to one of the wallet's Auto-lend slots or to loans the wallet made. It is the user's own note: it locks nothing, moves nothing and changes nothing on chain.

Saving, deleting and listing goals are three new agent routes. Each is signed by the wallet and accepted once, and a save is signed over every value it stores, so the wallet shows exactly what will be kept. A change signed before one already applied to the same goal is refused, so an old request cannot undo a newer one. The testnet app's goal section signs the new text.

Goals are private to the wallet and are never served publicly. A contract wallet's approval counts on the network it was signed for, so it reads and changes that network's goals only, and the list says so. Goals are kept per deployment, because the slot and the loans a goal names exist only there, and a fresh deployment removes the ones it replaces.

The limits are configuration: 20 goals and 50 changes a day for each wallet by default.

Design: `docs/DesignsAndPlans/FeaturesOverExistingPartsDesign.md` section 4.

Closes #3771

_Committed 2026-12-25 14:35 UTC (b18b49b12)._
<!-- assembled-fragment: 3771-goals-storage.md sha256=1759010bafe23e4a6d600b1371814bdd9692c2d237bdd23df3465d363eb7cbdc -->

## Thread — The testnets' plan caller is recorded (#4365)

The address plan now names the key that deployed the same-address contracts on
the test networks. The launch check could not say whether those six contracts
sit where the plan puts them, because no caller was recorded for the testnets;
with it recorded, the check compares them and gives a real answer.

From now on a testnet deploy of a planned contract with any other key is
refused before anything is sent, because another key would place it at another
address than on the other test networks. A rehearsal is
held to the same key. Contract tests and the browser tests' local nodes sign
with throwaway keys, so the recorded caller does not bind them.

The mainnet caller stays empty until the owner creates that key; the launch
check keeps reporting those rows as unknown until then. Advances #4365.

_Committed 2026-12-25 17:34 UTC (de014da35)._
<!-- assembled-fragment: 4365-testnet-plan-caller.md sha256=8bea14c1ccce4c1d66c5c768cccdc9bb59708f70b321498ea31a1a9e6a7cafee -->

## Thread — The indexer records which vault holds what for a rate auction (#4987)

A rate auction keeps the borrower's collateral and each bidder's money in their own vaults, under a hold. The indexer now keeps one row for each hold: the auction, the bid (or none, for the collateral), whose vault it is in and which asset it is.

The keeper's vault checks need this list to know which assets to look at in which vault. The row says only where to look. It never states an amount, and it stays after the hold is released, so whoever uses it reads what is held now from the chain.

The rows come from the one event the contracts send whenever a hold opens or grows, so a later top-up of the same hold changes nothing. The table is rebuilt from the chain with the indexer's other tables after a chain reorganisation, a new deployment or a restore, and the backup does not carry it.

The database change only adds a table. No network has rate auctions yet, so there is no history to fill in. Reading the table from the keeper is a later change.

Closes #4987.

_Committed 2026-12-25 14:31 UTC (87701cee8)._
<!-- assembled-fragment: 4987-auction-holds.md sha256=3ad7705075ce16661aeea29bb34c2e9b61d8c33eb6dce11b1099566dc039fd79 -->

## Thread — The mesh watcher's stalled-settlement notice names the right card (#5184)

The watcher's advisory about recycled commitments that stay outstanding pointed
the operator to a closed card about a test harness. It now points to #5184,
which holds the open work: telling a real stall from a chain where nothing fell
due. When the notice is sent, and that it does not page, is unchanged.

Advances #5184.

_Committed 2026-12-25 16:04 UTC (6016e660a)._
<!-- assembled-fragment: 5184-mesh-notice-card.md sha256=d06693b64010c3984d1071326c3dbf313f44bb3f450396898b4d809fb6cb4b71 -->

## alpha05 — A section waits for the service it rests on (PR #5211)

Three alpha05 sections read or save through a service route: Goals, Watch a loan, and the list of unrecognised items on Vault and Recover. Each is now shown only when that route is part of the same release. Until then the section is not on the page, so nobody is offered a step that cannot work.

There is no separate switch. The repository already keeps one checked list of routes still to come, and the change that adds a route must remove its line. The section comes back with that same change.

While the list of unrecognised items is hidden, the Vault page says that assets transferred directly to the vault are not listed there, and that Recover can look one up by its address. Recover works as before.

_Committed 2026-12-25 15:09 UTC (6c9dfa3db)._
<!-- assembled-fragment: alpha05-sections-wait-for-their-service.md sha256=20d622d92cbdd57bfd519071ac9e79ca8cbf0de1329a94e132a733c6aa399653 -->

## Thread — Deploy checks follow the current rules

The scripted user flows that check a fresh deployment now follow rules the platform gained after they were written. Their test users accept the Terms in force before they open anything. The borrower's own swap-to-repay waits until the platform says the borrower may act from the vault. A withdrawal that the withdrawal limit makes wait is checked as queued, refused before its time, and released afterwards. The opening fee is checked as it is charged today, and the keeper flow grants an action a user can still delegate and checks that a retired one is refused.

One wallet may match offers only as often as its matching allowance lets it. The range-match flow now checks both sides of that rule: an immediate second match by the same wallet is refused, and the second match goes through once the allowance has refilled. Waiting times and limits are read from the contracts, never written into a test, so a changed setting does not make the check wrong.

A rehearsal no longer shows a skipped check as passed. Each module's row in its report states how many scenarios were skipped, which ones and why, and a module that prints no result counts as failed. The rehearsal runs its longer fork scenarios on every copied network before the first flow moves the clocks forward, because those scenarios read real price feeds that go stale after a long wait.

The gas price that BNB testnet needs is now set by one shared rule. The deploy script already used it; the hand steps of a deploy plan run outside that script and did not. Every transaction such a step sends now takes its own network's price, and nothing carries over to a step on another network.

The keeper's rehearsal accepts the keeper's main on switch in the list of switches a deployment names, since a rehearsal always runs the keeper switched on. The fork scenarios read who holds a position from the position token's own contract, where that record now lives.

The local development chain's setup script keeps the compile record it built, so its later steps no longer compile everything again, and its seeding step carries enough gas for the price reads.

> Caveat: the flow where a keeper acts for a user under a delegated action is covered by contract tests only until a new scripted flow is added.

_Committed 2026-12-25 05:11 UTC (9121c1934)._
<!-- assembled-fragment: deploy-check-flows-current-rules.md sha256=ae41cc2d3a33301fe166f4cf71d90c0a50dadfb3ec578003b43bc400a683a595 -->

## Thread — The launch check reaches its verdict (PR #5153)

The daily launch check reads a network and compares it with the launch list. It stopped after the first part on every network and reported "not running". It reads each fallible value through a call to itself, so that one failed read is reported as unknown and doesn't end the run. The Foundry version in use refuses such a call when the contract making it is the script.

The script now creates the check as a contract of its own and runs it there. Every comparison is the same as before, nothing is broadcast, and the command an operator types does not change.

Two additions keep this from going unnoticed again. The pull-request job that already runs the deploy script on a local chain now also runs the launch check there and requires a verdict. And when the check does stop, the workflow prints Foundry's own error line, with addresses and web addresses taken out, instead of only saying that it did not complete.

It follows #3937, which built the check, and #2347, which fixed the same refusal in the deploy script.

_Committed 2026-12-25 16:03 UTC (093e18cd4)._
<!-- assembled-fragment: launch-check-completes.md sha256=039e13cae4b05b54adcc509cf732321bbec1b1f3162c70615009293aab068ad2 -->

## Thread — The launch check no longer depends on where a tree was built

The daily launch check compares the code of the contracts that sit at one
address on every network with the code this repository builds. On the test
networks it reported all of them as different, although the code is the same.

The compiler writes a fingerprint of its settings at the end of each contract,
and those settings name the folder the tree was built in. The same source built
on two machines therefore carries two fingerprints. The check now leaves out
exactly those bytes and still compares every other one, so changed code is
found as before.

_Committed 2026-12-25 20:22 UTC (af3b11b69)._
<!-- assembled-fragment: launch-check-metadata-hash.md sha256=c3716c7f2856b6e47f1f1a08c2e140152120fe8740629bf98ae794ab32ac3e78 -->

## Thread — The launch check reads the vault proxy's code hash

Every user's vault address comes from the hash of the vault proxy's creation
code. A user has the same vault address on every network only if that hash is
the same on all of them. The address plan now records the hash for the test
networks, and the launch check compares each network with it. For the main
networks nothing is recorded yet, so the check reports it as unknown until the
first of them is deployed.

The check also reads that the position token and the vault beacon name the
network's own Diamond. Both are values fixed at deployment, which the comparison
of the code leaves out.

_Committed 2026-12-25 20:22 UTC (af3b11b69)._
<!-- assembled-fragment: launch-check-vault-code.md sha256=3c0011fbd69a3cd9584d0d9cd68edeaf70e630c0bd4322a984f91480d425eea5 -->

## Thread — Nobody may bill notifications at launch

Push alerts are off and stay off at launch, and no service
charges a wallet for a notification. The role that could charge one now has no
holder, on every network, from the first day.

The handover refuses to give the role to anyone and does not ask for a key for
it any more. The handover gate and the daily launch check fail if somebody holds
it, whatever the operator's settings say.

On the test networks the deploy settings now name the role as one nobody holds,
instead of giving it to the keeper's account. The deploy plan has the admin give
it up right after a deploy. The readback that compares a live network with the
settings fails if any account holds it: the admin, a service account, or an
account the settings do not know, found from the grants the network recorded. If
those grants cannot be read, the check says so and does not pass.

The decision stands in one place in the handover plan, so billing can be started
later with a one-line reviewed change, and a waiting grant on a network that is
already handed over.

_Committed 2026-12-25 19:01 UTC (a0b12edbe)._
<!-- assembled-fragment: no-notification-biller-at-launch.md sha256=644d012bbcb80f444c6d013daa690a47dca0640abb252dbe8289a97cb8b8467b -->

## Thread — What linking Telegram does, and since when it is linked (PR #5183)

The Alerts card in Settings now says, before the wallet signs, what the signature leads to: it starts linking a Telegram chat, and the chat that then sends the code to our bot is the one that will receive this wallet's alerts.

"Check link status" already said whether a chat is linked and which account or group it is. It now also says since when. If the alert service gives no date, the card says that too.

Nothing changes in how linking works or in what the alert service stores.

_Committed 2026-12-25 13:11 UTC (ead027ab0)._
<!-- assembled-fragment: telegram-link-since.md sha256=7841d3643b18155c5d63f5803924e36b4a8a6bf6a14554a902e8eef8b4d6227d -->

## Thread — Fresh testnet deploy of wave 9 on Base Sepolia, Arbitrum Sepolia and BNB testnet

A fresh deploy of every contract, from commit 9de1b7fb91, on the three
testnets. All three Diamonds sit at 0x01703a75B3f0d3F42d880B5333ee0dC980B617E4
with 187 facets. The position NFT, the vault beacon, the platform token, the
cross-chain messenger and the timelock also have one address on all three. The
earlier Diamonds are recorded in the archive manifest, so the indexer starts a
new epoch on each chain. This change carries the new records and the
deployments bundle the apps and Workers read.

After the last step every planned setting was read back from the live networks
and compared with the desired-state file: 343 of 343 rows are in order.

The canonical reward pool on Base Sepolia holds 100,000 VPFI. The owner had it
minted straight to the admin, who paid it into the pool with the pool's own
funding step; the total supply there is 23,100,000. On main networks the reward
funding still comes from the treasury.

The deploy ran before a rehearsal had fully passed, by owner decision, and each
contracts phase records that reason. The remaining checks run on local copies of
the deployed networks.

The new outage-record contract is classified for the watched-contracts list, and
two mainnet fork tests are repaired: one moved a pool's price further than the
walk may read, the other asked the feed registry for the wrong name of ETH. The
priority fork test now also proves, on each of the three networks, that a wallet
which has not accepted the Terms is refused by name and passes once it has.

Alpha06 recognises a test token by its address and a fingerprint of its code. Its
list now names the nine new test tokens, read from the three live networks; the
wrapped tokens are the same as before.

> Caveat: the arb-sepolia and bnb-testnet provenance stamps read "(dirty)" because the phases ran one after another and the first chain's uncommitted records counted; the source tree was clean.

_Committed 2026-12-25 16:00 UTC (70a142d70)._
<!-- assembled-fragment: testnet-fresh-deploy-wave9.md sha256=0d7992ce7cacc0b6a9c8fa13bb5f740c5e200ee8328ebd66ad4cd781b57a50ad -->
