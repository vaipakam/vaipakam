# Release Notes — 2026-12-21

This day was mostly about keeping the platform's automation running when parts of it fail. The keeper gained a chain-only mode for when one of its databases is down, a separate machine now watches the keeper machines and raises an alert when one goes silent, and the failover between the keeper's two machines was drilled and recorded, including again after the standby moved to a larger machine. The keeper now reads each network's gas token and fee model from its deployment record, which brings BNB Chain into its fee pricing, and reward messages between networks now carry enough gas for their heaviest receive.

Alerts changed too: one set of content rules now covers every alert channel, every step of a protected-account change raises an alert, an optional marker can sit beside the alert phrase, and a single rule decides which pages may call the agent. The rest is testnet tooling: a live check that a network runs Auto-lend from start to finish, price checkpoints first in a fresh testnet deploy, the read-only network proxy allowing alpha06 and recording the commit each deploy came from, and small fixes to testnet tokens and the sanctions download.

## Keeper — machine cross-watch drill recorded (PR #4852)

The machine cross-watch now runs on the testnet third machine, armed on the owner's word, and watches the keeper primary, the services machine and the keeper standby every five minutes.

A drill with a fake machine that cannot answer sent exactly one silent message to the operators' chat after five minutes of silence, and the owner confirmed it arrived. Removing the fake machine sent no recovery message. The keeper runbook records the drill.

Advances #4429.

_Committed 2026-12-21 06:40 UTC (3f9cecd82)._
<!-- assembled-fragment: 4429-cross-watch-drill.md sha256=18522b3da3012c51936cf0ea3bcc09a21a1342f3fb34acc4ab07c84000cf7f2b -->

## Keeper — machine cross-watch (PR #4846)

A new small check, `ops/cross-watch`, runs on a machine of its own and tells the operators' chat when a keeper machine or the services machine stops answering. Every five minutes it opens each machine's SSH port and waits for the SSH server's greeting. A machine with no answer for 15 minutes gets one message, and one more when it answers again; nothing in between.

The keeper already watches itself: the lease holder alerts on a silent standby and the standby alerts when no machine holds the lease. Those checks cannot speak when the machine that would raise the alert is down, when both keeper machines are down at once, or for the services machine. This watch covers those cases from outside.

It holds no signing key, no login on the machines it watches and no cloud credential; its only secret is the ops bot token. Host names and addresses live only in its env file; the chat and the journal name machines by label. A message counts as told only once Telegram accepts it, and the journal says "accepted by Telegram", never "delivered". It ships off, with an install script, systemd units and a drill in its README.

Advances #4429: the alert service health read and the keeper's watch of it are still to come.

