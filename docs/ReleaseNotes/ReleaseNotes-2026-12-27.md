# Release Notes — 2026-12-27

Most of the day went into checks that say what they know. The daily launch check covers every listed network and reads each record only against its own network, the review evidence of a launch names its commit, and scheduled checks state how much they judged. The mesh watcher and the scheduled checks now look at each other. Deploy scripts refuse values they used to accept silently, and the programs for a separate machine that sends only a signed testnet deploy, and can go on after a stop, are in place. The next testnet deploy has new planned addresses.

For users, smart-contract wallets can add tokens that arrived outside the app, and a position reads as closed only when the network says so. On an account with protected mode on, a change that means fewer alerts waits for the account's protection delay, and protection events missed by a refused read are read again and told late instead of never. The keeper records exchange rates every hour once that step is switched on, and it asks the networks for much less.

## Thread — The keeper records exchange rates every hour (#3683)

A token priced by an exchange rate, such as a wrapped or yield-bearing token,
is valued from the rate the price guard has accepted. That rate rises only by
a daily bound for the time since it was last recorded. When nobody records it,
it stops following honest growth and the collateral is valued too low, never
too high.

The keeper's price checkpoint duty gains a step that records every such rate
about once an hour. A loan keeps the rate settings it opened under, so the
step records every setting a token has ever had. It learns them from the
guard's own registration records, up to the finalized block. When there is
more to record than one run sends, the rest comes first in the next run, so a
rate the guard refuses never holds back another.

After a fall past its bound the guard distrusts a rate until its owner or
guardian confirms it. The operator is now told in the same run and once a day
after that, with the earliest time a confirmation can pass.
That time comes from what the record itself did on chain.

The checkpoints and the rate records share each run's time by turn, so slow
checkpoints never leave the rates no time.

Anyone may do this step. It moves no value, pays only gas and ships switched
off behind `RATE_RECORD_ENABLED`, inside the price checkpoint duty. It must be
on before the first token priced by an exchange rate is added on a network.

Advances #3683.

_Committed 2026-12-27 03:37 UTC (7506207ed)._
<!-- assembled-fragment: 3683-keeper-rate-record.md sha256=53e57b9d2e00c6dedf9dbbf3dea86bd2f7d728e4feb6e7470b458165f7af5a0f -->

## Thread — Keeper: the account check counts only providers of the right network

When a standby keeper takes over, it compares the keeper's account with two providers before it sends anything. Each provider asked now also has to name the network it serves, and one that serves another network gives no answer to that check. Follow-up to #4921.

_Committed 2026-12-27 01:47 UTC (ef4dea571)._
<!-- assembled-fragment: 4921-keeper-check-reader-network.md sha256=1e8753f2c24ac17912b2d1f2affea73ec7dadcd11125c34c38f09961d0cd3120 -->

## Thread — A machine that sends only a signed deploy, and goes on after a stop (PR #5245)

A testnet deploy can now be sent by a separate small machine that sends only what GitHub has built, rehearsed and signed. This change holds its programs and its setup; the machine itself and its keys do not exist yet, and each waits for the owner's yes.

One program runs the plan. The rehearsal uses the same program, line by line, so the rehearsal tests what is later used on the real networks. The machine compiles nothing, holds no GitHub access, refuses every main network and every tag that is not signed or not on the main branch.

A deploy that is cut off in the middle can now go on. The program writes down every step before and after it runs. It never repeats a finished step, and after a power cut it waits until a person has looked at the network and said whether the open step should be repeated. A repeated step sends only the transactions that are not on the network yet, in the same order.

It also refuses to begin when one of the deploy wallets has sent anything since the rehearsal, because the new contracts would then get other addresses than the rehearsed ones. That is found before anything is sent.

At the end the code of every contract on every network is compared with the code that was rehearsed.

> Caveat: a hand step that sends a single transaction has no such memory. There a person has to look at the network before answering.

The programs a deploy calls no longer force their own exit. With the newer Node that GitHub's machines carry, a forced exit sometimes froze for good, which stopped one of our own checks and could have held a deploy.

_Committed 2026-12-27 06:49 UTC (22b150926)._
<!-- assembled-fragment: 5225-sending-machine.md sha256=1d292b8b8ac96f4ab4cc4ff21763d8c5cee2af3a58d8d89c4b80fa769f2b75db -->

## Thread — New planned addresses for the next testnet deploy (PR #5256)

