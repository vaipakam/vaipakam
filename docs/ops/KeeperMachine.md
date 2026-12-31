# Keeper on an always-on machine: runbook

How to run `apps/keeper` as one long-running process on an Ubuntu machine
(22.04 or later: the install needs systemd 247 or newer and refuses older)
instead of as a Cloudflare cron Worker. The runtime is described in
[`apps/keeper/host/README.md`](../../apps/keeper/host/README.md); the install
kit is [`apps/keeper/host/deploy/`](../../apps/keeper/host/deploy/). In short,
the Workers Free plan's 10 ms CPU limit ended every scheduled tick (#1896,
#2493). The machine runs the same passes through the same tick, with no CPU
limit.

**Status.** The kit exists, and every tick claims a one-runner lease (§2)
before it does anything. Read §2 before starting anything.

## 1. What runs

| Unit | Runs as | Does |
| --- | --- | --- |
| `vaipakam-keeper.service` | a dynamic user, with the env file as a private credential | the keeper itself: one tick every UTC minute |
| `vaipakam.slice` | (a slice, not a process) | the keeper's own top-level slice, so the keeper's memory protection takes effect |
| `vaipakam-safety-relayer.service` | a dynamic user, with its own env file as a private credential | the fee relayer for signed safety steps (#4201, §4b): installed with every kit, never enabled by the install |
| `vaipakam-keeper-update.timer` → `.service` | root, verifying in a throwaway sandbox | every 5 minutes: deploy main's latest keeper build if it is not running (`update.sh`) |

Two other services share the machine and none of the keeper's state: the
sanctions adder and delister (`ops/sanctions/`), and the failed transaction
pass (`apps/failed-tx-pass/`, #3919: read-only, no key, writes only through the
indexer). Each has its own dynamic user, env file and memory cap, is deployed
by its own `install.sh` from a named commit, and cannot read the keeper's env
file.

A merge to `main` is the deploy. This machine never builds the keeper: CI
does ([`keeper-host-release.yml`](../../.github/workflows/keeper-host-release.yml)),
and the machine downloads what CI published and checks it. Each run of
`update.sh` does the following:

1. It fetches `main` into root's own checkout.
2. If `current` is already that commit's release, it stops there. It also
   stops if that commit gives the build exactly the source the running
   release has (see "Which commits are deployed" below), and logs once that it
   is staying on the running release.
3. Otherwise it downloads the bundle CI published for that commit's build
   source, `keeper-host-<digest>.mjs`, and its attestation,
   `keeper-host-<digest>.sigstore.json`, from the repository's
   [`keeper-host` release](https://github.com/vaipakam/vaipakam/releases/tag/keeper-host).
   CI builds a commit after it lands on `main`, so for a few minutes after a
   merge the bundle is not there yet. The run then logs once `waiting for CI
   to publish the keeper build of <commit>` and stops; a later run deploys it.
4. It verifies the attestation with `gh attestation verify`. The attestation
   must be signed for this repository's `keeper-host-release` workflow, run on
   `main`, on a GitHub-hosted runner, over exactly the downloaded bytes. The
   commit the signing certificate names as the build's source must be on
   `main` and must give the build the same source as the commit being
   deployed. Usually it is that commit.
5. It runs the bundle with `--check`, with no settings and no network, to
   prove it loads on this machine's Node.
6. It installs that same commit's systemd units and `update.sh`, each only if
   it changed. So the keeper never runs under the units of another commit: a
   change that needs a new setting in its unit arrives with the code that
   needs it.
7. It installs the bundle as `releases/<commit>` and switches `current` to it.
   `releases/<commit>/BUILT_FROM` names the commit CI built it from.
8. It restarts a running keeper, unless neither the bundle nor the keeper's
   unit changed (a merge that did not touch the keeper).

Any failure leaves the running keeper untouched, and the next run retries. A
bundle that fails verification is never installed, and every run says so in
`journalctl -u vaipakam-keeper-update` until a newer commit replaces it.

**Why the machine does not build (#2651).** This machine is small (about 1 GB
of memory, two shared CPUs on a burstable shape). It used to build every
keeper change itself. While a build ran, the keeper's tick started late and
the late remittance check missed its read deadline in about a third of ticks,
against 0.3% outside a build. Lower CPU priority and memory protection for the
keeper did not change that. A measurement during a build on 2026-10-23 showed
why: the build's own CPU use was small (about 16%), but the hypervisor took
48% of the machine's CPU time on average (68% at worst), and the machine
swapped hard enough that all disk IO stalled 33% of the time. Priorities
inside the machine cannot win back time the host does not give it. So the
build moved to CI, and the machine now only downloads a bundle of about
12 MB, verifies it and runs `--check`.

**What CI does.** On every push to `main`, the workflow takes the same digest
of the commit's build source (below) with the same script. If the release
already holds a bundle for that digest, it stops there. Otherwise it builds
exactly that export with `build.sh`, under `env -i` with no credential in
reach. The build job holds a read-only token, no OIDC token and no persisted
git credential, and starts from the lockfile with no cache. The build runs
the bundle with `--check`. A separate job then signs a SLSA build provenance
attestation over the bundle (`actions/attest`, through Sigstore's public-good
instance, also kept in the repository's attestation store) and uploads both
files to the `keeper-host` release. That release is a prerelease and never
the latest release; it holds the newest ten bundles. Any bundle can be checked
by hand:

```bash
gh attestation verify keeper-host-<digest>.mjs \
  --bundle keeper-host-<digest>.sigstore.json \
  --repo vaipakam/vaipakam \
  --signer-workflow vaipakam/vaipakam/.github/workflows/keeper-host-release.yml \
  --source-ref refs/heads/main --deny-self-hosted-runners
```

**Which commits are deployed.** A build is given only the paths listed in
`apps/keeper/host/deploy/build-paths`:
- the root manifests and the lockfile;
- the keeper;
- the workspace packages its install reaches;
- the indexer modules it imports.

`build-source.sh` exports those paths with `git archive` for the build, and
the same script takes a digest of that export: every path, executable bit and byte,
after git's own conversions. CI names each bundle by that digest. The updater
compares the running release's digest with the branch tip's. If they are
equal, a build would be given the same files and would make the same bundle,
so the machine stays on the release it has. Nothing is predicted: what is
compared is what the build reads. A path the build needs but the list leaves
out makes the build fail; it can never pass on stale input, and a test checks
the list against the bundle's real inputs.

As a result, the release the keeper reports can be older than the tip of
`main`. That is expected: it is the newest commit whose build source differs.

**A deploy never competes with the keeper.**
- **CPU.** The updater, the verification and the load check run at the lowest
  CPU priority (`Nice=19`, `CPUWeight=1`).
- **Memory.** The keeper runs in a top-level slice of its own,
  `vaipakam.slice`, with `MemoryLow=320M` on both the slice and the keeper.
  The kernel reclaims the keeper's memory, up to that figure, only once
  nothing unprotected is left to reclaim. So an updater run or anything else
  on the machine is swapped out before the keeper is. The protection reserves
  nothing, so memory the keeper is not using stays free for the rest. The
  slice is needed because, under cgroup v2, a unit's protection holds only as
  far as its parent grants it, and `system.slice` grants none. The figure is
  the keeper's measured footprint (about 140 MiB resident plus 110 MiB
  swapped, 2026-10-23) with room to grow. If memory runs out anyway, the OOM
  killer picks a deploy step (`OOMScoreAdjust=500`) before the keeper
  (`-500`), and the next deploy run retries.
- **Disk.** The units also ask for the lowest disk priority (`IOWeight=1`,
  `IOSchedulingClass=idle`). That has no effect on this machine, because its
  disk scheduler is `none`, which ignores both. The settings are kept so that
  they take effect on a host whose scheduler honours them.

The units and the release are bound by one file, `kit-commit`, naming the
commit whose units are installed and loaded. A deploy removes it before it
touches the units and writes it again only once `current` is that commit's
release, and the keeper unit refuses to start unless it matches `current`.
So however a deploy is interrupted, the keeper never starts one commit's code
under another commit's units: a start in between fails (`cmp` reports the two
files differ, in `journalctl -u vaipakam-keeper`) and retries every 30
seconds. Every deploy run first puts back the units of whatever `current` is,
which makes the keeper startable again. It does the same when any installed
kit file differs from that release's kit, so a file an older updater did not
know to install (such as `vaipakam.slice`) goes in at the next run. With
deploys paused, `sudo
/opt/vaipakam-keeper/update.sh --kit-only` does that one step by hand. A
reinstall and a deploy share one lock, so they never interleave.

Verification and the load check each run as a fresh dynamic user that
systemd deletes afterwards. That user can read neither the env file nor
write the releases, sees only the two downloaded files, and keeps nothing:
its home is its private `/tmp`, which systemd deletes with it. The load
check also has no network. Of the service accounts, only the keeper's
dynamic user sees the env file.

Trust, stated plainly. **Root on this machine is fully trusted**: it can read
`/etc/vaipakam/keeper.env`, and with it the signing key and the D1 token, and
it runs the updater. The sandboxing above keeps the deploy steps away from the
secrets; it does nothing to limit root, so anyone with root or `sudo` here
holds the keeper key. **Whoever can merge to `main` holds root on this
machine**: each deploy installs that commit's units and `update.sh`, and the
updater runs as root, so a merged change to either runs as root at the next
deploy, with the signing key, the D1 token and anything else here in reach.
The same people control the bundle, because CI builds `main` and only `main`.
Branch protection on `main` is therefore part of this machine's security.

**What the machine trusts to accept a bundle.** Release assets can be uploaded
by more accounts than can merge to `main`, so the download proves nothing by
itself. The attestation is the check. Its certificate is issued by Sigstore's
Fulcio from GitHub's OIDC token for the run that signed it, so the workflow
path, the ref and the commit it names cannot be set by that workflow or by
whoever uploaded the asset. Accepting a bundle therefore relies on:
- GitHub Actions' hosted runners and OIDC tokens;
- Sigstore's public-good instance and its trust root, which `gh` fetches and
  checks through TUF;
- the GitHub CLI, from GitHub's apt repository, whose keyring `install.sh`
  checks against a pinned SHA-256.

Anyone who can tamper with a dependency the CI build fetches controls what
the keeper runs, as before. The Workers' auto-deploy carries the same trust
for the keeper's code; root on the machine is the part it adds. Node comes
from nodejs.org, verified against the release's published SHA-256 over TLS.

Files on the machine, all root's:

| Path | What |
| --- | --- |
| `/etc/vaipakam/keeper.env` | settings and secrets, `0600`. Never overwritten by the kit |
| `/opt/vaipakam-keeper/current` | the running release (a symlink into `releases/<commit>`) |
| `/opt/vaipakam-keeper/releases/` | the last five deployed bundles, for rollback; each holds `SOURCE_COMMIT` and `BUILT_FROM` |
| `/opt/vaipakam-keeper/checked` | the last running/newer commit pair found to give the build the same source, so it is not compared or logged again |
| `/opt/vaipakam-keeper/awaiting` | the build-source digest whose CI bundle the machine last waited for, so the wait is logged once |
| `/opt/vaipakam-keeper/repo` | the checkout the code comes from |

## 2. One keeper at a time (read first)

The keeper holds the one on-chain signing key. If a machine and a scheduled
Worker both ran, every fund-moving pass would submit twice: double
liquidations, double `triggerDefault`s, and transaction-number collisions on
the one key. Two machines would do the same.

**The lease.** Every tick, on the Worker or a machine, first claims one row in
the keeper's private database (`keeper_runner_lease` in `vaipakam-keeper-db`,
since #1722; the indexer and the agent have no binding to it, so neither can
hold the lease to stop the keeper) under its `KEEPER_RUNNER_ID`. The
Worker's is `cloudflare-worker` (set in `apps/keeper/wrangler.jsonc`); a
machine's is `host:<host name>` unless its env file sets another. Which runner
holds the lease, and until when, is decided by the database's clock, never a
runner's own, so a machine whose clock drifts cannot take a live lease or
hold one past its time. While another
runner holds an unexpired lease, the tick runs nothing and logs `tick
declined: runner "<name>" holds the one-runner lease until <time>`. A tick
that cannot claim it at all (no runner id, the database unreachable) declines
too. A holder renews every minute, and a lease it stops renewing expires after
10 minutes, so a dead machine hands over by itself. A lease whose expiry lies
further out than 10 minutes is one no keeper writes, so the next claim takes
it instead of waiting.

