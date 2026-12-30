# Feed registry service

One unattended service keeps each chain's `VaipakamFeedRegistry` in step
with that chain's reviewed bindings file (#4228, the third step of #2880's
build order). It has its own key, env file and units, beside the keeper and
the sanctions services, and ships **disarmed**: nothing runs until the owner
appoints its key and an operator enables its timer.

## 1. What it does

The registry splits its signers (#2880):

| Role | Who | May |
| --- | --- | --- |
| owner | the admin, then the governance timelock | propose any change, including high, new and custom categories and every rate entry; appoint proposers; veto |
| guardian | the Pauser Safe | veto any pending proposal, one or a list; switch a proposer off at once |
| proposer | this service's key | propose low- and medium-category price entries, with at most 4 proposals waiting; withdraw its own proposals |
| anyone | | execute a pending proposal once its delay has passed, for 14 days from then |

Every proposal waits the registry's delay (7 to 14 days on a production
chain) before it can execute, and the Pauser Safe may veto it in that time.

Once a day, for every configured chain, one after another, it:

1. refuses the chain unless its key is a proposer of the registry and nothing
   more (not the owner, pending owner or guardian), the registry is the one
   the chain's price guard reads, and every proposal is final;
2. fetches Chainlink's directory for the chain once, and keeps the file in its
   state directory named by date and SHA-256: that hash and date go on chain
   with every proposal it makes;
3. reads, at the finalized block, the registry's entries, every pending
   proposal (the change list from the registry's own `ChangesProposed` event,
   checked against the hash the registry stored) and the open loans of every
   token it may touch, and plans with
   `packages/contracts/scripts/feed-registry-diff.mjs`;
4. withdraws each of its own pending proposals the plan no longer makes
   exactly as proposed, or that the registry will never execute because one
   of its pairs was changed after it was made, executes each of its own whose
   delay has passed, and proposes the rest, at most 64 changes a proposal and
   while the key has fewer than 4 proposals waiting. What finds no place is
   named in the report, alerts, and is proposed by a later run. A change the registry
   refuses on its own checks (a feed not live, a pair name that does not
   match) is dropped, named in the report, and the rest is proposed;
5. reports to the journal, to `last-run.json`, and to the ops Telegram chat
   whenever it sent something, stopped, or found something a person owes.

### The plan

The diff compares the bindings file (its `bindings` and `manual` entries)
with the registry's price entries:

- a binding the registry lacks is an **add**;
- a binding the registry holds with another feed, decimals, category,
  heartbeat or pair name is a **change**;
- a registry entry no binding names is a **removal**.

Every binding is checked against today's directory first. One the directory
no longer agrees with (another proxy, decimals, heartbeat or category, a
shutdown date, hidden, gone) is never proposed, and the registry keeps
whatever entry it holds for it; the report asks for the bindings file to be
re-drafted. A shutdown date on a bound feed is reported every run until the
file binds its replacement.

It never proposes, and reports instead:

- **for the owner:** a high, new or custom category; any change of a token
  that has such an entry or a rate entry in the registry, in whatever quote;
  and a new pair name for an existing entry
  (the registry refuses these from a proposer). Rate entries are not in any
  bindings file and the service never touches them;
- **for the multisig:** a change or removal of a token with open loans,
  read from the Diamond as collateral pledged under live liens or principal
  lent in it. A token whose figures cannot be read counts as having open
  loans. An add is proposed either way: a loan's liquidity is fixed when it
  opens, so a new feed does not reprice an open loan's terms;
- **every removal**, when a run would propose more than
  `FEED_REGISTRY_MAX_REMOVE` (default 3) on one chain: a bindings file that
  lost that many entries at once needs a person first.

A pair a pending proposal already covers, anyone's, is left to it, and a
change the Safe vetoed is never proposed again. The service executes and
withdraws only its own proposals.

It never runs for a chain with no bindings file in the installed release, so
a testnet registry, whose entries are the mock rig's owner proposals, is
never touched.

## 2. Where it runs

On the always-on machine beside the keeper, as its own systemd units:

