# Release Notes — 2026-12-26

Deploying the contracts became a reviewable process. A deploy now uses exactly the build that was rehearsed, the rehearsal can be saved and carried on later, and the settings live in a reviewed file apart from the secrets. GitHub can build, check, rehearse and sign a deploy, but it never sends a transaction and holds no wallet key. A second full read of the frozen code is now owed before the audit tag, a scheduled check that stays blind is announced again, and the owner can list and revoke the backup keys with our own tool.

For users, the Telegram bot now answers a plain start, and a linked wallet can ask for a test alert at any time. The market figures refresh again, and the website's pages load their styles from the website itself. Several pages and feeds now say when something could not be read, or was not read in full, instead of showing a figure that looks complete.

## Thread — Operator documents and license checks

The operator reference now says when the basket loan switch may be on: only once a network's contracts carry every step of an open basket loan, which the network states itself. The switch and the lowest tier setting are read when an offer or a loan is opened, never on an open loan. The copy on the website says the same.

The license check reads every form of a Solidity import, and compares the list of extra permitted uses with the previous one even when that file moves.

The old auto-lend marker, a setting that no contract enforced, is gone: the contracts dropped it in an earlier change, and the app, the indexer and the keeper no longer refer to it. Auto-lend now has one meaning, a lender's funded slots. This closes its card.

Closes #3691.

_Committed 2026-12-26 12:07 UTC (c41b93724)._
<!-- assembled-fragment: 3691-operator-docs-and-license-checks.md sha256=ed8b900fb690398e990cec355c61cb8d32b3706edf55102f4285effcc66324c2 -->

## Thread — The frozen code is read a second time before the audit tag

The whole contract tree will be read twice: once before the refactor, and once
more, fresh and in full, on the frozen commit after it. The second read is now
row A10 of the register of tests and reviews owed, and an audit or mainnet tag
is refused until it is complete. This advances #5016; the reading itself is
still ahead.

The existing coverage record could not show the second read. It follows each
piece of code by its content, so code the refactor carries over unchanged keeps
its first-round marks. The second round has a record of its own, in which each
run names the commit it read.

A run counts only when it was complete, found nothing serious, stayed inside
the proved size limit, and was made by a reader who took no part in the first
round. A fix makes the whole unit run again, and so does an edit to a library
function the unit calls. The check is asked when a tag's record is
written, when the tag is pushed and before a mainnet deploy, and prints counts
and names only, never a finding.

> Caveat: that a reader was shown none of the first round's findings is a working rule; no check can prove it.

_Committed 2026-12-26 08:12 UTC (cf2d9518d)._
<!-- assembled-fragment: 5016-second-round-audit-tag.md sha256=a9a80b5b54f1dc8acf6b0031ae0d7dc64fa8a69b21f12b6e39fd01a4e9587431 -->

## A scheduled check that stays blind is announced again

The scheduled checks (launch check, chain checker, certificates, backups, deployed code and others) share one alert job. It opened an issue and sent one operator message when a check could not run, then stayed silent for as long as nothing changed. A check could be blind for weeks with a single message to show for it.

The alert job now announces an unchanged condition again. A check that cannot run is announced again after two days, and every three days after that. A difference that still stands is announced every seven days. Each repeat is one comment on the open issue and one operator message, and says for how many days it has been so. A changed condition is still announced at once, and a healthy run still closes the issue.

The mainnet operations checklist gains a line: every scheduled check must have worked at least once before launch. A check that has never read anything counts as a failed setup.

The checklist also asks the owner to confirm, with a dated screenshot, that every GitHub environment has the branch rule the procedures list for it, and that list now names every environment and secret in use.

Closes #5124.

_Committed 2026-12-26 10:05 UTC (5bea0d8b4)._
<!-- assembled-fragment: 5124-alerts-repeat.md sha256=5b7e6f1f21bc7dd12e191e1de9e0d04d766b0e649e696bbf97366f2fa301f2ae -->

## Thread — List and revoke the backup keys from our own tool (#5140)

The owner can now list every Backblaze application key on the account and
revoke one of them with a single command from the backup tools' folder. The
list shows each key's name, id, buckets and rights, and never a secret.

Our keys are confined to a list of buckets. Backblaze documents that older
versions of its key list leave such keys out, so a web page or tool on an older
version may not show them. A key nobody can see can't be revoked in a hurry.
The new list uses the present version.

Revoking takes the key's id and its name together, so a slip in one of them
stops the step. It then lists again and says whether the key is gone, also when
Backblaze's answer was lost on the way.

