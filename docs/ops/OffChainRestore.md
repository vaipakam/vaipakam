# Off-chain data restore runbook

When you read this, something has gone wrong with the Cloudflare side
of Vaipakam — the account is locked out, the data is tampered with,
or a deploy mistake wiped a D1 table. This runbook walks the recovery
path back to a known-good off-chain state from a Backblaze B2 archive
produced by [`ops/offchain-data-warm`](../../ops/offchain-data-warm/README.md).

> **On-chain state is fine.** The Diamond, the VPFI token, and every
> position-NFT live on chain. The protocol's economic core is
> unaffected by anything in this document — what we're restoring is
> the off-chain convenience layer.

> **SINCE SLICE 2 (#1463), NEW ARCHIVES ARE ENCRYPTED TO OFFLINE PUBLIC
> KEYS.** The Worker holds no decryption key, no B2 read key and no weekly
> healthcheck any more; the backup watcher
> (`.github/workflows/backup-ledger.yml`) checks every archive from outside
> Cloudflare and records it in the Object Lock ledger. Decrypt with
> `scripts/decrypt-archive.mjs` (§3), which reads both formats and refuses
> an archive the ledger does not vouch for. The old AES key is still needed,
> **offline**, for every archive written before slice 2 — a yearly one is
> kept indefinitely, so **never destroy that key** (§8).
>
> Sections below that still describe `B2_READ_*`, `BACKUP_ENCRYPTION_KEY` on
> the Worker or the healthcheck describe the deployment before slice 2. They
> are rewritten in the docs slice of
> [`BackupSecurityDesign.md`](../DesignsAndPlans/BackupSecurityDesign.md) §8;
> where they disagree with this box, §3 or §8, this box and those sections
> are right.

> **"ARCHIVE" MEANS THE BACKUP HERE — never the database called
> `vaipakam-archive`** (#2267). That word is overloaded as of the
> 2026-09-21 cutover and this is the one place it must not be misread.
>
> - **The archive** / `d1.archive[]` / "the archive's `schema[]`" — the
>   B2 tarball this runbook restores FROM. Every such use below means
>   the backup.
> - **`vaipakam-archive`** — a RETIRED D1 database, the predecessor of
>   the live one. It is retained for rollback and holds data frozen at
>   the cutover. **It is not a restore source and it is not a restore
>   target**, and a restore aimed at it writes to a database nothing
>   reads.
>
> The live shared database is **`vaipakam-warm`**, which is why every
> `wrangler d1` command below names it. If you are reading this during
> the cutover window itself — the writers stopped, the rows not yet
> carried — the live data is still in `vaipakam-archive` and this
> runbook does not cover that state; see
> [`D1CutoverArchiveToWarm.md`](D1CutoverArchiveToWarm.md) before
> restoring anything.

---

## 0. Prerequisites

- **The offline AES-256 encryption key** — 64 hex characters,
  generated at setup time and stored OUT of Cloudflare. If this is
  lost, the archives cannot be decrypted; the indexer-tables half of
  the restore can still run via the re-bootstrap path (step 4) but
  the legal-hold register + R2 legal-vault are unrecoverable.
- **The Backblaze B2 restore credentials** — a SEPARATE pair from the
  keys the archive Worker holds, kept in the operator's offline secret
  store. These are the ones that must never go into a Worker: they are
  the broad credentials the restore path uses, and putting them in
  Cloudflare re-introduces the single point of failure.

  This is NOT a prohibition on the scoped `B2_READ_*` pair the archive
  Worker binds. The weekly healthcheck has to perform signed GETs to
  verify archives, and the Worker's `assertRequiredEnv()` aborts EVERY
  scheduled run — nightly backups included — if the pair is unset. So it
  is required in the Worker by design. Read the rule as "the restore keys
  stay offline", not "no B2 read key may exist in a Worker" — the two were
  previously conflated, which made the prerequisite and the secret list
  below mutually exclusive.

  > **What that key does and does not protect, stated accurately.** An
  > earlier revision justified it as reading "only encrypted ciphertext",
  > implying the offline AES key still gates plaintext. That is true of a
  > **B2-side** compromise and false of a **Cloudflare-side** one: the same
  > Worker binds the raw `BACKUP_ENCRYPTION_KEY` (`env.ts`
  > declares it, `assertRequiredEnv()` requires it, and `index.ts` imports
  > it at boot via `importBackupKey`), and this runbook uploads it into the
  > same store alongside `B2_READ_*`. So an attacker with **Workers Edit**
  > on the account can deploy code that exfiltrates both, fetch every
  > archive, and decrypt the born-off-chain tables and the legal vault.
  >
  > The real boundaries are therefore: the offline AES key defends against
  > B2 compromise, loss of the B2 credentials alone, and anyone reading the
  > bucket without Cloudflare access. It does **not** defend against a
  > Cloudflare account compromise, which is the same blast radius as the
  > live data. Treat Workers Edit as equivalent to plaintext archive
  > access, and account-level controls (2FA, member audit, token scoping)
  > as the control that actually bounds it.
  >
  > Separating the two — so the decryption key never co-resides with the
  > read credentials — is a design change rather than a runbook edit, and
  > is tracked as #1463.
- **`CF_ACCOUNT_ID` (exported) and `CF_API_TOKEN` (shell variable,
  NOT exported) set in the shell.** Three
  commands in this document read them and nothing assigns them, so on the
  clean recovery workstation this document assumes, the URL silently becomes
  `/accounts//workers/...` and the API answers with a shape that is not an
  error you would notice. Set them before starting:

  Set them AFTER §1 step 1 creates the account — on a fresh-account recovery
  there is no account id to export before that, so this cannot be a
  before-you-start item (#1450 r24):

  ```bash
  # `wrangler whoami` needs Wrangler to be AUTHENTICATED first, which on a
  # clean workstation it is not (#1450 r25) — it would print "not logged in"
  # and there would be no id to copy. Either log in interactively, or set the
  # token FIRST and let whoami use it:
  wrangler login          # OR: export CLOUDFLARE_API_TOKEN=<token>
  # The id is also the `/accounts/<id>/` segment of any dashboard URL, which
  # is the faster route if you are already in the dashboard creating things.
  wrangler whoami
  export CF_ACCOUNT_ID=<the account id from above>
  # Token scopes: Workers Scripts:Read (plus Edit for the deploy steps) AND
  # Account Settings:Read — the last one is what the validation below calls,
  # and a token without it fails that check while being perfectly usable for
  # everything else, which reads as a wrong account id.
  read -rs CF_API_TOKEN   # not via argv, not in history — and NOT exported:
  # the heredoc below is expanded by THIS shell, so a plain variable works,
  # while `export` would copy the token into the environment of every
  # wrangler / pnpm / node / curl child spawned for the rest of the restore
  # (readable via /proc/<pid>/environ and child diagnostics). Later steps
  # that need the token re-prompt for it. Unset it as soon as the check
  # below passes (#1450 r32):

  # Prove the PAIR, not just the token. `/user/tokens/verify` says the token is
  # valid and says NOTHING about whether CF_ACCOUNT_ID is right or reachable
  # with it — which is the half that was silently wrong. An account-scoped
  # request exercises both:
  curl -sS --fail-with-body -K - <<HDR | jq -e '.result.name'
  url = "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID"
  header = "Authorization: Bearer $CF_API_TOKEN"
  HDR
  ```

  A non-zero exit or a null name here means the id is wrong, the token cannot
  see that account, or the variable is empty — all three of which otherwise
  surface later as a `/accounts//workers/...` URL and a response shape nobody
  reads as an error. When it passes, `unset CF_API_TOKEN` — the sections
  that need it again re-prompt at the point of use.

- **Offline copies of every Worker secret.** The B2 archive backs up D1
  rows and R2 objects ONLY. Nothing in it restores the
  `vaipakam-credentials` Secrets Store or the per-Worker secrets — the
  per-chain RPC URLs (which carry API keys), `KEEPER_PRIVATE_KEY`,
  `PUSH_CHANNEL_PK`, `TG_BOT_TOKEN`, `DIAG_WALLET_HMAC_KEY`, the
  0x / 1inch / OpenSea keys, the Alchemy webhook signing keys, and the
  archive Worker's own nine. An operator holding only the AES key and the
  B2 read keys will get as far as the deploy step and stop. Treat this
  bullet as the reason the list above is not exhaustive.
- A workstation with `wrangler ≥ 4`, `node ≥ 22`, `pnpm` (the pinned
  version — corepack reads `packageManager` from the repo root),
  `openssl`, `curl`, `jq`, and the **Backblaze `b2` CLI** (a major
  version whose `b2 file download` accepts the `b2://` / `b2id://`
  URI forms §2 uses — check `b2 version` / `b2 help` before relying
  on it). None of these are vendored in the repository; §2 stops at
  its first command on a workstation without the `b2` CLI (#1450
  r32).
- Network access to GitHub (for the monorepo) + B2 + the target
  chain RPCs.

---

## 1. Stand up a fresh Cloudflare account

The order below matters: D1 databases get the new account's
`database_id` values, and every Worker's `wrangler.jsonc` binds to
those IDs. Deploying a Worker before its D1 exists (or with the old
account's ID still pinned in `wrangler.jsonc`) errors out at the
binding step. So: create the stores first, update the configs,
then deploy.

1. Sign up for a new Cloudflare account on a clean email + 2FA.
2. Clone the monorepo:

   ```bash
   git clone https://github.com/vaipakam/vaipakam.git
   cd vaipakam
   pnpm install
   ```

3. Create the D1 databases. Capture the printed `database_id` values
   — you'll paste these into the wrangler configs in step 5.

   ```bash
   wrangler d1 create vaipakam-warm
   wrangler d1 create vaipakam-keeper-db
   ```

   `vaipakam-keeper-db` is the keeper's PRIVATE database (#2450): its scan
   cursors, completion markers, remit-ack log, HF-band edge state, the
   Diamond each chain's state belongs to (`keeper_deployment`), the passes'
   open-work queue and its discovery cursor (`keeper_work_open`,
   `keeper_work_cursor`; both empty, the passes re-discover from the active
   Diamond's deploy block and drop each finished item after one on-chain read
   — never empty one without the other), the claim-horizon heartbeat's
   queue and cursor (`keeper_horizon_entry`, `keeper_horizon_cursor`; both
   empty, the heartbeat re-discovers from entry id 1 and loses only its
   stuck-clock and overdue history — again never one without the
   other) and the cutover's completion record,
   which nothing else reads. **The archive does not carry
   it** — the backup Worker binds only the shared database — so after a
   restore it starts EMPTY. That is the decided treatment, not a gap: #1481
   checked every one of these tables and found nothing the keeper cannot
   re-derive from the chain or the shared database, at the costs listed
   here, and §6 clears the same tables in a recovery in place so both kinds
   of restore start the keeper from the same state. Expect the keeper to
   rescan its remit-ack and commitment frontiers from the start, re-send an
   acknowledgement for each reservation still Pending on Base (paid CCIP
   messages, rate-limited per reservation from then on), and re-mint one
   HF-band inbox row per currently-degraded loan. The cutover record is not needed: the
   restored shared copies of the moved tables are empty, and the deploy asks
   for the record only while they hold rows.

   > **#1440** — `vaipakam-lz-alerts-db` is NOT recreated. It belonged to
   > the lz-watcher Worker, a monitor for the LayerZero transport the T-068 CCIP
   > migration retired; the Worker, its binding **and its source tree** are
   > all gone. (Creating the database itself would cost no cron slot —
   > slots are consumed by deploying a Worker with a scheduled trigger,
   > never by a D1 database — so if you DO need the legacy rows, creating
   > an inert database for them is free and supported.) See "Restoring a
   > pre-#1440 archive" below if the archive you hold still carries its
   > tables.

4. Create the R2 buckets:

   ```bash
   wrangler r2 bucket create vaipakam-legal-vault
   ```

5. Update every `wrangler.jsonc` in the monorepo that carries a
   `database_id` to the new IDs from step 3. The bound paths:

   - `apps/indexer/wrangler.jsonc`     → vaipakam-warm
   - `apps/keeper/wrangler.jsonc`      → vaipakam-warm (`DB`) **and**
     vaipakam-keeper-db (`KEEPER_DB`)
   - `apps/agent/wrangler.jsonc`       → vaipakam-warm
   - `ops/offchain-data-warm/wrangler.jsonc` → vaipakam-warm

   The keeper's private database is pinned by id in one more place, like
   the shared one below: `PRIVATE_DATABASES` in
   `apps/indexer/scripts/lib/d1-workers.mjs`. Set its `id` to the new
   `vaipakam-keeper-db` uuid too — `check-d1-name-consistency` refuses a
   tree whose `KEEPER_DB` binding and that pin disagree, and the live-binding
   gate checks the serving keeper against the pinned id.

   **And one place that is not a `wrangler.jsonc`** (#2267): the cutover
   tooling pins the database by **id** as well as name, in
   `apps/indexer/scripts/lib/cutover-databases.mjs`. A fresh account gives
   `vaipakam-warm` a NEW uuid, so `SUCCESSOR.id` there is left pointing at
   a database that no longer exists — and because the Workers come up fine
   from their own configs, nothing fails until later: the live-binding gate
   expects the dead uuid, `check-d1-name-consistency` rejects the restored
   tree, and the carry and digest tools address a database that is not in
   this account.

   Set `SUCCESSOR.id` to the new uuid, and **leave the module in place.**

   **`PREDECESSOR` in that file is a different matter** — `vaipakam-archive`
   is not restored by this runbook and will not exist in the new account,
   so the cutover tooling has no second endpoint and is not usable there.
   That is correct: there is nothing to cut over to or roll back from
   after a full-account restore. The tools will refuse, by name, which is
   the right behaviour.

   **Do not delete the module** (#2267 r32). It is not a leaf:
   `check-d1-name-consistency.mjs` reads it unconditionally through its
   `COMMAND_GENERATORS` registry, and `apps/indexer/test/d1Reconcile.test.ts`
   imports one of its callers — so removing it and its two callers breaks
   the repository's own checks on a day when you are already restoring
   from backup. Retiring it properly means the registry entry, the tests,
   the package check wiring and the runbooks that reference it, which is
   a deliberate piece of work and not a restore step.

   > `ops/mesh-watcher` is deliberately NOT part of this runbook. It owns a
   > SEPARATE database (`vaipakam-mesh-alerts-db`) that this archive does not
   > back up, and the Worker is undeployed — so there is nothing here to
   > restore. Its own README carries the create / migrate / secrets / deploy
   > procedure; adding a half-step here would leave an operator holding a
   > database id this runbook never produced.

6. Recreate the CREDENTIALS. The archive does not contain any of them,
   and this must happen before the deploy: wrangler validates every
   `secrets_store_secrets` binding at deploy time, so `apps/{indexer,
   keeper,agent}` fail outright on a fresh account until the store exists
   and is populated.

   > ⚠️ **BRANCH ON WHY YOU ARE HERE, before you copy anything forward.**
   > The steps below re-upload the saved values verbatim, which is correct
   > for a **lockout, billing dispute or deploy mistake** — nobody else has
   > seen them.
   >
   > It is wrong for a **compromise**, and this runbook establishes why a
   > few lines above: Workers Edit lets an attacker deploy code that reads
   > every binding. If that is the incident, the attacker already holds the
   > keeper signer, the Push channel key, the Telegram bot token, the RPC
   > URLs with their embedded API keys, the Alchemy webhook signing keys,
   > the diagnostics HMAC key, and — per the same analysis — the B2 read
   > credentials **and** the archive AES key. Copying them into the
   > replacement account hands the new deployment straight back to them,
   > and the cutover reads as a successful recovery.
   >
   > For a compromise, the credential step is a **rotation**, not a
   > restore. Before deploying:
   >
   > - **`KEEPER_PRIVATE_KEY`** — generate a fresh EOA and fund it. Then,
   >   and this is the part that is easy to get wrong: **REVOKE the old
   >   EOA's on-chain authorities. Sweeping its gas is housekeeping, not
   >   revocation** — a swept EOA keeps every permission it held, and an
   >   attacker can fund it again for a few cents. There are **two distinct
   >   authorities**, and revoking one does not touch the other:
   >
   >   1. **`KEEPER_ROLE`, on EVERY chain including canonical Base** — not
   >      mirrors only. `ConfigFacet.setKeeperTier` is `KEEPER_ROLE`-gated
   >      and deployed everywhere, and it feeds loan-init LTV limits, so a
   >      retained role on Base is a live risk-affecting write. Also
   >      `RewardCommitmentFacet.submitCommitmentBatch`. Revoke from the old
   >      address, then grant to the new one, per chain.
   >   2. **`rewardRemittanceKeeper` on Base** — a SEPARATE authority.
   >      `remitRewardBudget` authorises through `_checkRemitter`, which
   >      accepts ADMIN **or** the configured `rewardRemittanceKeeper` — it
   >      does not consult `KEEPER_ROLE` at all. So revoking the role
   >      leaves the stolen EOA still able to remit reward budget.
   >      Repoint it with `setRewardRemittanceKeeper(<new EOA>)`.
   >
   >   Read both back per chain before re-arming. This is also what makes
   >   on-chain reauthorisation genuinely necessary here, which it is *not*
   >   on a non-compromise restore (see §7a).
   > - **`TG_BOT_TOKEN`** — @BotFather `/revoke`, re-issue, re-register the
   >   webhook (IncidentRunbook §4).
   > - **`PUSH_CHANNEL_PK`** — a channel **migration**, not a signer swap;
   >   there is no ownership transfer. Budget the 50-PUSH stake and expect
   >   to ask subscribers to re-subscribe (IncidentRunbook §4).
   > - **`RPC_*`, `ZEROEX_API_KEY`, `ONEINCH_API_KEY`, `OPENSEA_API_KEY`**
   >   — re-issue upstream, then upload the new values. The old ones remain
   >   billable to us until revoked.
   > - **`ALCHEMY_WEBHOOK_SIGNING_KEY_*`** — rotate at Alchemy; a retained
   >   key lets an attacker forge chain events into the indexer.
   > - **`DIAG_WALLET_HMAC_KEY`** — **do NOT rotate this one blind; it is not
   >   a like-for-like swap.** `wallet_hash` is
   >   `HMAC(lowercased_full_wallet, DIAG_WALLET_HMAC_KEY)` and the full
   >   address is deliberately never stored, so the key is the ONLY way a row
   >   maps back to a wallet. Rotate it and every restored diagnostics and
   >   legal-hold row becomes permanently unreachable by wallet — erasure
   >   requests, their status endpoint, and every legal-hold action recompute
   >   the hash under the current key and will simply not find rows that
   >   exist. Re-keying is impossible: it needs the plaintext addresses,
   >   which is exactly what we chose not to keep.
   >
   >   Note also what rotation does NOT buy. The key pseudonymises; it does
   >   not authenticate. An attacker who read it can already de-anonymise the
   >   rows they saw, and a new key does not undo that. So the real choice is
   >   between two coherent options — keep the key and retain
   >   wallet-addressability of prior rows, or **purge the pre-rotation
   >   diagnostics rows and then rotate**, which resolves the exposure and
   >   the orphaning together. Purging is usually right: the rows are
   >   diagnostics, and any that are under legal hold must be resolved
   >   first — check that before purging, not after.
   > - **`TG_OPS_BOT_TOKEN`** — easy to miss, and it was: it is a per-Worker
   >   secret rather than a store binding, so it is absent from the binding
   >   lists this section is otherwise driven by. It was equally readable to
   >   the attacker, and it authorises posts to the **operator** channel —
   >   so a retained token lets them spoof backup outcomes, healthcheck
   >   verdicts and support-ticket alerts throughout the recovery and after
   >   it. That is worse than the user-facing bot: those are the signals
   >   **you** are acting on while you work. @BotFather `/revoke`, re-issue,
   >   and upload the replacement to **every** consumer —
   >   `ops/offchain-data-warm` AND `apps/agent` (steps 6d and 6e below,
   >   which otherwise re-upload the saved token verbatim) AND the keeper
   >   machine, whose sanctions-hold pass posts operator alerts with it
   >   (#2450): replace the `TG_OPS_BOT_TOKEN=` line in
   >   `/etc/vaipakam/keeper.env` (`sudo -e`, never pasting the value
   >   elsewhere), then `sudo systemctl try-restart vaipakam-keeper` and check a
   >   tick logs no `ops alert … failed`. A surviving machine otherwise keeps
   >   the revoked token and every operator alert fails. `TG_OPS_CHAT_ID`
   >   is not a credential and needs no rotation.
   > - **`BACKUP_ENCRYPTION_KEY` + `B2_*`** — rotate the B2 keys **FIRST**,
   >   before anything else in this branch, so no further attacker uploads
   >   can land while you are restoring. **Rotate KEY-ONLY: create the new
   >   key on the B2 console's App Keys page (or with the B2 CLI's key
   >   create command — check `b2 help`, the subcommand names differ across
   >   CLI major versions), and revoke the old one with
   >   `npm run backup:keys` (below) — do NOT re-run
   >   `setup-backblaze.mjs` to rotate.** That script is
   >   bucket-provisioning, not key rotation: it calls
   >   `setLifecycleRules()` before it touches either key, overwriting
   >   whatever rules are live on the bucket with this tree's
   >   provisioning values (`daysFromHidingToDeleting: 1`). During a
   >   compromise that can silently collapse the hidden-version window
   >   §2 depends on to about a day — deleting the genuine versions you
   >   are about to go looking for (#1450 r28).
   >
   >   **ENUMERATE THE KEYS FIRST, and account for every one.** List every
   >   application key on the account before you delete anything, with the
   >   master key in the repo `.env`:
   >
   >   ```bash
   >   cd ops/offchain-data-warm
   >   npm run backup:keys                                   # list
   >   npm run backup:keys -- --revoke <key id> --name <key name>
   >   ```
   >
   >   **Don't enumerate on the console page** (#5140). Backblaze documents
   >   that API versions before 4 leave out keys confined to a list of
   >   buckets, so a page or tool on an older version may not show them, and
   >   a key you never saw is a key you never revoked. The predecessor Worker,
   >   `vaipakam-offchain-data-archive`, was deleted on 2026-10-28 and its
   >   bucket on 2026-11-29 (#1977), so the warm Worker should be the only
   >   holder of a write key. A key you cannot place, including any left
   >   over from the predecessor, is a finding: delete it and issue no
   >   replacement.
   >
   >   Then create replacement scoped keys **only for Workers running in the
   >   NEW account** — the same capability sets (write-only: `listBuckets` +
   >   `writeFiles`; read-only: `listBuckets` + `listFiles` + `readFiles`) —
   >   and delete **every** old key you enumerated.
   >
   >   An earlier revision of this line said its replacement was "needed
   >   only if that Worker is still running", which reads as a condition to
   >   evaluate and answers YES on the compromise branch — the one branch
   >   where the answer must be no. Deploy credentials only to Workers in
   >   the fresh account (Codex #1978 r28). Leave
   >   the bucket's lifecycle rules untouched. Then
   >   treat the archive history as
   >   **attacker-WRITABLE, not merely readable** — see the archive-
   >   selection warning in §2, which changes how you pick an archive. Do
   >   NOT re-encrypt the existing history forward before selecting (§8):
   >   re-encrypting a poisoned set under a fresh key preserves the poison
   >   and removes the one signal that distinguished it.
   >
   > Rotate **before** the deploy where you can, so no window exists in
   > which the new account runs on known-compromised values. Where a
   > rotation needs the platform live (the Push migration), deploy with the
   > old value, rotate immediately after, and record the window.

   a. Create a replacement account-level Secrets Store and capture its id:

      ```bash
      wrangler secrets-store store create vaipakam-credentials --remote
      ```

   b. Substitute that new id for the OLD account's
      `1e66429d0fa24aa38a27bc05b7bcf63e` in every `wrangler.jsonc` that
      carries a `store_id` — `apps/indexer`, `apps/keeper`, `apps/agent`.
      Same class of work as step 5; do both in one pass rather than
      discovering this one after migrations.

   c. Populate every secret the three configs bind, from your offline
      copies. The binding lists in those files are the authoritative
      inventory; as of this writing they are the per-chain `RPC_*` URLs
      (mainnet + testnet), `KEEPER_PRIVATE_KEY`, `PUSH_CHANNEL_PK`,
      `TG_BOT_TOKEN`, `DIAG_WALLET_HMAC_KEY`, `ZEROEX_API_KEY`,
      `ONEINCH_API_KEY`, `OPENSEA_API_KEY` and the
      `ALCHEMY_WEBHOOK_SIGNING_KEY_*` set:

      Each `secret create` makes exactly ONE secret and takes a singular
      `--name`, so derive the full set from the configs and iterate — a
      hand-written subset leaves the rest absent and every Worker deploy
      then fails binding validation:

      ```bash
      STORE=<the new store id>

      # Every distinct store-bound secret name across all three Workers.
      NAMES=$(grep -ho '"secret_name": *"[A-Z_0-9]*"' \
                apps/keeper/wrangler.jsonc \
                apps/agent/wrangler.jsonc \
                apps/indexer/wrangler.jsonc \
              | grep -o '[A-Z_0-9]\{3,\}' | sort -u)
      echo "$NAMES"   # eyeball it before running the loop

      for NAME in $NAMES; do
        echo "--- $NAME"
        # No --value and no pipe: wrangler PROMPTS, so the value never enters
        # the command line and cannot be recovered from shell history.
        # Wrangler's own help calls --value "Only for testing. Not secure as
        # this will leave secret value in plain-text in terminal history".
        wrangler secrets-store secret create "$STORE" \
          --name "$NAME" --scopes workers --remote
      done
      ```

      This reconstructs the entire credential set — keeper key, bot token,
      Push key, RPC URLs with embedded API keys — so a history file left
      behind here re-creates the compromise the restore is recovering from.
      That is why the prompt matters and not just the loop.

      `--scopes workers` is REQUIRED. Use this positional-store-id form —
      it is the one verified against the live API
      (`docs/DesignsAndPlans/SecretsStoreMigration.md` §9).

   d. `ops/offchain-data-warm` does NOT use the Secrets Store; its nine
      secrets are per-Worker `wrangler secret put`. Those are **not**
      validated at deploy, so skipping them lets the Worker deploy green
      and then fail at 03:17 UTC — silently, which is the exact failure
      mode the nightly exists to prevent. Set them before step 8:

      The first seven are HARD-REQUIRED — `assertRequiredEnv()` in
      `ops/offchain-data-warm/src/index.ts` aborts every scheduled
      invocation if any is missing, so omitting one produces a Worker that
      deploys green and then never backs anything up. The two `TG_OPS_*`
      values are optional (their absence downgrades to a console warn):

      ```bash
      ( cd ops/offchain-data-warm
        for NAME in BACKUP_ENCRYPTION_KEY \
                    B2_ENDPOINT B2_BUCKET \
                    B2_WRITE_ACCESS_KEY_ID B2_WRITE_SECRET_ACCESS_KEY \
                    B2_READ_ACCESS_KEY_ID B2_READ_SECRET_ACCESS_KEY \
                    TG_OPS_BOT_TOKEN TG_OPS_CHAT_ID; do
          wrangler secret put "$NAME"
        done )
      ```

      Check that Worker's `wrangler.jsonc` for the current full list —
      it is the authoritative inventory, not this snippet.

   e. `apps/agent` ALSO carries per-Worker secrets that are not in the
      Secrets Store, and therefore in no binding list —
      `TG_OPS_BOT_TOKEN` and `TG_OPS_CHAT_ID` (`apps/agent/README.md`).
      Not deploy-validated either, and while unset the agent looks
      healthy: `notifyOpsNewTicket()` silently skips every instant
      support-ticket alert and tickets land in D1 unannounced.

      ```bash
      ( cd apps/agent
        wrangler secret put TG_OPS_BOT_TOKEN
        wrangler secret put TG_OPS_CHAT_ID )
      ```

      The agent's own switches are plain dashboard vars, so they are in no
      binding list and no committed config either. Record each one's value
      before a planned move; after a lockout, take them from that record.
      All five can be read back while the account is reachable. They go
      back at two points:

      - `PASSKEY_SIGNUP_ENABLED` in step 9, right after the agent's first
        deploy and before the frontends are built. It is open while unset,
        and an HTTP route answers from it with no schedule running.
      - the other four in §7a step 2, once the agent's first tick is clean:
        they send real user messages or post orders.

      | Switch | While unset | Arms (`"true"` exactly) |
      |---|---|---|
      | `GRACE_SALE_RELAY_ENABLED` | the relay pass skips — a grace-period sale order the keeper did not hand over, or that 1inch did not accept at first, is not sent to its order book again, so it can stay unseen by buyers until it ends | sending every open grace-period sale order, whoever posted it, until 1inch accepts it or it ends (#3334). A separate switch from the keeper's `GRACE_SALE_ENABLED`, which posts the orders on chain; arm both, and it needs `ONEINCH_API_KEY` |
      | `VAULT_OUTFLOW_ALERTS_ENABLED` | an owner is not told when value leaves their vault | the owner vault-outflow alerts (#3434) |
      | `DELEGATION_WATCH_ENABLED` | an owner is not told when their wallet's EIP-7702 delegation changes | the delegation watch (#3434) |
      | `VAULT_CODE_ALERTS_ENABLED` | an owner is not told of a vault code change | the vault code change alerts (#3422) |
      | `PASSKEY_SIGNUP_ENABLED` | new passkey accounts may be created (this one is OPEN while unset) | nothing: `"false"` closes new passkey accounts, any other value but `"true"` closes them and reads as misconfigured |

      The general rule: a Worker's `secrets_store_secrets` array is the
      authoritative list of its STORE bindings, NOT of its secrets. Check
      each Worker's README for plain `wrangler secret put` values too.

   f. The keeper's **operational flags** are not in the archive and are not
      committed — so a restore that follows only the steps above completes
      with the signing key present and every autonomous path dark,
      indefinitely and silently.
      `apps/keeper/wrangler.jsonc` used to describe them as
      "operator-managed vars (non-secret config — plain `vars`)" while its
      committed `vars` block carried only `TG_BOT_USERNAME`. **That mattered
      for capture, not just for tidiness** — #2223 corrected it (closing
      #1465) and it now names them as secrets. Verified against the live
      deployment (2026-07-30): `KEEPER_ENABLED` is a per-Worker
      **`secret_text`** binding, and §7a step 3 restores it with
      `wrangler secret put` accordingly.
      The consequence here: a `secret_text` value **cannot be read back**,
      from the API or the dashboard. So capturing these offline is not
      optional convenience — it is the only record that will exist, and an
      operator who assumes they can be re-read later will find they cannot:

      | Flag | While unset | Arms |
      |---|---|---|
      | `KEEPER_ENABLED` | `isKeeperEnabled()` is false | autonomous liquidation, the matcher, liquidity-confidence submits, auto-lifecycle — and it gates the `REWARD_*` and `GRACE_DEFAULT_ENABLED` flags below as well |
      | `REWARD_REMIT_ENABLED` | the remit pass skips | reward-budget remittance |
      | `REWARD_REMIT_ACK_ENABLED` | the remit-ACK pass skips — a remittance already sent stays Pending on Base until it is acknowledged by hand | delivered-backing acknowledgement (#3100) |
      | `REWARD_COMMIT_ENABLED` | commitment-report pass skips | mirror→canonical commitment reporting |
      | `MATCH_BUNDLE_ENABLED` | the matcher sends every match as its own transaction; nothing is left unmatched for this reason | sending several matches in one transaction (#4540); needs `KEEPER_ENABLED` too |
      | `BASKET_MATCH_ENABLED` | the matcher's basket match step skips — a lender's and a borrower's basket offer that fit are not matched unless someone calls the permissionless `matchBasketOffers` by hand | matching basket offers (#4537); needs `KEEPER_ENABLED` too |
      | `BASKET_SLOT_FILL_ENABLED` | the matcher's basket slot fill step skips — a borrower's basket offer is not filled from a lender's basket Auto-lend slot | filling basket offers from Auto-lend slots (#4537); needs `KEEPER_ENABLED` too |
      | `HELD_RECOMMIT_ENABLED` | the matcher's roll pass does not re-commit held payments — a payment held for a lender whose slot lends again what comes back stays held, and unlent, until someone moves it | moving held lender payments back behind the owner's own Auto-lend slot (#3629); needs `KEEPER_ENABLED` too |
      | `SENDER_POOL_ENABLED` | every send uses `KEEPER_PRIVATE_KEY`, liquidations included, one after another | sending liquidations from the pool wallets in `KEEPER_SENDER_KEYS` (#4783); capture that secret with it, and leave it off until those keys are back and their wallets funded |
      | `GRACE_DEFAULT_ENABLED` | grace-default pass skips — past-grace loans stay Active until someone else closes them | autonomous `triggerDefault` on past-grace loans (#2483) |
      | `GRACE_SETTLE_IN_KIND_ENABLED` | the grace-default pass skips a loan it could only settle in kind — it stays open until someone else closes it | the same pass's `triggerDefault` on such a loan, once the chain's window for it has opened |
      | `PERIODIC_SETTLE_ENABLED` | periodic settler skips — an overdue periodic-interest period stays open until someone else settles it, so its lender is not paid the period's interest | autonomous `settlePeriodicInterest` on periods past grace, selling only the collateral the contract sizes to the shortfall (#2795) |
      | `AUTO_EXTEND_ENABLED` | loan-extension pass skips — a loan whose borrower turned on automatic extension is not extended unless someone else (or the borrower) runs the extension, so it runs to its due date | autonomous `extendLoanInPlace` at the rule's rate and term (#3934 K3) |
      | `REWARD_SANCTIONS_KEEPER_ENABLED` | sanctions-hold observer skips — a held reward claimant goes unobserved, so its hold (and the custody-activation block it carries) can run past its window | observing held claimants, the owner settlement and resolving their held staging records (#2450) |
      | `REWARD_DAY_CLOSE_ENABLED` | day-close pass skips — no reward day is reported, finalized or broadcast unless someone makes those calls by hand, so the remit pass has no finalized day to fund and mirror users cannot claim | closing each elapsed reward day on every chain, finalizing it on Base and broadcasting it to the mirrors (#2612) |
      | `REWARD_CLOSE_OUT_ENABLED` | close-out pass skips — no elapsed day is proven closed, no transport remainder is parked, no retired custody era is finalized and no pending surplus is drained unless someone makes those permissionless calls by hand | proving elapsed reward days closed, finalizing retired custody eras, draining pending surplus on an active chain, parking finished transport remainders for the administrator's release and pruning exhausted transport cursors (#2984) |
      | `REWARD_ZEROED_DAY_ENABLED` | zeroed-day pass skips — a mirror day its reward reporter deliberately zeroed is not quoted for compensation, so Base never funds it, and it never lapses, so its users neither recover the day nor see it retired | quoting each deliberately zeroed mirror day to Base for compensation, and lapsing a day whose compensation never came or came short once its window closes (#2984) |
      | `REWARD_DELIVERY_CONFLICT_ENABLED` | delivery-conflict pass skips — a mirror day whose delivered parts disagree on its whole is never skipped, so it never opens and every later day's claims and sweeps on that mirror wait behind it, and what landed for it stays in its epochs, unless someone makes those permissionless calls by hand | skipping each conflicted mirror day once the contract allows it and moving what landed for it to the mirror's recycle bucket (#2961) |
      | `REWARD_RETURN_TRANSPORT_ENABLED` | return-transport pass skips — an issued repatriation is not carried to its mirror or executed there, a cancelled one's ACK is not sent so Base keeps its availability reserved, and quarantined compensation and a retired chain's pending surplus stay on the mirror, unless someone makes those permissionless calls by hand | carrying each repatriation authorization's instruction, execution and cancellation ACK, and returning quarantined compensation and a retired mirror's pending surplus to Base in lane-bounded parts (#2984) |
      | `REWARD_REMAINDER_RETURN_ENABLED` | the return-transport pass's closed-day remainder step skips — a transport batch's leftover stays on its mirror after its day is proven closed, until an operator acknowledges and classifies or returns it, or the step is armed again | returning each closed day's transport remainder from a mirror to the Base that sent it, in lane-bounded parts, paying the CCIP fee from the keeper key (#3360 part B); needs `REWARD_RETURN_TRANSPORT_ENABLED` too |
      | `REWARD_HORIZON_HEARTBEAT_ENABLED` | horizon heartbeat skips — no reward's claim-horizon clock is observed, so an armed horizon expires nothing and files no final notice (the safe direction: nothing is reaped) | touching every live reward entry about every 12 hours so its executable-time clock advances (#2517) |
      | `REWARD_ENTRY_SETTLE_ENABLED` | the heartbeat's close-out step skips — a closed entry whose remainder prices to nothing stays open with its capped-off commitments still counted, and a forfeited entry's reward stays in custody instead of reaching the recycle bucket, unless someone makes those permissionless calls by hand | retiring zero-priced remainders and sweeping forfeited loans' rewards to the recycle bucket (#2984); needs `REWARD_HORIZON_HEARTBEAT_ENABLED` too |
      | `PROTOCOL_UPKEEP_ENABLED` | upkeep pass skips — an expired buyback intent keeps its unfilled reservation out of the buyback budget, its allowance live and its live-commit slot held, and the tier LTV cache lapses to the governance tier caps 14 days after its last refresh, unless someone makes those permissionless calls by hand | rolling back expired buyback intents and keeping the tier LTV cache refreshed from the peer protocols (#2984) |
      | `PREPAY_SALE_SANCTIONS_SYNC_ENABLED` | the upkeep pass's sanctions sync step skips — a prepay-sale recipient flagged while its listing is up is not committed to the fail-closed registry, so during an oracle outage the fill could still pay it, and its listing stays up, unless someone makes the permissionless `syncPrepaySaleListing` / `syncPrepaySaleOffer` call by hand | committing flagged prepay-sale recipients to the registry and cancelling their listings (#2984); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `TIER_PUSH_RETRY_ENABLED` | the upkeep pass's tier-push retry step skips — a tier push a broadcast lane could not take stays owed, so that mirror keeps the user's previous tier (bounded by its maximum age) until the user's tier changes again or someone calls the permissionless `deliverTierPush` by hand | delivering owed tier pushes from the protocol broadcast budget (#2984); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `TIER_EXCLUSION_REFRESH_ENABLED` | the upkeep pass's tier-exclusion refresh step skips — a loan whose VPFI fee-tier exclusion record no longer matches what its status, position holder and encumbrance records derive keeps that record, so a vault owner can keep fee-tier credit on VPFI owed to another wallet (or lose credit on VPFI that is theirs), until a transfer, a claim or someone's permissionless `refreshTierExclusion` call re-derives it | keeping each loan's fee-tier exclusion derived from the chain's current state (#3097); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `REWARD_INDEX_COMPACT_ENABLED` | the upkeep pass's reward-entry index compaction step skips — settled reward entries stay in a wallet's index until its own claim (which retires at most 256 positions) or someone's permissionless `compactRewardEntryIndex` call, so that wallet's claim, its funding need and the Claim Center countdown keep walking them | keeping each wallet's reward-entry index to its unsettled entries (#3097); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `SANCTIONS_FLAG_REFRESH_ENABLED` | the upkeep pass's sanctions-flag refresh step skips — an address the oracle flags that no other path has registered stays unregistered, so during an oracle outage it can still move a position or receive a payout, and a registered address the oracle has since cleared stays registered, so during an outage it is still refused; loan parties are still re-screened by `rewardSanctionsHold` when that pass is armed | keeping the fail-closed sanctions registry in step with the oracle for vault owners, position recipients, payout recipients, rewarded keepers and refreshed addresses (#3097); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `PLEDGE_SHORT_ALERT_ENABLED` | the upkeep pass sends no alert for an asset whose pledged total is short; the stop on new loans in that asset still holds and is still stated in the app and the readings | telling operators an asset's new loans are stopped by a short pledged total (#4399); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `PLEDGE_COUNT_ENABLED` | the upkeep pass makes no count of the live liens, so a short asset stays stopped until someone runs `countPledged` by hand or governance sets the total | correcting a short pledged total so new loans in the asset can open again (#4399); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `CLAIM_RUN_ENABLED` | the upkeep pass's collection run step skips — a holder who allowed anyone to collect a repaid loan's claim for them must collect it themselves unless someone calls the permissionless `runClaim` by hand | collecting allowed claims into the holder's own vault (#4738); needs `PROTOCOL_UPKEEP_ENABLED` too |
      | `PREPAY_AUTO_LIST_ENABLED` | grace NFT sale pass skips — the falling-price sale of an overdue loan's NFT is not started and its marketplace order is not renewed, so the grace window can pass unsold and the lender takes the NFT in kind at default, unless someone makes the permissionless `autoListAtFloorOnGrace` call by hand | selling NFT collateral during grace (#2984, #3334) |
      | `GRACE_SALE_ENABLED` | grace-period sale pass skips — an ERC-20 loan on ERC-20 collateral in its grace period gets no sale order unless someone makes the permissionless `postGraceSaleByAnyone` call by hand, so the default at the grace end sells or moves the collateral without the earlier market attempt | posting the grace-period sale order of ERC-20 collateral (#3334) |
      | `PROTECTED_ACCOUNT_ENABLED` | protected account pass skips — a protected payout past its delay stays queued until the owner, a signer or someone else makes the permissionless release by hand; the LOCK step and the owner alerts stop with it. A waiting change of an account's protection does not depend on it: the owner applies it, or the new wallet a replacement | releasing protected payouts (#3088) |
      | `PROTECTED_LOCK_ENABLED` | the protected account pass's Telegram LOCK step skips — a `LOCK` an owner sends to the user bot is recorded by the agent but no lock is made, and the request expires unanswered after an hour, so the owner must lock from the app (or have a signer do it) | locking a protected vault from Telegram (#3088) |
      | `PROTECTED_ALERTS_ENABLED` | the protected account pass's owner alerts skip — an owner hears nothing on Telegram or Push when their vault is locked, a payout is queued, a replacement is proposed or a change they asked for can be applied (it lapses one delay later, #5092), and learns of it only from the app (note: the lock and replacement alerts need the vaults' own events, which the indexer records; `/health/ingest` says under `vaultEvents` when a node refuses that read) | protected-mode owner alerts (#3088) |
      | `STANDIN_REFRESH_ENABLED` | the sanctions stand-in refresh pass skips — the testnet stand-in the clearance attestor reads is not re-published, so once it is older than the delisting timelocks' `oracleMaxAge` (7 days) their automated delisting route closes, until the admin calls `markUpdated()` by hand | keeping the testnet sanctions stand-in fresh (#3113) |
      | `POSITION_UPKEEP_ENABLED` | the position upkeep pass skips — no NFT rental's elapsed day is deducted, so a lender is paid the rent only when the renter repays, and a rental whose agreed days are all used is not closed until someone calls `autoDeductDaily` by hand | the daily NFT-rental deduction (#3097) |
      | `EXPIRED_TEARDOWN_ENABLED` | expired-teardown pass skips — a prepay listing past its loan's grace keeps the borrower position locked and its conduit approval live, a lender-sale listing past its expiry (or on a closed loan) keeps holding the borrower's partial repayment and collateral withdrawal, a swap-to-repay intent past its cancel grace keeps the position locked and the loan out of internal matching, and a listing, intent or vehicle offer (offset, sale, refinance request) whose position moved stays in place until cleared (#3336), unless someone makes the permissionless `cancelExpiredPrepayListing` / `teardownStaleSaleListing` / `cancelExpiredIntent` / `cancelOffer` call by hand (a closing path also clears a prepay listing or an intent) | tearing down expired listings and intents (#3097), and moved-position listings and vehicles (#3336) |
      | `VAULT_BEACON_UPKEEP_ENABLED` | vault-beacon upkeep pass skips — a Timelock current-version or revoke proposal past its delay, a vault owner's signed pin or unpin past its pin delay, and a signed pin-delay lowering past the current delay all stay pending (nothing lapses: each waits for whoever applies it), unless someone makes the permissionless `executeCurrentVersion` / `executeRevoke` / `executePin` / `executePinDelay` call by hand | applying VaultBeacon changes once their delay has passed (#3282) |
      | `PRICE_CHECKPOINT_ENABLED` | price checkpoint pass skips — no hourly price checkpoint is written unless someone calls the permissionless `checkpointHourlyPrices` by hand, so the #3359 forced-sale floor reads no checkpoint and every forced sale uses the full liquidation slippage cap (the behaviour before #3359; sales just keep the wider floor). The same call writes each asset's daily price record, and a day with fewer than 20 recorded hours counts as missing: an asset with less than 30 days on record gets the first tier's loan figures at most, so a long gap lowers new loans' figures (open loans keep theirs) | the hourly checkpoints the forced-sale floor's calm test reads (#3384), and the daily price record new loans' figures read |
      | `RATE_RECORD_ENABLED` | the price checkpoint pass skips its rate record step: no rate-priced token's rate is recorded unless someone calls the permissionless `recordRate` by hand, so its accepted rate stops rising with honest growth and the collateral is valued too low (never too high) until a record lands. Nothing is lost | the hourly record of every rate binding a token has had (#3683) |
      | `CONFIDENCE_READING_ENABLED` | the confidence-tier pass sends no reading — readings and steps are recorded only by whoever calls the permissionless `recordReading` / `callStep` by hand, so no asset earns a step and a proven one can lapse | the hourly readings and the steps an asset's confidence tier is proven from (#4083); needs `KEEPER_ENABLED` too. Capture `CONFIDENCE_EXTRA_ASSETS` with it |
      | `LIQUIDITY_TIER_ENABLED` | the confidence-tier pass sends no hold — an asset keeps the tier the chain has proven even when the keeper's own check of the sale routes no longer supports it | `holdTier`, which can only lower a proven tier; needs `KEEPER_ENABLED` too |
      | `LIQUIDITY_TIER_ALERT_ENABLED` | operators are not told when an asset's confidence cap changes, or when a hold or a release has not landed | the confidence-tier ops alert (#4075); read-only, and it does not need `KEEPER_ENABLED` |
      | `CONFIDENCE_NO_VERDICT_ALERT_ENABLED` | operators are not told when a held step has gone hours with no verdict | the ops alert for hours with no verdict on a held step (#4450); read-only |
      | `RATE_REFERENCE_UPDATE_ENABLED` | rate reference update pass skips — no series is written unless someone calls the permissionless `RateReference.update` by hand, so each series goes stale three intervals after its last update and every read reports the reference unavailable: a market-linked rate limit cannot be used and no band is offered (never a wrong figure) | nothing (the pass keeps no state; the reference's own series are on-chain) (#3337) |
      | `SEQUENCER_RECORD_ENABLED` | sequencer record pass skips — on a network with a sequencer feed, a time the feed could not be read is recorded only by a default or liquidation that meets it, or by someone calling the permissionless `recordSequencerState` by hand, so the loan clock can miss it | recording when the sequencer feed stops and starts reading (#4003); needs `KEEPER_ENABLED` too |
      | `CROSS_CHECK_READING_ENABLED` | cross-check reading pass skips — a silent cross-check price source is announced only by someone calling the permissionless `noteCrossCheckWait` by hand, so a close-out that needs a counting reading waits for one | announcing a silent cross-check source and recording a divergence (#4009); needs `KEEPER_ENABLED` too |
      | `EXIT_RUNNER_ENABLED` | exit runner skips — a borrower's exit instruction runs only if someone calls the permissionless `runExit` / `runReduce` by hand, so a loan whose health factor fell below the holder's level drifts on to an HF liquidation instead (never a wrong sale: the contract sizes it) | nothing (the pass keeps no state; the instructions are on-chain) (#3752) |
      | `BASKET_SERVICING_ENABLED` | the liquidation, past-grace default, interest sale and exit steps pass over basket loans, so an open one is closed or settled only if someone calls the permissionless basket steps by hand; each due loan is named in the log and alerted once |
      | `STANDING_TOPUP_ENABLED` | the standing-instructions pass's top-up walk skips — a borrower's top-up walk runs only if someone calls the permissionless `runCollateralTopUp` by hand, so a loan under its trigger is not topped up (never a wrong amount: the contract plans each walk) | the top-up walk from the owner's reserve, and the pass's keeper-private cursor rows (its ledger rotation and its 30-minute holds); with them lost, the rotation starts again at the first row and a walk that moved nothing may land once more (#3681) |
      | `STANDING_PAYMENTS_ENABLED` | the same pass's payment walk skips — a due repayment or interest payment is not made from the reserve unless someone calls the permissionless `runPayments` by hand, so the loan goes late or defaults as without the instruction | the payment walk from the owner's reserve, with the same cursor rows (#3681) |
      | `FALLBACK_END_ENABLED` | fallback-end pass skips — no holder of a loan left in the fallback state is told its end date, a week before it or a day before it; the dated end itself still applies on-chain, and the loan can still be cured, claimed or finished by hand until and after it | the keeper-private `keeper_fallback_alert` record of which notices went (#3865); with it lost, holders may be told the current stage again |
      | `FALLBACK_FINISH_ENABLED` | the fallback-end pass reads and notifies but sends no `finishFallbackInKind`, so a fallback loan past its end stays FallbackPending (its collateral liened, its parts unclaimed as claims) until someone calls the permissionless finish by hand; nothing is lost | nothing of its own |
      | `PARKED_RELEASE_ENABLED` | parked-payment release pass skips — a payment a token refused (a lender payment on an open loan, a past lender's share, a treasury share) keeps waiting in the vault it is in until someone else calls the release | autonomous `releaseParkedHeldLeg`, `releaseParkedSellerShare` and `releaseParkedTreasury` (#3396) |
      | `PRICE_SILENCE_ENABLED` | price silence pass skips — a price source that stopped is not recorded, so its wait does not count, and a loan whose source has ended waits for its last sale until someone else records, confirms and starts it by hand; nothing is lost, only time | autonomous `noteSilence`, `confirmSilence` and `startLastSale` (#3640) |
      | `PAUSE_RECORD_ENABLED` | pause record pass skips — a manual pause or unpause the platform could not write to its pause record stays unwritten until someone calls the permissionless `PauseRecord.note()` by hand (noted late, it only opens the vaults' escape later), and nobody is told when the record and the platform's pause log differ | nothing (the pass keeps no state; the record and the log are on-chain) (#4230) |
      | `PRICE_DAY_FILL_ENABLED` | past price days pass skips — a newly listed asset has no filled days, so it stays at the lowest tier until it has 30 days of its own, unless someone else fills them; nothing is lost, only time | autonomous `fillPriceDay` (#3384) |
      | `AUTOMATION_NOTICE_ENABLED` | a borrower is not told when an automatic step they set has not run by the time the repayment steps open, or by the due date | the automatic-step notices of the pre-grace watcher (#4425); read-only on chain, but it sends real user messages |
      | `TERMS_ALERT_ENABLED` | a wallet with open offers, slots or instructions is not told that a new version of the Terms is announced and not yet accepted | the Terms announcement alert (#3734); it sends real user messages; needs `KEEPER_ENABLED` too |
      | `ASSET_RANKINGS_ENABLED` | asset rankings pass skips — no new market-cap ranking is written, so the app keeps showing each asset's tier from the last list written, with that list's date; nothing on-chain reads the rankings | the daily `asset_ranking` rows the app's asset trust tiers read (#3446) |
      | `MARKET_DATA_COINGECKO_ENABLED` | no pass reads CoinGecko — the rankings write nothing for it and the confidence tier's market-size check is not asked | reading CoinGecko (#4077), with `COINGECKO_API_KEY` where a plan is held; not behind `KEEPER_ENABLED` |
      | `MARKET_DATA_COINPAPRIKA_ENABLED` | no pass reads CoinPaprika — the rankings write nothing for it | reading CoinPaprika (#4077), with `COINPAPRIKA_API_KEY` where a plan is held; not behind `KEEPER_ENABLED` |
      | `MARKET_DATA_DEFILLAMA_ENABLED` | no pass reads DeFiLlama — the confidence tier's collateral-listing check is not asked | reading DeFiLlama (#4077), with `DEFILLAMA_API_KEY` where a plan is held; not behind `KEEPER_ENABLED` |
      | `REWARD_STAGING_UPKEEP_ENABLED` | reward staging upkeep pass skips — a reward claim day held in a staging record waits for whoever calls the permissionless staging entries by hand: a record or claim domain is not prepared, reserved or resolved, a resolving record (which has no deadline) never pays out, a legacy slice is not stepped, and a released batch's priority window lapses with nobody registered | moving held reward claim days on to payment (#3097) |
      | `REWARD_STAGING_UNWIND_ENABLED` | the reward staging upkeep pass's unwind step skips — a staging record or claim domain past its deadline that cannot be covered, or one the contract finds stale, keeps holding what it reserved until someone calls `unwindStagedDayPage` / `unwindDomainPage` by hand; the pass names each one it left | releasing stuck staging records (#3097) |
      | `KEEPER_FEE_BALANCE_ALERT_ENABLED` | operators are not told when the keeper wallet can no longer pay for its liquidation reserve | the keeper fee balance alert (#3365); read-only; needs `KEEPER_ENABLED` too |
      | `SANCTIONS_FRESHNESS_ALERT_ENABLED` | operators are not told when the sanctions list was last built from an old publication, or an update is only part applied | the sanctions freshness alert (#4319); read-only; needs `KEEPER_ENABLED` too |
      | `PRICE_CHANGE_DUE_ALERT_ENABLED` | operators are not told when a change of a price feed or a price setting is due and nobody carried it out | the due price change alert; read-only; needs `KEEPER_ENABLED` too |
      | `OPS_STATUS_ENABLED` | no machine records its status row, so operators are not told when the standby is not ready or an updater has stopped | the private machine status and its alerts (#4795); read-only on chain, set on each machine of its own, and not behind `KEEPER_ENABLED` |

      The keeper's ops alert channel, `TG_OPS_BOT_TOKEN` + `TG_OPS_CHAT_ID`, is
      captured the same way: while unset the observer's operator alerts reach
      only the log.

      Capture their **values** in the same offline record as the
      credentials — they are operator state that nothing else preserves.
      Any optional tuning knobs actually in use (`REWARD_REMIT_LOOKBACK_DAYS`,
      `REWARD_REMIT_LANE_CAP`, `REWARD_COMMIT_LOOKBACK_DAYS`, the `LIQ_*` /
      `SPLIT_*` set) belong in that record too; unlike the
      switches above, those have safe defaults, so an omission degrades tuning
      rather than turning a duty off.

      `DISCOUNT_PATH_CHAIN_IDS` is a plain var, not a secret, so it can be
      read back, but it ARMS something and belongs in the record by value:
      the chains on which the flash-loan discount branch of the liquidator
      runs (#2633). Unset, that branch skips on every chain and the partial
      / split / atomic branches still run. It is a chain list, not `true`,
      ships empty, and does anything only on a chain that also has a
      FlashLoanLiquidator (none today). It is cleared with the
      flags in §7a step 3B and re-armed only by the owner's decision.

      **Do NOT set them here.** They arm signing against a database §§4–6
      have not restored: a matcher or liquidator pass reading half-imported
      state would submit real transactions from a real key. Re-arming is
      §7a, after the smoke test, and is deliberately the last thing that
      happens before the backup writer.

7. Apply migrations — the shared schema from `apps/indexer`, and the
   keeper's private schema from `apps/keeper` (#2450). The keeper's
   `deploy` would apply the second itself; it is applied here so the
   restore order stays explicit.

   ```bash
   ( cd apps/indexer    && wrangler d1 migrations apply vaipakam-warm --remote )
   ( cd apps/keeper     && wrangler d1 migrations apply vaipakam-keeper-db --remote )
   ```

8. Add the `vaipakam.com` ZONE to the replacement account BEFORE any
   Worker deploy.

   `apps/indexer/wrangler.jsonc` declares `indexer.vaipakam.com` as a
   deploy-time custom-domain route, so its deploy FAILS outright until the
   zone is present — this is not a post-deploy tidy-up.

   > **Bind the PUBLIC hostnames LAST, not here.** The indexer's route is
   > forced by its own config, so that one is unavoidable at this point —
   > but every hostname below is bound **by hand**, which makes the timing a
   > choice, and binding them now publishes a migrated-but-EMPTY database
   > hours before §§4–7 restore and verify it. Two concrete consequences:
   >
   > - users reach a working-looking site showing no offers, no loans and no
   >   history, and draw conclusions from it;
   > - `apps/agent`'s HTTP **write** endpoints are live even though its cron
   >   is disabled — step 9's cron note stops *scheduled* work, not fetch
   >   handlers — so users can create thresholds, Telegram links,
   >   diagnostics and support tickets **while §4 is importing those very
   >   tables**, mixing new rows into a restore whose row counts you are
   >   about to verify.
   >
   > Deploy the Workers here so bindings validate, and bind
   > `agent.vaipakam.com`, `app.vaipakam.com`, the apex and `www` in **§7
   > step 4**, which exists for exactly this ("update DNS / frontend env
   > vars to point at the new Worker subdomains") and sits after the smoke
   > test. Having to activate the zone early for the indexer's sake is not a
   > reason to bind the rest early too.

   Every OTHER Worker is the opposite shape: it declares no route, so its
   hostname must be bound by hand in the dashboard after deploy. That
   includes both public surfaces — `apps/app` and `apps/www` are
   **Workers Static Assets** deployments, NOT Pages projects, so nothing
   in their configs attaches a domain and deploying them leaves the sites
   reachable only on their `*.workers.dev` URLs.

   **Bind these in §7 step 4, NOT here.** The list below is the inventory of
   what must eventually be bound; it is not a step to perform at this point
   in the restore. Binding the public hostnames right after these early
   deploys puts the production origins in front of a migrated-but-EMPTY
   database for the hours §§4–7 take to restore and verify it — and the
   agent's HTTP write endpoints stay live even with its cron disabled, so
   users can create thresholds, links, diagnostics and tickets while those
   same tables are being imported, producing conflicts and a mixed state
   nothing has checked.

   Reaching the Workers before then is still necessary — the §7 smoke test
   has to hit them — so use their `*.workers.dev` origins for every
   pre-cutover build and check, and switch `apps/app/.env.local` to
   the real hostnames as part of the §7 cutover. Leaving the zone inactive
   without staging those temporary origins is the failure in the other
   direction: the smoke test then has nothing to reach.

   The inventory, for §7 step 4:

   - `agent.vaipakam.com` → `vaipakam-agent`
   - `app.vaipakam.com` → `vaipakam-app`
   - `vaipakam.com` (apex — the canonical, indexable hostname) →
     `vaipakam-www`. `labs.vaipakam.com` → `vaipakam-www` only if the
     legacy hostname is wanted BACK: as of 2026-08-27 it is retired —
     no binding and no DNS record — so restoring it is a decision to
     revive a dead hostname, not part of returning to the status quo.
   - `indexer.vaipakam.com` → `vaipakam-indexer`, but **do NOT create
     this binding by hand.** `apps/indexer/wrangler.jsonc` declares it
     with `custom_domain: true`, so deploying that Worker creates it.
     It is listed here so its absence from the inventory is not read as
     an omission.
   - `www.vaipakam.com`: **not** a Worker binding, and it needs TWO
     things, both zone-level and neither travelling with any Worker
     config:
     1. a **proxied DNS record** for `www` (orange-clouded `CNAME
        www → vaipakam.com`). A Bulk Redirect rule only fires on traffic
        that reaches Cloudflare, and on a fresh account nothing resolves
        `www` until this exists — so without it `www` stays NXDOMAIN and
        the rule below never runs, while the apex works perfectly and
        hides the gap;
     2. the **Bulk Redirect rule** `www.vaipakam.com/* →
        https://vaipakam.com/$1` (301).

     Both are easy to miss precisely because the apex site comes back
     looking healthy without them.

9. Register the **rate-limit namespaces** before deploying `agent` or
   `indexer`. Cloudflare validates at deploy time that every `namespace_id`
   in a `ratelimit` binding is registered to the account, so on a
   replacement account both deploys stop at binding validation — the D1,
   R2 and Secrets Store work above does not cover this.

   **Derive the list from the configs rather than trusting one written
   here** — bindings get added, and a hand-copied list goes stale silently
   while presenting as complete:

   ```bash
   grep -h '"namespace_id"' apps/agent/wrangler.jsonc \
     apps/indexer/wrangler.jsonc | grep -o '"[0-9]\+"' | tr -d '"' | sort -u
   ```

   As of this writing that is TEN ids for `apps/agent` — `555`, `1001`,
   `1002`, `1004`, `1005`, `1006`, `1007`, `1008`, `1009`, `1010`, all
   unconditional — and `2001`, `2002` for `apps/indexer`. The ids are
   arbitrary per Worker, so either register those numbers on the new
   account or renumber the bindings to match its scheme — but do one of
   the two before deploying either Worker.

   Then deploy the Workers — bindings resolve cleanly because the D1 + R2 +
   rate-limit namespaces + updated configs all exist first.

   > **Deploy them with their SCHEDULES OFF.** `apps/indexer` and
   > `apps/agent` declare `"crons": ["* * * * *"]`, so a
   > plain `wrangler deploy` here arms every-minute scheduled work against a
   > database that §§4–6 have not restored or verified yet. **The keeper is
   > the exception and needs no action:** it commits `"crons": []` — first
   > under #1896, and for good since #2569 moved the keeper onto its own
   > machine — so deploying it arms nothing; do not "fix" that empty list
   > here, and do not read the resulting quiet as a successful restore.
   > Concretely: the
   > indexer starts writing before §6 resets its cursor; the keeper's alert
   > passes are NOT behind `KEEPER_ENABLED` (only the signing passes are), so
   > `runWatcher` / `runPreGraceWatcher` begin messaging users off
   > half-imported `user_thresholds` and `notify_state`; and the agent's
   > retention passes begin pruning `diag_errors` / `support_tickets` /
   > expired `telegram_links` while those tables are still being imported one
   > at a time — deleting restored rows before §4's manifest row-count check
   > can even see them.
   >
   > Same hazard the archive Worker gets its own warning for below, and the
   > same remedy: do not let a cron run before the data it reads is real.
   > For the **indexer and the agent** — not the keeper, whose empty list
   > is permanent (#2569) — set the
   > trigger list empty for this deploy —
   >
   > ```jsonc
   > "triggers": { "crons": [] }
   > ```
   >
   > — then deploy. **Confirm it, do not assume it:** an empty list is what
   > unregisters the schedule, but a mistyped or wrongly-nested key silently
   > leaves the committed cron in place, so read the schedules back before
   > moving on. The readback has to be **trigger-aware** — check the
   > Worker's *Settings → Trigger Events* pane, or query the schedules
   > directly:
   >
   > ```bash
   > read -rsp 'Cloudflare API token: ' CF_API_TOKEN; echo
   > printf 'url = "https://api.cloudflare.com/client/v4/accounts/%s/workers/scripts/%s/schedules"\nheader = "Authorization: Bearer %s"\nsilent\n' \
   >   "$CF_ACCOUNT_ID" "<worker-name>" "$CF_API_TOKEN" | curl -K -
   > ```
   >
   > The token goes to curl on **stdin**, not in `-H`. A restore-scoped
   > Cloudflare token is a recovery credential with broad rights over the
   > replacement account; expanded into an argument it is readable from
   > `ps` / `/proc/<pid>/cmdline` by any other user on the workstation, for
   > the lifetime of the request. Same reasoning and same mechanism as the
   > Telegram rotation in `IncidentRunbook.md` §4. `unset CF_API_TOKEN`
   > when the restore is done.
   >
   > Do **not** use `wrangler deployments status` for this: it reports
   > deployment metadata and versions, not cron triggers, so it shows a
   > healthy latest deployment while an every-minute schedule is still
   > live — it cannot see the exact mistake this readback exists to catch.
   > Nothing in §§2–6 needs a cron to run.
   >
   > **The indexer needs one MORE thing switched off — the cron is not its
   > only writer.** `apps/indexer/wrangler.jsonc` commits
   > `CHAIN_INGEST_VIA_DO: "true"` and a custom domain, and
   > `POST /hooks/chain-event` forwards every authenticated Alchemy
   > delivery into `ChainIngestDO`, whose alarm runs the D1 indexer. So the
   > moment the replacement route answers, pre-existing webhooks resume
   > writing rows and advancing cursors — the exact race an empty cron list
   > was meant to prevent, arriving through a different door.
   >
   > Close that door too, by either: setting `CHAIN_INGEST_VIA_DO` to
   > `"false"` for this deploy (the flag exists precisely as a two-step
   > rollout switch), **or** leaving the custom domain unattached until §6.
   > Pausing the webhooks at Alchemy works as well and is the belt to that
   > braces. Whichever you choose, re-enable it in the same step that
   > restores the indexer's schedule, after the cursor reset.
   >
   > These are restored later, deliberately split in two: the indexer's at
   > the end of §6 (once its cursor is reset), and the **agent's** in §7a
   > after the smoke test. Do not simply revert the config now — the point
   > is that the schedules stay off until each one's data is verified.
   >
   > **The keeper is NOT in that restore, and this is the sentence most
   > likely to be skimmed.** Its Worker has no schedule to put back: since
   > #2569 the keeper runs only on the always-on machine
   > (`docs/ops/KeeperMachine.md`), its `wrangler.jsonc` keeps
   > `"crons": []` for good, and the Worker's `scheduled` handler declines
   > every tick it is given. Re-arming a Worker schedule here would spend a
   > trigger slot on a runner that does nothing — or, on an older build,
   > start an every-minute pass on a Worker holding a transaction-signing
   > key. The keeper comes back on its machine in §7a step 3, which covers
   > this deliberately; do not treat it like the agent.

   > **DO NOT deploy `ops/offchain-data-warm` yet.** Deploy it LAST,
   > after §2 has selected the archive and the D1/R2 data is actually
   > restored. A fresh archive Worker reaching its 03:17 cron before then
   > writes a validly encrypted, correctly checksummed backup **of the new
   > account's empty databases** — and the `sort … | tail -5` selection
   > later in this runbook would present that object as the NEWEST
   > recovery candidate. An operator part-way through a restore could
   > mistake it for the pre-loss backup and restore nothing over nothing.
   > Its own step is at the end of this section.

   > **ORDER MATTERS for the frontend, and it is not obvious.** Vite
   > embeds `VITE_INDEXER_ORIGIN` and `VITE_AGENT_ORIGIN` at BUILD time,
   > and `apps/app/.env.local` still carries the OLD account's
   > hosts. So an `app` bundle built here calls hosts that no longer
   > answer, and editing the env afterwards changes nothing until it is
   > rebuilt. `apps/agent` additionally needs an operator-created
   > custom-domain binding — its Wrangler config declares no route.
   >
   > Deploy the WORKERS here, then choose the new origins and create the
   > agent's custom domain, then update `apps/app/.env.local` and
   > **rebuild and redeploy `app` and `www`** before the smoke test.
   > The smoke-test step assumes the frontend already points at the
   > restored Workers; it does not do the rebuild for you.

   The `apps/*` Workers are in the pnpm workspace, so the root
   `pnpm install` from step 2 already populated their node_modules.

   The `ops/*` Workers are intentionally OUTSIDE the pnpm workspace
   (see `pnpm-workspace.yaml`) and carry their own `package-lock.json`
   files. On a fresh restore workstation their node_modules don't
   exist yet — `wrangler deploy` would fail at the dependency lookup.
   Run `npm ci` per ops/ Worker before deploying:

   ```bash
   pnpm --filter @vaipakam/indexer run deploy
   pnpm --filter @vaipakam/keeper run deploy
   pnpm --filter @vaipakam/agent run deploy
   ```

   `run` is load-bearing: under the pinned pnpm 10.4.1, bare
   `pnpm --filter <pkg> deploy` resolves to pnpm's **builtin**
   portable-package command (which demands a target directory and
   never runs the package's script), so every **pnpm-driven** deploy
   in this runbook uses the `run deploy` form. (The direct
   `wrangler deploy` and ops-Worker `npm run deploy` invocations
   elsewhere in this document are unaffected — the collision is
   pnpm-specific.) (#1450 r28; the same fix outside this document's
   file set is #1478.)

   THEN provision origins — this is a real pause, not a formality:

   - do **NOT** create `apps/agent`'s custom domain here. The step-8 warning
     moves that binding to §7 step 4, and this instruction contradicted it —
     following the runbook in order still published the agent's HTTP write
     endpoints before §§4–6 restore the database, letting users insert
     thresholds, Telegram links, diagnostics and tickets into the very
     tables being imported and row-counted. Use its `*.workers.dev` origin
     for the pre-cutover build and bind the real hostname in §7;
   - note the new `indexer` subdomain, and the agent's `workers.dev` origin;
   - set `VITE_INDEXER_ORIGIN` / `VITE_AGENT_ORIGIN` in
     `apps/app/.env.local`.

   Now set `PASSKEY_SIGNUP_ENABLED` on the agent to its recorded value (§1
   step 6e), and confirm it: `GET /passkey/signup` on the agent's
   `*.workers.dev` origin answers `open` as recorded. Left unset, it lets
   new passkey accounts be created.

   ONLY THEN build and deploy the frontends. Vite embeds those origins at
   BUILD time, so a bundle produced before this point calls the lost
   account's hosts and editing the env afterwards changes nothing:

   ```bash
   pnpm --filter @vaipakam/app run deploy
   pnpm --filter @vaipakam/www run deploy
   ```

   **The archive Worker is NOT deployed here.** Its step is at the END of
   this runbook, after §§4–5 have actually restored D1 and R2. Deploying it
   now means its 03:17 cron can fire while you are still working through
   those sections, writing a valid backup of the freshly-migrated but EMPTY
   account into the same B2 bucket — which the newest-manifest selection in
   §2 would then pick. See "Last: activate the backup writer" below.

> **Stop here and reassess if this is the right move.** Standing up a
> new CF account is appropriate for total loss; for live tampering or
> a single-table corruption you usually want to **selectively
> restore** into the existing account rather than rebuild from
> scratch. A selective restore still starts at **§2** (archive
> selection — and for tampering the compromise rules there apply in
> full), then **§3** to decrypt, then the relevant **§4** table
> import or **§5** legal-vault object. It skips only the
> account-rebuild steps of §1, not the selection and decryption that
> every restore path needs.
>
> Two preconditions are NOT skippable just because the account
> survives (#1450 r30):
>
> - **Quiesce every writer of the affected tables first**, exactly as
>   §1 step 9 does for a rebuild: empty the cron lists of the Workers
>   that write them and close the indexer's second writer (the
>   DO/webhook ingest — see §6's both-writers note) where an indexer
>   table is involved. **Crons are not the only writers — the agent's
>   HTTP fetch handler mutates these same tables** (thresholds,
>   Telegram links, support tickets, diagnostics, erasure, legal
>   holds — `apps/agent/src/index.ts`), and it stays reachable
>   through the custom domain and its `workers.dev` origin no matter
>   what the schedules say. Detach the agent's custom domain and
>   disable its `workers.dev` route (Worker → Settings → Domains &
>   Routes) for the duration, the same way the rebuild path withholds
>   that domain until §7. The per-Worker READMEs carry the write/read
>   split. A live writer during the §4 delete → import → count
>   sequence can re-insert rows between replacement and verification,
>   delete restored rows in a retention pass, or leave a mixed
>   snapshot the instant a count passes. Restore and verify with the
>   writers stopped; re-arm afterwards with the same staged order §6
>   and §7a use for the rebuild path — **plus one step those sections
>   do not cover: re-attach the agent's HTTP origins.** §6 re-arms
>   only indexer ingest and §7a only the schedules, so on the
>   selective path the domains detached above stay detached until you
>   explicitly re-enable `workers.dev` and re-attach the custom
>   domain after verification. Skipping that leaves thresholds,
>   Telegram links, tickets, diagnostics, erasure and legal holds
>   unreachable in production while every checklist reads green
>   (#1450 r32).
> - **Save what the archive does not have, before the first import**
>   (#4810). The import replaces whole tables, so a withdrawal of a signed
>   offer, or a legal hold placed or lifted, after the backup ran is deleted
>   with the live row that recorded it. With the writers stopped, save the
>   live rows first:
>
>   ```bash
>   for t in signed_offer_withdrawals diag_legal_holds diag_legal_hold_audit; do
>     ( cd apps/indexer && wrangler d1 execute vaipakam-warm --remote --json \
>       --command "SELECT * FROM $t" ) > "/path/to/restore/live-$t.json"
>   done
>   ```
>
>   Keep the files owner-only, with the decrypted archive. After the import,
>   compare them with it and review every newer row: on a tampering recovery
>   a live row is not proof that the maker or the operator made it.
>   Re-apply the ones that stand. For a withdrawal, insert its row back into
>   `signed_offer_withdrawals` and delete the order with the same `chain_id`
>   and `order_hash` from `signed_offers`, both before the indexer serves the
>   book again. For a hold placed or lifted since, do it again through the
>   agent's `POST /diag/legal-hold` once its HTTP origin is back and before
>   its schedules are re-armed (its retention pass deletes what no hold
>   protects), so the audit entry is written with it.
> - **Restoring the indexer's derived tables goes through §6's
>   clear-before-replay, not through §4.** Only born-off-chain tables
>   are imported from the archive; the derived set is re-derived into
>   cleared tables, for the reason §6 states.

---

## 2. Download the most recent archive from B2

> ⚠️ **FIRST: set `B2_BUCKET`.** Every command in this section reads it,
> including the time-critical `--versions` listing in the compromise box
> below. Unset, it expands to an empty argument and the listing fails; in a
> reused shell it may still hold a stale value and list the wrong bucket.
>
> ```bash
> B2_BUCKET=vaipakam-offchain-data-warm
> ```
>
> **This is the only archive bucket.** The backup service was renamed, and a
> bucket cannot be renamed, so the replacement was created new. Its
> predecessor Worker was deleted on 2026-10-28 (#1977) and the predecessor's
> bucket, `vaipakam-offchain-data-archive`, on 2026-11-29, after the warm
> bucket had held every night from 2026-10-20. There is no fallback bucket:
> if the warm bucket does not list your date, or lists it and the object
> fails verification (checksum, length or decryption), that is an incident
> finding, and the restore moves to an older night of the same bucket.
>
> **An empty listing is still not "no backups exist".** Check the bucket
> name, the key's capabilities and the prefix before concluding anything.

> ⚠️ **AFTER A COMPROMISE, "most recent that verifies" IS THE ATTACK.**
> Skip to the selection rules below before running anything in this
> section. On a lockout / billing / deploy-mistake restore the ordinary
> newest-first flow is correct and this box does not apply.
>
> The archive Worker's B2 key carries `writeFiles`, and per §1 step 6 a
> Workers Edit compromise also yields the raw `BACKUP_ENCRYPTION_KEY`. With
> both, an attacker can upload a **newer** nonce-keyed archive plus a
> matching manifest, encrypted under the stolen key and self-consistently
> checksummed. Every verification in this section then **passes**: the
> manifest's SHA-256 matches the object because they computed it, the byte
> length matches, and AES-GCM decrypts and authenticates because it is the
> real key. The `sort … | tail` step selects it precisely *because* it is
> newest, and §§4–5 then restore attacker-chosen D1 rows and R2 objects
> into the replacement account.
>
> **The checks in this section prove INTEGRITY, not PROVENANCE.** SHA-256
> and GCM tell you an object is intact and was encrypted under our key.
> They cannot tell you *who* encrypted it. That distinction is the whole
> vulnerability, and nothing downstream re-establishes it.
>
> So for a compromise, select by **time, not by recency**:
>
> 0. **There is ONE write-capable bucket**, `vaipakam-offchain-data-warm`.
>    The predecessor Worker was deleted on 2026-10-28 and its bucket,
>    `vaipakam-offchain-data-archive`, on 2026-11-29 (#1977), so there is
>    no second set of versions to list and no fallback bucket to reach for.
> 1. **Rotate the B2 keys first** (§1 step 6) so nothing new can land
>    mid-restore.
> 2. **Establish the earliest possible compromise time** — first unexplained
>    deploy, first anomalous access, or if unknown the last moment you can
>    positively account for. Treat **every object uploaded at or after it as
>    attacker-controlled**, however well it verifies.
> 3. **Choose an archive dated safely BEFORE that window** and accept the
>    extra data loss. A few days of born-off-chain rows is recoverable
>    ground; a restore of attacker-chosen legal-hold and support-ticket rows
>    is not.
> 4. **Do not rely on the naming nonce to preserve the genuine archive.** An
>    earlier revision of this step claimed it did — that a forgery must land
>    under a different nonce, so the original survives beside it and two
>    objects under one date is evidence of tampering. **Verified against the
>    live bucket, that is wrong**, and wrong in the unsafe direction:
>
>    - the read key carries `listFiles`, so an attacker can enumerate the
>      genuine nonce and upload a new version **at that exact key**. The
>      ordinary listing then shows one nonce and the download returns the
>      forgery;
>    - **Object Lock is not enabled** on `vaipakam-offchain-data-warm`
>      (`isFileLockEnabled: false`, no default retention), so nothing makes
>      any object immutable;
>    - the genuine copy persists only as a hidden older VERSION, and only for
>      as long as `daysFromHidingToDeleting` on those prefixes allows.
>      **Read that number off the LIVE bucket, and trust nothing else** —
>      `b2_list_buckets` (or the bucket's Lifecycle Settings in the console)
>      returns the rules in force. Do NOT infer it from this repo: the only
>      committed source on this branch is `scripts/setup-backblaze.mjs`, whose
>      provisioning values are **stale** (it still writes `1`), and a previous
>      revision of this step pointed at a declaration file and an
>      `npm run bucket:lifecycle:print` helper that exist only on the
>      unmerged #1469 branch — so the instruction could not be followed at all
>      (#1450 r27).
>      For orientation only, live was set to **9** days on the daily prefixes
>      and 31 on the monthly on 2026-07-30. Treat that as a date-stamped
>      observation, not as the authority: if the live rules say 1, you have
>      about a day, whatever any document here claims.
>
>    So list **file VERSIONS**, not files, and do it early — inside whatever
>    the overwrite is the whole window. List **every tier you might select
>    from, on both sides**: an attacker who overwrote the archive but not
>    its manifest (or vice versa) is visible only on the side you looked
>    at — and step 5 below establishes that when the window is old, the
>    monthly/yearly tiers are the only candidates, so an overwrite there
>    matters exactly as much as one in the dailies:
>
>    ```bash
>    for p in manifests/ archives/ manifests-monthly/ archives-monthly/ \
>             manifests-yearly/ archives-yearly/; do
>      b2 ls "$B2_BUCKET" --recursive --long --versions "$p"
>    done
>    ```
>
>    More than one version at a key is strong evidence of tampering. One
>    version is **not** evidence of safety: the original may already have
>    aged out.
>
>    **Record the FILE IDs of the versions you select, and download by ID.**
>    The `--versions` listing prints a file id per version; the
>    key-addressed download in step 2.3 (`b2 file download "b2://…"`)
>    always fetches the CURRENT version of a key — under an in-place
>    overwrite, that is the forgery you just identified, however carefully
>    you chose. When the pre-compromise object survives only as a hidden
>    older version, fetch **both the manifest and the archive** by their
>    captured ids instead:
>
>    ```bash
>    b2 file download "b2id://<manifest-file-id>" ./restore/manifest.json
>    b2 file download "b2id://<archive-file-id>"  ./restore/archive.bin
>    ```
>
>    Then continue with the same SHA / byte-length / row-count checks —
>    remembering what this box already established: those checks prove
>    integrity, not provenance.
>
>    Making a forged overwrite *impossible* rather than
>    detectable-within-a-day needs Object Lock on the bucket, which is a
>    configuration decision with cost and irreversibility consequences —
>    tracked as **#1469**.
>
> 5. **Mind the retention floor.** A prefix's reach is the SUM of both terms,
>    since a version is deleted `daysFromHidingToDeleting` after it is hidden —
>    reasoning about the first term alone understates it. Read both off the
>    live bucket (see step 4); the repo cannot tell you on this branch.
>    Live as of 2026-07-30: `archives/` + `manifests/` reach ~29 days
>    (hidden at 20, deleted 9 later), `archives-monthly/` +
>    `manifests-monthly/` ~365 (334 + 31). Both sums are capped by published
>    privacy promises, so they are facts about the product rather than
>    tunables. If the compromise window opened more
>    than a month ago, **the daily series cannot supply a clean archive at
>    all** and the monthly ones are the only candidates.
> 6. **Cross-check what you can from outside B2.** The re-derivable tables
>    are rebuilt from chain in §6, so poisoning those is corrected by the
>    replay — **but only because §6 clears those tables before resetting
>    the cursor**. The replay upserts by key and never deletes fabricated
>    rows on its own, so "re-derive from chain" is only self-correcting
>    over empty tables (#1450 r30). The exposure that no replay can fix is
>    the born-off-chain set. Compare the manifest's row
>    counts against any out-of-band record you hold (monitoring history, the
>    ops Telegram backup notifications) before restoring them.
> 7. **Do not re-encrypt the history forward until after selection.**
>    Re-encrypting under a fresh key launders the poisoned objects into the
>    new key's set and destroys the upload-time signal you just used.
>
> If no archive predates the window, the born-off-chain data cannot be
> trusted from this channel at all; restore the re-derivable half from chain
> and treat the rest as an incident with its own decision, not a runbook
> step.

Archive + manifest object keys carry a 32-hex-char nonce per upload. This was
designed as an immutable-naming guard against in-place overwrite, and **it does
not hold against a Worker compromise** — see the warning above. The guard
assumed an attacker could not learn an existing nonce, which is true of the
write key alone (`listBuckets` + `writeFiles`, no `listFiles`), but the Worker
binds the READ key beside it (`B2_READ_ACCESS_KEY_ID`), and that one carries
`listFiles`. One environment yields both, so the separation the guard rests on
is defeated exactly where it was meant to matter. Treat the nonce as an
operational convenience, never as tamper-evidence. The layout is:

```
archives/<YYYY-MM-DD>/<32-hex-nonce>.bin
manifests/<YYYY-MM-DD>/<32-hex-nonce>.json
```

Same nonce per archive/manifest pair, so once you have one path you
derive the other deterministically.

```bash
# 2.1 Authenticate the B2 CLI with the offline read credentials.
b2 account authorize <APPLICATION_KEY_ID> <APPLICATION_KEY>

# 2.2 Find the most recent manifest. The B2 CLI's `ls` does not
#     recurse into nested prefixes by default — pass --recursive
#     (post-2025 syntax) so the nonce-bearing files at
#     `manifests/<date>/<nonce>.json` actually surface. Sort by
#     LastModified (newest last) and take the tail.
b2 ls "$B2_BUCKET" --recursive --long manifests/ \
  | sort -k 2,3 \
  | tail -5

# 2.3 Download the matching manifest + archive. Pick the manifest
#     key from the `ls` output above (last column of the line) and
#     plug it into MANIFEST_KEY. The archive key is the same path
#     with `manifests/` → `archives/` and `.json` → `.bin`.
#     COMPROMISE PATH: these key-addressed downloads fetch the
#     CURRENT version of each key. If you selected a hidden older
#     version in the warning box above, download by FILE ID
#     (`b2id://…`) as shown there instead of running these two.
MANIFEST_KEY=manifests/2026-05-24/abcdef0123456789abcdef0123456789.json
ARCHIVE_KEY="${MANIFEST_KEY/manifests\//archives/}"
ARCHIVE_KEY="${ARCHIVE_KEY/.json/.bin}"

mkdir -p restore
b2 file download \
  "b2://${B2_BUCKET}/${MANIFEST_KEY}" \
  ./restore/manifest.json
b2 file download \
  "b2://${B2_BUCKET}/${ARCHIVE_KEY}" \
  ./restore/archive.bin
```

The manifest is unencrypted JSON — open it and confirm:

- `archive.sha256` matches `sha256sum ./restore/archive.bin`.
- `archive.byteLength` matches `wc -c ./restore/archive.bin`.
- `d1.archive[]` row counts look sane (no zero counts on tables that
  should have data — `diag_errors`, `diag_legal_holds`, etc.).

If any of these mismatch, **stop**: the manifest is suspect (likely
an attacker upload via a leaked write key, or bit-rot). Pick the
next-newest manifest from the `ls` output and repeat. If two
consecutive manifests mismatch, the backup pipeline was broken
silently and the operator needs to investigate `wrangler tail
vaipakam-offchain-data-warm`.

---

## 3. Decrypt the archive

Use the committed tool, offline, on the machine that holds the private
key. It sits in front of `restore-from-archive.mjs` (§4) and never talks to
anything but the ledger bucket:

```bash
cd ops/offchain-data-warm
# A key confined to the LEDGER bucket alone that can list it and read
# retentions and nothing else. Create it for the restore with the B2
# command line (version 4), signed in with the master key, and let it expire
# after a day:
#   b2 account authorize
#   b2 key create --bucket vaipakam-offchain-backup-ledger --duration 86400 \
#     restore-ledger-read listBuckets,listFiles,readFiles,readFileRetentions
#   b2 account clear
# The console's "Read Only" key is too broad: it carries about ten
# capabilities outside the tool's allowlist, and the tool refuses it by
# design, as it refuses a key confined to more than one bucket or to a name
# prefix.
export B2_LEDGER_READ_KEY_ID=...  B2_LEDGER_READ_KEY=...

# A public-key archive (written from slice 2 on): a recipient private key.
# Its passphrase is asked for on the terminal, without echo.
node --experimental-strip-types scripts/decrypt-archive.mjs \
  --archive ../../restore/archive.bin --file-id <B2 file id of that version> \
  --tier daily --period 2026-12-09 \
  --key /path/to/backup-primary.key.pem --out ../../restore/archive.json

# An archive written before slice 2: the old AES key, from a file holding
# its 64 hex characters (never on the command line).
node --experimental-strip-types scripts/decrypt-archive.mjs ... \
  --legacy-key /path/to/old-aes-key.hex --out ../../restore/archive.json
```

It **refuses**, printing the evidence, on any disagreement (design §6):

- the period's ledger entries show tampering (a second version, a hide
  marker) — name the version to trust with `--ledger-version <id>` once you
  know which one the watcher wrote;
- the archive's file id and the SHA-256 and length it computes are not one
  entry's;
- the period has more than one entry — pick the newest entry uploaded
  **before the compromise began** and name it with `--entry <file id>`; if
  that time is unknown, **stop**;
- the decrypted payload's `createdAt` is not in the period, or, for the new
  format, disagrees with the authenticated header, whose tier, period, time
  and recipients must agree with the ledger entry.

An archive the ledger never saw (from before it began on 2026-10-28) needs
`--pre-ledger-archive`, which skips the ledger and says that nothing vouches
for it; only an old-format archive can need it. The output is written with
mode 0600 and never over an earlier one.

A refusal stops the restore. So does a decryption that fails: the archive
is tampered with, or the key is not one of its recipients.

---

## 4. Restore the born-off-chain tables

The decrypted JSON has the shape produced by `backup.ts`:

```json
{
  "version": 1,
  "createdAt": "2026-05-23T03:17:00Z",
  "d1": {
    "archive":  [ { "name": "diag_errors", "schema": [...], "rowCount": N, "rows": [...] }, ... ]
  },
  "r2": { "bucket": "vaipakam-legal-vault", "objects": [ { "key": "...", "size": N, "sha256": "...", "base64Body": "..." }, ... ] }
}
```

### Restoring a pre-#1440 archive

`d1.lzAlerts` is **OPTIONAL within version 1**. Archives written before
2026-07-28 carry it; archives written after do not, because the binding to
`vaipakam-lz-alerts-db` was removed with the retired LayerZero monitor
(#1440). The format version stays `1` because nothing else about the shape
changed — a reader must treat the key as optional rather than select a
parser on the version marker. The database itself was deleted on
2026-10-28 (it held 0 rows by then), so a legacy section always needs the
hand-made database below.

If you are restoring an archive that HAS the section and you genuinely need
that data — alert de-duplication state and per-chain block cursors for a
transport that no longer exists, so almost certainly not — restore it to a
database you create by hand for the purpose. Do **not** recreate
the lz-watcher package to hold it: deploying it would resurrect a
retired Worker, and THAT is what would take one of the account's five
cron-trigger slots. Creating the database costs no slot — slots are consumed
by deploying a Worker with a scheduled trigger, never by a D1 database — so
do not let the warning stop you creating an inert one to inspect or restore
the rows. Otherwise ignore the section.

**Create the tables first.** The generated import below is `INSERT`
statements only, and #1440 deleted the watcher's migration along with the
package — so an empty database fails every insert with `no such table`,
and the general restore steps will not create them for you. Recover the
schema from git history and apply it by hand:

```bash
wrangler d1 create vaipakam-lz-alerts-db          # or any name you like
git show 24641f98:ops/lz-watcher/migrations/0001_init.sql > /tmp/lz.sql
wrangler d1 execute <that database> --file=/tmp/lz.sql --remote
```

`24641f98` is the last commit on `main` that still carried the file; any
commit before #1440 merged works. Only then run the row import.

**Critical**: `d1.archive[]` entries go to `vaipakam-warm`. Restoring
another database's tables into it lands data in the wrong place and leaves
the originating database empty after the restore. Match by source.

For each table:

1. Confirm the archive's `schema[]` matches the live DB's current
   shape. If a migration in main since the archive added or removed
   a column, you'll need a transformation pass. The schema-hash in
   the manifest lets you spot drift without diffing column-by-column.

2. Convert each archived table's `rows[]` array into a
   `restore/d1/<table>.sql` `INSERT` batch, using the **committed,
   tested converter** (#1477):

   ```bash
   ( cd ops/offchain-data-warm && \
     node scripts/restore-from-archive.mjs /path/to/decrypted-archive.json \
       --outdir /path/to/restore )
   ```

   It writes one batch per table under `restore/d1/` (and
   `restore/d1-lz-alerts/` for a pre-#1440 archive's `lzAlerts`
   section — pass `--lz-db <name>` if you created that legacy
   database above under a custom name, so the printed commands
   target the database you actually made), prints the
   `wrangler d1 execute` commands **in FK apply
   order**, and covers §5's R2 materialization in the same run. Its
   test suite (`scripts/restore-from-archive.test.mjs`, run in CI)
   pins the hostile-input rejections. This document deliberately
   contains no inline script — two earlier revisions carried code
   that presented as runnable and was not (#1450 r28), which is
   worse than no code: it fails at the moment of use. The converter
   implements these requirements, which remain the spec if it ever
   needs to be reproduced by hand:

   - one output file per table, named `restore/d1/<table>.sql`
     (`restore/d1-lz-alerts/<table>.sql` for a legacy `lzAlerts` section);
   - **each file begins with `DELETE FROM <table>;`** so the import
     REPLACES the table instead of merging into it. On a fresh
     account (tables just created by §1 step 7's migrations) the
     delete is a no-op; on a **selective restore into a live
     database** it is load-bearing twice over — archived rows
     collide with surviving primary keys and abort a plain-INSERT
     import, and rows an attacker INSERTED are untouched by inserts
     alone even where they succeed (#1450 r29). `INSERT OR REPLACE`
     is not a substitute: it resolves the collisions and still
     leaves the attacker-added rows in place;
   - **import parents before children, and re-import every cascading
     child whenever a parent is replaced.** `notify_state` and
     `pre_grace_notify_state` both declare `ON DELETE CASCADE`
     foreign keys onto `user_thresholds`, so the `DELETE FROM
     user_thresholds` that replacement requires erases both children
     as a side effect — including a child restored and verified
     moments earlier, if the tables were processed in the wrong
     order (#1450 r30). So: `user_thresholds` first, then
     `notify_state` and `pre_grace_notify_state` from the same
     archive. (`pre_grace_notify_state` is archived since #1480 —
     archives written before that fix do not carry it; restoring
     from one loses those rows, and the observable consequence is
     duplicate pre-grace notifications, not data damage);
   - values quoted safely — single-quote doubling for strings, bare
     numerics, `NULL` for null, and a hard failure on any value type
     the script does not recognise;
   - identifiers (table and column names) treated as untrusted input
     too: after a compromise, `archive.json` is attacker-influenced;
   - per-table row counts printed, for step 4's verification — and
     because the import is replace-not-merge, the post-import `SELECT
     COUNT(*)` must EQUAL the count the converter prints, with no
     allowance for pre-existing rows. That is the manifest count less any
     rows the converter names as left out on purpose (`signed_offers`
     below).

3. Apply via wrangler — targeting the matching D1 binding:

   **`vaipakam-warm` tables** (born-off-chain and hybrid): `diag_errors`,
   `diag_legal_holds`, `diag_legal_hold_audit`, `user_thresholds`,
   `notify_state`, `pre_grace_notify_state` (absent from pre-#1480
   archives), `telegram_links`, `support_tickets`,
   `loan_orphans` (absent from pre-#2197 archives), `signed_offers`
   (absent from pre-#1481 archives), `failed_tx`, `failed_tx_cursor`
   and `failed_tx_range` (absent from pre-#3918 archives),
   `service_build_history` (absent from pre-#3921 archives), and
   `service_errors` and `service_error_hours` (absent from pre-#3922
   archives), and `signed_offer_withdrawals` (absent from pre-#4810
   archives, and then left as it is, never cleared).

   > **An archive states the migrations that had run** (`d1.migrations`, since
   > #4944), so the converter can tell a table the archive predates from one
   > that is missing. A table absent although its migration had run refuses the
   > archive. The one exception is `support_tickets`, which the monthly and
   > yearly archives leave out by design. An older archive states nothing, and
   > its absent tables are only warned about.
   >
   > **Four checks come before any other**, for the nightly and the converter
   > alike: each table's columns are named exactly as the database names them,
   > each once; every row's key is in its column's own type (a chain id is a
   > number, never text); a stated migration list is migration names, each
   > once; and every table whose migration ran is there. An archive that fails
   > one is refused before a file is written. A single row's key is reported by
   > the nightly as the record to repair, like any other row.

   > **The failed transaction record is restored, not replayed** (#3918).
   > `failed_tx` holds each failed transaction with its error and the
   > explanation decoded while the node still had the block's state; no
   > replay and, for an old block, no node can give that back.
   > `failed_tx_cursor` and `failed_tx_range` are the pass's position,
   > checkpoints, gaps, audit windows and replaced ranges: restored with the
   > records, the pass resumes where the archive left it and checks its
   > newest checkpoint against the chain before it scans. A record whose
   > explanation would put its INSERT over D1's 100,000-byte statement limit
   > is written as an INSERT with the first piece and UPDATEs appending the
   > rest, each statement under the limit, so it is restored whole. Failures between
   > the archive and the restore are found again by the pass only if the
   > node still reaches them; the health route's gap list says what it could
   > not cover.

   > **`recycle_day_backfill` is retired, not imported** (#2937). Archives
   > written between migration 0047 and #2937 carry it, always empty:
   > nothing ever wrote it, and every chain reaches the current build by a
   > fresh deploy, so there is no pre-cutover recycling day to recover. The
   > converter recognises it in those archives and skips it, saying so: it
   > emits no batch and no clear. Nothing reads the table, and #2937's
   > follow-up migration drops it from the live schema, after which a clear
   > would fail the apply. An archive carrying ROWS for it is refused, since no writer ever
   > produced one. Pick a different archive, or escalate.

   > **`signed_offers` is HYBRID** (#1481): each row is something a user
   > created off chain, with columns the indexer then maintains from chain
   > events. The converter imports the user's part and leaves the rest to
   > §6's replay, which runs after this import. A **signed offer** is imported with its order and signature exactly
   >   as archived, and with its lifecycle reset to a live, unfilled offer.
   >   The replay then applies every fill, match, cancellation and nonce burn
   >   from the chain, so each offer ends in its true state, and a status the
   >   archive carries for an offer no chain event touched is not kept. The
   >   converter re-admits a row only in the form the indexer's own route
   >   writes it: the order is the canonical serialization of a well-formed
   >   order, and every market column the book filters on is that order's
   >   field, its signature has a shape the route stores (a contract account's
   >   may be any length, `0x` included), and the maker's consent to list is
   >   there exactly when the order names who may take it first (both writers
   >   read one rule, `packages/lib/src/signedOfferWire.mjs`).
   >   It does NOT re-verify signatures. A forged row cannot be filled,
   >   because the Diamond checks the signature at fill, but it would be
   >   listed in the book until it expires (#2899 tracks re-verifying at
   >   restore).
   >
   > Two kinds of archived order are left out on purpose, and the converter
   > prints how many of each. One is an order the same archive says its maker
   > withdrew: a withdrawal is final, so the order must not come back as live
   > (archives written before #4944 read the two tables one after the other and
   > can hold both). **Apply the `signed_offers` and `signed_offer_withdrawals`
   > batches together, never one alone.** The other is an order in the format
   > of the release before the due-by date and taker rules (#4734, #4810): the
   > maker signed terms the contract no longer accepts, so nobody could take
   > it. Any other row the converter does not recognise still refuses the
   > archive.
   >
   > **A backup from before the #4810 upgrade** (migration 0161) is restored
   > too. It is the only one there is if the database is lost between the
   > upgrade and the first nightly after it. Every order in it is in an earlier
   > format, so all are left out and counted, and every other table is imported
   > as usual; their makers have to sign again. It carries no
   > `signed_offer_withdrawals`, so the converter writes nothing to that table
   > and any withdrawal the database holds stays in force. The converter
   > recognises such a backup by all of these together, never by the missing
   > table alone: the table and all three columns the upgrade added are absent,
   > the archive does not say migration 0161 ran, and no order is in the current
   > format. Anything short of that is refused as truncated.
   >
   > **A backup taken part-way through the upgrade is refused**: the new
   > columns with no withdrawal table, which is what a backup Worker from
   > before the upgrade writes once the migrations have run. Publish the
   > backup Worker with the release and check that its first nightly
   > completes.
   >
   > **The backup judges the archive by the converter's own rules**
   > (`ops/offchain-data-warm/src/archiveRules.mjs`, one copy for both). So a
   > nightly has three outcomes in the ops chat:
   > - *Failed, "not in a state a restore accepts"*: the database was between
   >   migrations. Nothing was written and the last archive stands. Finish the
   >   migrations and check the next nightly.
   > - *"WRITTEN BUT NOT RESTORABLE as it is"*: the archive is complete, but
   >   the converter would refuse it over the record the alert names. Repair
   >   that record in the live database before the next nightly, and until
   >   then treat the archive before it as the last good one.
   > - *Completed*: the converter accepts it.
   >
   > **What a restore cannot bring back.** After a total loss, anything since
   > the last nightly is gone. An order withdrawn after it can be listed again
   > until it expires or its maker cancels it on chain, and a legal hold
   > placed after it must be placed again. On a restore into a live database,
   > save those rows first ("Save what the archive does not have", in §1's
   > selective-restore preconditions).
   >
   > The converter prints the imported count, which is the figure step 4
   > checks. An archive written before #1481 carries no `signed_offers`; the
   > converter then emits a clear, as for any table an archive predates. On a
   > fresh account that loses nothing. A selective restore into a live
   > database from such an archive loses the live signed offers: they cannot
   > be vouched for by that archive, and their signers would have to post
   > them again.

   > **`loan_orphans` is restored, not replayed** (#2197, #2636). It holds
   > `loans` rows the indexer proved the chain has no loan for, each moved
   > out of publication with the whole row kept in `row_json` and the
   > loan's ledger, participation and notification rows kept in
   > `related_json`. The replay
   > cannot recreate one: the row came from something canonical history
   > does not contain (an initiation from a block later reorganised away),
   > so the archive is the only record of what the platform published and
   > withdrew. Nothing reads the table on any public surface; it is the
   > operator's record, and the indexer's stale report names every entry not
   > yet marked reviewed (`reviewed_at`), so a restored database keeps
   > naming the withdrawals nobody has looked at. If the replay re-indexes a loan that is also listed here, the
   > chain has that loan after all: the `loans` row is correct, and the
   > `loan_orphans` entry is a record of the earlier withdrawal, nothing
   > more.

   > **No `recycle_*` table is imported here.** Almost every one is a fold
   > of chain logs, so §6's replay rebuilds it exactly — those are in the
   > clear-before-replay command and must NOT be imported here.
   >
   > **`recycle_backing_snapshot` is the exception** (#1525). It is cleared
   > like the replayed tables, but the replay does NOT rebuild it: it holds
   > a periodic reading of LIVE contract state, written only by the
   > scheduled capture pass, so it stays empty until that pass next runs —
   > within one round-robin cycle of restore. Do not wait for it during the
   > replay and do not verify it as replay output; an empty table there is
   > the expected state, and the dashboard withholds the backing block
   > rather than publishing zeros. It is deliberately NOT imported from the
   > archive either: a restored copy would republish an old backing verdict
   > as a current one.
   >
   > **`auto_lend_share_daily` is the same kind of table** (#4145 part 2a):
   > daily readings of the market ledger, written only by the scheduled
   > capture, cleared on restore and not rebuilt by the replay. Its history
   > starts again from the next capture, so the Auto-lend share reads "not
   > enough activity" until it has 20 days again. That is the expected state
   > after a restore, not a fault.

   ```bash
   wrangler d1 execute vaipakam-warm --file=restore/d1/<table>.sql --remote
   ```

   **`vaipakam-lz-alerts-db` tables** (lz-watcher): `lz_alert_state`,
   `scan_cursor`, `oft_balance_history`.

   ```bash
   wrangler d1 execute vaipakam-lz-alerts-db --file=restore/d1-lz-alerts/<table>.sql --remote
   ```

4. Verify row counts match the manifest before moving to the next
   table.

---

## 5. Restore the R2 legal-vault

For each object in the decrypted `r2.objects[]`, five things must
happen locally **before** any upload — **validate the key**, decode
`base64Body`, create the parent directories (`mkdir -p` semantics:
legal-vault keys contain `/` separators), write the bytes to
`restore/r2/<key>`, and verify the per-object SHA-256 against the
archive's recorded value. Only then upload.

**The §4 converter run already did all five** — the same
`restore-from-archive.mjs` invocation materializes and SHA-verifies
every object under `restore/r2/`, and re-running it with `--upload`
performs the uploads via argv-array `wrangler r2 object put` calls
(#1477). The requirements below remain the spec the converter's
tests pin.

**Key validation comes first because `obj.key` is untrusted input**
— after a compromise the archive is attacker-influenced, and a key
like `../../.ssh/authorized_keys` walks the write right out of the
staging tree; the argv-array upload safeguard below prevents shell
injection, not filesystem traversal (#1450 r31). Reject any key
that is absolute, contains a `..` segment, or whose resolved path
does not remain beneath `restore/r2/`. The vault's canonical key
shape is `legal-holds/<64-hex-sha256>.pdf` (generated at
`apps/agent/src/diagLegalDoc.ts`), so a shape check is cheap —
treat anything that deviates as a reason to stop and look, not to
skip silently.

**This document deliberately contains no inline
materialize-and-upload script.** Earlier revisions carried both an
illustrative fragment (not runnable on its own) and an "executable"
heredoc that skipped the materialization entirely and handed wrangler
paths to files that were never written (#1450 r28). The committed,
tested tooling that replaced them is
`ops/offchain-data-warm/scripts/restore-from-archive.mjs` (#1477 —
one script covering both this section and the §4 SQL conversion);
its tests pin the requirements above plus the two pitfalls below.

Two pitfalls to avoid:

1. **Don't iterate via `find . -type f`** — that emits paths like
   `./legal-holds/<sha256>.pdf` whose leading `./` would become
   part of the R2 object key. The restored D1's `legal_doc_ref`
   rows reference the ORIGINAL keys (`legal-holds/<sha256>.pdf`),
   so a `./`-prefixed key would silently break every legal-document
   lookup. Iterate by archived `obj.key` instead.
2. **Don't interpolate `obj.key` into shell strings** — a key that
   contains a single quote / dollar sign / backtick would break the
   shell command (or worse, execute attacker-controlled fragments
   when restoring an archive whose write key has leaked). Use
   `child_process.spawnSync` with an argv ARRAY (target
   `vaipakam-legal-vault/<key>`, `--file restore/r2/<key>`,
   `--remote`) so wrangler receives each argument verbatim, no shell
   parsing — and treat a non-zero exit as fatal rather than
   continuing to the next object.

Per-object SHA-256 in the archive lets you verify each upload landed
intact (compare against `wrangler r2 object get … --pipe | sha256sum`).

---

## 6. Re-bootstrap the indexer

For the replay-derived tables (every table the two commands below clear;
`apps/indexer/scripts/check-table-classification.mjs` holds the reason for
each), the design doc favours **re-indexing from block 0** over restoring
from the archive. Why:

- Re-indexing produces the canonically-correct state from chain logs.
  The archive could be days old — re-indexing catches up to head.
- The archive could itself be subtly wrong (silent corruption,
  pre-image of a tampered DB). Re-indexing is the integrity-checking
  restore path.

```bash
# FIRST, the keeper's PRIVATE database (#2450): the HF-band state is
# producer state for the inbox rows the shared command below clears, and
# it lives in vaipakam-keeper-db now, not in the shared database. Run it
# BEFORE the shared command — see "notifications is cleared with its
# producer state" below for why the order matters. The rest of the
# keeper's state goes with it (#1481), so a recovery in place starts the
# keeper exactly where a fresh account's empty database does.
( cd apps/keeper && wrangler d1 execute vaipakam-keeper-db --remote --command="\
DELETE FROM hf_band_state; \
DELETE FROM keeper_commitment_day; \
DELETE FROM keeper_commitment_scan; \
DELETE FROM keeper_remit_ack; \
DELETE FROM keeper_remit_ack_frontier; \
DELETE FROM keeper_work_open; \
DELETE FROM keeper_work_cursor; \
DELETE FROM keeper_horizon_entry; \
DELETE FROM keeper_horizon_cursor; \
DELETE FROM keeper_sanctions_screen; \
DELETE FROM keeper_sanctions_watch; \
DELETE FROM keeper_ops_alert; \
DELETE FROM keeper_due_notice; \
DELETE FROM keeper_db_requests; \
DELETE FROM keeper_sale_hold; \
DELETE FROM keeper_private_nonce; \
DELETE FROM keeper_private_send; \
DELETE FROM safety_relayer_send; \
DELETE FROM keeper_fallback_alert; \
DELETE FROM terms_alert_sent; \
DELETE FROM keeper_pass_run; \
DELETE FROM keeper_machine; \
DELETE FROM match_availability_episode; \
DELETE FROM match_availability_report; \
DELETE FROM match_availability_look_week; \
DELETE FROM match_availability_loan_look; \
DELETE FROM keeper_decision; \
DELETE FROM keeper_decision_history; \
DELETE FROM keeper_send; \
DELETE FROM keeper_switch_history; \
DELETE FROM keeper_tier_evidence; \
DELETE FROM keeper_tier_alert; \
DELETE FROM keeper_market_source_answer; \
DELETE FROM keeper_nonce_takeover; \
DELETE FROM keeper_chain_only_journal; \
DELETE FROM keeper_sanctions_freshness; \
DELETE FROM keeper_runner_lease; \
DELETE FROM keeper_deployment" )
```

```bash
# Clear EVERY replay-derived table, then the cursor, so the replay
# starts from genesis into empty tables.
wrangler d1 execute vaipakam-warm --remote --command="\
DELETE FROM activity_events; \
DELETE FROM chain_event_log; \
DELETE FROM settings_history; \
DELETE FROM statement_prices; \
DELETE FROM facet_history; \
DELETE FROM activity_participants; \
DELETE FROM activity_participants_state; \
DELETE FROM rate_curve_daily; \
DELETE FROM collateral_legs; \
DELETE FROM collateral_leg_reads; \
DELETE FROM basket_leg_stamps; \
DELETE FROM lender_pair_wait_daily; \
DELETE FROM auto_lend_share_daily; \
DELETE FROM loan_principal_at_match; \
DELETE FROM offer_refund_holds; \
DELETE FROM offer_position_token; \
DELETE FROM auto_lend_slot; \
DELETE FROM lending_balance; \
DELETE FROM basket_slot_assets; \
DELETE FROM asset_pause_events; \
DELETE FROM auction_holds; \
DELETE FROM terms_change; \
DELETE FROM terms_acceptance; \
DELETE FROM vault_event_gap; \
DELETE FROM vault_arrival_scan; \
DELETE FROM vault_arrival_candidates; \
DELETE FROM loan_participants; \
DELETE FROM loan_lifecycle_state; \
DELETE FROM loan_lifecycle_violation; \
DELETE FROM rental_rights; \
DELETE FROM user_vaults; \
DELETE FROM notifications; \
DELETE FROM swap_to_repay_intents; \
DELETE FROM grace_sale_orders; \
DELETE FROM grace_sale_relay; \
DELETE FROM position_side_moves; \
DELETE FROM loan_reconcile_quarantine; \
DELETE FROM loans; \
DELETE FROM offers; \
DELETE FROM oracle_snapshot_state; \
DELETE FROM liquidity_confidence; \
DELETE FROM recycle_day_pool; \
DELETE FROM recycle_series_events; \
DELETE FROM recycle_series_state; \
DELETE FROM recycle_prelaunch; \
DELETE FROM recycle_chain_reported; \
DELETE FROM recycle_backing_snapshot; \
DELETE FROM reward_loop_events; \
DELETE FROM reward_loop_day; \
DELETE FROM reward_day_user; \
DELETE FROM reward_retention; \
DELETE FROM reward_loop_totals; \
DELETE FROM prepay_listings; \
DELETE FROM prepay_listing_match_breadcrumbs; \
DELETE FROM keeper_commitment_reconciled; \
DELETE FROM market_summary; \
DELETE FROM protocol_config; \
DELETE FROM grace_schedules; \
DELETE FROM webhook_deliveries; \
DELETE FROM prenotify_pass; \
DELETE FROM period_reminder_sent; \
DELETE FROM keeper_step_status; \
DELETE FROM push_rail_status; \
DELETE FROM signed_request_use; \
DELETE FROM safety_step_queue; \
DELETE FROM safety_relayer_status; \
DELETE FROM keeper_pass_posture; \
DELETE FROM view_links; \
DELETE FROM protected_lock_requests; \
DELETE FROM protected_lock_readiness; \
DELETE FROM alert_channel_changes; \
DELETE FROM vault_outflow_alert_cursor; \
DELETE FROM wallet_delegation_watch; \
DELETE FROM vault_code_alert_cursor; \
DELETE FROM vault_code_proposal; \
DELETE FROM vault_code_alert_sent; \
DELETE FROM asset_ranking; \
DELETE FROM asset_ranking_run; \
DELETE FROM indexer_deployment; \
DELETE FROM indexer_chain_anchor; \
DELETE FROM pending_activity_events; \
DELETE FROM pending_activity_window; \
DELETE FROM indexer_cursor"
```

`pending_activity_events` and `pending_activity_window` (#3411 part 2) are the
pending lane: the events the last caught-up pass found ABOVE the chain's safe
block, and what that read covered. Nothing is born there, and every caught-up
pass replaces both, so a cleared lane comes back on the first pass that
catches up. Left in place it would list events from before the incident as
pending until it went stale.

`indexer_chain_anchor` (#3411) is the reorg guard's record of the block the
scan cursor last advanced to and that block's hash. It goes with the cursor:
left behind, it would name a block the replay has not reached, and the replay
anchors again each time it advances.

`indexer_deployment` (#1566, Codex #2545 r1) records, per chain, the Diamond
the rows were indexed from; the replay's first pass re-adopts the bundle's
Diamond and — with the row gone — resets nothing, which is right: the tables
above are already empty. Leaving it would be wrong only in the other
direction (a row naming a Diamond the bundle no longer does would trigger a
reset of tables the replay is already filling).

`push_rail_status` (#2667) is not chain data either: it is the keeper's
Push rail readiness, which the keeper republishes on every watcher run.
Nothing reads it any more, and a restored row would describe a
configuration the keeper may no longer have, so clear it.

`signed_request_use` (#2753) is the agent's record of which signed alert
requests it has already accepted, each row kept about eleven minutes. An
archived copy is always expired, so there is nothing to restore. Clearing it
has one stated cost: a request a wallet signed in the last eleven minutes
before the clear could be presented once more until its signature ages out.
Every such request is one its wallet did sign, for the action it names, and
the agent's per-IP write limit still applies.

`safety_step_queue` (#4201) holds the signed safety steps the agent queued
for the fee relayer, and `safety_relayer_status` the relayer's display copy.
A queued message carries a deadline at most an hour ahead, so an archived copy
is always expired, and the relayer rewrites its display copy on every run.
Clearing them has one stated cost: a message queued in the hour before the
clear and not yet sent is dropped, and the app reads it back as not queued.
The holder can sign it again or send the step directly.

`keeper_pass_posture` (#4584) holds whether each keeper pass judged its
switch on, rewritten by the keeper on every run of the pass. Clearing it has
one stated cost: the app reads each runner as unknown until that pass next
runs.

`safety_relayer_send`, the relayer's spend ledger in the keeper's private
database, is cleared with the queue it settles, so no send is left without its
row. Its one stated cost: the day's spend and each signer's count start again
from zero, so on the day of a restore the relayer may spend up to one more
day's limit. The per-send cap and the kept balance still hold. The operator's
`safety_relayer_limits` is not cleared; it is set by hand per network and
Diamond (KeeperMachine.md, "The fee relayer") and no Worker writes it.

`view_links` (#4207) holds the owners' read-only access links. It is
deliberately not archived, so a restore never brings back a link its owner
withdrew. Clearing it has one stated cost: every link stops opening, and an
owner who wants one again makes a new link and shares it.

`protected_lock_requests` (#3088) holds the Telegram `LOCK` requests the
agent recorded for the keeper. The keeper acts on a request within an hour
or answers it as expired, and drops one older than a day without a message,
so an archived copy holds nothing it would still act on. The keeper keeps its
progress on each row (`handled_at`), not in a cursor of its own, so a cleared
table cannot leave new requests below a stale position. Clearing it has one
stated cost: a `LOCK` sent in the last minute or so before the clear, not yet
handled, is lost, and the owner gets no answer for it; the owner can send it
again or lock from the app.

`asset_ranking` and `asset_ranking_run` (#3446) hold the public market-cap
rankings the app's asset trust tiers read, and the keeper's record of each
day's fetch. Nothing in them is born here: with the run record empty, every
source and chain is due, and the keeper's `assetRankings` pass refetches them
on its next hourly run (it must be armed). Until then the app shows no tier,
and its own-risk warning, for every asset. Keeping a restored copy would show
tiers no fetch has checked.

`alert_channel_changes` (#3246) holds the pending removals of a Telegram
alert chat under protected mode. Clearing it only cancels a pending change,
which keeps the chat linked now: the safe direction, since the change it
cancels is the one that could silence a protected account's alerts. Its
stated cost: an owner whose unlink or chat move was pending must ask again,
and is not told that the earlier request was dropped.

`vault_outflow_alert_cursor` and `wallet_delegation_watch` (#3434) are the
agent's owner-alert state. Clearing the cursor makes the vault-outflow alert
pass start again at the newest stored movement, so nothing restored is
announced twice and nothing older than the restore is announced at all.
Clearing the delegation record makes the watch read every wallet's code
again: a wallet still delegated is told once more, never missed.

`vault_code_alert_cursor`, `vault_code_proposal` and `vault_code_alert_sent`
(#3422) are the vault code change alerts' state. Cleared, the pass reads the
registry's stored events again from the first and rebuilds the changes from
them; it announces only what is still ahead (a proposal before it can take
effect, a withdrawal or guardian step under 7 days old). Its stated cost: an
owner already told of a change still ahead is told once more.

`period_reminder_sent` names, per loan, the period end an interest reminder was
last sent for. Its stated cost when cleared: a reminder already sent for the
period under way goes out once more.

**Telegram links are no longer in this database (#1722).** Since migration
`0091` the agent keeps every Telegram link, pending alert-chat change and
`LOCK` request in its own Durable Object (`TelegramState`), and the shared
copies above (`telegram_links`, `alert_channel_changes`,
`protected_lock_requests` and `user_thresholds.tg_chat_id`) are empty until a
later migration drops them. Nothing in this runbook restores that state: it is
recovered through the Durable Object storage's own point-in-time restore (30
days), described in `apps/agent/README.md`. One step follows from it: an
archive taken BEFORE `0091` still carries the old copies, and importing one
puts chat ids back where the keeper's old code reads them. After importing
such an archive, run the four statements of
`apps/indexer/migrations/0091_telegram_state_moved.sql` again against the
shared database, so no chat the owner has since removed receives an alert.

`protected_lock_readiness` (#3088) is the keeper's heartbeat for the
Telegram `LOCK` step: it says, per chain, when a keeper able to sign last
worked the requests, and the agent records a `LOCK` only while that is
recent. Like `push_rail_status`, the keeper rewrites it every run, so
clearing it costs at most a minute in which the agent tells an owner to lock
from the app instead. Keeping it would let a restored row promise a lock that
no keeper may now make.

What the pre-notify lane has examined in its current pass (#2230) lives on
the `loans` rows themselves, in the `prenotify_examined_*` columns, so
clearing `loans` clears it too. The pass in progress and when it began are
recorded per chain in `prenotify_pass` (with whether it has finished),
cleared above with the rest. The
replay rebuilds every row unexamined, and with no pass record the lane
begins a new pass that looks at every loan again. That prefers duplicated
work to stepping over a loan, which is the direction this failure must take.
It is a property of the restarted pass, not a guarantee about the reminders:
if the lane has more due loans than one run can examine, the pass may not
reach a loan close to its own deadline before that loan leaves the
notification window. The single statement of what a pass does and does not
promise is in `docs/FunctionalSpecs/Alpha02ConnectedApp.md` under the
reminder-run bullets; this note does not restate it.

What the #1481 audit added to the shared command, and what each costs:

- **`prepay_listings`** comes back from the replay's `PrepayListing*`
  events. Those handlers also publish the listing to OpenSea, and a replay
  walks listings that have since been cancelled, replaced or settled. The
  publish therefore goes out only while the order is still the loan's live
  listing at the chain head (`getPrepayListingOrderHash`), so the replay
  publishes nothing stale; the live ones are published again, which OpenSea
  de-duplicates by order hash.
- **`prepay_listing_match_breadcrumbs`** (moved here by #2757) comes back
  from the replay's `PrepayListingMatched` events, its only writer since the
  app's unauthenticated two-step POST was retired. Nothing in it was created
  off chain, so nothing is archived or lost.
- **The five `reward_*` tables** are the reward loop-closure ledger, a fold
  of reward events in chain order, with days taken from block timestamps.
  On its first pass the ledger's one-time backfill from `activity_events`
  finds that table empty (it was cleared too) and marks itself done, and the
  replay then applies every event in order. That is exact for a Diamond that
  emitted `VaultVpfiDebited` from its first vault debit, which every fresh
  deploy does. On an older Diamond whose early unstakes emitted only
  `VPFIWithdrawnFromVault`, the rebuilt ledger would leave those early
  debits out and read retention higher than it was.
- **`keeper_commitment_reconciled`** comes back from the
  `CommitmentRemitEligibilityReconciled` events with nothing consumed; the
  keeper consumes each again after one on-chain read, and sends nothing a
  day already sent.
- **`market_summary`** is rebuilt from `offers` and the imported
  `signed_offers`: with `indexer_cursor` cleared, the summary sweep has no
  watermark and recomputes every market on its first pass. Left in place,
  a row for a market with no offers behind it would never be recomputed.
- **`protocol_config`** is re-read from the chain on the next scan; a kept
  row could feed the reminder sweep an old grace schedule or pause log.
- **`grace_schedules`** (each loan's own grace periods, by number) is written
  again from the chain's events; a kept row could give a loan another
  Diamond's grace.
- **`webhook_deliveries`** only de-duplicates webhook hints; an empty table
  costs a duplicate forward.
- **`keeper_runner_lease`** lives in the keeper's private database since
  #1722, so the keeper command above clears it, not this one. It expires by
  itself within ten minutes; it is cleared while the keeper is stopped so a
  stale lease cannot hold the restored keeper off. The old copy in the shared
  database is no longer read by any keeper and is left alone until its drop
  migration.

Clearing the tables is not optional, and resetting only the cursor
is NOT equivalent: the replay handlers upsert by key and **never
delete a row for which no chain event exists**. Against a tampered
database, a cursor-only reset replays real history over the top of
fabricated rows and leaves every attacker-added offer or loan
standing after the runbook declares the index healthy (#1450 r30).
Empty tables are what make "re-derive from chain" an
integrity-restoring operation rather than a merge with the
attacker's writes. (`loan_participants` is replay-derived —
append-only `INSERT OR IGNORE` chain history. `swap_to_repay_intents`
likewise: its only writers are the `SwapToRepayIntent*` handlers in
`chainIndexer.ts` — verified repo-wide, no HTTP or keeper/agent
writes — so a fabricated pending intent would otherwise survive
replay as a visible user action. #1450 r31/r32.
`loan_reconcile_quarantine` likewise, and it fails in the more
alarming direction: each row says "do not act on this loan, we could
not confirm it", so a fabricated entry is a silent suppression — it
withholds a real borrower's due-date and grace reminders with nothing
on any surface to show why. The reconciliation pass rewrites the
table from the chain as it examines rows, so clearing it costs at
most one rotation's worth of re-marking. #2212.
`loan_orphans` is deliberately NOT in this command: the replay cannot
recreate a withdrawn row, so it is restored from the archive in §4
instead. #2197.)

**`notifications` is cleared with its producer state, and the loss
boundary is stated honestly** (#1450 r33). The table has THREE
producer classes, and "the replay regenerates it" is true of only
one: chain-event rows come back from the block-zero replay; the
keeper's HF-band rows come back only as *current-state* rows, and
only because `hf_band_state` is cleared in the same step — with
the state emptied, every loan reads as previously-healthy and the
keeper's first tick re-derives one fresh notification per
currently-degraded loan (day-bucketed dedup bounds this; it is
re-derivation, not a bug). Historical band crossings and
already-past calendar reminders do NOT regenerate — no chain event
encodes them. That loss is accepted under the inbox's
indexed-hints-only discipline (rows deep-link and re-verify; the
chain stays authoritative — see `0038_notifications.sql`), because
the alternative in a tampering recovery is preserving rows the
attacker may have written. Clearing `notifications` while LEAVING
`hf_band_state` would be the worst combination: the state says
"already notified" about rows that no longer exist, and current
degradations go silent.

**Two databases, so two commands, and the ORDER is the safeguard**
(#2450). `hf_band_state` is keeper-private now and lives in
`vaipakam-keeper-db`; D1 cannot clear tables in two databases in one
command, so the pair is no longer atomic. Clear the private state FIRST,
as the fences above do. If the shared command then fails, the state is
empty while the inbox rows remain — the keeper's next tick re-derives one
row per degraded loan and the day-bucket dedup absorbs it, the benign
direction. The reverse order, interrupted, leaves exactly the worst
combination above. Re-run whichever command did not complete before
moving on.

**These two commands are complete, and a check keeps them so** (#1481).
`apps/indexer/scripts/check-table-classification.mjs` (run by the
indexer's `typecheck`) finds every table any Worker writes and refuses a
tree where one has no decided treatment, where a replay-derived table is
missing from the command for the database it lives in, where a command
clears a table that is not replay-derived, or where §4's list, the
nightly archive or the restore converter disagrees with the
classification. The tables a user creates off chain are never in these
commands: `signed_offers` is imported in §4 and only its
chain-maintained part is left to the replay.

**Only now re-arm the indexer's ingest — BOTH of its writers.** The cursor
reset above is exactly the precondition §1 step 9 held them back for.
Restore `"triggers": { "crons": ["* * * * *"] }` in
`apps/indexer/wrangler.jsonc`, restore whichever webhook path you closed in
step 9 (`CHAIN_INGEST_VIA_DO` back to `"true"`, and/or attach the custom
domain, and/or unpause the Alchemy webhooks), then redeploy that Worker
alone. Re-arming either one before the reset would have had it write from
whatever cursor it found and then be reset out from under itself
mid-write — and restoring only the cron while leaving the webhook path open
would have let the DO keep writing throughout §§4–6 regardless.

The keeper's and agent's schedules stay off through this section; they are
§7a, after the smoke test.

```bash
# Watch the catch-up:
wrangler tail vaipakam-indexer
```

Expect a multi-hour catch-up depending on chain history depth.
During catch-up the frontend renders the offer-book from the in-
browser `lib/logIndex.ts` fallback path — degraded UX, no data loss.

When the indexer cursor reaches `latest - 100` blocks, the
`/offers/stats` endpoint's `indexer.lastBlock` reads current, and
the frontend silently switches back to the cached fast path.

---

## 7. Smoke test before re-pointing production

1. Run `pnpm --filter @vaipakam/indexer check-event-coverage` to
   confirm the indexer's event-handling surface hasn't drifted.
2. On a testnet chain, create an offer, accept it, repay it. Confirm
   the full lifecycle lands in the restored D1 + the frontend
   renders each step.
3. Confirm the legal-hold register's audit trail is intact — pick a
   random hold from the archive's `diag_legal_hold_audit` and
   confirm the chain of `action_type` + `created_at` entries is
   present and ordered.

(The backup Worker is deliberately NOT smoke-tested here — it does not
exist yet. It is deployed and exercised in §7b, for the reason given
there.)

4. Update DNS / frontend env vars to point at the new Worker
   subdomains. Take a final on-chain snapshot of total offers /
   loans counts before the cut-over so any post-restore drift is
   detectable.

---

## 7a. Re-arm the keeper and agent — schedules first, then the flags

Everything up to here has run with `apps/agent` deployed but never
scheduled (§1 step 9), and with no keeper running anywhere. This is where
that ends. The order below is the point of the section: it moves from passes
that only read, to passes that message users, to passes that sign
transactions — so a mistake is caught at the cheapest stage. The keeper is
restored on its machine in step 3; its Worker keeps `"crons": []` for good
(#2569).

1. **Restore the AGENT's schedule and redeploy** — not the keeper's; see the
   note below, and step 3 for the keeper. (This step said "both schedules"
   until #1450 r26, contradicting its own body and the note inside it.) Put
   `"triggers": { "crons": ["* * * * *"] }` back in
   `apps/agent/wrangler.jsonc` and deploy the **agent** — its notification
   and retention passes read and message only. Expect the first tick within
   a minute.

   > **The keeper's tick is NOT read-only, so the keeper is not started
   > here.** `runDailyOracleSnapshot` checks only that `KEEPER_PRIVATE_KEY`
   > is present and then calls `writeContract` — it does **not** consult
   > `KEEPER_ENABLED`. Starting the keeper therefore arms a
   > transaction-signing pass immediately, from a key this restore has just
   > put back, before anything has verified the signing configuration. If
   > it starts during 00:00–00:09 UTC with no current-day
   > `oracle_snapshot_state` row, it broadcasts on the first tick. Treating
   > the keeper tick as "reads and alerts only" was wrong — that is true of
   > its *other* passes, not of this one. The keeper is started in step 3,
   > on its machine, together with the signing configuration that implies;
   > its Worker has no schedule to restore (#2569). Gating that pass behind
   > `isKeeperEnabled` like every other signing pass was tracked as #1466
   > and has been **declined** (owner decision 2026-08-03): the snapshot is
   > a public good rather than an autonomous risk-taking action — anyone may
   > call `captureDailyPriceSnapshot` permissionlessly — and gating it would
   > leave holes in the price series whenever the keeper is disabled for an
   > unrelated reason. So the behaviour above is permanent, not pending a
   > fix. To make a window genuinely write-free, stop the machine's service
   > (`KeeperMachine.md` §6).

2. **Watch one full agent tick before going further.**

   ```bash
   wrangler tail vaipakam-agent
   ```

   A first tick that throws on a missing table or an empty binding means
   something in §§4–6 did not land; fix that before arming anything that
   signs. The agent's notification passes send real user messages from
   this moment — if the restore is long enough that state has gone stale,
   expect a burst.

   Then set back the agent's four arming switches that were on per the
   record from §1 step 6e, one at a time.

3. **Only then restore the keeper — on the machine, disarmed first, armed
   last**, from the offline record captured in §1 step 6f.

   > **Since #2569 the keeper's ticks run on the always-on machine**
   > ([`KeeperMachine.md`](KeeperMachine.md)), and the Worker's `scheduled`
   > handler declines every invocation it gets. So NOTHING in this restore
   > restores a keeper cron: `"crons": []` stays committed and deployed, and
   > the Worker is deployed at all only because its deploy is the private
   > database's one migration applier (`apps/keeper/scripts/deploy-keeper.mjs`).
   > Earlier revisions of this step carried a two-branch procedure (a #1896
   > hold, then a schedule restore with cron-slot bookkeeping, a propagation
   > window and `wrangler tail`); every one of those actions would now either
   > do nothing or spend a trigger slot on a Worker that declines the tick.
   > `CloudflareCronSlots.md` lists no keeper row and holds no reservation
   > for it (#2570); the restore leaves it that way and recreates nothing.

   Before anything: confirm the keeper EOA is the address you expect and is
   funded on every chain it submits from.

   **A. Deploy the Worker — as the applier, nothing more.**

   ```bash
   ( cd apps/keeper && pnpm run deploy )
   ```

   It applies `apps/keeper/migrations/` to `vaipakam-keeper-db` (§1 step 7
   may already have; the apply is idempotent), verifies every file is
   recorded, checks the cutover verdict — which PASSES on a restore without a
   record, because the restored shared copies of the five moved tables are
   empty (§1 step 3) — verifies the shared schema, and publishes with an
   empty schedule. The deploy token needs D1 Edit for that apply. Confirm no
   schedule was carried:

   ```bash
   # UNQUOTED heredoc delimiter — `<<'HDR'` would suppress expansion and send
   # curl the literal string `$CF_API_TOKEN` as the bearer token (#1450 r21).
   # `-K -` keeps the token out of the process's argv either way.
   read -rsp 'Cloudflare API token: ' CF_API_TOKEN; echo
   curl -sS --fail-with-body -X GET -K - <<HDR \
     "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts/vaipakam-keeper/schedules" | jq '.result'
   header = "Authorization: Bearer $CF_API_TOKEN"
   HDR
   unset CF_API_TOKEN
   ```

   An **empty `result.schedules` ARRAY** is the pass condition (that endpoint
   always returns `result` as an object, `{"schedules": []}` when nothing is
   armed). A non-empty one means a schedule was restored by hand: the Worker
   declines each tick it gets, but a trigger slot is spent and a second
   runner is one config edit away — remove it from *Settings → Trigger
   Events*.

   The Worker's own `KEEPER_ENABLED`, `REWARD_*`, `GRACE_DEFAULT_ENABLED`
   and `KEEPER_PRIVATE_KEY` bindings drive NO pass any more. Leave them as §1
   step 6 restored them; they are not what step 4 confirms.

   **B. The machine, with every flag off — and pointed at the NEW account.**
   If the machine survived (a Cloudflare-side restore), `/etc/vaipakam/keeper.env`
   still holds the keeper's secrets, RPC URLs, knobs and flags. If it was
   rebuilt, install it per `KeeperMachine.md` §3 and fill the env file per §4
   from the offline record. Either way, BEFORE starting, set
   `KEEPER_ENABLED=false` and every per-pass flag (`REWARD_REMIT_ENABLED`,
   `REWARD_REMIT_ACK_ENABLED`, `REWARD_COMMIT_ENABLED`,
   `REWARD_SANCTIONS_KEEPER_ENABLED`, `REWARD_HORIZON_HEARTBEAT_ENABLED`,
   `REWARD_DAY_CLOSE_ENABLED`, `GRACE_DEFAULT_ENABLED`,
   `GRACE_SETTLE_IN_KIND_ENABLED`,
   `PERIODIC_SETTLE_ENABLED`, `HELD_RECOMMIT_ENABLED`,
   `BASKET_MATCH_ENABLED`, `BASKET_SERVICING_ENABLED`, `BASKET_SLOT_FILL_ENABLED`,
   `MATCH_BUNDLE_ENABLED`, `AUTO_EXTEND_ENABLED`,
   `REWARD_CLOSE_OUT_ENABLED`, `REWARD_ZEROED_DAY_ENABLED`,
   `REWARD_DELIVERY_CONFLICT_ENABLED`, `REWARD_RETURN_TRANSPORT_ENABLED`,
   `REWARD_REMAINDER_RETURN_ENABLED`, `REWARD_ENTRY_SETTLE_ENABLED`,
   `PROTOCOL_UPKEEP_ENABLED`, `PREPAY_AUTO_LIST_ENABLED`,
   `GRACE_SALE_ENABLED`, `PROTECTED_ACCOUNT_ENABLED`,
   `PROTECTED_LOCK_ENABLED`, `PROTECTED_ALERTS_ENABLED`,
   `STANDIN_REFRESH_ENABLED`, `POSITION_UPKEEP_ENABLED`,
   `REWARD_STAGING_UPKEEP_ENABLED`, `REWARD_STAGING_UNWIND_ENABLED`,
   `EXPIRED_TEARDOWN_ENABLED`, `VAULT_BEACON_UPKEEP_ENABLED`,
   `KEEPER_FEE_BALANCE_ALERT_ENABLED`, `OPS_STATUS_ENABLED`,
   `SANCTIONS_FRESHNESS_ALERT_ENABLED`, `PRICE_CHANGE_DUE_ALERT_ENABLED`,
   `PRICE_CHECKPOINT_ENABLED`,
   `RATE_RECORD_ENABLED`,
   `RATE_REFERENCE_UPDATE_ENABLED`, `SEQUENCER_RECORD_ENABLED`,
   `CROSS_CHECK_READING_ENABLED`, `EXIT_RUNNER_ENABLED`,
   `STANDING_TOPUP_ENABLED`, `STANDING_PAYMENTS_ENABLED`,
   `FALLBACK_END_ENABLED`, `FALLBACK_FINISH_ENABLED`, `PARKED_RELEASE_ENABLED`, `PRICE_SILENCE_ENABLED`, `PAUSE_RECORD_ENABLED`, `PRICE_DAY_FILL_ENABLED`,
   `AUTOMATION_NOTICE_ENABLED`, `TERMS_ALERT_ENABLED`,
   `ASSET_RANKINGS_ENABLED`, `MARKET_DATA_COINGECKO_ENABLED`,
   `MARKET_DATA_COINPAPRIKA_ENABLED`, `MARKET_DATA_DEFILLAMA_ENABLED`,
   `LIQUIDITY_TIER_ENABLED`, `LIQUIDITY_TIER_ALERT_ENABLED`,
   `CONFIDENCE_NO_VERDICT_ALERT_ENABLED`,
   `PREPAY_SALE_SANCTIONS_SYNC_ENABLED`, `TIER_PUSH_RETRY_ENABLED`,
   `TIER_EXCLUSION_REFRESH_ENABLED`, `REWARD_INDEX_COMPACT_ENABLED`,
   `SANCTIONS_FLAG_REFRESH_ENABLED`, `PLEDGE_SHORT_ALERT_ENABLED`,
   `PLEDGE_COUNT_ENABLED`, `CLAIM_RUN_ENABLED`,
   `CONFIDENCE_READING_ENABLED`,
   `SENDER_POOL_ENABLED`, `DISCOUNT_PATH_CHAIN_IDS`) empty — by editing the
   file (`sudo -e /etc/vaipakam/keeper.env`), never by assuming what it
   held.
   Never paste a value from that file anywhere.

   The machine reaches BOTH databases over the D1 HTTP API, and a fresh
   account changes every coordinate it uses, in two places that a surviving
   machine still carries from the lost account:

   - **The env file's three D1 settings** name the shared database:
     `CLOUDFLARE_ACCOUNT_ID` (the new account), `D1_DATABASE_ID` (the new
     `vaipakam-warm` uuid from §1 step 3) and `CLOUDFLARE_D1_API_TOKEN` (a
     token minted in the new account with D1 Edit on both databases). Set all
     three in the same edit as the flags. A surviving machine still holds the
     old account's values, and the old token is dead with the account.
     A machine that reaches the databases through the keeper's own database
     service has `KEEPER_DB_SERVICE_URL` and `KEEPER_DB_SERVICE_TOKEN` set
     instead. Publish that service in the new account first, with a new token
     for each program (`apps/keeper-db/README.md`), then set both.
   - **The private database's id is NOT in the env file.** The build pins it
     from `PRIVATE_DATABASES` in `apps/indexer/scripts/lib/d1-workers.mjs`
     (`apps/keeper/host/hostEnv.ts` binds `KEEPER_DB` from that pin, never
     from a host setting), so the machine reaches the new `vaipakam-keeper-db`
     only once it runs a build carrying §1 step 5's recovery commit — the new
     pin, the wrangler ids and `SUCCESSOR.id`. The machine deploys only
     bundles CI built and attested from `main` (`KeeperMachine.md` §1), so
     an unmerged recovery branch cannot reach it. Get the commit onto the
     machine BEFORE the service starts: merge it to `main`, wait for the
     `keeper host release` workflow run of that merge to finish, then run
     `sudo systemctl start vaipakam-keeper-update.service` once. The update
     service reports the installed commit in its log (`journalctl -u
     vaipakam-keeper-update`) — confirm it is the recovery one. If it logs
     `waiting for CI to publish the keeper build`, the workflow has not
     published yet; run the update service again once it has.

   A machine started with either place still pointing at the lost account
   does not fail loudly: the shared reads go to an account or database that
   no longer exists, and the private reads to a uuid that exists nowhere, so
   every tick declines, naming an unread migration record or an unread
   indexer record, for as long as it runs. Step C's first good tick is what
   confirms the retarget took; a decline that names an unread record after
   step A has applied the migrations means one of the two places above still
   carries the old account. A build that reads `KEEPER_DB` also declines
   every tick, naming the missing migration, until step A has applied it —
   that is the gate working, not a fault.

   **C. Start disarmed and validate** — `KeeperMachine.md` §5 step 1:

   ```bash
   sudo systemctl enable --now vaipakam-keeper
   journalctl -u vaipakam-keeper -f
   ```

   Count a tick as good only if its `[keeper] chains resolved: …` line names
   exactly the chains served, no pass logged an error, and there is no `tick
   declined`, skipped-minute or `not launched … still in flight` line. A
   tick that takes the lease logs `runner "host:…" acquired the one-runner
   lease`; one that renews its own lease prints nothing about it (KeeperMachine
   §6, "Apply an env-file change"). A `holds the one-runner lease` decline means another runner is live — stop and find
   it before anything else. Cover a full 15-minute cycle (`preGraceWatcher`)
   and the 00:00–00:09 UTC window (`dailyOracleSnapshot`); neither checks
   `KEEPER_ENABLED`, so both run disarmed — and the snapshot SIGNS, from the
   restored key, which is why the key and funding check above comes first.

   **D. Confirm the flags from a tick** — step 4 below, with
   `KEEPER_ENABLED` at `false` ON PURPOSE.

   **E. Arm — the earliest safe point, and only with the owner's OK** —
   `KeeperMachine.md` §5 steps 2–3. Set `KEEPER_ENABLED=true` in the env
   file, `sudo systemctl try-restart vaipakam-keeper`, and cover at least one
   full 5-minute cycle of the gated passes. Then the per-pass flags that were
   on per the offline record, ONE AT A TIME, each validated on its own
   cadence. Rollback at any point: `KEEPER_ENABLED=false` and restart, or
   `sudo systemctl stop vaipakam-keeper` (§6). Nothing on the Cloudflare side
   changes in either direction.

   `REWARD_REMIT_ENABLED` and `REWARD_REMIT_ACK_ENABLED` have two further prerequisites, and on a
   NON-compromise restore **both are normally already satisfied** — so
   VERIFY them rather than assuming they need rebuilding:

   - **The remit-ack tables.** They are keeper-private since #2450 and
     come from the keeper's own `apps/keeper/migrations/0001_keeper_state.sql`
     (the shared `0044_keeper_remit_ack.sql` still exists, and still applies
     to `vaipakam-warm`, but the keeper no longer reads that copy). §1 step 7
     and step A above apply the private one. Confirm it from `apps/keeper/`:
     `wrangler d1 migrations list vaipakam-keeper-db --remote`.
   - **The on-chain authority.** Two of them, and they are not the same —
     this is the part that is easy to get wrong. `remitRewardBudget`
     authorises through `_checkRemitter`, which accepts `ADMIN_ROLE` **or**
     Base's configured `rewardRemittanceKeeper`, and **never consults
     `KEEPER_ROLE`**. So confirming `KEEPER_ROLE` on every mirror — correct
     for the commitment and tier-update duties — says *nothing* about
     whether remittance will work. Enable the flag on that evidence and
     every Base send fails while the pass logs as skipped. Read back
     **`getRewardRemittanceKeeper()` on Base** as well, and confirm it is
     the EOA you expect. Both authorities live on chain and survive losing
     the Cloudflare account entirely.

   Reauthorisation is only needed where the keeper key was actually
   **rotated** — the compromise branch in §1 step 6, not a lockout. An
   earlier revision claimed neither prerequisite survived a restore, which
   would have left remittance switched off indefinitely while it was ready;
   a later revision then deleted this block wholesale while correcting a
   different error in the same step.

4. **Confirm the flags from a tick.** Nothing can read a flag's value back
   — on the Worker they were write-only secrets, and on the machine the env
   file is root-only and must never be echoed — so **the tick is the
   authoritative check**: since #1475 every gated pass emits exactly one
   line per tick naming its state, whichever way its gate goes.

   ```bash
   journalctl -u vaipakam-keeper -f
   # Wait for one tick.
   ```

   **One tick resolves every flag.** Every *gated* pass emits exactly one
   line per tick, and the skip line names each binding that stopped it:

   - Armed and running: `[keeper] <pass> start`.
   - Stopped: `[keeper] <pass> skipped: <BINDING> <what is wrong>`, one clause
     per blocker, separated by `; `. For example:

     ```
     [keeper] rewardBudgetRemit start
     [keeper] commitmentReport skipped: REWARD_COMMIT_ENABLED wrong case — these flags require lowercase `true`
     [keeper] remitAck skipped: KEEPER_ENABLED unset; KEEPER_PRIVATE_KEY unset
     ```

   **No value is ever printed — only the form of the state**: `unset`,
   `empty`, `off (explicitly disabled)`, `wrong case`,
   `has surrounding whitespace`, or `unrecognised (N chars)`. The signing
   key adds `malformed (N chars, expected 66)`, `malformed (not
   hexadecimal)` and `malformed (not a valid signing key)` — that last one is
   a value of the right length and alphabet that is still not a scalar on
   the curve, which only attempting to build the account can determine.
   Malformed is the one to expect during a restore: a key that is present
   but unusable used to satisfy the gate, so every pass announced `start`
   and then produced nothing. Echoing a value would copy a credential into
   the journal at the moment it is likeliest to be wrong, which is exactly
   how a pasted credential arrives; the character count still tells you
   whether you are looking at a four-letter typo or something long that does
   not belong there.

   `off (explicitly disabled)` is a STATE, not a fault: setting a flag to
   `false` is the documented way to disable a pass, and during step 3C–D
   every gated pass reports `KEEPER_ENABLED off (explicitly disabled)` ON
   PURPOSE. "Fixing" those lines arms the fund-moving passes before the
   disarmed validation has finished — leave `KEEPER_ENABLED` alone until
   step 3E. Every OTHER named blocker is worth repairing now.

   **Every blocker appears on the one line.** If three settings are wrong,
   one line names all three — you are never fixing one and waiting a tick to
   discover the next.

   The gated passes are every pass in `KEEPER_PASSES`
   (`apps/keeper/src/passSchedule.ts`) whose run calls `passIsArmed`. Today
   that is `matcher`, `liquidator`, `autoLifecycle`, `graceDefault`,
   `periodicSettle`, `rewardBudgetRemit`, `remitAck`, `commitmentReport` and
   `rewardSanctionsHold`.
   This list is the one place the set is written down; every other step here says "every
   gated pass" rather than counting them, because a count goes stale the day
   a pass is added (#2497 r1). `watcher`, `dailyOracleSnapshot` and
   `preGraceWatcher` have no binding of their own, and `liquidityConfidence`
   always runs and consults the gate only to decide whether to submit —
   **absent lines from those four are normal**, not a failed tick.

   **Repairing a named setting.** On the machine every flag, secret and knob
   is one line in `/etc/vaipakam/keeper.env`, read when the process starts:

   ```bash
   sudo -e /etc/vaipakam/keeper.env        # fix the named line; never paste the value elsewhere
   sudo systemctl try-restart vaipakam-keeper  # the tick in flight finishes first
   ```

   Then watch another tick. There is no `wrangler secret put` and no
   Secrets Store step here: those write the Worker's bindings, which drive no
   pass since #2569, so a repair made there looks successful and changes
   nothing a tick reports. (`KEEPER_PRIVATE_KEY unset` on the machine has one
   cause — the line is empty or missing — unlike the Worker, where a failed
   store lookup produced the same line for a tick.)

   Do not conclude the restore is complete until one tick has produced a
   line from **every gated pass** (the list above), and every line reads the
   way you intended. The other four emit nothing by design — waiting for
   them would be waiting forever.

   **The two guards do not parse alike**, which is a trap worth knowing
   before you eyeball the output:

   | | accepts | rejects |
   |---|---|---|
   | `KEEPER_ENABLED` (`isKeeperEnabled`) | `true` / `1`, **case-insensitive** — `True` and `TRUE` are on | anything else, **and** it returns false whenever `KEEPER_PRIVATE_KEY` is unset, regardless of the flag |
   | every per-pass flag (`passIsArmed`) | exactly `true` or `1`, **case-SENSITIVE** | `True`, `TRUE`, and anything with surrounding whitespace |

   So `KEEPER_ENABLED=True` works while `REWARD_REMIT_ENABLED=True` is off —
   **off but reported**, not silently so. That is the whole point of the
   diagnostic above: the tick says `REWARD_REMIT_ENABLED wrong case — these
   flags require lowercase \`true\``, naming the asymmetry rather than
   leaving you to deduce it. (It WAS silent until #1475; if you are working
   from memory of the old behaviour, that is the change.) Use lowercase
   `true` for every flag and the asymmetry never arises.

   Only after that is the journal useful as positive confirmation: watch for
   a pass you expect to have work to do. Arming is step 3E, and its gate is
   the disarmed validation in 3C and this step; nothing printed here is a
   command to run before then.

   If `PUSH_CHANNEL_PK` was rotated, confirm a `[push] sent channel=…` line
   from the keeper too (`docs/ops/IncidentRunbook.md`, Push-rotation step 6).

---

## 7b. LAST: activate the backup writer

Only now — after §§4–5 have restored D1 and R2, and §7's smoke test says
the stack is real — deploy `ops/offchain-data-warm`:

```bash
( cd ops/offchain-data-warm && npm ci && npm run deploy )
```

**Why it is last, and not with the other Workers.** Its cron fires at
03:17 UTC. Deployed at the start of a restore, it will happily write a
validly encrypted, correctly checksummed archive **of the freshly-migrated
empty account** into the same B2 bucket the restore reads from — and §2's
"pick the newest manifest" step would then select that object. An operator
part-way through a multi-hour restore could restore nothing over nothing
and see every checksum pass.

Nothing distinguishes that empty archive from a real one by inspection:
same encryption, same manifest shape, a later timestamp. The only defence
is not creating it, which is why this step sits here rather than beside
the deploys that logically resemble it.

Then exercise it once, immediately — this is the smoke test deliberately
left out of §7, since the Worker did not exist at that point:

```bash
wrangler tail vaipakam-offchain-data-warm
# Trigger the cron manually from the CF dashboard's "Trigger" button.
```

The run should produce a fresh archive plus a green Telegram alert. It is
safe to trigger here precisely because §§4–5 have already restored the
data — the archive it writes is of the RESTORED account, not an empty one.

### Finally, reconcile the cron-slot authority

§6 makes the authority's keeper edit but explicitly defers the
account-versus-file confirmation. This is where it lands, and the ordering is
load-bearing: `--live` compares every row the file calls live against the
schedules the account actually holds, and `vaipakam-offchain-data-warm` only
acquires its trigger at the `npm run deploy` above. Run earlier — as an
in-between revision of this runbook did (Codex #1978 r37) — and the warm Worker
is committed-but-not-live, so the check exits non-zero on the restore's own
incompleteness and reads as a failure of the thing it is confirming.

Skip it and a successful restore ends with
[`CloudflareCronSlots.md`](CloudflareCronSlots.md) describing the abandoned
account rather than the fresh one, and the authority then misdirects the next
deploy.

1. Remove the row of any Worker the fresh account does not run. (The
   predecessor `vaipakam-offchain-data-archive` row is already gone: that
   Worker was deleted on 2026-10-28, #1977.)
2. Re-derive **all three summary lines** — "Live right now", the `Committed`
   label, **and "Genuinely spare"** — from the rows that remain, and refresh
   the `Verified:` stamp.

   **The spare line is the one this step used to omit, and omitting it fails
   the very next command** (Codex #1978 r42). Dropping a row
   lowers committed by one, so spare must rise by one; `checkSummary`
   derives spare as `5 − committed` and rejects the stale value, so step
   3's `--live` exits non-zero and the reconciliation cannot complete. The three lines are one
   derivation and have to be re-done together — which is exactly what the
   authority says about itself, in the sentence explaining why the summary is
   pinned to the table.
3. Re-read the token first. §7a step 3A runs `unset CF_API_TOKEN` at the end
   of its empty-schedule readback, which is far above this point, so following
   the runbook in order arrives here with the variable GONE — under the
   `set -u` these blocks use that aborts, and without it `--live` receives an
   empty credential and reports missing credentials. Either way the operator
   reads a failure of the gate rather than the reconciliation it was asked for
   (Codex #1978 r40).

   ```bash
   read -rsp 'Cloudflare API token: ' CF_API_TOKEN; echo
   CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID" CLOUDFLARE_API_TOKEN="$CF_API_TOKEN" \
     node .github/scripts/check-cron-slots.mjs --live
   unset CF_API_TOKEN
   ```

   The token goes to the gate through the ENVIRONMENT, which is
   `/proc/<pid>/environ` and readable only by its owner — unlike argv. That is
   why this one does not need the `curl -K -` form the HTTP reads above use.
   `unset` afterwards, per the same rule.

   Now that the account is complete, this is the check that was impossible
   earlier.
4. **Commit it.** An uncommitted reconciliation leaves the branch carrying the
   old-account inventory, which is the staleness the whole exercise removes.

Confirm one clean nightly before considering the restore complete — the
first successful unattended run is the evidence that the whole pipeline,
not just the Worker, came back.

## 8. Rotating the backup encryption keys

Not part of an emergency restore. **The old procedure here (rotate
`BACKUP_ENCRYPTION_KEY`, re-encrypt every archive, destroy the old key) is
retired with slice 2 (#1463) and must not be followed.** Re-uploading an
archive writes a second version at its name, which is exactly what the
backup watcher pages on as a forgery, and destroying the old AES key makes
every archive written before slice 2 unreadable, including the yearly ones,
which are kept indefinitely.

From slice 2, a rotation changes what NEW archives are written to and never
what old ones need (design §3.3):

1. Generate the new RSA-4096 key pair offline and store its private key,
   passphrase-protected, apart from the others.
2. **Append** a set to `ops/offchain-data-warm/backup-recipients/recipients.json`
   holding the old and the new keys together, with an `effectiveFrom` away
   from the 03:17 UTC nightly, in a reviewed PR, and deploy the Worker. Never
   edit or remove an earlier set: the watcher judges each archive against
   the set in force when it was written.
3. During a 30-day overlap, run the restore drill and prove the new key
   decrypts an archive written to the overlap set.
4. Append a set holding the new key alone, and deploy.
5. **Keep every old private key**, and the old AES key, offline for as long
   as any retained archive was written to it. For a daily or monthly archive
   that ends with its lifecycle; a yearly archive is kept indefinitely, so its
   key is too.