- its own **key**, appointed proposer and nothing else. It only proposes, so
  a stolen key can propose changes that wait the registry's delay in public,
  for the Safe to veto, and can do nothing else;
- its own **env file**, `/etc/vaipakam/feed-registry.env` (root-only, 0600):
  the key and one RPC per chain. No address is set there: the registry,
  Diamond and price guard come from the installed release's
  `deployments.json`, and the entries from that release's bindings files;
- its own **dynamic user** per run, which reads only its own env file;
- a **memory cap** (`MemoryMax=256M`) and low CPU and IO weights, so an
  unexpected growth fails its run and never the keeper;
- **manual deploys of a named commit on main**: what it proposes is the
  bindings file of the commit an operator chose to install.

## 3. Install

```bash
C=<full commit sha on main>
curl -fsSL -o install.sh "https://raw.githubusercontent.com/vaipakam/vaipakam/$C/ops/feed-registry/install.sh"
sudo bash install.sh "$C"
```

`install.sh` builds the release from exactly that commit (the contracts
package with dependencies pinned by the lockfile and no install scripts run,
and every chain's `feed-bindings.json`), checks it with
`feed-registry-service.mjs --check` the way the unit will run it, switches
`/opt/vaipakam-feed-registry/current` to it and installs the units. It
creates the env file from its template only if it does not exist and never
starts or enables anything. Re-running it with the previous commit is a
rollback.

A new bindings file reaches the service only by merge and a new install.

## 4. Arming (owner steps)

1. Create the key, a fresh EOA used for nothing else, and fund it with a
   little gas on each chain.
2. On each chain, the registry's owner appoints it:
   `setProposer(<key address>, true)`. After the handover the owner is the
   governance timelock, so this is a governance proposal.
3. On the machine:

```bash
sudoedit /etc/vaipakam/feed-registry.env      # the key, and one RPC per chain
sudo systemctl start vaipakam-feed-registry.service
journalctl -u vaipakam-feed-registry -n 80
sudo systemctl enable --now vaipakam-feed-registry.timer
```

A run that worked ends its journal with its report and writes
`last-run.json`. A run with neither did not do its work: stop there and do
not enable the timer.

**Disarming:** `systemctl disable --now vaipakam-feed-registry.timer` stops
new runs. `setProposer(<key>, false)`, the owner's step, voids every pending
proposal the key made, for good.

**If the key may be known to someone else:** the Pauser Safe calls
`stopProposer(<key>)` on each chain's registry. It works at once: the key
proposes nothing more, everything it has waiting reads as void and can't be
carried out, and only the owner can appoint a proposer again, which revives
nothing. The registry can't prove that a feed is Chainlink's own or which risk
class Chainlink gives it, so a proposal is always compared with Chainlink's
directory by address before its wait ends, on a main network by a watcher
separate from this service; `waitingProposals(<key>)` lists
what a key has waiting, and `vetoMany` vetoes a list in one call.

## 5. Operating it

- **Last run:** `/var/lib/vaipakam-feed-registry/last-run.json` and the
  journal, one section per chain. A chain refused or stopped, or an alert not
  delivered, fails the unit, so it shows in `systemctl --failed`.
- **Kept files:** the directory files each run checked against, per chain,
  the newest `FEED_REGISTRY_KEEP_FILES` (default 14), and
  `proposals-<chain>.json`, the service's cache of the registry's proposal
  events. Deleting the cache costs one full event scan from the Diamond's
  deploy block, never a decision: every pending list is checked against the
  hash the registry stored.
- **A pending proposal it cannot read:** if a pending proposal's event is
  not found from the chain's recorded deploy block, the run proposes nothing
  on that chain and says so. It happens only for a registry older than the
  recorded deployment.
- **Vetoing:** the Pauser Safe calls `veto(id)` on the registry. The service
  never proposes a vetoed change again, and reports it every run until the
  bindings file changes or drops that binding. A different change for the
  same pair (another feed, or the entry it would replace has changed) is a
  new decision and is proposed.