> Caveat: nothing watches the watching machine itself, and an SSH greeting proves the machine is up, not that the keeper on it is running (the keeper's own checks cover that).

_Committed 2026-12-21 05:53 UTC (433e7cce7)._
<!-- assembled-fragment: 4429-machine-cross-watch.md sha256=c7d5c1bc06ec2b08f553f3223b7a4d08225e1331d692869fa8048e75defaf4b1 -->

## Keeper failover drill recorded (PR #4831)

The keeper's move from its main machine to its standby and back was drilled on the testnets. Only one machine ever sent transactions: the standby declined while the main machine held the keeper, and each hand-over waited for the old hold to lapse before the new machine sent anything. The transaction counters on every test network lined up after each hand-over, with nothing to repair.

The keeper was paused for 10 and 11 minutes during the two hand-overs, as designed. The standby machine proved too small to run the keeper for long: it missed its time limits in most rounds while it held the keeper. The operations runbook now records the drill and says that a standby needs at least 2 GB of memory.

Closes #4796

_Committed 2026-12-21 01:31 UTC (93faa1a0f)._
<!-- assembled-fragment: 4796-keeper-failover-drill.md sha256=0609e5e0a83c05564af42f4d9713c22cbe9deccb653e1bd396fe444d9a7f8b31 -->

## Keeper standby moved to a larger machine, drilled again (PR #4845)

Advances #4796.

The first failover drill showed that the 1 GB standby could take over but could not keep up while it held the keeper's lease. The standby role has moved to a machine with 5.9 GB of memory, set up with its own runner name, its status and readiness reports on, and its keeper stopped until needed. The old standby's keeper settings were destroyed.

A second testnet drill ran clean: the new standby declined while the primary held the lease, took over within the lease's 10-minute expiry when the primary stopped, ran five ticks with no missed deadlines, and handed back. The runbook records both drills. The mainnet machines still need their own drill before mainnet arming.

_Committed 2026-12-21 05:03 UTC (ca5b98b44)._
<!-- assembled-fragment: 4796-keeper-standby-second-drill.md sha256=5f61c979c23f2df7f8da070ae2d7dcebf98988babe849a9fec26ac7a118f6e6b -->

## Keeper — chain-only mode while a database is down

The keeper machine can now keep a short list of passes running while one of
its databases is unreachable. Before this, an outage of either the shared
database or the keeper's own database stopped every send at the schema or
lease check, so liquidations, defaults and the other passes that protect
lenders waited for the database to come back. The mode ships off and is armed
by one setting in the machine's env file.

Only passes that find their work by reading the chain take part: liquidations,
grace defaults, periodic settlements, exit instructions, the matcher, the open
loan extension, the fallback end, the sequencer record and the rate reference
update, each still behind its own flag. While armed, every good tick writes a
local record (this runner, this build, the lease acquisition it holds, every
configured Diamond, the networks held for a nonce takeover and every private
send not yet mined), and the mode trusts nothing else from
before the outage.

With the shared database down and the keeper's own database answering, the
mode starts at once and keeps the normal lease and nonce rules. With the
keeper's own database down it waits a full lease time first, so no other
runner can be holding the lease, and it holds back any network with a
recorded private send the chain has not mined past, or a takeover pending; a pass that sells collateral is paused
where sales go privately with no public fallback. A refusal from either
database, as opposed to a dropped connection, always holds the keeper.

A stay lasts at most a set number of hours, and each network has an hourly
and a per-stay spend cap counted at the signing guard; the spend survives a
restart, and a spend file that cannot be read holds the keeper. Every send is
written to a local journal, which is uploaded into the keeper database (and
its send log) before the first normal tick afterwards. Operator alerts go to
the ops chat directly on entry, every six hours, at a cap and at exit; in
case B the entry and six-hourly alerts name the paused sales per network.

The runbook section "Chain-only mode" in the keeper machine guide covers
arming, the two cases, the caps and the files. Closes #4850.

> Caveat: the tests show each listed pass runs with no database use; whether it finds all its work from the chain rests on the code reading recorded beside the pass list.

_Committed 2026-12-21 08:56 UTC (201fa1f5b)._
<!-- assembled-fragment: 4850-keeper-chain-only-mode.md sha256=33195cead3469289577b84c79fd52c2115504d00f925529924ae2bb50408b4ba -->

### Auto-lend lifecycle recorded as the network readiness reference (#4855)

The keeper machine runbook now describes the Auto-lend lifecycle a network must pass before it is called ready for automatic lending: a keeper match, a partial repayment recommitted to the lender's slot, a full repayment rolled back into the slot, and a second keeper match funded by the rolled proceeds, all without manual steps.

It records the receipts of the two runs that passed on 21 December 2026, on Arbitrum Sepolia and BNB testnet, as the reference for later networks. Documentation only; no behaviour changes.

Advances #4855

_Committed 2026-12-21 11:05 UTC (a8a76e462)._
<!-- assembled-fragment: 4855-autolend-lifecycle-reference.md sha256=dc73fbf52ea235533b7d72860fdd4c3318193ae6f01acbacc6e25a4bcfadb8dc -->

## Keeper — fee pricing from the deployment record, BNB Chain included (PR #4864)

The keeper values each transaction fee it weighs (the Auto-lend roll's gas floor, the discounted liquidation, the flash-loan discount path, the safety relayer's quote, the fee balance alert) in the network's wrapped gas token, through the Diamond's own pricing rule. Which token that is, and how the network charges (gas only, or the OP-stack L1 data fee and operator fee on top), used to be tables in the keeper's code that left BNB Chain out. So on BNB Chain Testnet every step that weighs its fee declined, and the Auto-lend roll showed as not armed there while it ran on Arbitrum Sepolia.

That data now lives in the deployment record. A reviewed file, `contracts/deployments/network-gas.json`, names each network's canonical wrapped gas token and fee model, and the deployments export copies it into each network's stanza as `gas`. No deploy script writes it and a fresh redeploy does not archive it, so a network keeps its entry across fresh deploys. BNB Chain Testnet now values its gas through canonical testnet WBNB, never through its deployment's mock `weth`, and BNB Chain mainnet through WBNB. Base Sepolia and Arbitrum Sepolia read the same values as before. The export refuses an entry that names one of the network's test mocks, names the deployment's `weth` on a network whose gas coin is not ETH, or differs from `weth` on an ETH-gas network.

A step that cannot value its fee now declines by a public named reason: `GAS_TOKEN_UNCONFIGURED`, `FEE_MODEL_UNSUPPORTED` or `GAS_PRICE_UNAVAILABLE`. The Auto-lend roll checks once per network per minute that the record is complete, the gas price reads and the Diamond values the gas token above zero, bounded to five seconds, and its row on the indexer's `/keeper/steps` endpoint carries the reason in a new `reason` field (null while it runs). The endpoint publishes only those codes. The new shared migration adds the column; it is additive.

A new read-only command, `keeper-host.mjs --gas-readiness`, runs the same check per network, and also compares the configured fee model with a recent receipt from the network. The runbook asks for it on the primary and the standby before arming a fee-weighing pass.

If the BNB Chain Testnet price guard does not yet price WBNB, the readiness check says `GAS_PRICE_UNAVAILABLE` there; registering its BNB/USD feed is a separate owner step.

Closes #4855.

The roll's held-payment re-commit, which has its own switch, now has its own `matcher` / `recommit` row on `/keeper/steps`, under the same gas check: it reads as running only when that switch is on and the check passes.

> Caveat: the matcher's match step has no row of its own on `/keeper/steps`.

_Committed 2026-12-21 10:22 UTC (cddb5cee8)._
<!-- assembled-fragment: 4855-keeper-bnb-fee-pricing.md sha256=213d0fcf50ea614ec22112e195e93fdab485944989962aa1f8724171c10f068a -->

## A live check that a network runs Auto-lend end to end (#4858)

A network now counts as ready for Auto-lend automation only after one full
lifecycle has run on it: the keeper matches a borrow request to a lender's
slot, a partial repayment's money goes back into the slot, the full
repayment is rolled back, and a second request is matched from that rolled
money with nothing new added by the lender.

The new committed drive, `apps/app/e2e/live/live-autolend-lifecycle.mjs`,
plays the lender and the borrower with the test wallets and watches the
keeper do its steps. It never sends a keeper step itself and never accepts
the Terms or gives a risk consent for a wallet. Before it moves anything it
checks the keeper's published steps, each wallet's Terms and risk level, the
slot's loan-to-value against the pair's collateral floor, and that the second
request can only be filled from the rolled money. It then judges the run from
the chain's own events and writes an evidence file. Without `--run` it only
plans and states the money it would move.

The Arbitrum Sepolia run of 2026-12-21 (loans 10 and 11) is the reference.
The fresh-deploy guide lists the run per network (PR #4860).

_Committed 2026-12-21 10:25 UTC (fe57b2b51)._
<!-- assembled-fragment: 4858-autolend-lifecycle-readiness-driver.md sha256=d25e18e39bc0905306cb5aa47d0b6e344e5f1cf6d395c98af4be882e6335f7a9 -->

## Deploy tooling — reward messages carry enough gas for their heaviest receive (PR #4872)

On testnet, reward days 1 to 5 never landed on Arbitrum Sepolia or BNB testnet. CCIP delivered Base's daily broadcast, but the mirrors' receive ran out of gas. The reward messengers carry one gas limit for every message kind, and the cross-chain deploy set it to 400,000. The broadcast receive needs about 490,000 on both test networks.

The cross-chain deploy now uses a default of 1,000,000. The figure lives in one place, a small library the deploy and the tests both read. The `CCIP_DEST_GAS_LIMIT` override still works.

The tests now hold every receive to that figure, so a receive that grows past it fails a test, not a live lane:
- The test stand-in for the CCIP router gives the receiver exactly the gas the message carries, as CCIP does. Before, it gave all the gas the test had.
- The limit is split into a transport share and a Diamond share. The transport share covers the two messenger hops before the Diamond. All nine reward message kinds, in both directions, are delivered into a do-nothing Diamond under that share alone.
- The Diamond share is what remains after the 1/64 a call keeps back. The four receives that move rewards are each run on real Diamonds within that share, with 20% to spare: a mirror's daily report and commitment report on Base, Base's armed-day broadcast on each mirror, and a remit ack on Base. These runs are isolated, so they pay cold storage as a live delivery does.
- Each Diamond test first shows the same delivery failing with far less gas, which proves the limit really binds there.

On the live testnet, Base's limit has already been raised to 1,000,000. Messages from the mirrors to Base need about 138,000 there, so they pass at the mirrors' current 400,000. The keeper re-sends the failed days from Base to the mirrors unchanged, so nobody has to re-run them by hand on CCIP. The mirrors move to 1,000,000 at their next fresh deploy.

Closes #4870

> Caveat: one limit serves every kind and both directions, so the cheaper kinds pay for gas they do not use. Per-kind limits are left for later, if mainnet fees call for them.

_Committed 2026-12-21 12:49 UTC (791584051)._
<!-- assembled-fragment: 4870-ccip-receive-gas-budget.md sha256=0be93f056b23f0b0839409e7234453108cb69cfd13841994a076af322913aaa4 -->

### Sanctions services: OFAC downloads no longer fail from distant hosts (#4877)

The sanctions adder, the delister and the offline diff tool download OFAC's publications through one shared step. Node gives each server address only 250 ms to accept a connection by default, and OFAC's files are served from a single cloud region, so from a host far from it every address was abandoned and the download failed with a bare "fetch failed" even though the server was up.

The shared download step now gives each address at least two seconds, and never shortens a longer time an operator has set. A host that carried a local override for this can drop it after installing a release with this change.

Closes #4877

_Committed 2026-12-21 14:15 UTC (a54d7ad95)._
<!-- assembled-fragment: 4877-sanctions-download-connect-time.md sha256=8e0098add6359be992ed989aea25b0793f45650c209f286a2ba5091c743589af -->

## Indexer, agent and app fixes — a marker beside the alert phrase (PR #4908)

The alert phrase can now carry a marker: one emoji the owner picks from a
fixed list of sixteen (an owl, a fox, a turtle and so on), shown before the
phrase on every Telegram message that leads with it. It helps the owner spot
our messages at a glance. The app and alpha06 both say it is a recognition
aid only, never proof that a message is ours. The marker is optional, and
"no marker" behaves exactly as before.

The phrase and the marker travel together as one value. The agent stores the
marker in the same rows as the phrase, so the told-first rule covers it: a
chat starts seeing a new marker only after Telegram has accepted the notice
that names it. That holds even when only the marker changes. The marker
follows the phrase's scope, every network for a key-signed request and one
network for a contract wallet's approval, and a group chat never sees either.
Push notices take no mark at all.

The signed request names one fingerprint over both. The signed text has a
new version tag and a reworded body, and it never shows the phrase or the
marker. The status read says only whether a marker is set, never which one,
so the picker starts at "no marker". Setting the phrase sets the marker too,
and the card says so. A request kept in the browser for a multi-signature
approval holds neither, and finishing it needs the same pair again.

alpha05 has no phrase card, so it has no marker either. Telegram users of
alpha05 keep the phrase they set elsewhere, and its marker if one was set.

Closes #4888

_Committed 2026-12-21 22:29 UTC (d75879835)._
<!-- assembled-fragment: 4888-alert-marker.md sha256=971536e3d6954d66f9d82700d2d6c4f6730221d0febf11269b743269cea7fa67 -->

## Alerts — one set of content rules for every alert channel

Every alert the platform sends now follows one set of content rules, written once in the shared library and checked by tests. An alert never asks for a signature, a key or recovery words, and never tells the reader to connect a wallet or to approve or sign anything from the alert. It carries at most one view link, and only to the app's own address taken from the deployment's configuration, never from event data. There are no connect, approve or sign links, no short links and no tracking parameters. Names and labels a user or a token chose are shown as plain text with links removed. Most alert phishing copies the look of a real alert and adds a "sign here" link, so a message that breaks these rules is easy to spot.

Chat alerts and Push alerts come from one renderer, and every link it writes goes through one builder that refuses anything else. A test renders every alert kind and every change kind for both channels, in every language, and checks the rules. The Push alerts about vault movements, vault code and wallet delegation now take their title, body and link from that renderer, where the agent had written its own. The periodic-interest reminder builds its link the same way, and a test checks its wording.

Copy now says only what the platform knows: the alert service accepted a message. The test alert no longer says "your alerts are working". The app's linked-by-test line and its alerts help answer no longer say the alert "reached your chat" or "confirms the channel works", and the help names the Push Protocol channel instead of "browser push", which the platform does not have. alpha05's alert lines say the same. Changed app lines are translated in all nine checked locales, and a test checks the app's notification rows and alert copy against the rules.

The unused HF alert wording in the agent's own catalogue is removed. The keeper's HF alert wording still uses its own copy, and a follow-up moves it to the shared renderer.

Closes #4889

The link check now also reads bare domains, such as a name followed by a dot and a web ending, which chat apps turn into links without a scheme: one off the app's own address is refused like any other outside link, and one on it is held to the same page rules. The checks now run over the Push notice as well as the chat text, in every language, and the agent's Push sender for vault alerts is its own small module whose test shows it sends exactly the notice the shared renderer wrote, with no link when the configured address cannot be linked.

_Committed 2026-12-21 20:39 UTC (eae62d86d)._
<!-- assembled-fragment: 4889-alert-content-rules.md sha256=91a1eac4081a88c2fc19d2df6352566c2615451ed74c7c59e859d1f56a2ac900 -->

## Every step of a protected-account change gets an alert (PR #4898)

A change to a protected account goes through several steps: it is asked for, it may be asked for again, it can be cancelled, another step can drop it, and in time it comes into force. Before this change the in-app bell and the chat only spoke about some of these, and each surface decided for itself which events counted.

There is now one classifier, shared by the indexer and the agent, that names every step of every kind of change and its phase. The indexer writes one inbox row for each step a wallet's own protected account takes, and the app shows it in the bell with the step, the phase, the address it names, who took it and the time it applies no earlier than, in all nine app languages. A role change recorded in the same transaction as a more specific step is not shown twice, and switching protected mode off is one step, though both the vault and the platform record it. A matured top-up folded into the Ready balance is the top-up's completion. Withdrawing an illiquid pair consent is a step row too, where before it wrote nothing. A clawback the owner or a signer makes directly is named as a clawback, kept apart from the recovery address's own claim, and a Ready idle period of zero reads as no expiry rather than as a span.

The agent can now send the same step to Telegram and Push as its own alert, in all ten chat languages, with the same wording rules. A requested step always says the earliest time it can apply and never that it is in force, because a cancel or a lock can still end it first. Where a step names a second time, both surfaces state it with what it is: a recovery claim's lapse (a claim not run by then is void), the earliest a new claim can be asked after one ended, and, after an owner replacement, the time until which changes that loosen the account's protection are refused.

A payout step states what it moves. A queued payout names its asset, its kind, its token id and the amount; a payout paid out names the amount paid and, separately, what the recipient measurably received, which can be less for some tokens; a payout paid only in part is now its own step and also says what stays queued. A cancelled payout says its asset stays in the vault and that the cancel names no amount, and where a record carries no figure the bell and the chat say so instead of leaving it out.

A step's own figure is read by one shared rule, so the bell and the chat state it the same way: a delay, an idle period or the recovery claim's wait as a duration, a Ready top-up's amount, the borrowing or payout the step names, the loan a gather adds, the new asset access level, or the role a role change concerns (the owner-replacement nominee is named as the proposed new owner). Loosening an exit instruction states the settings it sets: whether the sale closes the borrowing or reduces it, and to which health factor, the level it runs at, the price tolerance and whether it waits for a calm market; a record without them says so. The addresses a step names are read by one rule too, each with what it is: a pair consent names its lending asset and its collateral asset, so two withdrawals for different collateral against the same lending asset read differently, and a role change names the new and the previous holder. Two zeros carry a meaning of their own and are stated as that meaning, never as a duration: a Ready idle period of zero means the Ready balance does not expire, and an owner replacement delay of zero means none is set, so the account's payout delay applies.

The keeper's protected-account pass still sends the alerts it sent before; moving it onto the shared classifier and the new alert is a separate change for the keeper.

_Committed 2026-12-21 21:57 UTC (dee18b896)._
<!-- assembled-fragment: 4890-protection-steps.md sha256=83b1259291dd0dd3b30d08ad7c9b787c66170e99cd267735f4b40580b39f698f -->

## Thread — Which pages may call the agent (PR #4899)

The agent now answers every browser origin question through one rule.
Our own apps, listed in FRONTEND_ORIGIN, may call every route as before.
A new list, PARTNER_ORIGINS, names another team's app (today the alpha06
test app), and those pages may call only the wallet's own alert settings:
linking and unlinking the chat, the test alert, the alert phrase, the link
status, the alert thresholds and the Push readiness read.

Each route either belongs to a named class or has none, and a route with
no class is open to our own apps only, so a new route never reaches a
partner by accident. The preflight answer, the gate and the origin the
agent echoes all read the same table, so they cannot disagree.

The partner list is honoured only while every chain in the build's
deployments bundle is a known test network. A build carrying any other
chain, including one the rule does not know, ignores the list whatever the
dashboard says, so on mainnet only apps we deploy may call the agent. A
config test also refuses a committed setting of the list on such a build,
or inside a named environment.

An origin is not authentication: every write behind the gate is still
wallet-signed and used once, and the per-caller limits stay. The agent's
README now states the rule and the existing checks that stop repeated or
outdated alerts.

Closes #4891

_Committed 2026-12-21 19:05 UTC (65cab5b2a)._
<!-- assembled-fragment: 4891-alert-origins.md sha256=7da695a105863d124b6eabfe482b46cba49bbfb5836db7db931fc0b72788cf7b -->

## Fresh testnet deploys: price checkpoints first, and an Auto-lend readiness run per network (PR #4860)

The fresh-deploy guide now has two more steps for each network.

**Price checkpoints come first.** The first fill from an Auto-lend slot is refused (`PairNoCheckpoint`) until the hourly price checkpoint pass has written both assets' prices for the two completed UTC hours before the current one. A new Diamond has no such records. The guide now says to arm the checkpoint pass before the matching passes, to plan the first match about two hours later, and to treat the refusal in that window as the protection working. This was seen on Arbitrum Sepolia on 2026-12-21: matching passed at 08:00 UTC, as soon as both records existed.

**A network counts as automation-ready only after one full Auto-lend lifecycle.** A keeper scan shows that the passes run. It does not show that a lender's returned money is lent again. The guide now asks for one complete run on each network:

1. The keeper matches a request against a slot.
2. A partial repayment is re-committed to the slot.
3. A full repayment is rolled back into the slot.
4. A second loan is opened that needs the rolled funds, with no new lender funding.

The run is recorded with its transactions and the slot's available balance at each stage. The Arbitrum Sepolia run of 2026-12-21 is the reference. The live driver that performs this run is tracked in #4858.

Closes #4859

_Committed 2026-12-21 08:37 UTC (a41f02c99)._
<!-- assembled-fragment: fresh-deploy-checkpoint-first-and-autolend-readiness.md sha256=aa8be08c43faa894bb95ce4825e29aaa0d7d46329c03615031b25eef2735348e -->

## Thread — alpha06 may read the test networks through the RPC proxy

The read-only RPC proxy now accepts requests from pages served at
https://alpha06.vaipakam.com. alpha06 is another team's app on our subdomain,
not built from this repository. It routes reads across chains and needs the
proxy as a fallback when public network endpoints do not answer.

The proxy serves only the three test networks today (Base Sepolia,
Arbitrum Sepolia, BNB Testnet), so this is a test-network allowance. alpha06
reads under the same per-caller rate limit as every other caller. An Origin
check stops only other sites' pages, as before, and the rate limit is still
what bounds a script.

On mainnet the proxy allows only apps we deploy and control. alpha06 joins
it there if and when we take the app over; until then it is a test-network
entry, and the change that adds mainnet chains leaves it off. The
configuration comment and the proxy's README say so.

_Committed 2026-12-21 13:12 UTC (c2e8d9789)._
<!-- assembled-fragment: rpc-proxy-alpha06-origin.md sha256=88de0609e4f1a95913db92ecad796a909cffb9550679aa5e68333906bc54495a -->

## rpc-proxy — deploys record their commit

The read-only RPC proxy's deploy script now goes through the shared stamped
wrapper that every other site and Worker uses, instead of a bare
`wrangler deploy`. Each deployed version carries the commit it was built
from, so the hourly deploy-lag check places it exactly instead of inferring
it from the upload time.

Nothing about the proxy's behaviour changes. The desktop deploy that made
alpha06's allowlist entry live (version 2bcbfbc4) went out unstamped, so the
check still marks that one deployment as inferred until the next deploy.

_Committed 2026-12-21 13:43 UTC (bf55fb884)._
<!-- assembled-fragment: rpc-proxy-stamped-deploy.md sha256=3314cf3ce90fce32ec24172ff7165f771738110ac010816d0a16caa3681e53b8 -->

## Testnets: instant market fill count follows the network limit

The testnet desired settings now set the instant market's fill count per borrow to the network limit rather than a fixed 2. The setting writes 0, which restores the default: as many fills as the network's per-transaction gas cap allows. Today that is 1 on Base Sepolia and BNB testnet and 3 on Arbitrum Sepolia, and the readback expects those figures. This follows the owner's choice on 2026-12-15.

The live testnets were set to 2 by the 2026-12-15 deploy. Base Sepolia and BNB testnet already read 1, because the read reports the lower of the stored value and the network limit. Arbitrum Sepolia reads 2 until an admin sets 0, and then reads 3.

The testnet version of each same-address contract (Diamond, position token, vault beacon, platform token, messenger, timelock) moves from 1 to 2 in the address plan. The 2026-12-15 testnet deploy used version 1, and the next fresh testnet deploy needs new addresses. Mainnet versions are unchanged.

_Committed 2026-12-21 02:38 UTC (5c1b76f41)._
<!-- assembled-fragment: testnet-instant-max-fills-network-limit.md sha256=81720fef9063f2981117530fa7e0a62959d2ba5b93fcd8501b9d7d0c81367ed4 -->

## Testnet mock tokens name their network

The testnet mock tokens and NFTs now carry the network in their full name, for example "Mock USD Coin (Arb Sepolia)" or "Vaipakam Test Liquid (Base Sepolia)". A wallet that holds the same mock on several testnets can then tell them apart. The symbols (tLIQ, mUSDC, tILQ, tILQ2, mWETH, vRENT, vART, vMULTI) do not change.

One helper derives the label from the chain's folder slug and refuses any chain that is not a testnet or the local node. The change applies at the next fresh testnet deploy; the tokens already live keep their names. The apps label these tokens by symbol and by their own copy, never by the on-chain name, so nothing in them changes.

_Committed 2026-12-21 03:48 UTC (1fa1d5560)._
<!-- assembled-fragment: testnet-mock-names-network.md sha256=9cb05d4b5f58adcc22b5ea46d824ac9ceb50a62da525f1098724cb84f27be5f6 -->