The six contracts that sit at one address on every test network get new planned addresses for the next testnet deploy. A planned address can carry a contract only once, and the current ones are in use since the last deploy, so a rehearsal or a deploy of the same plan would refuse to start.

The recorded code of the vault proxy moves with them, because it covers the address of the contract that creates the vaults. It was read from a complete rehearsal on copies of the three test networks, where all three gave the same value. Nothing changes for the main networks.

Advances #5225.

> Caveat: until the next testnet deploy, the daily launch check reports the three live test networks as different from the plan. Their contracts are unchanged; the plan now describes the next deploy.

_Committed 2026-12-27 08:34 UTC (b2a61c12a)._
<!-- assembled-fragment: 5225-testnet-address-plan-3.md sha256=424cdce68e5378f08634c41e6585c2b755e917eacb34f9e2b2d7d1ae83d47b5f -->

## Smart-contract wallets can add tokens that arrived outside the app

The page that adds tokens which reached a vault outside the app now serves every kind of wallet. A smart-contract wallet, such as a Safe, signs the declaration in its own way, and the network asks that wallet whether the signature is its own. The notice that such wallets can't use the page is gone.

After the signature and before anything is sent, the page now asks the network whether the step would go through. If the wallet did not confirm the signature, or the time limit on the declaration passed while approvals were collected, the page says so and returns to the review, and nothing is sent. If the network can't be reached for that question, the step goes on to the wallet as before.

The two refusals now have plain words of their own in the shared list of error messages.

_Committed 2026-12-27 04:51 UTC (777493749)._
<!-- assembled-fragment: APP-contract-wallets-adopt.md sha256=5d6b169ad1cca4c0afd16775dcb5647125e70129e1fce622f25f715701bb8f34 -->

## Thread — What a waiting payout says about its co-signature

On the Vault protection page, each waiting payout now says whether it needs a co-signature from the network's own answer for that payout, and only from that. When the answer cannot be read, the page says so and does not call the payout ready.

A recovery signer can now add a co-signature after another signer has added one. The network keeps each signer's own, and a second one matters when the first signer later leaves. The page says that one is in, and takes the button away once this wallet has signed.

_Committed 2026-12-27 04:51 UTC (777493749)._
<!-- assembled-fragment: APP-cosign-answer-of-a-waiting-payout.md sha256=52311f64ebc58939ddc2373851ac50e64baf825f6bf7f0358b1603e7a66228f9 -->

## Thread — A position counts as closed only when the network says so

The apps, the indexer and the keeper ask the position token who holds a position. They now use the token's own holder read, which always answers: an address, or "nobody" for a number that was never used. Together with the network's record of closed positions, that is the only thing that makes a position read as closed.

Any read that fails is shown as a read that failed. The claim list says that a position could not be confirmed, a position page says that it could not be read, and an action stops with "couldn't check, try again". The same holds for the list of a wallet's positions, which counts such a position as not checked.

Accepting an offer that has ended in the meantime now says that the offer is gone, in the same words as before the position tokens were kept after closing.

_Committed 2026-12-27 04:51 UTC (777493749)._
<!-- assembled-fragment: APP-position-holder-answered-by-the-chain.md sha256=f70c667f5a29ebcd2abaee2571749c5977208faba75ca0330f9a957ec5a4aa15 -->

## The review evidence of a launch names its commit

A mainnet launch is refused until the review of the contracts is complete. The coverage report behind that check did not say which code it had counted, so a report made on an older checkout could be given for a newer one. The report now names its commit and a hash of the files it counted, and the check refuses any report whose two values are not those of the commit being launched. The mainnet deploy makes the report itself, from its own checkout, and no longer reads one from outside.

The committed findings report is now tied to everything it shows. Its digest covers the findings with their severity and first line, the launched commit, the coverage figures and the open cards, so an edit to any of them makes the old report stale. Only the time of writing is left out. The report must therefore be made again when the launched commit changes.

The check also reads the figures more strictly. Counts must be whole numbers that agree with each other and with the list of uncovered declarations. An exception counts as accepted only with a reason and a link to the owner's own words, in the printed count as well. A source that could not be read is shown as "not read", never as zero, and a missing file name for the report is an error.

_Committed 2026-12-27 06:09 UTC (67e308a34)._
<!-- assembled-fragment: GOV-coverage-names-its-commit.md sha256=fa94dff7eb746d018f0a1e89372c9743bf56c38a661b6f80b94f2f124398a697 -->

