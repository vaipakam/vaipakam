# @vaipakam/agent

**Proactive notifications + operator-side service Worker. Holds aggregator + push + bot credentials. No ON-CHAIN transaction key — by design; it does hold `PUSH_CHANNEL_PK`, a real Ethereum key used to sign Push notifications.**

[![Workspaces typecheck](https://github.com/vaipakam/vaipakam/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vaipakam/vaipakam/actions/workflows/ci.yml)

## What is this

The **proactive-notifications + public-Frame + operator-services Worker**. Stage 3 PR4 of the Worker split (see [Stage3WorkerSplitPlan.md](../../docs/DesignsAndPlans/Stage3WorkerSplitPlan.md)). Four responsibilities:

- **Proactive notifications** — periodic interest pre-notify; Push + Telegram dispatchers (`PUSH_CHANNEL_PK` + `TG_BOT_TOKEN`).
<!-- #1651: a "Cross-chain monitoring — buy-watchdog reconciliation across the CCIP buy flow" bullet stood here. #687-A removed that surface and its watchdog, and this Worker has no other cross-chain-monitoring concern, so the responsibility is gone rather than renamed. -->
- **Public Farcaster Frame** — `/frames/active-loans` GET + POST + image rendering.
- **Operator services** — the server-side 1inch quote proxy at `/quote/1inch`, the 1inch order-book post at `/intent/fusion/post`, and the `/opensea/*` proxies; all spend operator-held keys (see "Key-spending routes" below). (#1651: a Blockaid scan proxy at `/scan/blockaid` was listed here; ET-001 dropped it — `index.ts` documents that no transaction-scan proxy exists and the pre-sign preview is a frontend `eth_call`. #2755 removed `/quote/0x`, which had no caller.)
- **Frontend-facing endpoints** — Telegram-bot webhook `/tg/webhook`; diagnostics record capture `/diag/record`; settings endpoints `/thresholds PUT` + `/link/telegram POST`; support-ticket capture `/support/ticket POST` (#1040 phase 1 — D1 row + ops-Telegram notify via `TG_OPS_BOT_TOKEN`/`TG_OPS_CHAT_ID`, the two per-Worker `wrangler secret put` secrets; while unset the notify skips and tickets still land in D1).

**This Worker holds no ON-CHAIN transaction key.** The Stage 3 architectural-rebalance moved `KEEPER_PRIVATE_KEY` (and the daily oracle snapshot signer it powered) to `apps/keeper`, so this Worker **can't move funds directly** — that part of the staging plan §2 contract holds. Note the qualifier: it is not fund-safe. Via the shared database-scoped D1 binding it can corrupt state the signing Worker acts on (#1722), so the absence of its own transaction key establishes only the *direct* case.

Two things it used to say alongside that are **withdrawn**:

- **"holds NO signing key"** — `PUSH_CHANNEL_PK` is an Ethereum private key, instantiated as an ethers `Wallet` by the shared Push rail (`packages/push`) to sign Push notifications as the channel. No **protocol** authority — it holds no Diamond role and can't move loan or treasury funds — but it is not authority-free either: `AdminKeysAndPause.md` records the channel-owner wallet as holding the 50 PUSH staking deposit and ~$50 of native gas, so a thief gets a funded EOA along with the right to push arbitrary notifications to every subscriber. Saying "no on-chain authority" of a key that owns an on-chain stake reads as *nothing on-chain to lose*, which is the wrong instruction for a responder. Real signing material a secret reviewer must not skip.
- **"a compromised agent produces stale data"** — it deletes diagnostics and support records on a schedule (`pruneOldSupportTickets` enforces the 12-month deletion promise), writes `loans`, sends Push/Telegram to real users, and publishes listings via `/opensea/listing`. A defect or compromise here means data loss, mis-sent notifications, and publication to a live marketplace — bounded, and the bounds matter: `openseaPublish.ts` posts an **empty `0x` signature**, which OpenSea accepts only because the vault's ERC-1271 check recognises an order hash the borrower already bound **on-chain**. So a compromised Worker can re-expose an already-authorised listing and impose removal latency, but **cannot manufacture one** (no on-chain binding, no listing) and **cannot preserve one** (the borrower's `cancelPrepayListing` revokes the binding and OpenSea drops it on the next revalidation pass). An earlier version of this called it "irreversible upstream publication", which overstated the blast radius in both directions.

  Separately, and unbounded by any of that: via the shared database-scoped D1 binding it can corrupt state the signing Worker acts on (#1722). None of this is "stale data".

**Non-goals:** no autonomous on-chain submissions (those belong to `apps/keeper`); no chain-event indexing into D1 (that belongs to `apps/indexer`).

**This Worker DOES expose user-facing writes** — `PUT /thresholds`, `POST /link/telegram`, `POST /support/ticket` and the diagnostics endpoints all mutate D1 or external state. This section used to claim "no user-facing write endpoints (writes happen via the connected app + a wallet signature)". Both halves were wrong. **Their authentication differs per route — do not assume one answer covers them:**

| Route | Proof required |
|---|---|
| `PUT /thresholds` | **EIP-191 ownership proof over what the save changes** (#2754): the bands, the due-date reminder choice and a Push opt-in, each named or marked unchanged. The agent rebuilds the message from the body it received, so a signature covers that save and no other. It was signature-free except for a due-date opt-out until #2754 |
| `POST /link/telegram` | **EIP-191 ownership proof**, parsed and verified before a code is issued |
| `POST /unlink/telegram` | **EIP-191 ownership proof** (scoped to unlink). Note what this route *is*: clearing the wallet ↔ chat link is an **alert-suppression** surface — a successful unlink silently stops every Telegram HF/interest alert for that wallet. **Under protected mode it waits** (#3246): for a row whose account is protected on its chain, the chat is not cleared; the agent records a pending change in its Telegram state object (#1722), tells that chat (which keeps every alert and may reply `CANCEL`), and its scheduled tick clears it after the account's delay. The reply lists those chains as `pending` (`chain_id`, `effective_at`). Unprotected rows clear at once; when protection cannot be read, nothing changes (503 `protection-unknown`). A handshake from a DIFFERENT chat in place of a linked one waits the same way |
| `POST /telegram/test` | **EIP-191 ownership proof** (scoped to test-send). Sends a real message to the linked chat |
| `POST /telegram/status` | **EIP-191 ownership proof** (scoped to the status read, #3573), accepted once like the alert writes. Reads, never writes: whether a chat is linked to the wallet on the signed network and since when, and the removal or chat move waiting there under protected mode (`effective_at`, null until the chat being removed has been told). Never gives the chat id; it names the linked chat by the label its last handshake carried (`chat.label`: the account's @username or name, or a group's title) and its kind (`chat.kind`: private, group, or unknown for a chat linked before that record), so the owner can see which Telegram account the alerts go to. Signed because whether a wallet has Telegram alerts, and when a protected owner's chat is about to change, is the owner's to know; a state object that cannot be read answers 503 `status-unavailable`, never "not linked" |
| `POST /goals/save`, `/goals/delete`, `/goals/list` | **EIP-191 ownership proof**, accepted once; a save is signed over every value it stores (#3771). The wallet's private goals, kept in the agent's state object. A key's signature covers every network, a contract wallet's approval the signed network only; `GOALS_MAX_PER_WALLET` and `GOALS_MAX_CHANGES_PER_DAY` limit each |
| `POST /watch/loans/add`, `/remove`, `/list` | **EIP-191 ownership proof**, accepted once and scoped the same way (#3769). The loans a wallet watches without holding a position; `WATCH_MAX_LOANS_PER_WALLET` and `WATCH_MAX_CHANGES_PER_DAY` limit each |
| `POST /tg/webhook` | **Telegram's webhook secret, then a one-time link code** (#2753). A request without the `X-Telegram-Bot-Api-Secret-Token` header Telegram sends (the secret is derived from the bot token; `scripts/register-telegram-webhook.mjs` registers it) is refused 401 before its body is read. The code is the completion half of the `/link/telegram` handshake: issued only after an EIP-191 proof there, 24 symbols (120 bits) from the Web Crypto generator, valid ten minutes and consumed on first use. It writes the sending chat's ID, so it is a bearer secret; it was a guessable six-digit number until #2753 The same route takes the protected-vault `LOCK` command (#3088): from a PRIVATE chat with at least one linked wallet it records one lock request per linked wallet and chain in its Telegram state object (#1722), but only on a chain whose keeper polled for LOCK requests (`POST /keeper/lock/poll`, made only by a keeper whose LOCK step is armed and can sign) under 5 minutes ago, and replies naming what it recorded and, for any other chain, that the owner should lock from the app. It signs nothing; the keeper makes the lock, and only for an owner who granted it `KEEPER_ACTION_LOCK_VAULT` on chain. Being linked is the authorisation, and linking needs the wallet's EIP-191 proof above. A group chat's `LOCK` is refused, so another member of a group cannot lock a wallet linked from it. `start`, `help` and `stop` from a PRIVATE chat are answered with the wallets that chat is linked to and where the link is changed; they change nothing, and a group gets no answer |
| `POST /keeper/lock/poll`, `/keeper/lock/pending`, `/keeper/lock/handled`, `/keeper/alerts` | **`Authorization: Bearer <KEEPER_AGENT_TOKEN>`**, compared in constant time; with no token configured every route answers 503 (#1722). The keeper's only way to the Telegram state: it polls the open LOCK requests (which also tells the agent a keeper is working them), asks which wallets have one open, reports how each ended, and posts owner alerts as typed data (`@vaipakam/lib/telegramAlerts/message`), which the agent validates, renders in the owner's language and sends to the linked chat. With `push`, one true or false per alert, it also sends each alert marked true as a Push notification to the same recipient when that wallet opted in, reading the opt-in and the language itself, and answers for each channel separately. Without `push` the request is Telegram only. The token cannot make the agent send any wording but the protocol's own, cannot read a chat id, and cannot link, unlink or record anything. Each request names the keeper's Diamond, and the agent refuses one that is not the Diamond in its own deployment bundle (409), so a keeper serving a retired Diamond cannot answer a newer LOCK or alert on a loan id that now belongs to someone else. A repeated outcome report records and sends nothing. A LOCK no keeper has answered within an hour gets one warning in its chat |
| `POST /diag/erasure`, `POST /diag/erasure/status` | **Wallet signature** over that request's own words; each signed request works once |
| `POST /diag/legal-hold` | **Signature of an operator wallet** listed in `LEGAL_HOLD_OPERATORS`; each signed request works once. No list, or one with an entry that is not a wallet address: 503 and no hold changes |
| `POST /support/ticket` | **none** — deliberately accepts no wallet identity |
| `POST /diag/record` | **none** — the origin gate + rate limiting only |
| `POST /intent/fusion/post` | **none at request level** — the Origin gate, the caller budget and the 1inch credential budget are the enforced controls (#2755). The on-chain commitment check is **best-effort, not a control**: it runs only when `ONEINCH_API_KEY` is set and the chain has an RPC URL, and when the receipt fetch or the `getIntentCommit` read errors, `preflightCommitOnChain` returns `degraded` and the handler deliberately proceeds to Fusion. Only an affirmative `reject` stops a request. Reading it as authentication would credit this route with a gate that opens on RPC trouble. Mutates external resolver state |
| `POST /opensea/listing` | **none at request level, but bound to protocol state** (#2755) — the Origin gate and both budgets, and the order is published only when Seaport's hash of the submitted components is one the Diamond's listing executor reports live (`src/openseaListingBinding.ts`); a chain read that fails refuses the post. Publishes to a live marketplace under the project's `OPENSEA_API_KEY`; the vault's ERC-1271 check over a borrower-bound order hash is what authorises the order itself |

An earlier version of this paragraph swung the other way and called the whole set "not wallet-signature-gated", which erased the real controls on the gated routes — `PUT /thresholds` (since #2754), `POST /link/telegram`, `POST /unlink/telegram`, `POST /telegram/test` and diagnostics administration. Name them rather than counting them: an earlier draft said "the first two", which silently went stale the moment the table grew.

Those last two are **credential-backed publication paths**: they change state
outside this project — a resolver network and a public marketplace — using the
project's own API keys rather than any user's signature. An earlier version of
this table omitted both, which preserved a false "unsigned three" count and hid
the two routes whose controls differ most from the rest.

**The signed alert routes share one entry and two more controls** (#2754, #2753). `PUT /thresholds`, `POST /link/telegram`, `POST /unlink/telegram`, `POST /telegram/test` and the status read `POST /telegram/status` (#3573) all authorise through `authoriseAlertRequest` (`src/linkAuth.ts`): it verifies the signature, then claims the exact signed message once in the shared D1 ledger `signed_request_use`, so a captured request cannot be presented a second time (409 `request-already-used`; 503 while that table's migration is pending, never an unrecorded acceptance). A per-IP limiter (`ALERT_WRITE_RATELIMIT`, 20 a minute) runs at the router before any signature work. Until #2754 `PUT /thresholds` had no limiter and no signature, so any caller could rewrite any wallet's bands and Push opt-in.

**The unsigned routes are not uniformly protected either.** `POST /support/ticket`, `POST /diag/record`, `POST /intent/fusion/post` and `POST /opensea/listing` each have a rate-limit binding. An earlier draft said the unsigned routes were protected by "origin checks and rate limits" while one of them had no limiter, which asserted a control that did not exist on that route. Check the specific route.

### Key-spending routes and the one limiter rule (#2755)

`/quote/1inch`, `/intent/fusion/post` and the four `/opensea/*` proxies call a third party with a key this Worker holds. Each is gated three ways, in order:

1. **The Origin gate** (`FRONTEND_ORIGIN`). It stops another site's page from spending the key through a visitor's browser. It does NOT stop a scripted caller, which can send any `Origin` header, so it is not authentication.
2. **A caller budget** per client IP, taken at the router before the route does any work (`callerBudgetFor` in `src/index.ts`).
3. **A credential budget** per key — `ONEINCH_UPSTREAM_RATELIMIT` (shared by both 1inch routes) and `OPENSEA_UPSTREAM_RATELIMIT` (shared by every OpenSea route) — charged one slot immediately before each upstream call, so a request pays for the calls it makes. The OpenSea offers walk used to charge `1 + 2 × MAX_PAGES` slots before its first call; it now charges per call. A leg holding a partial list (the page ceiling with a cursor left, a later page failing, or a slot not taken) says `truncated`, and a leg the budget stopped carries `stoppedBy` with the refusal's name (`upstream-quota` for a spent budget, a 503 name for a limiter that could not count).

Every limiter in this Worker, these and the others, goes through one rule in `@vaipakam/lib/rateLimit` (since #2756 shared with the indexer; `src/rateLimit.ts` adds this Worker's CORS answer and credential budgets on top): a binding that is missing or throws REFUSES (503 `rate-limit-binding-missing` / `rate-limit-unavailable`), a spent budget answers 429. Callers keep the outcome rather than reduce it to yes/no: the wallet-signature chain path (`SIG_VERIFY_RATELIMIT`) answers a spent budget 429 and a limiter that could not count 503 (`limitedRefusal` in `src/walletSigVerify.ts`). Before #2755 most routes let a request through in both cases. `test/rateLimit.test.ts` pins that every binding the code reads is declared in `wrangler.jsonc`; `packages/lib/src/publicEndpointRules.test.ts` pins, for every Worker, that no source file calls a limiter binding or names a limiter failure itself.

### Bounded request bodies (#2756)

Every body this Worker accepts is read through `@vaipakam/lib/requestBody`, up to a cap stated beside its handler: 4 KiB for a quote, 16 KiB for a signed alert request, a Fusion post, a fee-recipient preflight, a frame post or a diagnostics record, 32 KiB for an OpenSea listing, 64 KiB for a support ticket, 256 KiB for a Telegram update, and a legal-hold upload's document cap plus 64 KiB for its form. A declared length over the cap is refused 413 `body-too-large` without reading; a body that streams past it is refused at the first chunk over. A body that is not JSON is 400 `invalid-json` on every route. Before #2756 each handler called `req.json()`, which buffers whatever arrives. The same test file pins that no Worker source reads a request body any other way.

`/intent/fusion/post` answers an unsupported chain and an unset key with its queued acknowledgement BEFORE the on-chain preflight, so neither case spends an RPC call (it used to run the preflight first).

What the budgets do not do: Cloudflare counts each namespace per location, eventually consistently, so a credential budget bounds the key's spend per location; it is not an exact global meter. The 1inch key is the same Secrets Store entry the keeper quotes liquidations with, which is why this Worker's 1inch budget sits well below the key's tier.

`POST /opensea/listing` is also bound to protocol state (table above). None of the `/opensea/*` routes has a caller today: OpenSea serves mainnets only, Vaipakam has no mainnet deployment, and `apps/app` has not ported the OpenSea surfaces from the retired `apps/defi`.

## How to run

```bash
pnpm --filter @vaipakam/agent dev       # local wrangler dev
pnpm --filter @vaipakam/agent run deploy    # verifies the shared D1 schema, then wrangler deploy; uses `wrangler login` on the operator's machine
```

**The deploy verifies the shared D1 schema first** (#2409). This Worker binds the shared `vaipakam-warm` database, whose schema `apps/indexer` owns, so `run deploy` runs `apps/indexer/scripts/deploy-shared-d1.mjs verify` before publishing: a read-only check that every migration the build carries is recorded. If a migration is still pending, it logs a warning naming it and publishes anyway (#3115): it never waits, because Workers Builds runs one build at a time on this account and a waiting build held the slot the indexer's build needed to apply the migration. The scheduled work is held instead, by the schema gate (see "Scheduled work waits for the schema"), until the indexer's deploy applies them. It never applies migrations itself. So the token needs **D1 read** as well as Worker publish rights. On a manual release that carries a migration, deploy the indexer first, so the agent's scheduled work does not sit declined until it does. `run deploy` takes no arguments; a dry run is `run deploy:dry`, which never touches the database.


## How to test

```bash
pnpm --filter @vaipakam/agent typecheck
pnpm --filter @vaipakam/agent exec tsc -p . --noEmit
```

## Architecture

- Stage 3 Worker split: [`docs/DesignsAndPlans/Stage3WorkerSplitPlan.md`](../../docs/DesignsAndPlans/Stage3WorkerSplitPlan.md).
- Staging plan §2 signing-key placement — the load-bearing reason this Worker holds no ON-CHAIN transaction key. (It is not keyless: see `PUSH_CHANNEL_PK` above.)
- ADR-0004 (CCIP migration) — cross-chain context. (#1651: previously cited for the buy-watchdog responsibility, removed with #687-A.)

## Configuration

Worker `wrangler.jsonc:vars`:

- `FRONTEND_ORIGIN`, `TG_BOT_USERNAME`, `DIAG_*` knobs.
- `PARTNER_ORIGINS` (#4891) — another team's app origins, allowed only the `alert-preferences` routes. See "Which pages may call the agent" below.
- `PUSH_ALERTS_OFFERED` — whether the service offers Push alerts at all. Only `"true"` offers them; the committed value is `"false"`. While they are not offered it wins over both Push settings: nothing is sent on Push, a new opt-in is refused, an earlier choice is kept, the reminder pass says nothing about Push, and `GET /push/status` answers `reason: 'not-offered'`, which the apps show as exactly that. Turning Push on is one reviewed commit: `"true"` here plus the `PUSH_CHANNEL_PK` entry under `secrets_store_secrets` (`test/pushConfig.test.ts` holds the two together), and the same name in the keeper's env file while it sends Push itself.
- `PUSH_CHANNEL_ADDRESS` (#1456; set it wherever Push is meant to be sent) — the Push channel the signer posts for. With it and the signer both unset, Push is off on purpose and an alert the keeper reports is answered `refused`; with either set, a rail that cannot send answers `retry`, so the keeper keeps the alert. Unset, the channel is the signer's own address; set, `PUSH_CHANNEL_PK` signs as that channel's delegate. `GET /push/status` reports the channel the rail will use, and the app's subscribe link reads it from there. It covers this Worker's own rail, and every answer names whom it speaks for: `scope: 'agent'` while the keeper sends its own Push messages, `'service'` once every one leaves here (`PUSH_STATUS_SCOPE` in `src/pushRail.ts`). Every answer also carries `billedChainIds` (#2723), the chains on which this service charges the paid-Push notification fee. It is a constant in code, not a setting, and it is empty because no sender here calls `markNotifBilled`. The app offers the on-chain agreement to pay only on a listed chain, and withdrawing that agreement everywhere.
- `LEGAL_HOLD_OPERATORS` (dashboard only) — the wallets that may place, lift or change a diagnostics legal hold, separated by commas. Ordinary wallets with their own key: a multisig or a timelock cannot sign the request. See `src/legalHoldOperators.ts`.
- `PASSKEY_SIGNUP_ENABLED` (optional, dashboard only) — whether alpha05 offers NEW passkey accounts. The app reads it at run time from `GET /passkey/signup` (`{ open, reason }`, never cached), so a flip needs no rebuild and no redeploy. Unset or `true` is open; `false` is closed (`switched-off`); any other value is closed and reported as `misconfigured`. The app also treats an unreadable answer as closed. It never affects an existing passkey account: continuing, finding, resuming a funded account, signing, relays, the any-wallet route and the way out all stay. The relayer has its own switch, `SAFETY_RELAYER_ENABLED`. Do not add it to `wrangler.jsonc`'s `vars`: a value there would overwrite the dashboard's on every deploy.
- `GRACE_SALE_RELAY_ENABLED` (optional, dashboard only) — `"true"` arms the grace-period sale relay pass (#3334): every open grace-period sale order is sent to 1inch's order book again until it is accepted or ends. It is separate from the keeper's `GRACE_SALE_ENABLED`, which posts the orders on chain; both are needed for a dependable sale. The keeper's first hand-over (`POST /keeper/intent/posted`) does not read it. Needs `ONEINCH_API_KEY`. Ships unset.
- `VAULT_OUTFLOW_ALERTS_ENABLED`, `DELEGATION_WATCH_ENABLED` (#3434) and `VAULT_CODE_ALERTS_ENABLED` (#3422) (optional, dashboard only) — `"true"` arms, in turn, the owner alerts for value leaving a vault, the EIP-7702 delegation watch, and the vault code change alerts. Ship unset; anything but `"true"` is off.

Credentials. Most are **account-level Secrets Store** bindings (store `vaipakam-credentials`, declared under `secrets_store_secrets` in `wrangler.jsonc`), set with `wrangler secrets-store secret update`. Two are plain **per-Worker** secrets, set with `wrangler secret put`. The two commands are not interchangeable: `wrangler secret put` on a Secrets Store name succeeds and creates a separate per-Worker value that this Worker never reads, so the binding stays empty or stale (#1725). Rotation for each is in [`docs/ops/AdminKeysAndPause.md`](../../docs/ops/AdminKeysAndPause.md).

| Secret | Kind | Purpose |
|---|---|---|
| `RPC_*` | Secrets Store | Per-chain RPC URLs (carry API keys). The bound set is the `RPC_*` entries in `wrangler.jsonc`. |
| `TG_BOT_TOKEN` | Secrets Store | Telegram bot credential (user-facing bot). |
| `KEEPER_AGENT_TOKEN` | Secrets Store | The bearer token of the `/keeper/*` routes (#1722); the keeper holds the same value. Unset, those routes answer 503 and the keeper's Telegram replies and owner alerts stay dark. |
| `PUSH_CHANNEL_PK` | Secrets Store (bound only while Push alerts are offered) | Push channel signing key — **an Ethereum private key**, loaded as an ethers `Wallet` by the shared Push rail (`packages/push`). This row used to say "not a chain key — a push protocol identity"; it is a real key, which is not the same thing. It carries no **protocol** authority (no Diamond role, no fund movement), but it is not authority-free: the channel-owner wallet holds the 50 PUSH staking deposit and ~$50 of native gas (`docs/ops/AdminKeysAndPause.md`). A revision of this row said "no on-chain authority", which tells a responder there is nothing on-chain at stake — there is. |
| `ONEINCH_API_KEY` | Secrets Store | 1inch credential for `/quote/1inch` and `/intent/fusion/post`. The agent holds no 0x key since #2755 (the keeper has its own). |
| `OPENSEA_API_KEY` | Secrets Store | OpenSea credential for `POST /opensea/listing`. Unset, listing publication has no upstream credential. |
| `DIAG_WALLET_HMAC_KEY` | Secrets Store | Keys the per-wallet hash diagnostics records are stored under, so a wallet can have them erased (T-075). Unset, a record from a connected wallet is not written (rather than written as one nobody can erase), and the erasure routes answer `503 erasure_not_configured`. |
| `TG_OPS_BOT_TOKEN` | per-Worker | Ops-internal bot credential — instant new-support-ticket alert (#1040 phase 1). While unset the alert skips (warn-logged) and tickets still land in D1; the nightly ops report's open-ticket count is the backstop. |
| `TG_OPS_CHAT_ID` | per-Worker | Operator chat the ops bot posts to. Same skip-while-unset behaviour. |

No `KEEPER_PRIVATE_KEY` here — that's `apps/keeper` exclusively.

### D1 — shared `vaipakam-warm` (staging)

The `DB` binding in `wrangler.jsonc` points at the **`vaipakam-warm`** D1 database (id `e5e927cf-56c3-42c7-9820-179a235cc84f`), the **staging** database the Cloudflare staging deploy uses — see [`docs/DesignsAndPlans/CloudflareStagingDeployPlan.md`](../../docs/DesignsAndPlans/CloudflareStagingDeployPlan.md) §3 for the staging-vs-primary split. The same db is **shared** with `apps/indexer` and `apps/keeper`.

Agent writes: `user_thresholds` (`PUT /thresholds`; its `locale` is still the language every Telegram message uses, but the chat link no longer lives there), `loans` (only the periodic pre-notify pass's `period_pre_notified_at` mark), `prenotify_pass` (that pass's lap record), `indexer_cursor` (one row only: the pre-notify rotation start, under a sentinel id that names no chain), `signed_request_use` (replay guard for signed requests), `diag_errors`, `diag_legal_holds`, `diag_legal_hold_audit`, `support_tickets` (#1040 phase 1 — `POST /support/ticket`). The Telegram rows are no longer in D1 (#1722): see the next section. It does **not** write `notify_state`: the keeper owns that table, and `src/db.ts`'s `getNotifyState` / `putNotifyState` have no caller here (#1725).

### Telegram state — the agent's own Durable Object (#1722)

The wallet ↔ chat links, the handshake codes, the pending removals of a chat under protected mode (#3246) and the Telegram `LOCK` requests (#3088) live in a SQLite-backed Durable Object, `TelegramState` (binding `TG_STATE`, one instance named `global`, code in `src/telegramState/`). They used to be shared D1 tables, which the indexer's and keeper's bindings could also write: a compromised sibling could have pointed an owner's alerts at its own chat, cancelled a pending removal, or recorded a LOCK the owner never sent. Only this Worker's code reaches the object; the keeper reaches the LOCK requests and the owner alerts through the `/keeper/*` routes above.

What this costs, stated: the object is not in the nightly D1 backup. Durable Object storage is replicated by Cloudflare and keeps its own 30-day point-in-time recovery (restored through the object's storage API), but if it were lost every owner would link Telegram again from the app. The language a message uses stays on the shared `user_thresholds` row.

Every write that decides a chat change goes through one guarded `commit`: the object applies it only while the rows the request read before deciding are unchanged, so a protection read in between cannot let a stale decision skip a wait.

Links and pending chat changes are the owner's, keyed by wallet and chain, and survive a fresh Diamond on that chain. LOCK requests and the keeper's "I am working them" stamp are kept per DEPLOYMENT (chain and Diamond): a request is recorded against the Diamond in the agent's own bundle, and only a keeper polling that Diamond sees it, so a fresh deploy on the same chain starts with no inherited LOCK.

The wallet's `user_thresholds` row, which the keeper's watchers and the pre-notify lane find a wallet through, is made when a link code is ISSUED, before the code exists. If that write fails the app is told linking is unavailable (503), so a handshake never reports alerts working for a wallet nothing would find.

**There is no `apps/agent/migrations/` directory by design.** The canonical schema for every table this Worker touches lives in [`apps/indexer/migrations/`](../indexer/migrations/) — the indexer owns the schema, the other two Workers share the database. Schema changes for tables only agent writes still land as a new `apps/indexer/migrations/NNNN_*.sql` file; applying it via `wrangler d1 migrations apply vaipakam-warm --remote` from inside `apps/indexer/` updates the live staging db for all three consumers.

**Scheduled work waits for the schema (#2410).** This Worker auto-deploys on merge, so a build can be live before the indexer's deploy has applied the migrations it was written against. Each cron tick therefore first checks that every migration in [`packages/lib/src/sharedD1Migrations.json`](../../packages/lib/src/sharedD1Migrations.json) is recorded in `d1_migrations`. Until then the tick runs no pass and logs `[vaipakam-agent] this tick declined: D1 migration(s) … not applied`, and it resumes by itself on the first tick after they land. HTTP routes are not gated: a route that reads or writes a new column must tolerate the previous schema itself.

### Which pages may call the agent (#4891)

One rule decides it, in [`src/originGate.ts`](src/originGate.ts). The CORS preflight, the gate in front of the page-facing routes and the origin each answer echoes all read it.

- `FRONTEND_ORIGIN` lists the apps we deploy and control. They may call every route.
- `PARTNER_ORIGINS` lists another team's app (today `https://alpha06.vaipakam.com`). It may call only the routes in the `alert-preferences` class: `POST /link/telegram`, `POST /unlink/telegram`, `POST /telegram/test`, `GET` and `POST /telegram/phrase`, `POST /telegram/phrase/clear`, `POST /telegram/status`, `PUT /thresholds`, `GET /thresholds/fields` and `GET /push/status`.
- A route with no class (the quotes, the order post, the safety step intake, view links, the support form, diagnostics and erasure, passkey sign-up, the OpenSea routes) answers `FRONTEND_ORIGIN` only. A new route therefore never reaches a partner unless it is added to the table.
- Every page-facing route is behind the gate, so another origin's preflight and request are both refused (403). Only the server and embed callers are answered ahead of it: the Telegram webhook, the keeper's `/keeper/*` routes (bearer token) and the Frames. `test/originGateRouter.test.ts` refuses any other route placed ahead of the gate. Until the #4891 follow-up, `/diag/record` and the public reads `/quote/readiness`, `/push/status` and `/passkey/signup` sat ahead of it: the reads answered any origin, and `/diag/record` answered another origin's preflight with 204 and `Access-Control-Allow-Origin: null` instead of refusing it.
- `PARTNER_ORIGINS` is honoured only while every chain in this build's deployments bundle is a test network. A build that carries any other chain ignores it, whatever the dashboard says, and `test/originGate.test.ts` refuses a config that sets it on such a build. On mainnet the agent allows only apps we deploy and control.

The origin is not the security boundary. Every write behind the gate is wallet-signed and each signed request is used once, and the per-caller rate limits apply to every origin. An allowed origin only lets that site's pages read the answers in a browser. A partner builds its signed messages with the shared builders (`@vaipakam/lib/alertsMessage` and the link-auth messages), so the wallet signs the same text as in our apps.

### What already stops repeated or outdated alerts

These are the rules in place, so no app builds its own:

- `ownerAlertBudget` (`src/ownerAlertBudget.ts`) does not suppress anything. It is a per-run subrequest budget (40, under the plan's 50); work it cannot reach is left for the next run, and nothing is marked done that was not done.
- Pre-grace reminders (the keeper's `preGraceWatcher.ts`): at most one per loan in 12 hours, inside the 24-hour window before grace ends, and one per borrowing for grouped loans. Only active loans before their end get one, so a repaid or closed loan gets none.
- Health bands (the keeper's `hfBandNotifications.ts`): sent on a band edge only, from the keeper's edge state. The in-app rows only step down, one per day per band.
- Payment reminders from the agent (`src/periodicPreNotify.ts`): one per payment period, from the loan's own sent mark.
- Protection alerts: one per event, keyed by its position in the chain's log.

## Related

- `apps/keeper` — sibling signing Worker; this one defers all on-chain submissions to it.
- `apps/indexer` — sibling read-API Worker; this Worker reads from there for stats it doesn't compute locally.
- `apps/app` — consumes `/thresholds`, `/link/telegram` and the
  support-ticket endpoint.
- `apps/app` calls `/quote/readiness` and `/quote/1inch` from the
  forced-close card (`src/data/closeOutRoute.ts`). `/diag/record`,
  `/intent/fusion/post` and the `/opensea/*` routes have NO consumer in
  `apps/app`: their only clients were in the retired `apps/defi`. Check
  that before reconfiguring or retiring them (#1854).
- `packages/contracts` — ABI / deployment source.