**The schema.** A machine has no deploy step: the update timer's pull and
restart is the release. So before the lease, each tick checks that every
migration of the shared database in
`packages/lib/src/sharedD1Migrations.json` is recorded (the same gate and list
the indexer and agent use, #2410), and that the keeper's private database is
current. Until then it logs `[keeper-host] tick declined: D1 migration(s) …
not applied` (or the private database's own line) and runs nothing; the next
tick after the indexer's deploy applies them runs normally.

**The fence (#4320).** A tick's passes sign only while that tick's claim
still holds. Before every signature the pass renews the lease under its own
claim (same runner, same acquisition, unexpired by the database's clock) and
refuses to sign if it cannot; a claim of a lapsed lease, even by the same
runner, starts a new acquisition, so it does not license a pass begun under
the old one. Before every broadcast the pass checks that at least 5 minutes of
the lease remain, measured on the machine's monotonic clock from when that
renewal was issued, and otherwise discards the signed bytes, sends nothing and
releases the nonce. So a stalled pass (a hung RPC, a suspended machine) sends
nothing once a successor could hold the lease, and any broadcast leaves at
least 5 minutes before one could.

**The takeover (#4320).** When a tick's claim starts a new acquisition (a
standby taking a lapsed lease, or a runner re-claiming its own after a
lapse), each network is marked pending in the private database
(`keeper_nonce_takeover`). Before anything is signed there, the new holder
reads the key's mined and pending nonce counts from at least two providers
of different companies (each of the network's own and its entries in the `NONCE_CHECK_RPCS` secret, `<chainId>=<https
URL>` entries), keeps the highest of each, clears the nonce-record rows below
the mined count, and fills every nonce from the pending count up to the
highest recorded one with a zero-value transfer to itself. A nonce the old
holder's transaction still holds is refused as a replacement or replaced; both
leave the record consistent. Until a network is done, every signature there is
refused and an ops alert says why; a restart mid-takeover finds it still
pending. A takeover on a network where fewer than two companies answer does not
run, so set `NONCE_CHECK_RPCS` on every keeper machine. Every receipt wait
refuses a replacement's receipt, so a pass never reads a cancelled send as
landed.

**The sender pool (#4783).** One keeper decides, under the lease; with
`SENDER_POOL_ENABLED=true` and `KEEPER_SENDER_KEYS` set (comma separated, at
most 8 keys, none the primary key) it sends each HF liquidation from the pool
wallet chosen by the loan id (loan id mod the number of wallets), so one loan
is always on one wallet and nothing races. Every other pass stays on
`KEEPER_PRIVATE_KEY`. Each wallet has its own nonce sequence, so a send stuck
at a low fee holds back only that wallet's share. The takeover above reconciles
the primary key, then each pool wallet, and a network is done only when every
one is. `keeperFeeBalance` checks each pool wallet's gas and alerts on it by
address. An armed pool that cannot be used (a malformed, repeated or missing
key, the primary key listed, more than 8) sends everything from the primary
key and raises one ops alert. Arm or change the pool only while the keeper is
stopped, and set the same pool on every machine that may hold the lease, so a
takeover reconciles every wallet that may still have a send in flight. The
pool wallets are funded with gas only, but each receives the liquidation
incentive for the loans it sends (the contract pays it to the sender, named
as `liquidator` in the liquidation event), as the primary key does today;
nothing moves it on automatically. `LIQ_MAX_SUBMITS_PER_TICK` (default 12, at most
100) is the per-chain, per-tick liquidation cap; whatever it says, one wallet
sends at most 12 a run, so what any wallet leaves unmined stays within the 16
nonces a takeover fills, and a higher cap is reached only across the pool. On a
chain where the flash-loan discount path is armed (`DISCOUNT_PATH_CHAIN_IDS`
and a route), every liquidation stays on the primary key, the
FlashLoanLiquidator's one owner, so no loan is ever on two wallets.

The lease is a guard, not the plan. It cannot tell two runners apart if they
share a name. So the procedure still holds:

1. **The Worker's schedule stays EMPTY** while any machine runs. Since
   #2497 the Worker's `scheduled` handler also declines every invocation by name
   (`the keeper runs on the always-on machine, not as a scheduled Worker`), so a
   schedule restored by hand runs nothing. The Worker stays deployed only as the
   private database's migration applier.
   `apps/keeper/wrangler.jsonc` commits `"crons": []`. Confirm the live account
   agrees with `node .github/scripts/check-cron-slots.mjs --live` (read-only,
   see [`CloudflareCronSlots.md`](CloudflareCronSlots.md)). Never deploy the
   keeper Worker from a branch that carries a schedule while a machine runs.
2. **Exactly one machine, with its own `KEEPER_RUNNER_ID`.** Stop the old one
   (§6) and wait until its process has exited before starting a new one. The
   new one declines until the old lease expires, up to 10 minutes.

`KEEPER_ENABLED=false` does not make a second copy safe. Disarmed passes still
write to the database and send alerts, so two of them double-notify.

## 3. Install

On the machine, as a user with sudo. Download first, then run, so a transfer
cut short can never run part of the script:

```bash
curl -fsSL -o install.sh https://raw.githubusercontent.com/vaipakam/vaipakam/main/apps/keeper/host/deploy/install.sh
sudo bash install.sh
```

The script does the following:

- installs Node 22, and the GitHub CLI from GitHub's apt repository (its
  keyring checked against a pinned SHA-256), which verifies every bundle;
- clones the repository as root;
- installs the units and enables the update timer;
- deploys the latest bundle CI has published;
- creates `/etc/vaipakam/keeper.env` from the template, if there is none.

It never enables or starts the keeper. That is the cutover in §5, so a
machine that is installed but not cut over cannot start a second keeper at
its next boot. Running it again is safe. It installs the units and
`update.sh` of the commit that is running, never a newer one (each deploy
installs its own commit's, step 6 of §1), so a re-run while deploys are
paused leaves the machine on one commit's code and units. It also moves Node to
the latest 22.x release. When Node or the keeper's unit changed, it restarts
a running keeper onto them, after its current tick. So re-run it to take Node
security releases; it moves the GitHub CLI to its latest release too. Node lives in `/usr/local/lib/vaipakam-node`, which the
script owns outright: it keeps the version in use and the one before it, and
removes older ones. Nothing in it is run, not even to read its version, unless all of it is root's and writable only by root; otherwise it is deleted and Node is installed again. The machine always
follows `main`, the one branch CI builds the keeper from; the script refuses a
`KEEPER_DEPLOY_BRANCH` naming any other. A re-run leaves paused deploys paused (§6):
only the first install to complete turns the update timer on. One rule
decides whether `/opt/vaipakam-keeper` is trusted: unless a completed install
made it and everything in it is root's and writable only by root, the whole
tree is deleted and made again, never repaired piece by piece. The env file
is replaced by a fresh root-owned copy with the same contents, so nothing
that held the old file open keeps access. And whether a running keeper needs a restart is read from the
machine, not remembered: it restarts when Node or its unit changed after it
started, so a re-run after an interrupted one still does it.

## 4. Configure

Fill in `/etc/vaipakam/keeper.env` on the machine (`sudo -e
/etc/vaipakam/keeper.env`). Never paste a value from it into chat, a ticket or
a commit. The template documents each line. In short:

- **Database, one of two ways.** Either the keeper's own database service:
  `KEEPER_DB_SERVICE_URL` and `KEEPER_DB_SERVICE_TOKEN`, this program's own
  token ([`apps/keeper-db/README.md`](../../apps/keeper-db/README.md) says how
  the service is made). This program then needs no Cloudflare token, so leave
  its `CLOUDFLARE_D1_API_TOKEN` empty. Don't revoke the old token yet: the
  other programs may still use it, and that README's step 4 says when it goes.
  With only one of the two set, no database is opened.
  Or Cloudflare's own interface: `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_D1_API_TOKEN`, a token
  with the account's D1 Edit permission only. Cloudflare cannot limit a token
  to one database, so it can reach every D1 database on the account. Make one
  for this machine; never reuse a deploy token. `D1_DATABASE_ID` is prefilled.
  The keeper's private database needs no setting: its id is pinned in the code,
  as the Worker's binding is (§4a).
- **Runner id:** leave `KEEPER_RUNNER_ID` empty and the machine uses
  `host:<host name>`. Set it only if two machines could share a host name;
  never give two machines the same one.
- **Arming:** leave `KEEPER_ENABLED=false` and every per-pass flag empty.
- **Secrets:** `KEEPER_PRIVATE_KEY`, each served chain's `RPC_*`,
  `KEEPER_AGENT_TOKEN`, `PUSH_CHANNEL_PK` and the aggregator keys.
- **Chain providers (#4921):** an `RPC_*` setting may name several providers in
  order, separated by commas or spaces. The first is used while it answers.
  One that faults (no answer, a rate limit, a block that stopped moving) is
  passed over for a minute, one that refuses the keeper's credentials (HTTP
  401 or 403) for longer, and the next one serves meanwhile. Use providers
  from different companies: two addresses at one company fail together, and
  where two must agree they count as one.
  Before a provider's first answer counts, the keeper asks it which network it
  serves. One that names another network, or an entry that is not an http(s)
  URL, is not used.
  Event scans take the newest block and the events up to it from one provider,
  so a provider that is behind never makes a scan skip events.
  The ops chat is told at once of refused credentials, a provider of another
  network or an unusable entry, and of a provider that
  has kept failing for 5 minutes when the network has another one (with a
  single provider the passes already say what they could not read). A standing
  fault is repeated every 6 hours, also when it changes meanwhile, and its end
  is said once. These messages,
  the machine's status row and `--status` name the network and the provider's
  position in the list, never its URL. They need no database: what was said,
  and which provider answered last, is kept in `providers.json` in the
  chain-only state directory.
  A signed transaction a provider does not answer goes on to the next one as
  the same bytes, never signed again. Before the keeper picks a nonce, a
  provider that lacks one of its earlier sends is handed that send first, so
  its lower count is never taken as a free nonce. That includes a provider
  that did not answer when it was first given the send. If a send never lands,
  its nonce is held for a minute from the last provider that answered for it,
  then reused. When a send older than that minute has to be handed over, the
  sends waiting behind it are put off to the next run and logged as
  "deferred".
  A loan, an offer or a day the keeper acts on is judged and sent on one
  provider, from its first read to the signature. If that provider faults on
  the way, the keeper starts that one over on the next provider, once, while
  the run still has time to read; otherwise the next run takes it. A provider
  that then answers from an older block than it gave at the start is treated
  as faulted, so the last check never sees less than the first read did.
- **Owner Telegram (#1722):** `AGENT_ORIGIN` (the agent's https origin) and
  `KEEPER_AGENT_TOKEN`, the bearer of the agent's keeper routes. The keeper
  holds no user bot token and no chat id: every owner Telegram alert and
  every LOCK request goes through the agent, which alone holds them. The
  token is one fresh value written to the Secrets Store (for the agent) and
  to this file together. Either unset, no Telegram alert is sent and the
  Telegram LOCK step does not run, and every run says so. A machine set up
  before #1722 has a `TG_BOT_TOKEN` line, which nothing reads any more:
  delete it.
- **Operator alerts:** `TG_OPS_BOT_TOKEN` and `TG_OPS_CHAT_ID`, the OPS bot
  and its single operator chat. This is a separate bot from the user bot,
  and the two tokens are never shared (CLAUDE.md, "Two Telegram bots"). The
  sanctions-hold pass sends its deadline, overdue, capacity and backlog alerts
  here as one digest post per chain per run, however many wallets they name
  (#2565), plus one post per run of one-off notices when its settlement moves
  reward value or a lapsed held chain restarts (#2515); and the horizon heartbeat its revert,
  overdue-entry and paused-clock alerts. The machine itself posts one alert
  while `KEEPER_ENABLED` is on and `KEEPER_PRIVATE_KEY` is unset or cannot
  sign, every six hours until the key signs again, since the keeper sends no
  transaction until then; only the user-notice watchers, which sign nothing,
  keep running (#3119). With either value unset,
  every such alert goes only to the journal,
  as `ops alert NOT delivered`. So set both, and confirm that line is absent,
  before arming any pass that alerts here: `REWARD_SANCTIONS_KEEPER_ENABLED`,
  `REWARD_HORIZON_HEARTBEAT_ENABLED` or `REWARD_DAY_CLOSE_ENABLED`.
- **Private submission (#3240, #3408):** `PRIVATE_TX_RPCS` (a secret) names
  the private submission endpoints per chain, as `<chainId>=<https URL>`
  entries, for example Flashbots Protect on Ethereum. A provider whose private
  submission is the `eth_sendPrivateTransaction` method rather than an
  ordinary `eth_sendRawTransaction` is written
  `<chainId>/eth_sendPrivateTransaction=<https URL>` (#3408: on Ethereum, the
  private-transaction method of the RPC provider the keeper already uses). A
  chain may be named more than once: its endpoints are tried in the order
  written, each with the same signed transaction and eight seconds to answer,
  so a later one is the fallback for an earlier one that refuses or does not
  answer. EVERY transaction the keeper key sends on a named chain is broadcast
  there, not only sales, liquidations and Telegram LOCKs, because the key's
  sends share one nonce sequence and the chain's ordinary RPC cannot see a
  private transaction until it is mined. Reads stay on the chain's `RPC_*`.
  `PRIVATE_TX_FALLBACK_CHAIN_IDS` lists the chains whose private sends may
  fall back to that RPC, in two cases: every private endpoint refused or did
  not answer, or a send a private endpoint accepted is still unmined
  `PRIVATE_TX_PUBLIC_AFTER_SECONDS` after it was accepted (24 to 180, default
  60; the copy goes out on the first tick after that, so up to a minute
  later). Either way the fallback sends the same signed transaction, which
  then becomes public, and posts an ops alert (one per chain per ten minutes;
  every fallback is logged). A chain not listed has no fallback: a failed
  private send is a failed send, and an accepted one waits as long as the
  private route keeps it. Empty settings mean every chain sends publicly. A
  value the keeper cannot read sends nothing on any chain, so check the
  `submission routes:` line every tick prints after `chains resolved`: it
  names each chain's endpoints, in order, by provider domain (the last two
  labels of the host, such as `flashbots.net`), never a URL or a subdomain,
  either of which can carry an access key. Before each private broadcast the
  keeper records that nonce, with its own send time, in its private database
  (`keeper_private_nonce`, keeper migration `0007`), so a restart cannot reuse
  the nonce of a private transaction still pending; a record it cannot read or
  write stops that chain's sends. On a chain with a fallback it also records
  each accepted private send with its signed bytes (`keeper_private_send`,
  keeper migration `0008`); a record it cannot write is logged, and that one
  send then gets no public copy. On a private chain a dropped transaction can
  hold later sends on that chain for up to seven minutes from its own
  broadcast; the sends behind it keep their own seven. No public copy is sent
  in the last of those seven minutes (counted from when the nonce was
  recorded, not from when an endpoint accepted the send), because just after
  them a later send may hold the nonce; such a send is named in an alert. Which mainnet chains get a private route,
  and which endpoints, is an owner decision recorded in the mainnet checklist
  (#3408: Ethereum and BNB Chain, Polygon PoS before mainnet).
- **Message fee ceilings:** the fee of a cross-chain message is paid as the
  transaction's value, from the keeper wallet. The same check holds every such
  message to its own ceiling before it is signed, 0.002 of the network's coin
  unless a variable says otherwise: `REWARD_DAY_CLOSE_MAX_FEE_WEI`,
  `REWARD_ZEROED_DAY_MAX_FEE_WEI`, `REWARD_RETURN_TRANSPORT_MAX_FEE_WEI`,
  `REWARD_REMIT_MAX_FEE_WEI`, `REWARD_REMIT_ACK_MAX_FEE_WEI` and
  `REWARD_COMMIT_MAX_FEE_WEI`, each in the `<chainId>=<wei>[,*=<wei>]` form. A
  message above its ceiling is not sent and stays owed; the ops chat names the
  call, the quote and the ceiling, at most once per call and chain every six
  hours. If the quote is right, raise that pass's ceiling for that chain. The
  default is one figure for every coin, so a chain whose coin is worth little
  needs its own entry before its messages can be paid.
- **Signing ceilings (#3543):** before the keeper key signs anything, the
  keeper checks that the transaction is for the chain it was configured for
  (its own chain list, not the RPC's answer) and that the fee fields the RPC
  proposed are within that chain's ceilings: `GAS_MAX_FEE_PER_GAS_WEI` (fee
  per gas, or gas price on a legacy chain), `GAS_MAX_PRIORITY_FEE_PER_GAS_WEI`
  (tip) and `GAS_MAX_TX_FEE_WEI` (gas limit × fee per gas, the most one send
  can cost). Each is optional, in the `<chainId>=<wei>[,*=<wei>]` form of the
  CCIP fee ceilings; a chain a variable does not name keeps the built-in
  figure for that chain (`src/signingGuard.ts`; on Base and Arbitrum 20 gwei,
  2 gwei tip and 0.01 ETH a send, on BNB 30 gwei and 0.03 BNB). A send outside
  them is not signed, its nonce is released, the journal has a
  `[signing-guard]` line, and the ops chat gets `Keeper send held on chain …`
  naming the action and the figure, at most once per chain every ten
  minutes. If a real fee spike causes it, raise the ceiling for that chain;
  if not, suspect the chain's `RPC_*`. A chain with no built-in figure (none
  of the chains the keeper runs on today) holds every send until each of the
  three variables names it or carries a `*` entry.
- **Knobs:** copy the live values from the keeper Worker's dashboard.

An empty value is unset, as an unbound setting is on the Worker. A chain or
pass that needs it skips without an error, so check the `chains resolved`
line (§5).

## 4a. The keeper's private database (#2450): migrations

From #2496 the keeper keeps its own operational state (scan cursors,
completion markers, the remit-ack log, HF-band edge state, its redeploy epoch) in a
private database, `vaipakam-keeper-db`, instead of the shared one.

The machine never applies the private migrations itself: the keeper's deploy
is the one applier of that database (`pnpm --filter @vaipakam/keeper run
migrate`). Instead, every tick checks that the private database, at its pinned
id, records every keeper migration this build carries, and declines naming the
missing ones until it does. It resumes by itself once they are applied.

The one-time copy of the five tables that began in the shared database ran on
2026-10-18 and is retired (#2560). Indexer migration `0064` drops the old shared
copies, so the tick no longer reads them (DeploymentRunbook, "Keeper private D1
— one-time cutover").

After a Diamond redeploy the indexer resets that chain's rows, and the keeper
applies the same reset to its own private records, logging
`Diamond changed … reset private …` once. It does that only once the indexer has adopted
the same Diamond, and a chain runs at all only while the indexer's adopted
Diamond equals the one the keeper is configured with — checked on every tick,
not only when the keeper's own record is due to change. Otherwise the tick
declines with `is not the indexer's … waiting for it to adopt the same
deployment`, for every chain, because the passes must not read one
deployment's ids against the other's shared rows: the keeper's deploy landed
before the indexer's, or the indexer is still mid-reset, or it has moved to a
Diamond this build does not name yet. That window lasts until the indexer's
next run after its own deploy (or, in the last case, until the keeper's next
update). A decline that persists means one of the two has not picked up the
redeploy. A pass still running from an earlier tick is held to the same rule
at every effect (`src/epochFence.ts`): a send, a subscriber alert and a
chain-scoped operator alert re-read the indexer's adoption first and are refused with `epoch fence: … moved since
this tick launched` once it has moved, and a write to a shared table the
indexer resets carries that condition INSIDE its own statement, so the check
and the write are one statement (one HTTP request here) that no adoption can
land between — a refused write changes nothing and is reported as `refused by
its statement's guard`. So the minute between the indexer's move and the next
declined tick is not a window in which an old pass can act.

## 4b. The fee relayer for signed safety steps (#4201)

A position holder may sign one typed message for one safety step on one loan
(repay, add collateral, claim into the vault), and anyone may send it. The
fee relayer is the process that sends such messages and pays the network fee
from its own account, within limits the operator sets. The design is
[`SignedSafetyStepDesign.md`](../DesignsAndPlans/SignedSafetyStepDesign.md).

**What it is.** The keeper's own attested bundle, started as
`keeper-host.mjs --safety-relayer` by `vaipakam-safety-relayer.service`, with
its own env file (`/etc/vaipakam/safety-relayer.env`, template
`safety-relayer.env.example`), its own key and its own lease
(`safety-relayer`). The two processes never share a key: the relayer refuses
to start while `KEEPER_PRIVATE_KEY` is in its environment, and the keeper
refuses to start while `SAFETY_RELAYER_PRIVATE_KEY` is in its. The updater
installs the unit with every kit and restarts it with the keeper when it is
running; it never enables it.

**What it sends today: nothing.** The calls it makes belong to the safety-step
facet, whose interface is bound from the compiled facet once that facet
exists. Until then every network reports "this build carries no SafetyStepFacet
binding", and the agent's intake refuses to queue.

**How it decides.** Each minute it confirms both databases' schemas, holds
its lease, and then, per network:

1. settles any message it sent from its receipt (landed, or failed on chain),
   and a send whose record was lost only after the message's deadline, from
   the message's nonce (`unknown` if it was used, `expired` if not);
2. takes queued messages oldest first, re-checks each one with the same
   admission rule the agent used (signature, deadline, unused nonce), and
   refuses by name what fails;
3. simulates the call, and refuses a message whose fee would pass the
   per-send cap, today's spend cap, the balance it must keep, or the signer's
   daily count;
4. records the reservation in its private ledger, then sends, then records
   the transaction hash. At most five sends per run.

Every run rewrites the display copy the agent serves at
`GET /safety-step/status`: address, balance, today's spend, the limits, and a
note saying why it is idle (not armed, not bound, or no limits).

**Limits.** In the keeper's private database, one row per network and
Diamond in `safety_relayer_limits`, set by hand. No row means the network
sends nothing. The row names the Diamond, so a fresh Diamond starts with no
limits and the relayer sends nothing to it until they are set again.
Setting or changing a row is a configuration change that needs the owner's
OK, and so does arming:

```bash
( cd apps/keeper && wrangler d1 execute vaipakam-keeper-db --remote --command="\
INSERT INTO safety_relayer_limits \
  (chain_id, diamond, max_fee_per_send_wei, max_spend_per_day_wei, max_sends_per_signer, min_balance_wei, set_at, note) \
VALUES (<chainId>, lower('<diamond>'), '<wei>', '<wei>', <count>, '<wei>', unixepoch(), '<who and why>') \
ON CONFLICT (chain_id, diamond) DO UPDATE SET \
  max_fee_per_send_wei = excluded.max_fee_per_send_wei, \
  max_spend_per_day_wei = excluded.max_spend_per_day_wei, \
  max_sends_per_signer = excluded.max_sends_per_signer, \
  min_balance_wei = excluded.min_balance_wei, \
  set_at = excluded.set_at, note = excluded.note" )
```

**Turning it on** (each step needs the owner's OK):

1. Create a fresh account for the relayer on the machine that will run it,
   with bot `safety-relayer` (§4f; it shows only the address), and fund it
   only with what it may spend on fees.
2. Complete `/etc/vaipakam/safety-relayer.env` from the template (root, mode
   600), with the database settings and the RPCs of the networks to serve.
3. Set the limits row for each network.
4. `systemctl enable --now vaipakam-safety-relayer`, and confirm in
   `journalctl -u vaipakam-safety-relayer` that it reports each network not
   armed, and that `GET /safety-step/status` shows the same.
5. Set `SAFETY_RELAYER_ENABLED=true` and restart the unit.

To stop it, `systemctl disable --now vaipakam-safety-relayer`. Its display
copy then goes stale, and after ten minutes the agent refuses new messages
as "not running"; queued messages expire by their own deadline.

## 4c. The auto-pause watcher (#4190)

The watcher reads four signals on every network each minute and, when one of
them holds long enough to show a real fault, calls the Diamond's
`autoPause(reason)`: a timed pause that ends by itself. It is a first
response only. A real fault needs a standing pause by the Pauser Safe before
the window ends, and every pause alert says when that is.

**What it is.** The keeper's own attested bundle, started as
`keeper-host.mjs --auto-pause` by `vaipakam-auto-pause.service`, with its own
env file (`/etc/vaipakam/auto-pause.env`, template `auto-pause.env.example`),
its own key and its own lease (`auto-pause`). Its key holds the Diamond's
`WATCHER_ROLE` and nothing else, never `PAUSER_ROLE`; on a network where it
holds any other role, or not that one, the watcher reads and alerts and sends
nothing. It refuses to start while `KEEPER_PRIVATE_KEY` or
`SAFETY_RELAYER_PRIVATE_KEY` is in its environment, and the keeper and the
fee relayer refuse `AUTO_PAUSE_PRIVATE_KEY` in theirs. The updater installs
the unit with every kit and restarts it when it is running; it never enables
it. Its state is in the keeper's private database (migration `0022`); it
writes nothing to the shared database.

**Three passes.** Each minute the unit starts a pass that reads the code and
who owns it (signal 3), one that reads prices and withdraw room (signals 1 and
2), and one that reads the vault records (signal 4). They run side by side and
none waits for another; one still running is not started again. Within a pass
every network is read at once, and a step that fails is posted while the steps
after it still run. At most one pause is sent at a time on a network.

**The four signals.**

1. **Price guard distrusted.** An open pair's asset reads Divergent on the
   price guard on every read for 15 minutes, over at least 3 reads.
2. **Withdraw room nearly gone.** An asset's outflow room is below 5% of its
   capacity on every read for 30 minutes.
3. **Code changed.** The live code no longer matches the network's
   storage-layout anchor, the record the bundle carries. A change whose
   owner-only step was taken by the owner the bundle records (the Timelock's
   `CallExecuted` on the changed contract, or before handover the recorded
   admin's own transaction to it) alerts "record update owed" and never
   pauses. The owner's call must be the change itself: for a proxy upgrade, a
   call to the proxy, or to the Diamond, whose data names the new
   implementation; another owner call that only shares the transaction
   explains nothing. For
   the vault beacon, whose executions anyone may send after the wait, the
   step judged is the proposal the execution took, with the owner read at the
   proposal's block; a guardian revoke onto a
   registered security successor is explained too. An adapter's migration
   (the aggregator's own call, or anyone's once a version floor mandates it)
   is explained by the template: the Diamond moves the adapter only onto the
   adapter template it names, and that template's publication is judged as
   its own change. A change without such a
   step pauses once a later block confirms it, and, where the network's
   `RPC_*` setting names two providers from different companies, once both
   read the same code at the same block. If either does not answer, nothing is
   decided and the signal says so. With one provider its word alone counts;
   the watcher's start lines say which holds for each network. The watcher
   asks both providers for such a read every 5 minutes, so one that stopped
   answering is known before a change needs it. It tells the ops chat of a
   failing provider as the keeper does, under its own name, and keeps what it
   said in `/var/lib/vaipakam-auto-pause`. When the code matches its record again, the clearance is
   posted.
   The watcher keeps the last block and fingerprint it verified, and after a
   restart scans for change transactions only from that block. A network with
   no anchor, or a change it cannot place (no verified block stored), reports
   and never pauses on this signal; the launch check refuses arming then.
4. **A record says more is spoken for than is held.** A vault's liened plus
   held amount of an asset is above its balance, or, where the Diamond is the
   treasury, the treasury record is above the Diamond's balance, at two reads
   at least 5 minutes apart in different blocks. Only a shortfall in some
   assets can pause: those the price guard has a price source for, a stale
   or distrusted price included, the network's VPFI, and those listed in
   `AUTO_PAUSE_LEDGER_EXTRA_ASSETS`; never one on
   `AUTO_PAUSE_ALERT_ONLY_ASSETS`. When the guard cannot be asked, its last
   answer stands, and an asset it has never answered for cannot pause. A
   shortfall in any other asset, and any such holding that cannot be read, goes
   to the operators in one notice a run and opens no signal.
   A run takes at most four minutes a network. It asks the guard about the
   assets that can pause, then reads the holdings with an open signal, the one
   longest untried first, then a part of the treasury record, then in turn the
   vaults that moved since they were last read (at most 100) and a slice of
   every vault. The assets on the alert-only list are read with
   those that can pause, and a shortfall in one has a notice of its own. All
   other assets are read last, in a share of their own of the time left.
   One visit to a vault reads at most 100 assets in about 20 seconds; what is
   left is read at its next visit, and a run cut short is taken up by the next
   one where it stopped. The whole sweep is sized to complete within a day,
   and the operators hear when it does not. The assets read in a vault are
   every ERC-20 its own account has a loan (now or before), an offer (a
   rental's payment asset among them), an Auto-lend slot or a lending balance
   in, the network's VPFI, and those listed in `AUTO_PAUSE_LEDGER_EXTRA_ASSETS` (a treasury conversion output,
   for one); the treasury record is read for all of these. A signed offer
   opens nothing until it is filled, and the fill writes rows of its own.
   Holdings that could not be read are posted together, once a run. A plain
   deposit opens no lien and no held amount, so an asset only deposited cannot
   read short. List on `AUTO_PAUSE_ALERT_ONLY_ASSETS` an asset that rebases or
   takes a fee in transfer.

**Four alerts beside the signals**, none of which pauses: any ownership
transfer, or one started, on a watched contract (the Diamond, the vault
beacon, the anchor's proxies and the Timelock), including a grant or revoke
of an owner role; collateral that left a vault for a buyer (a discounted
liquidation, a last sale or a grace-period NFT sale) with no payment for the
same loan before it in the same transaction, posted as `COLLATERAL WITHOUT
PAYMENT` with the loan, what left, to whom and the transaction; a payment to a
wallet that took more of an asset than all vaults together had left of it for
now, posted as `PAST THE PLATFORM'S ROOM` (the contracts allow it for a payout
on its last date, an asset whose price source ended and the emergency exit that
opens in a long platform pause, so an operator checks which it was; one post per
asset and range read, with the count, the total and the largest); and any gap
longer than ten minutes between finished runs of one of the three passes on a
network. The asset pass also logs one line per collateral asset sold: what went
to buyers and what they paid for it. It reads on from the last block it read;
blocks it could not read are posted and read again. Any notice the watcher could not post (no operator
channel, a failed post, a fenced chain) is kept in its outbox and posted again
at the start of later runs until it goes out.

The pause itself is a send like any other keeper send: just before signing,
the watcher checks the epoch fence (the indexer's settled Diamond is still the
configured one) and sends nothing when it refuses. It is signed under the
keeper's signing guard: the fee fields must sit within the chain's gas
ceilings (`GAS_MAX_FEE_PER_GAS_WEI`, `GAS_MAX_PRIORITY_FEE_PER_GAS_WEI`,
`GAS_MAX_TX_FEE_WEI` in the watcher's own env file, the built-in ceilings
when unset), and a held pause is posted to the operator chat and tried again
next run. Like a keeper pass, the run answers for the lease acquisition it
started under: each signature renews that acquisition and each broadcast
checks that the broadcast margin is still left, so a run that outlives its
lease (a suspended machine, a stalled read) discards the signed pause. What the change scan found holds only for the chain it read: the
last block scanned is kept with its hash, and when a reorg replaces it every
explanation and unexplained change the scan held is dropped and the range is
placed again from the last match. The block where the code last matched and
the ownership scan's last block are kept with their hashes too; when a reorg
replaces one, that cursor steps back 256 blocks and the range is read again
from there, so an ownership move a reorg brings in is still posted. Each change log is
judged on its own, so two upgrades of one proxy in one transaction are two
changes. A new unexplained change needs its own later-block confirmation.

**Signals 1 and 2 alert only** until the per-asset pause entry (#4498) is on
chain: pausing the whole platform for one asset is more than either signal
justifies. They still count and post as the others do.

**Waiting on the keeper.** The watcher writes a network's rows only once the
keeper has adopted the Diamond the watcher is configured for
(`keeper_deployment`): the keeper refuses private rows written before its
record, and it owns the reset when the Diamond changes. Until then the
watcher reads nothing on that network and posts that it is not watching. It
also records the Diamond its own rows were written for, and drops them if
that differs. If the audit record of a send cannot be written, the send's
alert says so and a later run writes it.

**Settings.** The holds, the reads, the floor and the asset lists are
settings in the env file, each bounded; a value out of bounds stops the
service at start-up. The values in force are printed at start-up and posted
to the ops chat, and so is every change.

**What it never does.** It never sends while not armed, while the platform is
already paused, while an automatic window is open, before the on-chain
cooldown ends, or without its lease. Each of those is posted as "TRIPPED ...
Not sent" with the reason. Every send is recorded with its reason and
transaction in `keeper_auto_pause_send`.

**Turning it on** (each step needs the owner's OK):

1. Create a fresh account for the watcher on the machine that will run it,
   with bot `auto-pause` (§4f). It writes the key into the env file and shows
   only the address.
   Then grant that address `WATCHER_ROLE` on each
   network's Diamond (through the Timelock where it owns the roles), and fund
   it with what one pause send costs.
2. Complete `/etc/vaipakam/auto-pause.env` from the template (root, mode 600),
   with the database settings and the RPCs, with a second provider in each
   network's list where there is one. The former `AUTO_PAUSE_SECOND_RPC_*`
   settings are retired: the watcher refuses to start while one is set, so
   move that provider into the list and remove the setting. It also refuses an
   entry that is not an http(s) URL, naming the network and its position.
3. `systemctl enable --now vaipakam-auto-pause`, and confirm in
   `journalctl -u vaipakam-auto-pause` that it reports itself not armed, the
   settings, and no key refusal on any network.
4. Set `AUTO_PAUSE_ENABLED=true` and restart the unit.

To stop it, `systemctl disable --now vaipakam-auto-pause`. Stopping it
lifts no pause it sent: a window ends by itself.

## 4d. Machine status and the standby readiness check (#4795)

What each keeper machine is doing, for the operator only. Nothing here is
public: the rows name a machine by its `KEEPER_RUNNER_ID`, never by host name
or address, and live in the keeper's private database (`keeper_machine`,
migration 0024). The public `/health/keeper` stays posture and build only.

- **`OPS_STATUS_ENABLED=true`** in `keeper.env` on every machine that may hold
  the lease. Each tick records that machine's row: lease holder or declined
  (naming the holder), the build, the address it signs with and the updater's
  last run. The lease holder raises an ops alert for a standby that is not
  ready or has stopped reporting, and for a machine whose updater failed or
  has not finished a run for 15 minutes. A sent alert means Telegram accepted
  it, not that anyone read it: check the operator chat by hand after any
  change to the alert settings.
- **The updater's record.** Each run of `vaipakam-keeper-update.service`
  writes `<unix seconds> <result> <exit status>` to
  `/opt/vaipakam-keeper/update-status` (`ExecStopPost`), success or not.
- **The standby readiness check**, on the standby only:
  1. Set `STANDBY_READINESS_ENABLED=true` in the standby's `keeper.env`.
  2. `sudo systemctl enable --now vaipakam-keeper-readiness.timer`.
  3. `journalctl -u vaipakam-keeper-readiness -n 5` shows `READY` or `NOT
     READY` with every reason.

  Every 5 minutes it confirms the schemas, reads the lease (it never claims
  or renews it), checks the key derives to the address the holder recorded,
  asks each network's RPC for its chain id, checks it has an RPC for every
  network the keeper ran on in the last hour and that at least two companies
  among the providers a takeover reads nonces from answer for each network (its own and its
  `NONCE_CHECK_RPCS` entries; fewer and the takeover would sign nothing there),
  that the indexer has settled on the Diamond this build names for each
  network (else a takeover would decline every tick),
  reads the updater's record, and
  compares its arming switches with the ones the keeper last recorded. A
  standby whose switches differ would take over with a different set of
  passes armed, so that counts as not ready. When no machine holds the lease
  (it lapses 10 minutes after the last tick), it raises an ops alert: the
  keeper is running nowhere. It does not fail over by itself; follow "Move
  hosts" in §6, primary first.
- **Read it all at once:** `sudo /usr/bin/env -i /usr/local/bin/node
  --env-file=/etc/vaipakam/keeper.env
  /opt/vaipakam-keeper/current/keeper-host.mjs --status` prints who holds
  the lease now (from the lease row; a machine's own row says only what it saw
  at its last tick, so a stopped primary still reads "held the lease at its
  last tick"), each machine's row and, per network, the last scan of that network by each pass,
  the last send the RPC accepted, and the last skip or refusal with its reason.
  "Last scan" means a pass ran over the network; it never says a particular
  loan was looked at.
- **Watched from outside (#4429).** These checks cannot speak when the
  machine that would raise the alert is the one that is down, or when both
  keeper machines are down at once. The machine cross-watch
  ([`ops/cross-watch/README.md`](../../ops/cross-watch/README.md)) runs on a
  third machine with no key and tells the ops chat when a keeper machine or
  the services machine has not answered on its SSH port for 15 minutes, and
  once when it answers again.

  **Testnet drill, 2026-12-21.** Installed on the third machine from the
  merged kit and armed on the owner's word, watching the keeper primary, the
  services machine and the keeper standby; the first run found all three
  answering. For the drill a fake entry on a documentation address was added
  with the silence set to 5 minutes. The watch sent one silent message for it
  about 5 minutes after the first silent run, Telegram accepted it, and the
  owner confirmed it arrived in the ops chat. No second message followed.
  With the entry removed and the settings restored, the next run found all
  three answering and sent no recovery message for the removed entry, as the
  kit's README says.

## 4e. Chain-only mode (#4850)

When a database the keeper reads is unreachable, the normal tick stops at its
schema or lease check and nothing is sent. Chain-only mode keeps a short list
of passes running in that case, passes that find their work by reading the
chain rather than the databases. It ships off.

**Arm it** with `CHAIN_ONLY_MODE_ENABLED=true` in the env file, then restart
the unit. While it is armed, every good normal tick writes a local record of
itself (`record.json`): this runner, this build, the lease acquisition it
holds, every configured Diamond, the networks still held for a nonce takeover
and every private send not yet mined, of any age. The mode trusts nothing
else from the time before the outage.

**When it runs.** Each tick probes both databases first. A refusal (a 4xx, an
auth failure, a statement error) from either one always holds the keeper, even
when the refusal's body is then lost: only a transport fault counts as an
outage. A transport fault is no answer, a 5xx, or a body that never arrived
after 2xx or 5xx headers. One 4xx counts as an outage too: "too many requests"
(a 429) from the SHARED database, which then has no answer to give. The same
answer from the keeper's own database holds the keeper, because the lease and
the nonce records live there. The probe waits at most 5 seconds, so a database that
times out still leaves the minute's passes their time.

- **Case A, shared database down, keeper database answering.** Entered on the
  first such tick. The lease, nonce records and private-send records work as
  normal, so a stay continues only the same lease acquisition the record
  names, and a network held for a nonce takeover stays held.
- **Case B, keeper database down.** Entered only after the faults have run
  unbroken for a full lease time-to-live on the machine's monotonic clock,
  and only when the record names this runner, this build and every
  configured Diamond, and its lease renewal was less than one time-to-live
  old when the faults began. With no lease to renew, nothing else can be
  running by then. A network the record shows held for a takeover sends
  nothing, and so does a network with a recorded private send until the
  chain's mined nonce for that account passes it (or while that cannot be
  read). Each such network is read on its own and the passes never wait for
  it: until its read answers, that network alone is held, so a dead RPC on
  one network costs the others nothing. A pass that sells
  collateral is paused on a network that sends sales privately with no public
  fallback (`PRIVATE_TX_FALLBACK_CHAIN_IDS`), and the alerts name it.

A restart in the middle of a stay continues it on the next transport fault
without waiting again.

**The passes.** `liquidator`, `graceDefault`, `periodicSettle`, `exitRunner`,
`matcher`, `autoLifecycle`, `fallbackEnd`, `sequencerRecord` and
`rateReferenceUpdate`, each only where its own flag is already armed. The list
and the reason each pass is on it are in `src/chainOnly/allowedPasses.ts`. The
tests show each listed pass runs against a live chain with no database use at
all; they do not show it finds every piece of its work that way, so the list
rests on the code reading recorded there. Add a pass only with that reading.

**Caps.** A stay lasts at most `CHAIN_ONLY_MAX_HOURS` (1 to 72, default 24).
Each network may spend at most `CHAIN_ONLY_SENDS_PER_HOUR` (default 20) and
`CHAIN_ONLY_SENDS_PER_MODE` (default 200) times its `GAS_MAX_TX_FEE_WEI`,
counted at the signing guard before each send. The spend is kept in
`spend.json`, so a restart does not reset it; a spend file that cannot be read
holds the keeper rather than reading as zero. A malformed setting holds too.

**Files.** In the unit's state directory, `/var/lib/vaipakam-keeper` (mode
0700, files 0600), or `CHAIN_ONLY_STATE_DIR`: `record.json`, `stay.json`,
`spend.json` and `journal.ndjson`: one line per send, written and flushed the
moment the send is made, one per finished pass run and one per change of mode.

**Changing mode.** The keeper moves between normal, case A and case B only
when every pass it launched in the mode it leaves has finished; a tick that
comes sooner is held and says which passes it waits for.

**Coming back.** When both databases answer again, the next tick first uploads
the journal into the keeper database (`keeper_chain_only_journal`, plus a
`keeper_send` row per send, idempotent), archives the file and only then runs
the normal tick. If the upload fails, the tick holds and tries again next
time; a journal line that cannot be read is alerted, never dropped silently.

**Alerts** go to the ops chat directly, since the agent may be the thing that
is down: on entry, every 6 hours of a stay, when a cap is reached and on exit.
In case B the entry and 6-hour alerts also name, per network, the sales that
are paused. A post Telegram did not accept is
logged as not accepted by Telegram. No tick waits for a post: each line is
logged and its post started, and the passes go on, so a slow Telegram never
costs them their minute.

**Never start the standby** while either database is down or the primary is
in a stay, unless the primary machine is confirmed stopped (the machine, not
only the unit). The standby has no record, so it never enters the mode itself,
but a second runner with the same key would send beside the primary.

**A refusal means stop.** A 4xx or auth refusal from a database holds the
keeper; it is never an outage to ride out (the one exception is the shared
database's "too many requests", above). Revoking the database token is the
owner's way to stop a stay from outside the machine: Cloudflare's token, or on
the keeper's own database service that program's token there. It works, but only while a
database still answers: with both unreachable the refusal is never seen, so
stop the unit on the machine instead.

**Turn it off** by setting `CHAIN_ONLY_MODE_ENABLED=` and restarting. A stay in
progress ends on the next tick, and the journal is still uploaded once the
databases answer.

## 4f. Making a bot's account on its machine

The auto-pause watcher (§4c) and the fee relayer (§4b) each sign with an
account of their own, made on the machine that uses it by
[`bot-key.mjs`](../../apps/keeper/host/deploy/bot-key.mjs). The key goes into
that bot's env file and is never shown; only the address is. The script never
replaces a key, and starts and arms nothing.

It runs as root and makes a key, so run only the reviewed copy: from a full
commit sha, never `main`, checked against the SHA-256 the review gave. Take
the checksum from the operators' channel, never from the place the file was
downloaded from, and never pipe a download into `sudo`.

```bash
COMMIT=<full commit sha>
SHA256=<checksum from the review>
BOT=<auto-pause or safety-relayer>
curl -fsSL -o bot-key.mjs "https://raw.githubusercontent.com/vaipakam/vaipakam/$COMMIT/apps/keeper/host/deploy/bot-key.mjs"
sudo install -d -m 700 -o root -g root /root/bot-key
sudo install -m 600 -o root -g root bot-key.mjs /root/bot-key/bot-key.mjs
echo "$SHA256  /root/bot-key/bot-key.mjs" | sudo sha256sum -c - \
  && sudo /usr/local/bin/node /root/bot-key/bot-key.mjs create "$BOT" \
  && sudo /usr/local/bin/node /root/bot-key/bot-key.mjs address "$BOT"
```

The check reads the root-owned copy, the one that then runs. It must say
`OK`, and the last two lines must be the same address. Pass on only that
address, never the env file. When the check fails, nothing runs: stop and
report it.

A run that is cut off half way leaves `/etc/vaipakam/.<bot>.env.new`, and later
runs refuse while it is there. That is safe. Remove that one file by hand, and
only once no run is active; never open it, because it can hold the key.

## 4g. The pause record (#4230)

The vaults read the platform's manual pauses from a small contract of their
own, `PauseRecord`. The platform tells it of every manual pause and unpause;
anyone may call `note()` to bring it into step. With `PAUSE_RECORD_ENABLED`
the keeper compares that record with the platform's pause log once an hour on
each network that has one, calls `note()` when the record is behind, and
alerts the ops chat. An alert is repeated once a day while the difference
lasts, and its state is cleared by the first look that finds it gone.

The keeper does not send `note()` when the platform reports a pause and the
same look found `notInLog`, `answers` or `platform`: noting a pause that never
was would open the vaults' escape. The `behind` alert then says it was not
sent and why. Settle the other alert first, and don't call `note()` before
that. When the platform reports no pause, `note()` is always sent.

A pause the RECORD holds that the log doesn't have (`heldNotInLog`) does not
hold `note()` back, since that would only keep owners waiting for their escape
in a real pause. The note replaces it, so the keeper alerts it first, once for
each such pause, and never clears that alert: a later look can't see it any
more. Settle it from the alert's text.

| Alert | What it means | What to do |
| --- | --- | --- |
| `behind` | The record did not hold the platform's latest manual pause or unpause. The alert says whether the keeper brought it into step. | If it could not send, call `PauseRecord.note()` from any account. If it did not send on purpose, settle the alert it names first. Then look at why the platform's own note failed (its transaction carries `PauseNotRecorded`). |
| `pointer` | The vaults read one record, and the platform notifies another or none. | Correct the registry's `pauseRecord` entry or the vault code. Until then only an outside `note()` reaches the vaults' record. |
| `platform` | The record reads another platform. | Treat as a deployment fault: the vault code names the wrong record. |
| `answers` | The platform answers the record differently from anybody else, or refuses it. | Treat as an incident: compare the platform's code with the release. |
| `notInLog` | The platform reports a manual pause its pause log does not have in force, or not with those times. | Treat as an incident, as above. |
| `heldNotInLog` | The record holds a manual pause the platform's pause log does not have, or not with those times. The alert states what was on record. | Treat as an incident, as above, also after `note()` has replaced it. The record's `PauseNoted` events show when it was told. |
| `hidden` | The log shows a manual pause in force that the platform does not report. | Treat as an incident, as above. |
| `excess` | The record holds more paused time than the log can explain. | Compare the record's `PauseNoted` / `PauseEndNoted` events with `getPauseIntervals`. An end noted days late explains it; that time stays in the record, so this alert comes again only when the excess has grown, at most once a day. |
| `blind` | No comparison has succeeded for three hours. | Read the pass's log line: it names the read that failed. |

## 4h. Price sources that go silent, and the last sale (#3640)

A loan priced at its opening waits past its grace period while one of its
assets has no price a close-out may use. The price guard ends that wait only
when the source is gone for good, and only through steps anyone may send. With
`PRICE_SILENCE_ENABLED` the keeper sends them. None of them moves funds, and
the keeper is paid nothing.

| Step | When the pass sends it |
| --- | --- |
| `PriceGuard.noteSilence` | Every sixth hourly run, tried for each asset in use without sending. Sent when the guard would record the silence. One the guard cannot date (a missing price, a source that states no time) is recorded only for an asset a loan waits on, and must be seen again within 24 hours to go on counting. Also sent to end a record whose price is back. |
| `PriceGuard.confirmSilence` | As soon as the record's whole wait has counted. A record nobody confirms lapses after twice its wait. |
| `LastSaleFacet.startLastSale` | When `lastSaleStart(loan)` names no refusal. A buyer then pays from its own wallet; unsold, the ordinary default hands the collateral to the lender's side. |

By default the wait is 30 days for a source that stopped and 180 days for an
asset the guard vouches for no price of. A network outage or a pause of the
platform does not count.

**What to do on an alert**

| Alert | What to do |
| --- | --- |
| `recorded` | Find out whether the source has only paused or has ended. If it has ended, propose a new one now: the change waits the guard's or the feed registry's own delay (at least 7 days on a main network), and must be in force before the wait ends to prevent last sales. |
| `confirmed` | Loans that are past grace and need this price may go to a last sale at once. A new source still ends the record and stops a sale that is running. |
| `cleared` | Nothing. The price is back, and the loans close the ordinary way. |
| `started` | Nothing is owed by the platform. The alert names the loan and how long the sale runs. |

**A new price source** is a delayed change by the owner (the governance
multisig), never the keeper's: a feed goes into the feed registry
(`GovernanceRunbook.md`), and a token priced by a rate gets a new rate source
through `PriceGuard.proposeRateBinding`. Once its delay has passed anyone may
execute it. The next `noteSilence` then ends the record.

## 4i. Past price days of a new asset (#3384)

A new loan may read more than the lowest tier for an asset only when the asset
has 30 finished days on its price record. A newly listed asset has none, so it
would wait a month. `PriceRecordFacet.fillPriceDay` fills a day before the
asset's own record from the answers its price source gave then. The contract
reads the answers from the source itself; the caller only names them. With
`PRICE_DAY_FILL_ENABLED` the keeper sends it, at most 10 days an hour per
network, until the asset has its 30 days. It moves no funds and the keeper is
paid nothing.

Before arming it on a network, check the gas price there: 30 days cost about
8 to 13 million gas for one asset, once. Until an asset has 30 days of its own
it is held to the second tier, whatever was filled.

The pass's log line says what it could not fill:

| `cannot-fill` | Meaning |
| --- | --- |
| `its price source keeps no past answers` | Nothing to do. The asset waits for its own 30 days. |
| `its price source has no answer for the whole day` | The source changed its inner contract during or after that day, or began later. The asset waits for its own days. |
| `a price at N of its 24 full hours, 20 are needed` | The source answered too rarely for the age the price guard accepts. |
| `the contract refuses it (…)` | The keeper's search and the contract disagree: report it as a fault. |

A day that cannot be filled is looked at again after 24 hours, or at once when
the asset's feed or its limits change.

## 5. Start disarmed, validate, then arm

The cutover. Confirm §2 first, because enabling the unit also starts it at
every boot:

```bash
sudo systemctl enable --now vaipakam-keeper
journalctl -u vaipakam-keeper -f
```

1. **Disarmed** (`KEEPER_ENABLED=false`). Count a tick as good only if all
   three hold:
   - its `[keeper] chains resolved: …` line names exactly the chains served;
   - no pass logged an error, of any kind;
   - no `tick declined` line, no skipped-minute line, and no `not launched …
     its previous run is still in flight` line. A pass whose previous run is
     still going is not started again, but every other due pass still runs
     that minute, so a slow pass cannot hold back the liquidator. A tick
     that takes the lease logs `runner "host:…" acquired the one-runner
     lease`. A restart within the lease's 10 minutes renews it without that
     line, so its `chains resolved` line is the evidence (§6, "Apply an
     env-file change"). A `holds the one-runner lease` decline means another
     runner is live, so stop and find it.

   Cover a full 30-minute cycle (`preGraceWatcher`) and the 00:00–00:09 UTC
   window (`dailyOracleSnapshot`). Neither checks `KEEPER_ENABLED`, so both
   run while the keeper is disarmed.
2. **Arm** only with the owner's OK: set `KEEPER_ENABLED=true` and apply
   it (§6, "Apply an env-file change"). Cover at least one full 5-minute
   cycle. A pass's `done in Nms` line does not prove it acted: a pass that is
   not armed returns at once, and its log line names the flag that held it.
   Before arming, run the gas pricing check on this machine and on the
   standby (#4855):

   ```bash
   sudo /usr/bin/env -i /usr/local/bin/node \
     --env-file=/etc/vaipakam/keeper.env \
     /opt/vaipakam-keeper/current/keeper-host.mjs --gas-readiness
   ```

   It reads only, and prints READY or NOT READY per network with a named
   reason: `GAS_TOKEN_UNCONFIGURED` (the network has no entry in
   `contracts/deployments/network-gas.json`), `FEE_MODEL_UNSUPPORTED` (no
   fee model there, or a recent receipt disagrees with it) or
   `GAS_PRICE_UNAVAILABLE` (the gas price or the Diamond's value of the gas
   token cannot be read). The Auto-lend roll runs this same check each
   minute and does not roll on a network that fails it; its keeper steps
   row carries the reason. The other steps that weigh their own fee (the
   discounted liquidation, the flash-loan discount path, the safety
   relayer's quote) read the same record and fail closed when it is missing
   or a read fails. Both machines run
   the same bundle, so they read the same record; a network that differs
   between them points at its RPC, not the configuration.
3. **Per-pass flags** are each the owner's decision: `GRACE_DEFAULT_ENABLED`
   (`graceDefault`; its settlement in kind, a loan no venue would buy, also
   needs `GRACE_SETTLE_IN_KIND_ENABLED`; arm it only together with the
   liquidator, `KEEPER_ENABLED`, whose runs time how long a sale is held for a
   silent venue: with the liquidator not running or not able to read the
   network, such a hold on an overdue loan does not end), `PERIODIC_SETTLE_ENABLED` (`periodicSettle`, every 15
   minutes from :05), `HELD_RECOMMIT_ENABLED` (the matcher's held-payment
   re-commit step, #3629), `BASKET_MATCH_ENABLED` (the matcher's basket
   match step, #4537 part D), `BASKET_SERVICING_ENABLED` (the liquidation,
   default, interest and exit steps on basket loans, #4537 D2; arm it on a
   network, and see all four `basket …` steps running on `/keeper/steps`,
   BEFORE new basket loans are switched on there), `BASKET_SLOT_FILL_ENABLED` (the matcher's basket
   slot fill step, #4537 A3d-2), `MATCH_BUNDLE_ENABLED` (the matcher's bundled
   send, several matches to a transaction, #4540), `AUTO_EXTEND_ENABLED` (`autoLifecycle`, the open
   loan extension, #3934 K3), `REWARD_REMIT_ENABLED` (`rewardBudgetRemit`),
   `REWARD_REMIT_ACK_ENABLED` (`remitAck`; its own flag since #3100, so
   disarming remits for the pre-deploy drain leaves the acks running), `REWARD_COMMIT_ENABLED` (`commitmentReport`),
   `REWARD_SANCTIONS_KEEPER_ENABLED` (`rewardSanctionsHold`, hourly) and
   `REWARD_HORIZON_HEARTBEAT_ENABLED` (`rewardHorizonHeartbeat`, hourly at :44; its
   entry close-out step also needs `REWARD_ENTRY_SETTLE_ENABLED`) and
   `REWARD_DAY_CLOSE_ENABLED` (`rewardDayClose`, every 30 minutes from :10),
   `REWARD_CLOSE_OUT_ENABLED` (`rewardCloseOut`, every 30 minutes from :00),
   `REWARD_ZEROED_DAY_ENABLED` (`rewardZeroedDay`, every 30 minutes from :09),
   `REWARD_DELIVERY_CONFLICT_ENABLED` (`rewardDeliveryConflict`, every 30 minutes from :01),
   `REWARD_RETURN_TRANSPORT_ENABLED` (`rewardReturnTransport`, hourly at :29;
   its closed-day remainder return step also needs
   `REWARD_REMAINDER_RETURN_ENABLED`, with no cadence of its own),
   `PROTOCOL_UPKEEP_ENABLED` (`protocolUpkeep`, hourly at :59; its
   prepay-sale sanctions sync step also needs
   `PREPAY_SALE_SANCTIONS_SYNC_ENABLED`, its tier-push retry step
   `TIER_PUSH_RETRY_ENABLED`, its tier-exclusion refresh step
   `TIER_EXCLUSION_REFRESH_ENABLED`, its reward-entry index compaction step
   `REWARD_INDEX_COMPACT_ENABLED`, its sanctions-flag refresh step
   `SANCTIONS_FLAG_REFRESH_ENABLED`, and its pledge record step's alert and
   count `PLEDGE_SHORT_ALERT_ENABLED` and `PLEDGE_COUNT_ENABLED` (#4399), and
   its collection run step `CLAIM_RUN_ENABLED` (#4738); none of them has a cadence of its own),
   `PREPAY_AUTO_LIST_ENABLED` (`prepayAutoList`, every 5 minutes),
   `GRACE_SALE_ENABLED` (`graceSale`, every 5 minutes; the agent sends an order
   the book did not take again only while its own switch,
   `GRACE_SALE_RELAY_ENABLED` on the agent Worker, is `true`, so arm both),
   `PROTECTED_ACCOUNT_ENABLED` (`protectedAccount`, every minute; its
   Telegram LOCK step also needs `PROTECTED_LOCK_ENABLED`, and its owner
   alerts `PROTECTED_ALERTS_ENABLED`. Since #3379 Stage B2 protected mode is
   held by each account's vault. The owner applies a waiting change, or the
   new wallet a replacement; the pass applies none and, with its owner alerts
   on, tells the owner when one can be applied and until when (#5092). Its
   Telegram LOCK goes through the vault
   (`lockVaultFor`). The vault announces its own changes, and the indexer
   records them (`/health/ingest`, `vaultEvents`): on a network whose node
   refuses that read, no lock or replacement alert and no notice of a change
   that can be applied goes out),
   `STANDIN_REFRESH_ENABLED` (`sanctionsStandInRefresh`, hourly at :21; the
   keeper must also be named the stand-in's refresher),
   `POSITION_UPKEEP_ENABLED` (`positionUpkeep`, hourly at :36: the daily
   NFT-rental deduction),
   `EXPIRED_TEARDOWN_ENABLED` (`expiredTeardown`, hourly at :06),
   `VAULT_BEACON_UPKEEP_ENABLED` (`vaultBeaconUpkeep`, hourly at :26:
   applies VaultBeacon proposals, pins and pin-delay lowerings once due),
   `PRICE_CHECKPOINT_ENABLED` (`priceCheckpoint`, at :11 and :41: writes
   each UTC hour's price checkpoint for the assets of active ERC-20 loans,
   which the #3359 forced-sale floor reads, and of open offers carrying a
   #3358 price-move guard, plus both assets of funded Auto-lend rules
   with available capacity and a calm check. Missing samples can block
   matches and leave forced sales on the full slippage cap),
   `RATE_RECORD_ENABLED` (a step of `priceCheckpoint`: calls the price
   guard's `recordRate` about once an hour for every binding a rate-priced
   token has had. Unarmed, the accepted rate stops following honest growth,
   which values the collateral too low, never too high. A distrusted rate is
   alerted once a day until it is confirmed),
   `RATE_REFERENCE_UPDATE_ENABLED` (`rateReferenceUpdate`, every 5 minutes:
   calls `RateReference.update` for each asset whose series would pass its
   interval before the next run; while it is unarmed every series goes stale
   three intervals after its last update and every rate link is refused,
   #3337. When its run line says updates are held: a muted source holds
   every update of the series that names it. Mute only when the reference
   should stop. For one bad source, propose a series without it),
   `SEQUENCER_RECORD_ENABLED` (`sequencerRecord`, every minute: on a
   network whose price guard has a sequencer feed, calls `record` on the
   outage record the guard pins when the feed has just become unreadable,
   reads again or has a new round, and hourly on a quiet feed; late fees and
   ends of grace are counted from that record. Alerts the ops chat while the
   feed is unreadable, when a record names time it could not read back (look
   at the feed: a new phase or missing rounds), and when a readable feed has
   not been confirmed for over two hours (look at the keeper's sends), #4003,
   #4455),
   `CROSS_CHECK_READING_ENABLED` (`crossCheckReading`, every minute: for
   each asset of an active loan, calls the price guard's
   `noteCrossCheckWait` when its cross-check source is silent and the
   silence may be announced, and `noteCrossCheckDivergence` when a
   divergence starts or ends; alerts the ops chat on both. While it is
   unarmed nothing announces a silent source, so a close-out that needs a
   counting reading waits for one, #4009),
   `EXIT_RUNNER_ENABLED` (`exitRunner`, every minute: runs a borrower's
   exit instruction (`runExit` or `runReduce`) once `previewExit` says it is
   due with no skip, one send a run and up to three tried when one cannot be
   sent; while it is unarmed an instruction does nothing and the
   loan drifts on to the liquidation it was set to avoid, #3752),
   `STANDING_TOPUP_ENABLED` and `STANDING_PAYMENTS_ENABLED`
   (`standingInstructions`, every minute: runs a borrowing's top-up walk and
   its payment walk when the contract's own plan moves something; while
   unarmed a borrower's standing instructions run only by hand, #3681),
   `FALLBACK_END_ENABLED` (`fallbackEnd`, hourly at :36 after `positionUpkeep`: tells both holders
   of a loan left in the fallback state its dated end, when it is set, a
   week before and a day before, #3865), with `FALLBACK_FINISH_ENABLED`
   arming its `finishFallbackInKind` sends for loans past that end,
   `PARKED_RELEASE_ENABLED` (`parkedRelease`, hourly at :36 after
   `fallbackEnd`: releases each payment a token refused and left waiting in a
   vault, a lender payment on an open loan, a past lender's share or a
   treasury share, once its simulation succeeds, #3396),
   `PAUSE_RECORD_ENABLED` (`pauseRecord`, once an hour per network that has a
   pause record: compares it with the platform's pause log, brings it into
   step and alerts the ops chat on a difference; see §4g, #4230),
   `PRICE_SILENCE_ENABLED` (`priceSilence`, hourly at :36 after
   `parkedRelease`: records price sources that went silent, confirms a record
   once its wait has counted and starts the last sale of a loan whose source
   has ended, #3640, section 4h),
   `PRICE_DAY_FILL_ENABLED` (`priceDayFill`, hourly at :36 after
   `priceSilence`: fills the days before an asset's own price record from its
   price source's past answers, #3384, section 4i),
   `AUTOMATION_NOTICE_ENABLED` (inside `preGraceWatcher`, every 30 minutes:
   tells a borrower once when an automatic step they set has not run as the
   repayment steps open, and once at the due date; read-only, #4425),
   `ASSET_RANKINGS_ENABLED` (`assetRankings`, hourly at :56: once a UTC day
   per source and mainnet chain, writes the top 500 tokens by market-cap rank
   from two public market-data sources to the shared `asset_ranking` table
   the app's asset trust tiers read; off-chain only, it sends no
   transaction, and while it is unarmed the app shows no tier newer than the
   last list written),
   `CONFIDENCE_READING_ENABLED` (the `recordReading` and `callStep` sends of
   `liquidityConfidence`, the confidence-tier pass, #4083: the chain proves a
   step only from readings anyone may record, so without them no asset earns
   a step) and `LIQUIDITY_TIER_ENABLED` (its `holdTier` sends, which can only
   lower a proven tier). **Arm `CONFIDENCE_READING_ENABLED` at every fresh
   deploy as soon as the Diamond exists, not at launch**, so readings count
   from hour 0. The pass reads the assets named in `CONFIDENCE_EXTRA_ASSETS` first,
   then those on loans, then at most 12 at once that only an offer or a funded
   Auto-lend slot names, by turns of twice the time a first step takes (48 hours
   by default). A fresh Diamond has none of the last two, so
   set the list at the same time to every asset that should start earning its
   tier, lent ones included, and keep every asset the platform relies on in it
   (`chainId:0xaddress` entries, comma separated; an entry with no chain id
   applies to every chain). Lending is announced only once each launch asset holds its first two
   steps, about 48 clearing hours later (see "Warm-up before announcing
   lending" in [`DeploymentRunbook.md`](DeploymentRunbook.md)). Its read-only
   ops alert is `LIQUIDITY_TIER_ALERT_ENABLED`, and its alert for hours with
   no verdict on a held step (as many in a row as a loss needs, #4450) is
   `CONFIDENCE_NO_VERDICT_ALERT_ENABLED`,
   `REWARD_STAGING_UPKEEP_ENABLED` (`rewardStagingUpkeep`, hourly at :51:
   moves held reward claim days on to payment; its unwind step also needs
   `REWARD_STAGING_UNWIND_ENABLED`), and
   `DISCOUNT_PATH_CHAIN_IDS` (a list of chain ids, not `true`: the flash-loan
   branch of the liquidator, armed per chain by
   [`FlashLoanLiquidatorRollout.md`](FlashLoanLiquidatorRollout.md) only; the
   keeper states how it read it in a `discount path:` line at every start). Arm one at a time and
   validate that pass's own cadence: its `<pass> done in …` line on the
   minutes `src/passSchedule.ts` gives it, with no error line. A pass left
   unarmed logs that it skipped, so it is never silently off. Leaving the
   sanctions pass unarmed lets held owners' evidence chains lapse. Leaving the
   horizon heartbeat unarmed means no reward's claim-horizon clock is ever
   observed, so an armed horizon expires nothing. Leaving the day-close pass
   unarmed means no reward day is reported, finalized or broadcast unless
   someone makes those calls by hand. It pays each mirror's CCIP report fee
   and Base's broadcast fees from the keeper key, so check that key's gas on
   every reward chain before arming it.

Rollback at any point: set `KEEPER_ENABLED=false` and apply it (§6), or stop
the service (§6). The Worker side needs no change, because its schedule stayed
empty.

### How many requests the keeper sends its providers

Once an hour, and again from nothing after a restart, each of the machine's
services that reads a network writes one line per network:

```bash
journalctl -u vaipakam-keeper --since -1d | grep 'rpc requests'
```

It gives the period, the total, the requests per provider (by its place in the
setting, never its URL), and per job with the kinds of request it made. Every
attempt is counted, repeats included. The first job to need the round's list
of open loans is the one its reading is filed under. `tick` is what no job
asked for. The provider's own dashboard shows the quota units; this line shows
where they went. It does not count the readiness checks' own questions.

## 6. Stop, roll back, move hosts

- **Apply an env-file change.** The keeper reads `/etc/vaipakam/keeper.env`
  only when it starts. Every runbook that changes a setting there uses these
  two steps:
  1. Edit the file (`sudo -e /etc/vaipakam/keeper.env`). Never paste a
     value from it anywhere.
  2. Run `sudo systemctl try-restart vaipakam-keeper`. `try-restart`
     restarts the keeper only if it is running. A keeper someone stopped on
     purpose stays stopped, and reads the new file when it is next started.
     Plain `restart` would start it again. The restart waits for the tick
     in flight to finish.

  To confirm the change took, look for a tick that began after the restart:
  `journalctl -u vaipakam-keeper --since "$(systemctl show -p
  ActiveEnterTimestamp --value vaipakam-keeper)"` must show a `[keeper]
  chains resolved: …` line, and no `tick declined` line. A tick prints that
  line only once it holds the one-runner lease. Do not wait for the
  `acquired the one-runner lease` line. It appears only when the lease
  changes hands, and a restart within the lease's 10 minutes renews it under
  the same runner without printing it.
- **Stop:** `sudo systemctl stop vaipakam-keeper`. The tick in flight finishes
  first and the process exits. There is deliberately no stop timeout: systemd
  never kills a keeper that is mid-pass, because a kill can cut a pass off
  between sending a transaction and recording it. A deploy leaves a stopped
  keeper stopped. Stopping does NOT survive a reboot; see "Move hosts".
- **A stop that hangs** means a pass is waiting on a network call that is not
  returning. Find out which one from the log before deciding. Killing it
  (`sudo systemctl kill -s KILL vaipakam-keeper`) is an operator decision,
  and afterwards check the keeper address on each chain for a transaction
  the database does not record.
- **Pause deploys:** `sudo systemctl disable --now vaipakam-keeper-update.timer`,
  then `sudo systemctl stop vaipakam-keeper-update.service`. The second
  command stops a deploy already running (and its verification), so it cannot
  switch `current` after you have paused. Stopping only the timer would let
  that deploy finish and switch anyway. A deploy stopped just after switching
  leaves `restart-pending`, and the next run, once deploys resume, restarts
  the keeper onto that release. `disable`
  keeps the timer off across a reboot. Resume with `sudo systemctl enable
  --now vaipakam-keeper-update.timer`.
- **Roll back:** pause deploys (above) first. Then point `current` at an
  earlier release (`sudo ln -sfn /opt/vaipakam-keeper/releases/<commit>
  /opt/vaipakam-keeper/current`), run `sudo /opt/vaipakam-keeper/update.sh
  --kit-only` so the units are that release's own again (until then the
  keeper refuses to start, §1), and run `sudo systemctl restart
  vaipakam-keeper`. A rollback uses the bundles kept on the machine; it
  needs neither CI nor the network. **To return to `main`**, resume deploys:
  the next run sees that `current` is not the branch tip's release and
  deploys it. The one exception is a branch tip whose build source is
  identical to the rolled-back release's. That tip's bundle is the same one,
  so the keeper stays on it.
- **Move hosts:** on the old machine run `sudo systemctl disable --now
  vaipakam-keeper vaipakam-keeper-update.timer`. Then enable the new machine
  with the §5 cutover. `disable` matters: a unit
  that is only stopped starts again at the next boot, which would put a
  second keeper on the same key. Confirm the process has exited (`systemctl
  is-active vaipakam-keeper` prints `inactive`), then start the new machine.
  Never the other way round (§2).

## 7. Not yet true

- **The standby is drilled on testnets only** (#4796). The first drill, on a
  1 GB standby, proved the hand-over but the standby could not keep up while it
  held the lease. The standby role then moved to a 5.9 GB machine, and the
  second drill (both recorded under "Failover drill record" below) ran clean.
  Repeat the drill on the mainnet machines before mainnet arming.
- **Batch atomicity over the D1 HTTP API is unverified, and nothing relies on
  it.** Both `batch` call sites ([`apps/keeper/src/hfBandNotifications.ts`](../../apps/keeper/src/hfBandNotifications.ts)) are idempotent
  and already run as two separate batches, so a partial write leaves the same
  state a failed tick does. A new `batch` that needs all-or-nothing must be
  verified on a scratch database first, never on `vaipakam-warm`.
- **The lease stays in the shared database** for now, while every other
  keeper-only table moves to the private one (§4a). Moving it later is its own
  change, because two runners must agree on one lease while they cut over.

## Failover drill record (#4796)

Testnets (Base Sepolia, Arbitrum Sepolia, BNB testnet), 2026-12-21, build
f97b08f on both machines, `OPS_STATUS_ENABLED=true` on both. Machines are named
by runner id: `host:vaipakam-keeper` is the primary (5.9 GB), `host:pper-trade-vnic`
the standby (954 MB). Times are UTC.

| Step | What happened |
| --- | --- |
| Negative test | The standby was started (not enabled) at 00:47:48 while the primary held the lease. Both its ticks declined, naming the primary as the lease holder; the last send the RPC accepted on every chain stayed the primary's. Stopped at 00:51:08. |
| Primary stopped | Last tick 00:51:00; keeper and update timer disabled, update service stopped, 00:51:42. |
| Standby takes over | Enabled 00:51:54, declined 9 ticks until the lease lapsed, took it at 01:01:02. The nonce takeover reconciled every chain with no fills (Base Sepolia mined 1558 = pending 1558; Arbitrum Sepolia 757/757; BNB testnet 757/757). First sends: two `recordReading` transactions on Base Sepolia from the same keeper address. |
| Switch back | Standby's last chain-resolving tick 01:07:00, disabled 01:10:48. Primary re-enabled 01:11:25, declined 6 ticks, took the lease at 01:18:00, nonce takeover clean (Base Sepolia 1560/1560, counting the standby's two sends). Clean ticks after. |

- **No-keeper gaps:** 10 minutes (primary to standby) and 11 minutes (back).
  Almost all of it is the 10-minute lease TTL, by design.
- **Stalled passes:** as lease holder the standby logged run-deadline misses
  and failed reads in three of its five complete ticks ("past the run
  deadline", "chains not reached before the deadline"), and its last tick never
  resolved chains before it was stopped. Swap rose from about 380 MB to 560 MB
  with load near 5. It never ran out of memory, but it was CPU- and swap-bound.
  The primary runs the same passes at about 750 MB with no swap.
- **What follows:** the hand-over itself is proven. A standby that may have to
  run for hours needs at least 2 GB of memory. Repeat the drill before mainnet
  arming (#4787 changes how releases reach the machines).

### Second drill: the 5.9 GB standby (2026-12-21)

The standby role moved to a new 5.9 GB machine (aarch64, Ubuntu 24.04), set up
as in §4d with its own runner id, `OPS_STATUS_ENABLED` and
`STANDBY_READINESS_ENABLED` on, its keeper stopped and disabled, and its update
and readiness timers on. Its arming switches matched the primary's. The old 1 GB
standby's env file was shredded and its keeper units disabled. Times are UTC.

| Step | What happened |
| --- | --- |
| Readiness | `--readiness` reported READY, naming the primary as the lease holder. |
| Negative test | Started at 04:25:26 while the primary held the lease. Its ticks at 04:26 and 04:27 declined, naming the primary, with no sends. Stopped at 04:27:06. |
| Standby takes over | Primary's last tick 04:27:00, disabled 04:27:24. Standby enabled 04:27:26, declined 9 ticks, took the lease at 04:37:00. Nonce takeover clean with no fills (Base Sepolia 1588/1588, Arbitrum Sepolia 769/769, BNB testnet 769/769). Five clean ticks with no missed run deadlines and no failed reads, at 600 to 650 MB, no swap, load under 0.25. Its sends: two `recordReading` transactions on Base Sepolia. |
| Switch back | Standby disabled 04:41:29, primary enabled 04:41:31, took the lease at 04:51:00, nonce takeover clean (Base Sepolia 1590/1590, counting the standby's two sends). Clean ticks after. |

- **No-keeper gaps:** 10 minutes each way, the lease TTL by design.
- **What follows:** the standby can carry the full set of passes. Repeat the
  drill on the mainnet machines before mainnet arming (#4787).

## Verify automatic re-lending on Base Sepolia

The Oracle VM runs the monorepo service in `apps/keeper/host`. The standalone
`vaipakam-keeper-bot` does not implement the intent roll pass. Do not run a
second signer alongside the VM.

1. Deploy the indexer with shared migration `0159_keeper_step_status.sql`
   before the updated keeper. Follow the normal signed release and machine
   update procedure above. Check the units without printing credentials.

   ```sh
   systemctl is-active vaipakam-keeper.service vaipakam-keeper-update.timer
   systemctl show vaipakam-keeper.service -p ActiveState -p SubState -p NRestarts
   ```

2. Confirm the machine resolves chain 84532, holds the one-runner lease,
   passes both schema checks and completes nonce reconciliation. Check the
   shared D1 binding and the independent readers in `NONCE_CHECK_RPCS` on
   the machine. Keep the environment file and journal private. The main
   matcher requires `RPC_BASE_SEPOLIA`, a funded keeper signer, and the
   existing owner-approved master switch. Changing `KEEPER_ENABLED` affects
   other passes too. Follow the arming procedure above.
3. After a matcher tick, query the public indexer. This command has no
   credentials and requires no inbound port on the VM.

   ```sh
   curl --fail --silent --show-error 'https://indexer.vaipakam.com/keeper/steps?chainId=84532'
   ```

   Look for `matcher` / `roll`, the current deployment address and a recent
   `observedAt` in Unix seconds. A successful scan of an empty registry
   counts. A 404 indicates missing route or routing configuration. A 503
   means the shared read failed. An empty list means no report for the
   settled deployment. A scan older than 15 minutes, a future timestamp
   or an unsupported gas model cannot report running. A busy matcher can
   exhaust its tick before it reaches the roll scan. The separate
   `/health/keeper` pass report does not establish roll readiness.
4. For guarded Auto-lend, check that `PRICE_CHECKPOINT_ENABLED=true` in
   the running host configuration alongside the master switch. Restart
   the service after editing the environment. At :11 and :41 UTC look for
   `priceCheckpoint`, `auto-lend-assets` and any unread or skipped counts
   in the private journal. Discovery reads the funded registry directly
   even when the pair has no open orders or active loans. It still requires
   a healthy host tick. Check `getHourlyPriceCheckpoint(asset, hour)` on
   the current Diamond for **both** assets for the two previous UTC hours
   (hour = floor(block timestamp / 3600)). A missing hour cannot be filled
   later. After a gap, collect two consecutive hours and check
   `intentCalmStatus` in the following hour. Check price movement, loan
   terms and the collateral floor before relying on a successful match.
5. For a new Auto-lend rule with an end date, verify **Re-lend repayments
   for me** in the review and check the resulting `getRelendReturns`
   setting. A dated rule defaults off at contract level. Test with an
   eligible loan retained by its originating lender. Leave at least a full
   day after repayment for the next loan. The keeper requires a priced
   return worth at least 100 times its gas cost. Confirm the roll receipt
   and increase in the shared lending balance before expecting another
   match. The balance can also fund other eligible slots for that asset.
   A successful scan alone proves neither repayment nor a new match.
5. Recommitting held partial payments while a loan is open requires the
   separate owner-approved `HELD_RECOMMIT_ENABLED` switch. It is unnecessary
   for a clean full repayment. Loan extension is a separate operation.

## Network readiness reference: Auto-lend lifecycle (#4855)

Before a network is called ready for automatic Auto-lend, repeat this
lifecycle on it and record the receipts here. It is the reference a
network's readiness is measured against, alongside a READY line for its
chain id from `--gas-readiness` (§5) and the `matcher` / `roll` row on
`/keeper/steps` (above).

The lifecycle, with no manual match, claim, roll or extra lender funding:

1. The lender enables re-lending on a funded Auto-lend slot.
2. A borrower request is matched by the keeper (loan A opens).
3. The borrower repays part; the keeper recommits the held payment to the
   slot (`HeldRecommittedToIntent`, needs `HELD_RECOMMIT_ENABLED`).
4. The borrower repays the rest; the keeper rolls the proceeds back into the
   slot (`IntentLoanRolled`).
5. A second request larger than the balance before the roll is matched by
   the keeper (loan B opens), which shows the roll's proceeds were lent.

Check that every keeper step was sent by the keeper wallet to the current
Diamond, and that the slot balance moves by exactly the recommitted and
rolled amounts.

**Arbitrum Sepolia (421614), 2026-12-21**, 120 mUSDC per loan at 6.05% APR,
mWETH collateral. Run by an integrator's test wallets.

| Step | Result | Transaction |
| --- | --- | --- |
| Keeper match | Loan 10 opened, 120 mUSDC | [0x02a0c50e…](https://sepolia.arbiscan.io/tx/0x02a0c50e199fe99435464c7cbef5a509b2cd9e8b126813bd6441d4efbdb01bc4) |
| Partial repayment | 30 mUSDC principal repaid | [0x273d1335…](https://sepolia.arbiscan.io/tx/0x273d13351a37d4a38671a8a4397cf3480025544c2eb137860b32de4ad3d48194) |
| Keeper recommit | 30.00001533 mUSDC back to the slot | [0xe930d409…](https://sepolia.arbiscan.io/tx/0xe930d4096b1712a031ddd43409cc828f86c84f1b243460c115fa71d0a0bb5a51) |
| Full repayment | Rest of principal and interest | [0xfcdbae2d…](https://sepolia.arbiscan.io/tx/0xfcdbae2deba5aea14c3e67a9f1e6520a7b7e2d6ef6d253d0979cabac107dcdeb) |
| Keeper roll | 90.00001647 mUSDC back to the slot | [0xe3bfca27…](https://sepolia.arbiscan.io/tx/0xe3bfca2726ebf01f7bb812fa3461479ce0bf105fe50f643ad93b4f499cd1e14a) |
| Keeper match | Loan 11 opened, 120 mUSDC | [0x4b0055bb…](https://sepolia.arbiscan.io/tx/0x4b0055bb1fad3d9f3943df6ae3dab34ef4930696e86b39b4f2ce2904692f8ccc) |

**BNB testnet (97), 2026-12-21 10:47-10:52 UTC**, same terms. All 15
receipts succeeded. The four keeper steps were sent by the keeper wallet
to the Diamond in consecutive nonces. The slot balance went from
110.000005801369863014 mUSDC after the recommit to 200.000013571061643836
after the roll, and loan 11 (120 mUSDC) left 80.000013571061643836.

| Step | Result | Transaction |
| --- | --- | --- |
| Keeper match | Loan 10 opened, 120 mUSDC | [0x0def3226…](https://testnet.bscscan.com/tx/0x0def3226ee78ba752e4ec02351f484fc65b754f6cd59666ef916e14c2b11e65d) |
| Partial repayment | 30 mUSDC principal repaid | [0xdcab7b34…](https://testnet.bscscan.com/tx/0xdcab7b342e1f7d9351d08219d806f3b7a472c685119a22a70fb142d6b541551b) |
| Keeper recommit | 30.000005801369863014 mUSDC back to the slot | [0xc2fb4f97…](https://testnet.bscscan.com/tx/0xc2fb4f97280fe1f2146d75577e2674984030f8823152f0890aabbb6b291cacde) |
| Full repayment | Rest of principal and interest | [0x54b822e6…](https://testnet.bscscan.com/tx/0x54b822e6eb914d26360b1cb8c7b12df757d653fb2847a23090b1cec163958225) |
| Keeper roll | 90.000007769691780822 mUSDC back to the slot | [0x28e373ba…](https://testnet.bscscan.com/tx/0x28e373ba4eb263847a99b403003b7c85ecf06cb497bedae582ee30c3990161d9) |
| Keeper match | Loan 11 opened, 120 mUSDC | [0x79917d09…](https://testnet.bscscan.com/tx/0x79917d0967c80a01a9c2a478820907c8140c96540c6a6f5e7445ed320fea396d) |

What these runs do not show: the named skip reasons on `/keeper/steps`
(#4864) need the indexer deployed from a build that carries them; check the
`reason` field there separately before calling a network's refusals
reportable.