## The daily launch check covers every listed network, and only its own record

The daily launch check compares each live network with the launch list. It now also says when it could not cover a network. A network on the active list with no deployment record, or an active list that names no network, fails the run and opens an issue of its own; the other networks are still checked.

A deployment record is now read only against its own network. The launch check, the handover, the handover gate and the launch compare the network number in the record with the network they are connected to, and stop with both numbers when they differ. The platform has the same address on every network, so nothing else would tell two of them apart.

The script and the reader of its output now agree on one format. The script prints a format number and how many rows it compared, and the reader accepts one whole output or none: a missing, repeated or unknown line is a check that did not run. The pause log is read by one reader, which judges only the entry open now and reads each field on its own line. Text from the check's settings is never printed, only counted.

The check also reads the figures behind the prices again: the decimal counts of the registered feeds, whether the registered tokens still answer theirs, whether the sequencer's state can be read, and how many cross-checked assets had no reading in the last day.

> Caveat: pinned price versions and the places left for them are reported as unknown, because the price guard has no read for them yet; a token that changed its own decimal count is not told either, because the register keeps only the feed's count.

_Committed 2026-12-27 02:30 UTC (02e9f79b8)._
<!-- assembled-fragment: GOV-launch-check-every-network.md sha256=dd4fbf1f233db59e7aba46363c76d25733ded2d72c77da9e1272c702c8c45b88 -->

## Thread — The launch check compares wrapped ETH with a reviewed list

The price guard prices one token on each network as ETH: the wrapped ETH it is configured with. The launch check took the expected address for that token from the price guard itself, so its comparison could only agree, and the review of the printed address was all that stood behind it.

The expected address now comes from a reviewed list in the repository, one address for each main network and testnet, kept beside the network's gas coin. On a network whose gas coin is ETH the two are the same token. On Polygon and BNB Chain they are different ones, and the list says so. A network with no entry counts as not declared, which a production launch refuses.

The set-up steps ask the same list. Building the price guard, configuring the oracle and deploying the testnet mocks each refuse another address before they send anything. When the launch check finds a difference, it prints the configured and the declared address side by side.

The deployments export refuses a list that disagrees with itself, and one that disagrees with a network's recorded deployment. The Safe's own look at the printed address stays.

_Committed 2026-12-27 07:52 UTC (86fc44dab)._
<!-- assembled-fragment: GOV-launch-weth-list.md sha256=041ba7a58f4836600c19ea447f855b0bb57a8ec51f5b34087c6a0248342415a4 -->

## Thread — Vault protection events are read again after a refused read

A protected vault emits its own protection events: a lock, a change asked for, a replacement proposed. The indexer reads them in a second log read, beside the platform's own. When a network node refuses that second read, the indexer still moves on, so the rest of the network's records stay current. It now writes the refused range down in the same step and reads it again until it succeeds, waiting longer after each failure and asking for smaller pieces.

Events read this way go into the same records as any other, with their own time and place. The inbox and the calendar get them too, and the owner's inbox row says when the event happened, not when it was read.

The keeper follows these later reads. The owner of a protected vault gets the Telegram or Push alert for an event that arrived this way, once, with a first line saying that the alert is late and when the event happened. A change that waits for its time is finished by the keeper as usual, however late its request was read.

The indexer's health page lists, for each network, how many ranges are still to be read and since when.

> Caveat: a range still waiting when the indexer rebuilds a network after a deep reorganisation is read by the rebuild itself, and its events then reach the records and the inbox without a separate late alert.

_Committed 2026-12-27 04:51 UTC (777493749)._
<!-- assembled-fragment: IDX-vault-reads-tried-again.md sha256=1dbb3058a5f369cd76ebf6f44b3c70f41af8404438acaf892c1639c61bae9393 -->

## Scheduled checks state how much they judged

The scheduled checks that share one alert job now state, with each result, whether they judged everything, a part, or nothing. An open alert closes only on a complete and healthy result. A dry run of the backup watcher only reports, and leaves the alerts as they are.

A result that judged a part can add to what an open alert records, and takes nothing away from it.

The alert job also records on the issue that the operator chat has taken a message, and sends it on a later run when it has not. On the first run after this change, each alert that is already open sends one more chat message.