All our Backblaze scripts now list keys through one shared function. The setup
script prints a ready revoke command for each older key, and it names the keys
when it finds more than one for the same purpose. The README, the backup design
and the restore runbook send the owner to this step.

Closes #5140.

_Committed 2026-12-26 10:24 UTC (86f75b869)._
<!-- assembled-fragment: 5140-backup-key-list-and-revoke.md sha256=0a86a7b562d28a469d9745df76bd72de24e56e3c23f9bed7f09932ec679e1e37 -->

## Thread — A deploy uses the build that was rehearsed (PR #5237)

A deploy rehearsal now compiles the contracts once. Every deploy step after that runs on that build and refuses to compile again. If a source or an output file changed in between, the step stops at once and names the file. Before this change a step could quietly compile again, which cost up to an hour each time and meant that the code sent was not shown to be the code rehearsed.

The rehearsal also records a digest of every file the build produced. The first sending step of a deploy compares the build on disk with that digest and refuses when a single file differs, is missing or was added.

The checks that run before a deploy now work in a copy of the build and remove the copy afterwards, because a test run changes the compiler's own record of the build. The step that exports the contract interfaces, and the check that compares them, read them from the build too, which takes seconds instead of about ten minutes.

This is the second part of the plan to check and rehearse deploys on GitHub (#5225).

> Caveat: a later deploy step started by hand on a machine without the build now needs one build first; it stops and says so instead of building by itself.

_Committed 2026-12-26 18:16 UTC (6e0b1cf16)._
<!-- assembled-fragment: 5225-build-once.md sha256=4f31ee24eebcff2c911d1ba4e7cd1e0e21f4e3891400441feb0f8b3ca4da6c5f -->

## Thread — One Foundry version for every job (PR #5233)

Every GitHub job that compiles the contracts now uses the same version of the compiler tool, and that version is written in one place. Before this change three versions were named in ten workflow files, and the release gate ran on another one than the checks on a pull request.

The new version can run a deploy script against an existing build and refuse to compile again. That is what lets a deploy rehearsal compile once and stop at once when a file changed, instead of quietly spending an hour or more on a second compile. It is the first part of the plan to check and rehearse deploys on GitHub (#5225).

Tests and scripts are now compiled as they are written. The tool's newer versions rewrite them first, which made every test run after a build compile most of the scripts a second time; one deploy test after a build now compiles 2 files instead of 129.

A plan step that kept only the first line of an answer could fail by chance on the new version, because the reader closed before the writer was done. Those steps now read the whole answer. The local test chain of the new version also writes the system entries that a real Base block starts with, so the keeper's two-chain test no longer counts those as something somebody sent. It also gives every block a later time than the one before, which had put the test chain several minutes ahead of the clock on the page; the test setup now holds the chain's clock while it deploys. One app test handed a loan over within seconds of the request being posted, which the platform refuses by design, and now waits as the other tests do.

The gas figures were measured again on the new version, because a figure is only compared with figures of the same version. The design of the deploy rehearsal now says what a build digest and a signed result are, and that GitHub never sends a transaction.

> Caveat: the documentation jobs stay on an older version until their own move (#2011).

_Committed 2026-12-26 16:44 UTC (0be1ddad2)._
<!-- assembled-fragment: 5225-one-foundry-version.md sha256=eef3a65ca4509186e2dbbc65e103386fa263ad256b00fe78d2c2fcb9dfedb895 -->

## Thread — A deploy rehearsal can be saved and carried on (PR #5240)

A deploy rehearsal can now stop between two of its later steps and continue later, in a new process or on another machine. GitHub ends every job after six hours, so this is what lets a complete rehearsal run there.

The save holds the state of every rehearsed network, the records made so far and a digest of every file. Carrying on refuses when a file changed, or when the plan, the code, the compiled contracts or the settings are not the ones the run started with. A refusal changes nothing, so the save can be used again once the cause is fixed.

A saved run is never accepted as a finished rehearsal. The final result names every save it went through, and the 24 hours a result stays valid still count from the moment the networks were first copied.

The rehearsal's report now also shows how long each kind of step took.

> Caveat: after a run is carried on, the rehearsed networks can no longer answer questions about their state at blocks from before the save; they answer with an error, never wrongly. The check of the off-chain services asks such questions, so a run is saved only after that check has ended.

_Committed 2026-12-26 20:18 UTC (8282a9530)._
<!-- assembled-fragment: 5225-save-and-continue.md sha256=877492ae17388f96156ad130071a0a1c05f2dc0959846c1fac1a28b30ad61d47 -->

## Thread — Deploy settings in a reviewed file (PR #5241)

The settings a deploy uses, such as addresses, limits and chosen options, used to live in a private file on one computer, next to the keys. Nobody could review them, and a second machine could not be sure of using the same ones. They are now in one file in the repository, one for each set of networks, and every change to them goes through review like any other change. The rehearsal, the deploy and the check afterwards all read that same file, and the rehearsal's result is tied to its content.

The private file holds secrets only. The loader refuses any other name in it, and refuses a secret in the public file, so the two cannot drift back together. The example file that ships with the repository now lists only the secrets.

The emergency helper that prepares the calls to pause and resume every network reads the same reviewed file for each network. When it can't read whether a network has been handed over to governance, it refuses to prepare the resume calls. Pausing never waits for a file.

Two parts of the testnet plan that were changed by hand during the last deploy are settings of the plan now: how the reward pool gets its first tokens, and whether a network starts with new timelocks.

There is also a new check for anything a public build machine is about to publish. It searches every file for every secret value, also in the usual encoded forms, and refuses the upload when it finds one. It names the secret and the file, never the value.

> Caveat: there is no settings file for the main networks yet. A main network deploy stops with a clear message until that file has been written and reviewed.

_Committed 2026-12-26 22:02 UTC (b8b136191)._
<!-- assembled-fragment: 5225-settings-file.md sha256=3a8856f60b3e59a317fff31fc3a9118ce90cf22b93dfacd620cb3a2aa78dc0d1 -->

## Thread — GitHub prepares and signs a deploy (PR #5242)

A deploy of the contracts can now be built, checked and rehearsed on GitHub. It starts when the owner puts a deploy tag on a commit of the main branch, and the rehearsal waits for the owner's approval. GitHub sends nothing and holds no wallet key; a separate machine sends later.

When every part passed, GitHub publishes the result under the tag: the verdict, the plan, the report, the settings, the compiled contracts and a signature over all of them. The deploy scripts accept it only when the signature comes from this one workflow, for that tag and that commit, and the commit is on the main branch. They then deploy exactly the compiled contracts that were checked and rehearsed.

A main network now takes only a signed result, with the full test suite in it. The option to deploy without a rehearsal is gone there; the test networks keep it, with a written reason.

The rehearsal is never given the address of a network provider. It reads through a small forwarder that refuses every call that would send a transaction. It answers one kind of read itself: storage of an account that was empty at the starting block, which a continued rehearsal asks for thousands of times. A second provider must agree on the starting point of each network, so one wrong provider stops the run. Before anything is uploaded, it is searched for secrets.

> Caveat: the workflow can run only after the owner has created the tag rule, the protected environment and its read-only provider addresses on GitHub.

_Committed 2026-12-26 23:44 UTC (562551cd6)._
<!-- assembled-fragment: 5225-signed-rehearsal.md sha256=a06d07cd22a6b58495970b389564c43d93f03f5c4fedaf1b1d4036f32385835e -->

## Thread — The Telegram bot answers a plain start (PR #5234)

The alerts bot answered only a link code from the app, LOCK and CANCEL. Somebody who opened the bot and pressed Start without a code, or wrote help, got no answer and could not tell a quiet bot from a broken one.

In a private chat the bot now answers start, help and stop. It says which wallets and networks the chat is linked to, or that it is linked to none, and that links and alerts are changed in the alert settings of the Vaipakam app. If the links cannot be read at that moment, it says so instead of calling the chat unlinked. The words change nothing by themselves: removing a chat still needs the wallet's signature. In a group the bot stays silent, so other members never read which wallets are linked.

_Committed 2026-12-26 14:45 UTC (63ccae893)._
<!-- assembled-fragment: AGENT-telegram-start-answer.md sha256=0a97311cd4a70380cd389e823a26c42e9efcd150d858c2ad8de09f1e839bc1f9 -->

## Thread — A test alert can be sent from a linked wallet at any time (PR #5238)

The Alerts card in Settings now offers "Send a test alert" whenever the alert service says that Telegram is linked for the wallet. Until now the button was there only during linking, so somebody who had linked earlier had no way to check that alerts still arrive.

The test asks for a free signature, like the other Telegram actions. The card keeps showing which account is linked. If the service holds no chat any more, the card says that Telegram is not linked and offers to link it.

The bot's messages now name the network, such as Base Sepolia, where they showed its number.

_Committed 2026-12-26 18:57 UTC (ca2d93685)._
<!-- assembled-fragment: APP-test-alert-when-linked.md sha256=502fba8dad6392aa19eefdfe1aabe4746bffafe3617605948f7cc971a61ab5b2 -->

## Thread — The index's market figures refresh again (PR #5222)

The list of markets shows, for each pair of tokens and each term, how many offers are open and the best rates. The index refreshes those figures after each reading of the chain. The refresh had grown to one statement joining eight lists, and the hosted database joins at most five, so it refused the statement and the figures stood still. The refresh now joins two shorter lists and gives the same answer.

The tests did not notice, because the database they run on allows far more lists in one statement. The test databases of the index, the keeper, the alert service and the network watcher now refuse what the hosted database refuses, so such a statement fails before it is published.

The index also notes which build of each site is live again. It asked for each site's build file with a setting the hosted service does not support, so every request failed and nothing was noted. A redirect is still not followed.

_Committed 2026-12-26 10:23 UTC (698045a01)._
<!-- assembled-fragment: W9-market-refresh-terms.md sha256=16537a65600c6d7bc5cfcba95d87cc7b5e12d4009df71ed98d93412790b43098 -->

## Thread — The website's pages load their styles from the website (PR #5228)

Each page of the website is drawn once while the site is built, so a visitor sees it before any script runs. Since an update of the build tool, those pages asked for some of their scripts and one style sheet at the build machine's own address. A visitor's browser could not load them there, so part of the styling was missing until the page's scripts had run. The pages now ask the website itself, and a build that still names the build machine is refused.

_Committed 2026-12-26 11:52 UTC (2232a9602)._
<!-- assembled-fragment: WWW-asset-links.md sha256=3815dbb3d058282a141c4ac46d16b041121b5ca1149a0a202a3830afdb1424bb -->

## Error records are cleaned on every field

The error-record endpoint now applies the shared address shortening to every
free-text field before capping it, derives the shortened wallet from the
checked address itself, refuses a wallet that is not an address, and keeps
loan, offer and error-code fields only in their exact formats. Records already
stored expire under the existing retention rule.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: agent-error-record-fields.md sha256=ff732758680f9c8e72c4bc2e5719fe6b09414ff231b5f9f5fbcc1ed2fb8defe5 -->

## Saved addresses are never written over unread

If the saved address book in a browser cannot be read, the page now says so and
changes nothing. Only an explicit "Start a new book" replaces it; where the browser refuses storage, the new book can still be used for the visit. Single items
that cannot be read are kept as they were stored, and the address checks report
that the list is not complete.

Items that cannot be read are shown as stored, can be copied, and can be removed by one confirmed action; an address box blocked by them says so and links to the address book.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: alpha05-address-book.md sha256=a7aacf72cb3e1beb60d56967e1c00c174fecec8703757dd04dcfea05e5a5b8a9 -->

## The vault page counts NFT units that are listed for sale

A lot of multi-unit NFTs listed for sale sits in the vault's listing-locker,
not in the vault itself. The vault page and the read-only view now read those
lockers and state the number listed on its own line, instead of showing the
units as short. If a locker or a record that could name one cannot be read,
the row's figures are shown as unknown.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: alpha05-listed-units.md sha256=79fcfcae9b4c9bddc15ce334ae4641677e7803f005f01d02d65da5024a2ef825 -->

## Thread — Payouts ready to collect (alpha05)

In the new app, the list of payouts ready to collect is made of the positions
the protocol reports as pending, followed by held positions it does not report
that may still have something to claim. Each held position now appears in one
of the two only, so the screens that join them show one entry per position.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: alpha05-payout-list.md sha256=4e638d82c516c0084a222326021289821312cd49bfe765c35a74047b163d6787 -->

## The sale receipt states only a measured amount

After a sale or listing transaction, the receipt names an amount only when the
transaction's log shows it. If the log does not, the receipt says the result
could not be read, names no figure and points to the explorer.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: alpha05-sale-receipt.md sha256=7416b2c49dda652a51b3e0a8345815032b43b84bdde11904ee7ba1af262b5c44 -->

## Thread — Activity says where a vault movement went

The Activity feed named every vault movement record "Moved out of vault",
including a release that stayed inside the holder's own vault. The label now
follows the record's destination: "Released inside your vault" when the
destination is the vault itself, "Moved out of vault" when it is another
address, and "Vault movement" when the destination or the vault was not read.

Amounts, categories and ordering are unchanged.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: app-vault-movement-label.md sha256=26a1385268bd0a3ff0a7477b8978778a1f4792ea4834d72858ac745c5136e276 -->

## Thread — The fork scenario checks state the current rules (PR #5226)

The fork scenario driver walks eleven flows (lifecycle and fees, forced close,
early exit, gates, collateral and refinance, offset and handover, lender exit,
periodic interest, rental, swap-to-repay) against a local copy of a deployed
testnet. The contracts had moved on since it was written, so on the present
testnet deployment it stopped early or reported failures that were only its
own old expectations. It now states today's rules, and each is checked, not
skipped.

The checks that changed: a payout lands in the holder's own vault, and a claim
moves no token but frees exactly that side's share; a finished or replaced
position token is kept, retired and reading "Loan Closed", never burned; a
sale's unpaid interest stays the seller's, as a recorded claim; an exit by
offset is refused once the position has moved since the route was opened; a
handover needs an offer posted for that loan and signed; and the waiting times
after a position step are waited out and also probed.

The amounts of collateral and principal were made to fit the exposure limits
of the deployment. Where the deployment's threshold for a finer payment
schedule would need more than those limits allow, the driver lowers it on the
local copy only.

This is a tool change. No contract, app or service behaves differently.

_Committed 2026-12-26 12:36 UTC (83b2b7b12)._
<!-- assembled-fragment: fork-scenarios-current-rules.md sha256=4871a59ab85b6b8476a78077dc9fd7fd98b6b7977695b7f18131cf1c0243efe2 -->

## Thread — Every deploy prices its network's gas token

A fresh testnet deploy now gives the network's gas token a price by itself, and
the check that reads a deployment back fails when that price does not answer.

The keeper weighs its own transaction fees through the wrapped form of the
network's gas coin. On Base Sepolia and Arbitrum Sepolia that token is the
wrapped ether the test setup already prices. On BNB Smart Chain testnet it is
wrapped BNB, whose price had been registered by hand. The next fresh deploy
started without it, and nothing reported the gap. The keeper then left out the
steps that need the price, as it should, and no funds were affected.

The reviewed file that names each network's gas token now also names the live
price feed to use where the gas coin is not ether. The test setup checks that
feed before it sends anything: right pair, eight decimals, a positive price no
more than a day old. It then registers a fixed copy of the price, as it already
does for ether, so the price cannot go stale later. The gas token gets a price
and nothing else, so it stays an illiquid asset on the testnets.

The readback has one new line for every network in the deployment: the gas
token's price must answer above zero. It applies to a main network too, where
the price comes from the feed list and never from the test setup.

The check that every setting a deploy script reads is on the list a rehearsal
covers now runs before each deploy and in CI. It had not been run there, and one
file had fallen off the list; that file is listed now.

This follows up #4855.

> Caveat: the change reaches a chain with its next deploy. A deployment already
> running still needs its price registered once by the admin.

_Committed 2026-12-26 15:38 UTC (fea75f3c9)._
<!-- assembled-fragment: gas-token-price-in-deploy.md sha256=5fbb7d5c2519b189ad9f78cfc822c1c1dccb9025ea5d13fb8fbe12740db01d17 -->

## An offer's holder is read again until the chain answers

When the indexer completes an offer's details but cannot read who holds its
position, it now keeps the row queued instead of treating it as finished. Once
the read answers, the holder is written on the offer and on any loan opened
from the same position.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: index-offer-holder.md sha256=3ced9d640ec9eeb99a42ae82eee0c9cb3fba23edb433c9aceba3eac13ffad04f -->

## A rebuild of the index is not reported finished on an old chain reading

While the indexer rebuilds a network's records it says so. It now stops saying
so only when the latest reading of the chain is at or ahead of what it has
read, and close to it. A provider that is behind can no longer end the notice
early.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: index-rebuild-head.md sha256=5e89c5c9ae2e2dc1e5dd9ecbbba4db7c635dbb875293b5852240feae65f94bca -->

## A failed read no longer becomes the default grace schedule

The indexer now decides that a network has no grace-schedule getter only from
the contract's own answer, not from an error's wording. A stored schedule that
is damaged makes the reminder pass skip that network until the next refresh,
instead of using the default grace.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: indexer-grace-schedule.md sha256=fc7abd622e0e10e1fb77df1a0887a57dca7b9f32d849d257c78a74f7987f9213 -->

## Analytics figures wait until the indexer has read the older records

While the indexer is still reading a network's older claim and recycling
records, the loop-closure and recycling feeds now say so instead of giving
part-recorded days and totals, including zero totals for a network with no
recycling rows yet. The recycling section of the analytics page shows its
totals as "not yet recorded" until then. The backing reading is unaffected.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: indexer-record-still-replaying.md sha256=f0317fdf900d6a089e9cf527f98c4613dc61520fe60782ff24a5dc909cc5650b -->

## The rental feeds follow the loan's status

The two public rental feeds now leave out a rental once the indexer knows its
loan has ended, including an ending found by the reconciliation check rather
than by an event. A rental with no stored loan record is shown as before.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: indexer-rental-ended-loan.md sha256=3f60dbaf716898cb531c571d764f8b08c5ef9a7b07da40d394a63d78aa11c464 -->

## Thread — The license check refuses a grants list it cannot compare

The rule that the list of extra permitted uses may only widen now refuses a base
whose licensing map names a list it does not hold, instead of passing without
comparing anything.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: license-check-imports-and-grants.md sha256=c8de8c3225eb2527d4076f5dc670234d44a2b1e8e4d525c4ecca7922abfec86c -->

## Thread — Grace sale times, basket shares, overdue checks and loan history

The grace-period sale card now follows the exact times: an order by anyone can
be posted only after the due date and before the grace period ends, and an order
reads as expired only once its end time has passed. A click outside that window
says so and sends nothing.

Both apps now work out a basket loan's shares with one strict rule. A share is
shown only when the two readings behind it name the same assets in the same
order and neither figure is missing or too large. Otherwise it is stated as
unread, never as zero.

The chain checker now runs its three overdue checks separately, so one that
cannot be read no longer hides the others, and it counts a basket loan's
collateral legs.

When the index learns a position's holder by reading the chain, the loan now
also appears in that wallet's history.

_Committed 2026-12-26 17:10 UTC (edff9a2c7)._
<!-- assembled-fragment: offchain-exact-times-and-parts.md sha256=c2b73db07689987864afe396d9c7b2ec3b43745fdacb83b5b3e1e1d090ae6d67 -->

## Thread — The priority perk fork test starts from an armed deployment (PR #5232)

One fork test proves the priority-routing perk end to end on a deployed
testnet: two credits are bought, each sale is checked against the recycle
bucket and the lifetime spend, and two fills spend the credits one at a time
while an ordinary slot is refused. It could only start from a deployment whose
perk had never been priced, at one old block of a retired deployment. A fresh
deploy sets the price before it opens, so the test had no block to start from.

It now reads the state it finds. Where the perk already has its price, that
price is the one bought at. Where it does not, the price is set on the local
copy and that first setting is checked as before. The default target is the
Base Sepolia deployment recorded in the repository, not a fixed address.

This is a test change. No contract, app or service behaves differently.

_Committed 2026-12-26 13:56 UTC (887e31a5c)._
<!-- assembled-fragment: priority-perk-fork-test-armed-start.md sha256=497c331217ac0b6be5b334dbcab4a4d7d49d5a5e9b948920164a103649580c78 -->

## Thread — One shared rule for what the sanctions services read

The service that adds addresses to the sanctions list now stops a chain's run when it can't read how many addresses the list still takes that day. It sends nothing there, reports the run as failed, and the next run reads again. A list counts as having no daily limit only when its code shows that it was built before the limit.

Both sanctions services now read their key's roles on a list, and judge them, through one shared rule. The adding service therefore also refuses a key that has been offered the list's ownership, as the delisting service already did.

The delisting service uses the same proof for a testnet stand-in without a refresher: a failed read alone no longer means that there is none.

The adding service's report now gives two numbers for outstanding additions: those that wait for the daily limit, which may take more than one day, and those that this publication doesn't explain.

_Committed 2026-12-26 13:10 UTC (1010ff35f)._
<!-- assembled-fragment: sanctions-service-reads.md sha256=dca2da357620ffb645c6abe70ccca3066acac2b017820baa61e9a01cd30e3734 -->

## Statement totals say when the period was not read in full

The statement already noted gaps in reading a period. Its totals, and the
amounts in a loan's seller claim, now carry the same notice: when the period
was not read in full they are marked as possibly missing something, instead of
reading as complete.

_Committed 2026-12-26 15:07 UTC (3425380c7)._
<!-- assembled-fragment: statement-totals-coverage.md sha256=f0368e13241bf142af8c40e08207de92ea9480ff7bca36bf1c34f8b92ce11750 -->