_Committed 2026-12-27 01:05 UTC (bedb6d024)._
<!-- assembled-fragment: OFFCHAIN-watcher-judged-scope.md sha256=3804c4c5327e1a55c207d9477389dfef84d2ba86e5dc85dc20afd077f9052c2b -->

## The mesh watcher and the scheduled checks look at each other

Once an hour the mesh watcher now reads GitHub's public list of runs for the scheduled checks, and tells the operator chat when one of them is switched off or has not run in time. Its own scheduled run now ends as a failure when it could not do its work, and it reports when a run last did. A scheduled check on GitHub reads that report and tells when the watcher has stopped.

Before publishing the Worker, apply its database migrations. The check of the watcher starts once its address is set as a repository variable.

_Committed 2026-12-27 03:44 UTC (e0cc1ef06)._
<!-- assembled-fragment: OPS-mesh-watcher-and-scheduled-checks.md sha256=8d82dfd21ac03dd21c641cbf8ca4a2634588d4cda879b6031f17cde5a54a93fd -->

## Operations — the mesh watcher says what it judged

The mesh watcher now changes its stored state only on a current, complete
reading. A sent alert is forgotten only when the run read what that alert is
computed from and found nothing, a stale reading of the main network removes
nothing, a windowed run advances once per scheduled time, and an event-scan
position belongs to the address it was read from.

One record of what happened to each message now feeds the health result, the
storage alert and the summary, so the storage alert names only the parts that
failed. Numeric settings and the manual run's query are read strictly, and a
value that cannot be read is refused by name. The script that keeps the
watcher's ABI subset compares it with the list of what is read, in both
directions.

> Caveat: this adds a database migration. Apply it (`npm run db:migrate` in
> the watcher's folder) before publishing the Worker.

> Caveat: check the watcher's dashboard variables before publishing. A numeric
> setting that is present but empty now fails the run.

> Caveat: an event-scan position stored before this change is kept when it is
> at or after the current deploy block, and nothing before it is read again.
> This is accepted: the fresh deploy's readback was clean.

_Committed 2026-12-27 02:20 UTC (31e9724f0)._
<!-- assembled-fragment: OPS-mesh-watcher-readings.md sha256=68091e3066650ddef560912a69d8420c2e18867c78a80ac8e2ad47724e50af6c -->

## Thread — Request traces stay off on every Worker

Cloudflare can record a trace of every outside request that a Worker makes. The platform does not use these traces, and they are off today only because that is Cloudflare's default. Every Worker's configuration now turns them off by name, so a change of that default cannot turn them on. Logs stay as they are.

The check that reads every Worker configuration on each pull request now refuses one that does not say so, including a named environment with settings of its own. The deployment runbook has one new line for the switch in Cloudflare's dashboard.

_Committed 2026-12-27 04:51 UTC (777493749)._
<!-- assembled-fragment: OPS-request-traces-stay-off.md sha256=eac51a405cf1e5d461e80de2cfc4fd7cad929343adb3277cc8ce41aaa8157476 -->

## Thread — Alert settings under protected mode

On an account with protected mode on, a settings change that means fewer
alerts takes effect only after the account's own protection delay. That covers
lower risk levels, switching off due-date reminders, and switching off alerts
about value leaving the vault. A change that means more alerts still applies at
once, and so does the rest of a save that mixes both.

The owner is told when the wait starts, through the linked Telegram chat, or
through Push when no chat is linked. The chat can reply CANCEL. When the time
comes the change is applied and the owner is told again. An account with
neither channel cannot be told anything, so its change applies at once, as
before. On an account without protected mode nothing waits; its linked chat is
told once that alerts were lowered.

When the alert service cannot read whether protected mode is on, it saves
nothing and says so, and the owner tries again.

Both apps keep showing the alerts in force while a change waits, say when it
takes effect, and offer one button to keep the alerts as they are. The button
works from any browser: it changes no value, and the page then shows the
settings the alert service has. After that time only the alert service knows whether the change was applied or cancelled,
and the apps say that instead of guessing.

_Committed 2026-12-27 04:51 UTC (777493749)._
<!-- assembled-fragment: alert-settings-wait-under-protected-mode.md sha256=7e454362e586d7c96b880bafb95956240309c10bb98683eb8ee000d0bea9b893 -->

## Deploy scripts refuse what they used to accept silently

A number an operator gives a deploy script in the environment is now read in one place. A number too large for its use is refused and named, where some scripts kept only part of it and went on with a different figure. A check in the pre-deploy gate keeps new scripts to the same reader.

The record that reward custody was activated on a new deployment is now written from the chain, after the transactions are confirmed. Before, it was written during the trial run, so a run that stopped early left a record of something that had not happened. Running the configure phase again fills in a missing record.

The script for vesting wallets now records each wallet by its beneficiary. The later funding run mints the grant into that wallet. It no longer creates another one, and it refuses when the grant, the schedule or the owner differ from the record, or when the wallet already has its grant.

The testnet script that registers the VPFI token on its own now also gives the chain its role, main or mirror, through the same step as the full deploy, and reads both back. The in-place refresh of a deployment now also looks at the messenger the Diamond itself sends through.

_Committed 2026-12-27 08:55 UTC (8b68fd63e)._
<!-- assembled-fragment: deploy-script-readers.md sha256=489f303b20e140dc6d2e50006651460b2b53a40adb3d0f945ddcec4214cc6356 -->

## Indexer and alerts — what each table does when a network is read again

When a network reorganises past the blocks already indexed, the indexer clears that network's rows and reads the chain again from the deploy block. What happens to each table then is now its own written decision, with a reason: keep the rows, clear them, mark them for their owner to start again, or hand the chain's part back while keeping the user's part.

Work that no replay of the chain brings back stays: queued signed steps, lock requests, the record of which owners were already told about a vault code change, and the measured readings and account notices that no event produced. A new deployment on a network still starts clean.

The agent's vault alerts now wait while the indexer is reading a network again, because the stored rows are partial until it ends. The vault movement alert then takes up at the first movement still inside its age limit, so a movement that waited out the replay is told. A change an owner has been told about is not told again, and one that took its place on the network is.

The question "is this network's index still being read again" now has one answer in the shared library, used by the indexer's own routes and by the agent.

A check in the indexer's typecheck refuses a table that belongs to a network and has no decision, so a new table cannot join without one.

> Caveat: a vault movement told in the last hours before a rebuild may be told once more after it. The alert prefers a repeat to a miss.

_Committed 2026-12-27 00:26 UTC (370e79234)._
<!-- assembled-fragment: indexer-rebuild-decisions.md sha256=ae4b90df19d4e5b73094374c0bf414bb9ac2460837762ad2e232a13dc36dd09f -->

## Keeper: counts its network requests, and asks for less

The keeper now writes, once an hour and per network, how many requests it
sent, to which of its providers, and which job and which kind of request they
came from. Providers are named by their place in the settings, never by
address. Until now the only figure was the provider's own total.

It also asks the networks for less:

- Jobs that start together and look through the open loans share one reading
  of the list, taken at one block, instead of each taking its own. The list
  only says which loans to look at: every job still checks a loan again, at
  that moment, before it sends anything. The jobs that act for a borrower
  before a liquidation, and the liquidation job itself, keep their own reading.
- The two jobs for a loan's grace period, and automatic extension, stop at
  once on a network with no open loan.
- Automatic extension asks about many loans in one request, and looks closer
  only at those where both sides agreed and the time has come.
- The confidence check reads an asset's price and the prices it is compared
  with in one request, so they are from the same moment.
- Which network a provider serves is asked every ten minutes, not by every
  job every minute, and again after that provider failed. A provider that
  names another network is still set aside before anything it says is used.
- A token's number of decimals is kept for one hour.
- The matcher asks about up to 25 possible pairs in one request. It still looks
  at every pair every minute, in the same order. After it sends anything it
  asks again, and a pair the request gave no answer for is read alone, so no
  match is missed.
- Jobs whose deadlines are hours or days away look less often. Automatic
  extension, the two grace-period listings and the rate reference update run
  every five minutes instead of every minute. Closing reward days, their three
  clean-up jobs and the warning before a grace period ends run every half hour.
  Automatic extension now takes the loan whose window closes first, and does as
  many in a run as it did in five before.
- The jobs that report reward days, confirm reward deliveries and send reward
  budgets keep their pace while anything waits, and look every half hour while
  nothing does.

Nothing that protects a loan is slower: liquidations, a borrower's own
instructions, health warnings, confidence ratings, protected accounts and the
matcher still run every minute.

_Committed 2026-12-27 05:26 UTC (562db2f7e)._
<!-- assembled-fragment: keeper-read-counter.md sha256=565ae3e9a0fb6e3b097c5d467191acc6a0caaa76c1102010288ec532e433e19b -->
