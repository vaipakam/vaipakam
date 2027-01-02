/**
 * apps/agent Worker entry — proactive notifications + operator
 * services + public Frames + Telegram bot + diagnostics record.
 * (#1651: "cross-chain monitoring" was listed here for the
 * buy-watchdog #687-A removed.)
 *
 * Stage 3 PR4 of the Worker split (see
 * `docs/DesignsAndPlans/Stage3WorkerSplitPlan.md`). The agent is
 * the broadest of the three Workers — it inherits everything from
 * the ops/hf-watcher monolith that's NOT the HF watcher loop
 * (apps/keeper) or the chain-event scan + read API (apps/indexer).
 *
 * `scheduled()` (cron — one every-minute trigger, acting every
 * `AGENT_TICK_CADENCE_MINUTES`; see the note at its top, #2236):
 *   - `runPeriodicPreNotify`     — push borrowers (priority) and
 *                                  lenders (courtesy) before the
 *                                  next interest-payment checkpoint.
 *   - `pruneOldDiagErrors`       — diagnostics retention prune.
 *   - `pruneOldSupportTickets`   — support-ticket retention prune: the
 *                                  only thing that deletes a ticket
 *                                  after its 365 days, so it must not
 *                                  be dropped in a cron refactor
 *                                  (#1725).
 *   - `sweepExpiredLinks`        — deletes expired Telegram link codes
 *                                  (#1896).
 * Every pass is skipped while the shared D1 schema is behind this
 * build (#2410).
 *
 * `runDailyOracleSnapshot` USED to live here but moved to
 * `apps/keeper` in the Stage 3 architectural-rebalance commit
 * (matches the staging plan §2 least-privilege contract:
 * `KEEPER_PRIVATE_KEY` lives on exactly one Worker — the keeper).
 * Agent therefore no longer signs ANY on-chain transaction, so a
 * compromised agent can't move funds DIRECTLY. That is the whole
 * of the guarantee — it is NOT "produces stale notifications", the
 * claim this comment used to make. This Worker deletes diagnostics
 * and support records, writes `loans`, notifies real users, holds
 * `PUSH_CHANNEL_PK` (a real Ethereum key), publishes listings via
 * `/opensea/listing`, and shares a DATABASE-scoped D1 binding with
 * the signing keeper — so it can corrupt state the keeper acts on
 * (#1722). Direct fund movement is the only thing the missing
 * transaction key rules out.
 *
 * `fetch()`:
 *   POST /tg/webhook                        — Telegram bot handshake
 *   GET  /frames/active-loans               — Farcaster Frame initial
 *   POST /frames/active-loans               — Frame button click
 *   GET  /frames/active-loans/image         — Frame SVG image
 *   POST /quote/1inch                       — 1inch v6 aggregator proxy
 *   GET  /passkey/signup                    — whether the app offers new passkey accounts
 *   GET  /quote/readiness                   — which aggregator keys this Worker holds
 *   GET  /push/status                       — whether this Worker can send Push,
 *                                             and as which channel (#2251), and
 *                                             the chains paid Push is billed on
 *                                             (none today, #2723)
 *   POST /intent/fusion/post                — 1inch Fusion resolver-pickup
 *                                             proxy (T-090 v1.1 Sub 3)
 *   POST /opensea/listing                   — OpenSea Listings API proxy
 *                                             (T-086 step 14)
 *   ANY  /diag/record                       — diagnostics record capture
 *   POST /diag/erasure                      — frontend → erase own records
 *   POST /diag/erasure/status               — frontend → erasure status check
 *   POST /diag/legal-hold                   — operator → place/lift hold
 *   PUT  /thresholds                        — frontend → upsert HF bands
 *   POST /link/telegram                     — frontend → issue handshake code
 *                                             (EIP-191 wallet signature
 *                                             required — see linkAuth.ts)
 *   POST /unlink/telegram                   — frontend → clear the stored
 *                                             wallet ↔ chat link (#1033;
 *                                             EIP-191 signature required too;
 *                                             waits under protected mode, #3246)
 *   POST /telegram/test                     — frontend → send ONE test alert
 *                                             to the linked chat (UX-012;
 *                                             EIP-191 signature required too)
 *   POST /telegram/phrase                   — frontend → set the wallet's alert
 *                                             phrase and its marker (#3346,
 *                                             #4888; signed over their
 *                                             fingerprint, never either;
 *                                             every network for a key's
 *                                             signature, the signed network
 *                                             for a contract wallet's)
 *   POST /telegram/phrase/clear             — frontend → remove it (signed,
 *                                             same scope rule)
 *   GET  /telegram/phrase?wallet=&chainId=  — whether one is set on that
 *                                             network, since when, its scope
 *                                             and whether a marker is set
 *                                             (never the phrase or marker)
 *   POST /telegram/status                   — frontend → whether a chat is
 *                                             linked on the signed network,
 *                                             and any removal or chat move
 *                                             waiting (#3573; signed, never
 *                                             a chat id)
 *   POST /keeper/lock/poll|pending|handled  — keeper → LOCK requests (#1722;
 *                                             KEEPER_AGENT_TOKEN, keeperRoutes.ts)
 *   POST /keeper/alerts                     — keeper → owner alerts as data
 *   POST /keeper/intent/posted              — keeper → a grace-period sale order
 *                                             it posted, for the order relay
 *                                             (#3334, graceSaleRelay.ts)
 *   POST /view-links                        — owner → create a read-only
 *                                             link (signed, #4207)
 *   POST /view-links/list|withdraw          — owner → list or withdraw links
 *                                             (signed)
 *   POST /view-links/open                   — link holder → what a link shows
 *   POST /goals/save|delete|list            — frontend → the wallet's own
 *                                             goals (signed, #3771)
 *   POST /watch/loans/add|remove|list       — frontend → loans the wallet
 *                                             watches without holding them
 *                                             (signed, #3769)
 *   POST /support/ticket                    — frontend → capture a support
 *                                             ticket into D1 + ops-Telegram
 *                                             notify (#1040 phase 1)
 *
 * Every endpoint except the Telegram webhook, the keeper's routes and the
 * Frames is behind the one origin rule in `originGate.ts` (#4891): the
 * preflight and the request from another origin are refused. `/diag/legal-hold`
 * is driven from the protocol console — still on the legacy
 * `apps/defi` deployment, not ported in #1854 (see #1959) — so it is a
 * browser-facing endpoint; its authorization is the owner's
 * operator list (`legalHoldOperators.ts`), checked inside the handler. The Telegram
 * webhook and Frames have their own posture (no origin gate — Telegram
 * and Farcaster post from arbitrary infrastructure). Every route that
 * spends an operator-held API key (`/quote/1inch`,
 * `/intent/fusion/post`, the `/opensea/*` proxies) sits behind the
 * Origin gate and a caller budget taken at the router, and draws one
 * slot of its key's credential budget per upstream call; every limiter
 * fails closed (`rateLimit.ts`, #2755). There is no `/quote/0x`: it had
 * no caller and was removed in #2755.
 *
 * ET-001 — there is no transaction-scan proxy. The pre-sign
 * transaction preview runs entirely in the frontend as a viem
 * `eth_call` simulation against the chain's own RPC (no API key, so
 * no server-side proxy is needed); see `apps/app`
 * `useTxSimulation`. The Blockaid → GoPlus migration was dropped:
 * GoPlus's Transaction Simulation API is mainnet-only (3 chains)
 * and Vaipakam runs on testnets — a free `eth_call` covers every
 * chain.
 */

import { handleSafetyRelayerStatus, handleSafetyStepPost, handleSafetyStepRead } from './safetyStepIntake';
import { getChainConfigs, isArmed, resolveEnv, WORKER_NAME, type Env, type WorkerEnv } from './env';
import {
  hasD1Binding,
  maintenanceRefusal,
  maintenanceSkipNotice,
} from '@vaipakam/lib/d1Maintenance';
import { createSchemaGate, schemaDeclineNotice } from '@vaipakam/lib/d1SchemaGate';
import { runPeriodicPreNotify } from './periodicPreNotify';
import { applyDueSettingsChanges, saveAlertSettings, type SaveResult } from './alertSettingsFlow';
import { decidePushOptIn, handlePushStatus, servicePushStatus } from './pushRail';
import { handlePasskeySignupStatus } from './passkeySignup';
import { handle1inchQuote, handleQuoteReadiness } from './quoteProxy';
import { slotRefusal, takeCallerSlot } from './rateLimit';
import { isAllowedOrigin, preflight, resolveAllowedOrigin } from './originGate';
import { lockRequestIsStale } from '@vaipakam/lib/protectedLock';
import { handleOpenSeaListingPost } from './openseaProxy';
import { handleIntentFusionPost } from './intentFusionPost';
import { handleOpenSeaCollection } from './openseaCollectionProxy';
import { handleOpenSeaOffers } from './openseaOffersProxy';
import { handleOpenSeaSignedOffer } from './openseaSignedOfferProxy';
import { handleFeeRecipientPreflight } from './feeRecipientPreflight';
import { handleDiagRecord, pruneOldDiagErrors } from './diagRecord';
import { handleSupportTicket, pruneOldSupportTickets } from './supportTicket';
import {
  handleDiagErasure,
  handleDiagErasureStatus,
  handleDiagLegalHold,
} from './diagErasure';
import {
  handleActiveLoansFrameInitial,
  handleActiveLoansFramePost,
  handleActiveLoansFrameImage,
} from './frames';
import {
  ensureThresholdsRow,
  keepsVaultOutflowChoice,
  OptOutStorageUnavailableError,
  OutflowStorageUnavailableError,
  SettingsOrderUnavailableError,
  reserveTestAlert,
  hasStoredPushOptIn,
} from './db';
import {
  consumeTelegramLinkCode,
  getTelegramChatId,
  issueTelegramLinkCode,
  linksOfChat,
  recordLockRequests,
  warnUnansweredLocks,
} from './telegramLinks';
import { stateStub } from './telegramState/object';
import type { LinkStatus } from './telegramState/store';
import { verifyOnChain, type ChainSigChecker } from './walletSigVerify';
import { deliver, handleKeeperRoute, isKeeperPath, type KeeperRouteDeps } from './keeperRoutes';
import { handleGraceRelayPosture, handOffGraceOrder, relayDeps, runGraceSaleRelay } from './graceSaleRelay';
import { assetLabeler, runVaultOutflowPass } from './vaultOutflowAlerts';
import { runDelegationPass } from './delegationWatch';
import { tellOpsOfReplays } from './replayOpsNotice';
import { runVaultCodePass, type VaultCodeState } from './vaultCodeAlerts';
import type { AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import { linkOrigin } from '@vaipakam/lib/telegramAlerts/contentRules';
import { createPublicClient, http as viemHttp, type Abi, type Address, type PublicClient } from 'viem';
import { verifyRpcChainIdentity } from '@vaipakam/lib/rpcIdentity';
import { DEPLOYMENTS, getDeployment } from '@vaipakam/contracts/deployments';
import { VaultBeaconABI } from '@vaipakam/contracts/abis';

/** #1722 — the agent's own deployments, chain id to Diamond (lower-case).
 *  Telegram LOCK requests are recorded against these Diamonds only, the same
 *  ones the keeper routes fence to, so a keeper still working a retired
 *  Diamond on a chain is never treated as working the current one. */
const CURRENT_DIAMONDS: Record<number, string> = Object.fromEntries(
  Object.entries(DEPLOYMENTS).map(([chainId, d]) => [Number(chainId), d.diamond.toLowerCase()]),
);
import { extractCancelCommand, extractLinkCode, extractLockCommand, extractStatusCommand, isTelegramDelivery, sendMessage, type TelegramUpdate } from './telegram';
import { chatChangedPush, phraseCopy } from './i18n';
import { sendPush } from '@vaipakam/push';
import { pushMeant, pushRailConfigOf, pushSignerOf } from './pushRail';
import { makeOwnerAlertPush, type OwnerAlertPush } from './ownerAlertPush';
import { ALERT_MARKER_NONE, alertPhraseFingerprint, alertPhraseProblem, isAlertMarkerId } from '@vaipakam/lib/alertsMessage';
import { networkName } from './networkNames';
import { channelCopy, chatStatus, handshakeExpired, handshakeLinked, lockNotLinked, lockNotRecorded, lockNotRunning, lockPrivateOnly, lockRecorded, lockStale, testAlert } from './i18n';
import {
  authoriseAlertRequest,
  parseSignedLinkRequest,
  type LinkVerifyResult,
} from './linkAuth';
import type { AlertSettingsChange } from '@vaipakam/lib/alertsMessage';
import { isTickDue } from '@vaipakam/lib/cronCadence';
import { AGENT_TICK_CADENCE_MINUTES, graceRelayPassAt, ownerAlertPassAt, OWNER_PASS_CADENCE_MINUTES, type OwnerAlertPass } from './tickCadence';
import { goalLimitsOf, handleGoalRoute, isGoalPath, type GoalPath } from './goalRoutes';
import type { OwnerListDeps } from './ownerListRoute';
import { d1LoansOf, runWatchedLoanAlerts, viemWatchReader } from './watchedLoanAlerts';
import { d1LoanOf, handleWatchRoute, isWatchPath, watchLimitsOf, type WatchPath } from './watchedLoanRoutes';
import { newAlertBudget, take as takeBudget, type AlertBudget } from './ownerAlertBudget';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { handleCreateViewLink, handleListViewLinks, handleOpenViewLink, handleWithdrawViewLinks } from './viewLinks';
import { chainProtectionReader, d1LocaleReader } from './alertChannelChange';
import {
  applyDueChannelChanges,
  cancelFromChat,
  sendPhraseNotices,
  requestRelink,
  requestUnlink,
  type ChannelDeps,
  type PushText,
} from './alertChannelFlow';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { withRequestReference } from '@vaipakam/lib/serviceErrors';
import routeWordList from './routeWords.json';
import { REQUEST_REF_HEADER } from '@vaipakam/lib/requestReference';
import { noteServiceBuild, UNSTAMPED } from '@vaipakam/lib/buildHistory';

/** A signed alert request: a few fields plus a wallet signature. A
 *  smart-account (ERC-6492) signature can run to a few kilobytes, so the
 *  cap leaves room for one (#2756). */
const MAX_SIGNED_REQUEST_BODY_BYTES = 16 * 1024;
/** A Telegram update: a message is at most 4,096 characters, plus its
 *  entities and the sender and chat records. */
const MAX_TELEGRAM_UPDATE_BYTES = 256 * 1024;

/**
 * The shared-D1 schema gate (#2410). The agent auto-deploys on merge through
 * Workers Builds, so a build can reach this isolate before the indexer's
 * deploy has applied the migrations it was written against. Every scheduled
 * pass reads or writes the shared database, so the whole tick declines, by
 * name, until every migration in the build is recorded, and resumes by
 * itself on the first tick after they land. One gate per isolate: it caches
 * only `current`. HTTP handlers are NOT gated and must tolerate the previous
 * schema themselves (the shared module states why).
 */
const schemaGate = createSchemaGate();

/** The version this isolate has noted into the build history (#3921). */
let notedVersion: string | null = null;

/** #1722 — the agent's Telegram state object; wrangler binds it as TG_STATE. */
export { TelegramState } from './telegramState/object';

const worker = {
  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    // #2236 — THE TICK RUNS EVERY FIVE MINUTES, on the one every-minute
    // schedule this Worker owns (the free plan's cron triggers are an account
    // budget; see `@vaipakam/lib/cronCadence`). A minute that is not due
    // returns here having done nothing.
    //
    // Why, from the evidence rather than the theory: this Worker runs on the
    // free plan's 10 ms CPU allowance, and it has been stopped for CPU in two
    // episodes (2026-09-19/20, and 2026-10-15/16 with 762 stopped invocations;
    // `cpuTimeP50` of the stopped ones pinned at 10,000 µs). Its SUCCESSFUL ticks spend a
    // median of about 25 ms on the same plan, and the kills arrive in whole
    // hours of nearly every tick, alternating with whole hours of none — a
    // pattern a fixed per-invocation ceiling would not produce, and one an
    // allowance measured over a window would. Which it is cannot be read from
    // the account's analytics. What does not depend on the answer: the work
    // is a reminder sweep whose window is DAYS wide (`DEFAULT_PRE_NOTIFY_DAYS`)
    // and two retention prunes, so running it every minute bought nothing a
    // five-minute cadence does not, at five times the CPU. What it costs is
    // stated: a reminder lap takes five times as many minutes (#2230 tracks
    // the condition under which a lap's length would matter), and an expired
    // Telegram link code is deleted up to five minutes later — consuming one
    // already checks its expiry, so a late delete is never a late accept.
    // #3434 — the owner alert passes have minutes of their own
    // (`tickCadence.ts`), so each has a whole invocation's allowance.
    const ownerPass = ownerAlertPassAt(controller.scheduledTime);
    // #3334 — the grace relay pass has a minute of its own too.
    const relayPass = graceRelayPassAt(controller.scheduledTime);
    if (!ownerPass && !relayPass && !isTickDue(controller.scheduledTime, AGENT_TICK_CADENCE_MINUTES)) {
      return;
    }
    if (relayPass && !isArmed(env.GRACE_SALE_RELAY_ENABLED)) {
      return;
    }
    // A pass that is not armed costs its minute nothing: not even the
    // database checks below.
    if (ownerPass && !isArmed(OWNER_PASS_SWITCH[ownerPass](env))) {
      return;
    }
    // #2239 — decline the whole tick when this build has no D1 binding.
    // Every pass below reads or writes the database, so one line here beats a
    // separate failure from each `waitUntil` continuation.
    if (!hasD1Binding(env.DB)) {
      // eslint-disable-next-line no-console
      console.warn(maintenanceSkipNotice(WORKER_NAME, 'this tick'));
      return;
    }

    // T-078 — resolve the Secrets Store bindings once, here at the
    // entry point; all three passes get the plain resolved env.
    const resolved = await resolveEnv(env);
    // #2410 — then confirm the shared schema before launching any pass.
    const schema = await schemaGate.check(resolved.DB);
    if (schema.state !== 'current') {
      // eslint-disable-next-line no-console
      console.warn(schemaDeclineNotice(WORKER_NAME, 'this tick', schema));
      return;
    }
    if (relayPass) {
      // The grace-period sale relay pass: every open grace order, whoever
      // posted it, is handed to the order relay until acknowledged or ended
      // (`graceSaleRelay.ts`). Ships dark: armed only by
      // GRACE_SALE_RELAY_ENABLED = "true" (checked above).
      ctx.waitUntil(
        runGraceSaleRelay(relayDeps(resolved)).catch((err) => {
          // eslint-disable-next-line no-console
          console.error('[agent] runGraceSaleRelay pass failed:', redactedError(err));
        }),
      );
      return;
    }
    if (ownerPass) {
      // Only the pass this minute is for (armed, checked above).
      const run = OWNER_PASS_RUN[ownerPass];
      ctx.waitUntil(
        run(resolved, newAlertBudget()).catch((err) => {
          // eslint-disable-next-line no-console
          console.error(`[agent] ${ownerPass} owner alert pass failed:`, redactedError(err));
        }),
      );
      return;
    }
    // #3921 — the build history: note this version once per isolate. One
    // statement, and only when the version is new to this isolate.
    const version = resolved.CF_VERSION_METADATA;
    if (version?.id && notedVersion !== version.id) {
      notedVersion = version.id;
      ctx.waitUntil(
        noteServiceBuild(resolved.DB, {
          service: 'agent',
          build: version.tag ?? UNSTAMPED,
          versionId: version.id,
          source: 'self',
          at: Math.floor(Date.now() / 1000),
        }).catch((err) => {
          notedVersion = null;
          // eslint-disable-next-line no-console
          console.error('[agent] build history note failed:', redactedError(err));
        }),
      );
    }
    // Each pass wrapped so a transient D1 / RPC blip on one can't
    // wedge the others. Same isolation policy the ops/hf-watcher
    // monolith used internally.
    ctx.waitUntil(
      runPeriodicPreNotify(resolved).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[agent] runPeriodicPreNotify pass failed:', redactedError(err));
      }),
    );
    ctx.waitUntil(
      pruneOldDiagErrors(resolved).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[agent] pruneOldDiagErrors pass failed:', redactedError(err));
      }),
    );
    ctx.waitUntil(
      pruneOldSupportTickets(resolved).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[agent] pruneOldSupportTickets pass failed:', redactedError(err));
      }),
    );
    // #1896 — expired Telegram handshake codes. This sweep used to run
    // only inside the keeper's watcher, which made a keeper outage
    // silently stop the ONLY cleanup of a table this Worker fills:
    // `issueTelegramLinkCode` is an agent route, so codes kept being
    // handed out with nothing clearing them. The agent is the right
    // owner either way — it issues the codes, it already prunes its own
    // diagnostics and support tickets on this same tick, and the sweep
    // is a single bounded DELETE. `apps/keeper/src/db.ts` keeps its
    // identical copy so the watcher still sweeps once rescheduled;
    // both are idempotent, so overlapping runs are harmless.
    //
    // THIS WORKER AUTO-DEPLOYS ON MERGE, so a merge that TOUCHES this Worker
    // now carries its changes live without a hand-run deploy (#2237,
    // correcting Codex #1924 r17).
    //
    // WHAT THAT DOES NOT SAY, deliberately (#2238 r3 P2). It says nothing
    // about when THIS sweep first went live. The sweep predates this comment,
    // the evidence gathered for #2237 is about later commits, and the
    // paragraph below accepts that the old warning was true when it was
    // written — so the adding merge may well have landed before this Worker
    // was built on merge at all. Claiming "it went live with the merge that
    // added it" would swap one unsupported operational history for another,
    // which is the defect #2237 exists to correct rather than repeat. If the
    // first live deployment ever needs to be known, read it from the
    // deployment history; do not infer it from here.
    //
    // What stood here said the opposite — "`apps/agent` does NOT auto-deploy
    // on merge", citing `docs/ops/D1CutoverArchiveToWarm.md` step 2 — and
    // concluded that without a hand-run deploy in the same sitting, the
    // migration that moved this sweep off the keeper made the leak worse
    // rather than fixing it. That was true when written and is not now:
    // Cloudflare Workers Builds posts a `Workers Builds: vaipakam-agent`
    // check on the merge commits that touch this Worker, and the live
    // deployment timestamps line up with those checks to the second. The
    // runbook step it cited is corrected in the same change.
    //
    // Believing the old line is worse than the hazard it warned about: it
    // tells a reader that a merged agent change is NOT live when it is, and
    // nobody looks for the effects of a change they think never shipped.
    //
    // THE VAR HAZARD IS REAL AND IS HANDLED STRUCTURALLY, which matters more
    // now, not less — an automatic deploy passes no flags at all. `env.ts`
    // reads `RECIPIENT_VALIDATING_TOKENS` and `OPENSEA_OFFERS_MAX_PAGES`,
    // neither declared in `wrangler.jsonc`'s `vars`, and wrangler deletes
    // undeclared vars on deploy. `"keep_vars": true` in that config is what
    // stops it, on every route including Workers Builds; the package script's
    // `--keep-vars` is belt-and-braces for a hand-run deploy. See CLAUDE.md,
    // "Dashboard-managed vars survive a deploy — declared, not remembered".
    // #3246 — apply the Telegram chat removals whose protected-mode wait has
    // passed, and tell the chats.
    // Each Telegram-state pass builds its stub INSIDE its own promise, so a
    // missing or failing state binding fails that pass alone and never the
    // tick (the isolation the passes above rely on).
    ctx.waitUntil(
      (async () => applyDueChannelChanges(channelDeps(resolved)))().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[agent] applyDueChannelChanges pass failed:', redactedError(err));
      }),
    );
    // The alert-settings changes whose protected-mode wait has passed.
    ctx.waitUntil(
      (async () => applyDueSettingsChanges({ ...channelDeps(resolved), db: resolved.DB }))().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[agent] applyDueSettingsChanges pass failed:', redactedError(err));
      }),
    );
    // #1722 — one warning to each chat whose recorded LOCK no keeper has
    // answered within an hour, so an owner never waits on a lock that is
    // not coming.
    ctx.waitUntil(
      (async () => {
        const deps = channelDeps(resolved);
        await warnUnansweredLocks(stateStub(resolved), deps.locales, deps.send, deps.now);
      })().catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[agent] warnUnansweredLocks pass failed:', redactedError(err));
      }),
    );
    // #3434 — the owner alert passes (vault outflows, the EIP-7702
    // delegation watch) do not run here: they have minutes of their own,
    // above. Both ship dark (`env.ts`).
    ctx.waitUntil(
      (async () => stateStub(resolved).sweepExpiredCodes(Math.floor(Date.now() / 1000)))()
        .catch((err) => {
          // eslint-disable-next-line no-console
          console.error('[agent] sweepExpiredCodes pass failed:', redactedError(err));
        }),
    );

  },

  async fetch(req: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    // #2239 — one answer for every route while this build has no D1 binding.
    //
    // Blunt ON PURPOSE. A few routes here touch no database (the aggregator
    // quote proxies, the Frames image), and refusing those too costs their
    // callers a short window. The alternative is a per-route list of which
    // routes read D1, kept correct by hand forever — which is precisely the
    // enumeration this whole mechanism exists to stop. One rule at the
    // entrance cannot fall out of step with the routes below it.
    //
    // 503 + Retry-After, and a body that says nothing was recorded: a caller
    // whose write is refused must be told it did not happen, rather than be
    // handed a 500 that could mean anything.
    if (!hasD1Binding(env.DB)) {
      // CARRY THE NORMAL CORS POLICY (#2252 r3 P1). This branch sits above the
      // preflight and Origin gate, and a 503 with no
      // `Access-Control-Allow-Origin` is invisible to a browser: the caller
      // sees an opaque network failure, never the status and never the body
      // that says the write was not recorded. That would defeat the entire
      // point of answering rather than throwing.
      //
      // The preflight must SUCCEED for the same reason. A refused `OPTIONS`
      // means the browser never issues the real request, so there is no 503
      // for anyone to read.
      if (req.method === 'OPTIONS') return preflight(req, env);
      const { body, status, headers } = maintenanceRefusal(WORKER_NAME);
      return new Response(body, {
        status,
        headers: {
          ...headers,
          'Access-Control-Allow-Origin': resolveAllowedOrigin(req, env),
          // The echoed origin varies by request, so caches must key on it —
          // even under `no-store`, intermediaries and the browser's own
          // preflight cache read this.
          Vary: 'Origin',
        },
      });
    }

    // T-078 — resolve the Secrets Store bindings once, here at the
    // entry point; every route handler below gets the plain resolved
    // env and stays synchronous.
    const resolved = await resolveEnv(env);

    // Telegram webhook — no CORS, external caller (Telegram's edge
    // posts the update with no Origin header). Handles the link-code
    // handshake and replies 200 even on no-match so Telegram doesn't
    // retry.
    if (url.pathname === '/tg/webhook' && req.method === 'POST') {
      return handleTelegramWebhook(req, resolved);
    }

    // #1722 — the keeper's routes to the Telegram state (keeperRoutes.ts).
    // No CORS: a server caller, gated by its bearer token and its Diamond.
    if (isKeeperPath(url.pathname)) {
      return (await handleKeeperRoute(req, url.pathname, keeperRouteDeps(resolved)))!;
    }

    // Farcaster Frames — public read-only, embeddable from any
    // Farcaster client. No CORS gate.
    if (url.pathname === '/frames/active-loans' && req.method === 'GET') {
      return handleActiveLoansFrameInitial(req, resolved);
    }
    if (url.pathname === '/frames/active-loans' && req.method === 'POST') {
      return handleActiveLoansFramePost(req, resolved);
    }
    if (url.pathname === '/frames/active-loans/image' && req.method === 'GET') {
      return handleActiveLoansFrameImage(req, resolved);
    }

    // Every route below is a page-facing route, and the one origin rule in
    // `originGate.ts` (#4891) answers for all of them: a preflight from an
    // origin it does not allow is refused (403), and so is the request.
    // Only the three server or embed callers above (the Telegram webhook,
    // the keeper's routes, the Frames) are answered ahead of it, each with
    // its own credential or none. No route below keeps a CORS rule of its
    // own (#4891 follow-up: `/diag/record` and the three public reads used
    // to be served ahead of this gate and answered any origin).
    if (req.method === 'OPTIONS') {
      return preflight(req, resolved);
    }
    if (!isAllowedOrigin(req, resolved)) {
      return new Response('Forbidden', { status: 403, headers: { Vary: 'Origin' } });
    }

    // #2463 round 15 — which aggregator keys this Worker holds. A read
    // that spends no key.
    if (url.pathname === '/quote/readiness' && req.method === 'GET') {
      return handleQuoteReadiness(resolved, resolveAllowedOrigin(req, resolved));
    }
    // #3334 — whether this service sends grace-period sale orders to the
    // order relay on its own, for the app's "shown to buyers" line. Same
    // CORS handling as the reads above; spends nothing.
    if (url.pathname === '/intent/grace/relay-posture' && req.method === 'GET') {
      return handleGraceRelayPosture(resolved, resolveAllowedOrigin(req, resolved));
    }
    // #2251 — whether Push can be sent, read by the app before it offers the
    // opt-in.
    if (url.pathname === '/push/status' && req.method === 'GET') {
      return handlePushStatus(resolved, resolveAllowedOrigin(req, resolved));
    }
    // Whether alpha05 offers NEW passkey accounts: a dashboard var the app
    // reads at run time, so a flip needs no rebuild. Existing passkey
    // accounts never read it.
    if (url.pathname === '/passkey/signup' && req.method === 'GET') {
      return handlePasskeySignupStatus(resolved, resolveAllowedOrigin(req, resolved));
    }
    // Diagnostics record. Per-IP rate-limited inside `handleDiagRecord`
    // (the `DIAG_RECORD_RATELIMIT` binding), whose refusal keeps the
    // record's own `{ recorded: false, reason }` shape.
    if (url.pathname === '/diag/record') {
      return handleDiagRecord(req, resolved, resolveAllowedOrigin(req, resolved));
    }

    // One caller budget per limited route, taken here before the route
    // does any work (signature checks, chain reads, upstream calls), under
    // the one fail-closed rule in `rateLimit.ts` (#2754, #2755).
    const budget = callerBudgetFor(req.method, url.pathname);
    if (budget !== null) {
      const refused = slotRefusal(
        await takeCallerSlot(req, resolved[budget]),
        resolveAllowedOrigin(req, resolved),
      );
      if (refused) return refused;
    }
    // Aggregator proxies (#2755): behind the Origin gate like every other
    // route the app calls, since only the app calls them. The worker
    // injects the operator-held key server-side.
    // #4201 — signed safety steps: the relayer's intake and its status.
    if (url.pathname === '/safety-step' && req.method === 'POST') {
      return handleSafetyStepPost(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname === '/safety-step/status' && req.method === 'GET') {
      return handleSafetyRelayerStatus(resolved, resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname.startsWith('/safety-step/') && req.method === 'GET') {
      return handleSafetyStepRead(resolved, url.pathname.slice('/safety-step/'.length), resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname === '/quote/1inch' && req.method === 'POST') {
      return handle1inchQuote(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    // T-090 v1.1 (#389) Sub 3 (#418) — Fusion resolver-pickup proxy.
    // The app posts the orderHash + structured Fusion order + commit tx
    // hash after the borrower's `commitSwapToRepayIntent` lands; the
    // handler binds the order to the on-chain commit before it spends the
    // 1inch key.
    if (url.pathname === '/intent/fusion/post' && req.method === 'POST') {
      return handleIntentFusionPost(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname === '/thresholds' && req.method === 'PUT') {
      return handlePutThresholds(req, resolved);
    }
    // #3434 — which optional settings this service keeps, read by the app
    // before it offers a control for one (the wallet signs the setting, so a
    // service that does not keep it would refuse the save).
    if (url.pathname === '/thresholds/fields' && req.method === 'GET') {
      return handleSettingsFields(req, resolved);
    }
    if (url.pathname === '/link/telegram' && req.method === 'POST') {
      return handleIssueTelegramLink(req, resolved);
    }
    if (url.pathname === '/unlink/telegram' && req.method === 'POST') {
      return handleUnlinkTelegram(req, resolved);
    }
    // UX-012 — send ONE real test alert to the linked chat so the
    // frontend can gate its "linked" state on a proven round-trip
    // instead of the user's self-attestation.
    if (url.pathname === '/telegram/test' && req.method === 'POST') {
      return handleTestTelegram(req, resolved);
    }
    // #3346 — the wallet's alert phrase: set, remove (both signed) and
    // whether one is set (the status only: never the phrase).
    if (url.pathname === '/telegram/phrase' && req.method === 'POST') {
      return handleSetAlertPhrase(req, resolved);
    }
    if (url.pathname === '/telegram/phrase/clear' && req.method === 'POST') {
      return handleClearAlertPhrase(req, resolved);
    }
    if (url.pathname === '/telegram/phrase' && req.method === 'GET') {
      return handleAlertPhraseStatus(url, resolved, resolveAllowedOrigin(req, resolved));
    }
    // #3573 — the owner's signed read of the Telegram link on one network.
    if (url.pathname === '/telegram/status' && req.method === 'POST') {
      return handleTelegramLinkStatus(req, resolved);
    }
    // #4207 — read-only access links: the owner's signed create, list and
    // withdraw, and the open a link holder makes (see `viewLinks.ts`).
    if (url.pathname === '/view-links' && req.method === 'POST') {
      return handleCreateViewLink(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname === '/view-links/list' && req.method === 'POST') {
      return handleListViewLinks(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname === '/view-links/withdraw' && req.method === 'POST') {
      return handleWithdrawViewLinks(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname === '/view-links/open' && req.method === 'POST') {
      return handleOpenViewLink(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    // #3771 / #3769 — the wallet's own lists, every request signed.
    if (
      req.method === 'POST' &&
      (url.pathname === '/goals/save' ||
        url.pathname === '/goals/delete' ||
        url.pathname === '/goals/list')
    ) {
      return handleGoals(req, resolved, url.pathname);
    }
    if (
      req.method === 'POST' &&
      (url.pathname === '/watch/loans/add' ||
        url.pathname === '/watch/loans/remove' ||
        url.pathname === '/watch/loans/list')
    ) {
      return handleWatches(req, resolved, url.pathname);
    }
    // #1040 phase 1 — support-ticket capture from the connected app support
    // widget (rate limit + validation inside the handler).
    if (url.pathname === '/support/ticket' && req.method === 'POST') {
      return handleSupportTicket(req, resolved, resolveAllowedOrigin(req, resolved), ctx);
    }

    // Erasure (T-075) — user erases their own error-capture records
    // / checks erasure status. Both require an EIP-191 wallet
    // signature, verified inside the handlers. CORS-locked like the
    // other frontend endpoints.
    if (url.pathname === '/diag/erasure' && req.method === 'POST') {
      return handleDiagErasure(req, resolved, resolveAllowedOrigin(req, resolved));
    }
    if (url.pathname === '/diag/erasure/status' && req.method === 'POST') {
      return handleDiagErasureStatus(
        req,
        resolved,
        resolveAllowedOrigin(req, resolved),
      );
    }

    // Legal hold (T-075) — an operator places / lifts a hold from
    // the protocol console, which is still on the legacy `apps/defi`
    // deployment (not ported in #1854; see #1959). Browser-facing, so Origin-gated
    // like the endpoints above; the request itself is signed and the
    // handler accepts only the operators the owner lists.
    if (url.pathname === '/diag/legal-hold' && req.method === 'POST') {
      return handleDiagLegalHold(
        req,
        resolved,
        resolveAllowedOrigin(req, resolved),
      );
    }

    // T-086 step 14 — OpenSea Listings API proxy. The frontend POSTs
    // the canonical Seaport OrderComponents the diamond just locked
    // on-chain; this proxy forwards to OpenSea with the server-side
    // API key. Placed below the Origin gate above (Codex round-1 P2
    // fix on PR #312) — only the dapp should be reaching this; a
    // non-allowed origin would otherwise be able to drain our
    // OpenSea API quota before the CORS rejection bites. CORS
    // origin is resolved + echoed so any FRONTEND_ORIGIN entry
    // works (Codex round-1 P2 on the same PR).
    if (url.pathname === '/opensea/listing' && req.method === 'POST') {
      return handleOpenSeaListingPost(
        req,
        resolved,
        resolveAllowedOrigin(req, resolved),
      );
    }
    // T-086 Round-5 Block A (#313) — Collection API proxy + fee-
    // recipient pre-flight. The collection proxy is GET (stateless,
    // cacheable); the pre-flight is POST (carries the dapp's
    // computed fee schedule + loan context, returns per-recipient
    // verdicts). Both CORS-locked via the same FRONTEND_ORIGIN
    // resolver every other dapp-facing endpoint uses.
    if (
      url.pathname.startsWith('/opensea/collection/') &&
      req.method === 'GET'
    ) {
      return handleOpenSeaCollection(
        req,
        resolved,
        resolveAllowedOrigin(req, resolved),
      );
    }
    if (
      url.pathname === '/opensea/feeRecipientPreflight' &&
      req.method === 'POST'
    ) {
      return handleFeeRecipientPreflight(
        req,
        resolved,
        resolveAllowedOrigin(req, resolved),
      );
    }
    // T-086 Round-5 Block C (#309 Mode B) — OpenSea Offers proxy.
    // The borrower's loan card polls this while open to surface
    // incoming OpenSea offers; the borrower can then "Match" an
    // acceptable offer via `updatePrepayListing`. Pure pass-
    // through: rate-limit + CORS + aggregate (item + collection)
    // offers in one round-trip; the dapp does the threshold filter.
    if (
      url.pathname.startsWith('/opensea/offers/') &&
      req.method === 'GET'
    ) {
      return handleOpenSeaOffers(
        req,
        resolved,
        resolveAllowedOrigin(req, resolved),
      );
    }
    // T-086 Round-6 / Block D (#345) — OpenSea signed-offer fetch.
    // Hit by the dapp at Match-click time to retrieve the bidder's
    // signed `OrderComponents + signature + SIP-7 extraData +
    // CriteriaResolver[]` payload for atomic match-rotation via
    // `NFTPrepayListingAtomicFacet.matchOpenSeaOffer`. Distinct
    // top-level prefix so the broader `/opensea/offers/` GET
    // branch above doesn't accidentally swallow it (design doc
    // §17.3 + §17.18 D.2).
    if (
      url.pathname.startsWith('/opensea/signed-offer/') &&
      req.method === 'GET'
    ) {
      return handleOpenSeaSignedOffer(
        req,
        resolved,
        resolveAllowedOrigin(req, resolved),
      );
    }

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<WorkerEnv>;

const ROUTE_WORDS: ReadonlySet<string> = new Set(routeWordList);

/**
 * #3922 — every request goes through the request reference and the service
 * error record (`@vaipakam/lib/serviceErrors`): the response carries the
 * reference, and a failed or refused request leaves one log line and one row
 * in the shared database. Wrapped here, around the whole handler, so no route
 * can be missed.
 */
export default {
  ...worker,
  fetch: withRequestReference(worker.fetch, {
    service: 'agent',
    // The words this Worker's routing code names (test/routeWords.test.ts
    // re-derives them); every other path segment is recorded as a placeholder.
    routeWords: ROUTE_WORDS,
    db: (env: WorkerEnv) => (hasD1Binding(env.DB) ? (env.DB as D1Database) : null),
    frontendOrigins: (env: WorkerEnv) => env.FRONTEND_ORIGIN,
    corsOrigin: (req: Request, env: WorkerEnv) => resolveAllowedOrigin(req, env),
    version: (env: WorkerEnv) => env.CF_VERSION_METADATA,
  }),
} satisfies ExportedHandler<WorkerEnv>;

// ─── HTTP handlers ─────────────────────────────────────────────────

/** The caller-budget bindings a route can be metered by. */
type CallerBudget =
  | 'ALERT_WRITE_RATELIMIT'
  | 'SUPPORT_TICKET_RATELIMIT'
  | 'VIEW_LINK_WRITE_RATELIMIT'
  | 'VIEW_LINK_OPEN_RATELIMIT'
  | 'QUOTE_1INCH_RATELIMIT'
  | 'INTENT_FUSION_POST_RATELIMIT'
  | 'OPENSEA_LISTING_RATELIMIT'
  | 'OPENSEA_COLLECTION_RATELIMIT'
  | 'OPENSEA_OFFERS_RATELIMIT'
  | 'OPENSEA_SIGNED_OFFER_RATELIMIT'
  | 'SAFETY_STEP_RATELIMIT'
  | 'DIAG_SIGNED_RATELIMIT';

/**
 * The caller budget that meters a route behind the Origin gate, or `null`
 * for a route with none (#2754, #2755). One table, read once by the
 * router, so no route keeps a limiter of its own.
 *
 *   - The four signed alert writes share `ALERT_WRITE_RATELIMIT`. The
 *     signature is the real gate; this bounds the cost of bodies that
 *     fail it.
 *   - The three signed diagnostics requests (erasure, its status, legal
 *     holds) share `DIAG_SIGNED_RATELIMIT`, for the same reason.
 *   - Every route that spends an operator-held API key has its own
 *     budget. The Origin gate before it stops another site's page; for a
 *     scripted caller, which can forge an Origin, these budgets and the
 *     per-key credential budgets (`rateLimit.ts`) are the bound.
 *
 * `/diag/record` meters itself inside its handler, so its refusal keeps the
 * record's own `{ recorded: false, reason }` shape; it uses the same
 * `rateLimit.ts` rule, behind the same Origin gate as every other route.
 */
export function callerBudgetFor(method: string, path: string): CallerBudget | null {
  if (method === 'PUT' && path === '/thresholds') return 'ALERT_WRITE_RATELIMIT';
  if (
    method === 'POST' &&
    (path === '/link/telegram' ||
      path === '/unlink/telegram' ||
      path === '/telegram/test' ||
      path === '/telegram/phrase' ||
      path === '/telegram/phrase/clear' ||
      // #3573 — a read, but signed and checked like the writes, so it
      // takes the same caller budget.
      path === '/telegram/status' ||
      // #3771 / #3769 — signed the same way, lists included.
      isGoalPath(path) ||
      isWatchPath(path))
  ) {
    return 'ALERT_WRITE_RATELIMIT';
  }
  if (method === 'POST' && path === '/support/ticket') return 'SUPPORT_TICKET_RATELIMIT';
  // #4207 — the owner's signed link requests share one budget; opening a
  // link has its own, which bounds guessing at link secrets.
  if (method === 'POST' && (path === '/view-links' || path === '/view-links/list' || path === '/view-links/withdraw')) {
    return 'VIEW_LINK_WRITE_RATELIMIT';
  }
  if (method === 'POST' && path === '/view-links/open') return 'VIEW_LINK_OPEN_RATELIMIT';
  if (method === 'POST' && (path === '/diag/erasure' || path === '/diag/erasure/status' || path === '/diag/legal-hold')) {
    return 'DIAG_SIGNED_RATELIMIT';
  }
  if (method === 'POST' && path === '/quote/1inch') return 'QUOTE_1INCH_RATELIMIT';
  if (method === 'POST' && path === '/intent/fusion/post') return 'INTENT_FUSION_POST_RATELIMIT';
  if (method === 'POST' && path === '/opensea/listing') return 'OPENSEA_LISTING_RATELIMIT';
  if (method === 'GET' && path.startsWith('/opensea/collection/')) return 'OPENSEA_COLLECTION_RATELIMIT';
  if (method === 'GET' && path.startsWith('/opensea/offers/')) return 'OPENSEA_OFFERS_RATELIMIT';
  if (method === 'GET' && path.startsWith('/opensea/signed-offer/')) return 'OPENSEA_SIGNED_OFFER_RATELIMIT';
  if (method === 'POST' && path === '/safety-step') return 'SAFETY_STEP_RATELIMIT';
  return null;
}

/** The answer to a signed alert request that was not authorised. A
 *  repeat of an accepted request and a check that could not run each
 *  have their own error name, so the app can say "sign again" or "try
 *  again shortly" rather than "the signature is wrong". */
function refusal(
  result: Extract<LinkVerifyResult, { ok: false }>,
  corsOrigin: string,
): Response {
  const error =
    result.status === 409
      ? 'request-already-used'
      : result.status === 503
        ? 'verification-unavailable'
        : 'verification_failed';
  return json(
    {
      error,
      reason: result.reason,
    },
    result.status,
    corsOrigin,
  );
}

/** #3836 — a signed request older than one already applied to the same
 *  change. Nothing was changed; the wallet signs a new request. A 409
 *  like a repeat, with its own name so the app can say why. */
function superseded(corsOrigin: string): Response {
  return json(
    {
      error: 'request-superseded',
      reason: 'a newer signed request for this change was already applied; nothing was changed — sign again',
    },
    409,
    corsOrigin,
  );
}

/** What the routes over a wallet's own lists take from this Worker. */
function ownerListDeps(req: Request, env: Env): OwnerListDeps {
  return {
    authorise: (r, auth) => authoriseAlertRequest(req, env, r, auth),
    deployments: () => getChainConfigs(env).map((c) => ({ chainId: c.id, diamond: c.diamond })),
    now: () => Math.floor(Date.now() / 1000),
  };
}

/** #3771 — `POST /goals/*` (`goalRoutes.ts`). */
async function handleGoals(req: Request, env: Env, path: GoalPath): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const r = await handleGoalRoute(path, read.value, { ...ownerListDeps(req, env), state: stateStub(env), limits: goalLimitsOf(env) });
  return json(r.body, r.status, corsOrigin);
}

/** #3769 — `POST /watch/loans/*` (`watchedLoanRoutes.ts`). */
async function handleWatches(req: Request, env: Env, path: WatchPath): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const r = await handleWatchRoute(path, read.value, {
    ...ownerListDeps(req, env),
    state: stateStub(env),
    loanOf: (chainId, loanId) => d1LoanOf(env.DB, chainId, loanId),
    limits: watchLimitsOf(env),
  });
  return json(r.body, r.status, corsOrigin);
}

/** What a parsed settings save changes, in the shape the signed message
 *  names (#2754). Built from the same parsed body that is written, so
 *  the signature and the stored row cannot describe different saves. */
export function settingsChangeOf(parsed: PutThresholdsBody): AlertSettingsChange {
  return {
    ...(parsed.warn_hf !== undefined
      ? {
          bands: {
            warnHf: parsed.warn_hf,
            alertHf: parsed.alert_hf as number,
            criticalHf: parsed.critical_hf as number,
          },
        }
      : {}),
    ...(parsed.notify_maturity_approaching !== undefined
      ? { dueDateReminders: parsed.notify_maturity_approaching }
      : {}),
    ...(parsed.push_channel ? { pushAlerts: true as const } : {}),
    // #3434 — null is the default ("on while protected mode is on").
    ...(parsed.notify_vault_outflow !== undefined
      ? {
          vaultOutflowAlerts:
            parsed.notify_vault_outflow === null ? ('default' as const) : parsed.notify_vault_outflow ? ('on' as const) : ('off' as const),
        }
      : {}),
    ...(parsed.keep_waiting ? { keepWaiting: true as const } : {}),
  };
}

/**
 * #3434 — `GET /thresholds/fields`: `{ fields }`, the optional settings this
 * service keeps, and `sending`, whether the alerts each one chooses are sent
 * by this deployment now (an operator switch; a kept choice applies as soon
 * as it is on). `vault-outflow` is named only while the database has its
 * column, so no app offers a choice a save would be refused for. A failed
 * read of the schema answers 503, never an empty list.
 */
async function handleSettingsFields(req: Request, env: Env): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const kept = await keepsVaultOutflowChoice(env.DB);
  if (kept === null) return json({ error: 'fields-unavailable' }, 503, corsOrigin);
  return json(settingsFieldsBody(kept, isArmed(env.VAULT_OUTFLOW_ALERTS_ENABLED)), 200, corsOrigin);
}

/**
 * #3434 — the `GET /thresholds/fields` answer. The vault outflow choice is
 * offered while the store keeps it, and `sending` says whether the pass
 * that acts on it runs (`VAULT_OUTFLOW_ALERTS_ENABLED`). The app's only
 * reader of this route (alpha05, #4341) shows a kept choice that is not
 * being sent as "saved, not sending yet", so the field no longer has to be
 * hidden while the pass is off; a choice the store does not keep is never
 * offered, and is never reported as sending.
 */
export function settingsFieldsBody(kept: boolean, armed: boolean): { fields: string[]; sending: Record<string, boolean> } {
  return { fields: kept ? ['vault-outflow'] : [], sending: { 'vault-outflow': kept && armed } };
}

async function handlePutThresholds(req: Request, env: Env): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const body = read.value;
  const parsed = parsePutThresholds(body);
  if (!parsed) return json({ error: 'invalid-payload' }, 400, corsOrigin);

  // #2754 — the watcher only watches chains this deployment is
  // configured for, so a save for any other chain would create watcher
  // state nothing reads.
  if (!getChainConfigs(env).some((c) => c.id === parsed.chain_id)) {
    return json({ error: 'chain-not-configured' }, 400, corsOrigin);
  }
  // #2754 — EVERY settings write carries the wallet's signature over a
  // message naming exactly what it saves. The body's wallet used to be
  // trusted for everything but an opt-out, so a non-browser caller with
  // a spoofed Origin could rewrite any wallet's bands and Push opt-in.
  // The signed wallet and chain are read from the same body fields the
  // write uses, so the signature covers the row it writes.
  const signed = parseSignedLinkRequest(body);
  if (!signed.ok) {
    return json(
      { error: 'signature-required', reason: signed.reason },
      401,
      corsOrigin,
    );
  }
  const authorised = await authoriseAlertRequest(req, env, signed.req, {
    action: 'save-settings',
    settings: settingsChangeOf(parsed),
  });
  if (!authorised.ok) return refusal(authorised, corsOrigin);
  // #2251 — a NEW Push opt-in is accepted only where Push can honour it: the
  // same answer `GET /push/status` gives; see `decidePushOptIn` for what is
  // refused and what is kept.
  const decision = await decidePushOptIn(
    parsed,
    servicePushStatus(env),
    () => hasStoredPushOptIn(env.DB, parsed.wallet, parsed.chain_id),
  );
  if ('refused' in decision) {
    // Non-2xx on purpose: every client, including a bundle from before this
    // change, reads it as "not saved". Nothing in this save was stored.
    return json(
      {
        error: 'push-unavailable',
        reason: 'Push alerts cannot be sent from this deployment right now; nothing was saved',
        push: 'unavailable',
      },
      409,
      corsOrigin,
    );
  }
  const { write, push } = decision;
  let outcome: SaveResult;
  try {
    // #3836 — the signed time rides the write, and the row takes the save
    // only when no later-signed save was applied: the order check and the
    // change are one statement. What lessens a protected account's alerts
    // waits there instead of being written (`alertSettingsFlow.ts`).
    outcome = await saveAlertSettings({ ...channelDeps(env), db: env.DB }, { ...write, issued_at: signed.req.issuedAt });
  } catch (err) {
    if (err instanceof SettingsOrderUnavailableError) {
      // Not 'verification-unavailable': the request is already recorded as
      // used, so the app must sign a new one rather than resend this one.
      return json(
        {
          error: 'order-unavailable',
          reason: 'alert settings storage migration pending; nothing was saved — try again shortly',
        },
        503,
        corsOrigin,
      );
    }
    // Rollout window — an opt-out can't be stored until migration
    // 0027 lands. A distinct 503 lets the client say "try again
    // shortly" instead of a generic failure; every other error
    // propagates as before.
    if (err instanceof OutflowStorageUnavailableError) {
      return json(
        {
          error: 'outflow-unavailable',
          reason: 'vault outflow alert storage migration pending; nothing was saved — try again shortly',
        },
        503,
        corsOrigin,
      );
    }
    if (err instanceof OptOutStorageUnavailableError) {
      return json(
        {
          error: 'optout-unavailable',
          reason: 'alert settings storage migration pending — try again shortly',
        },
        503,
        corsOrigin,
      );
    }
    throw err;
  }
  if (outcome.kind === 'superseded') return superseded(corsOrigin);
  if (outcome.kind === 'unknown') {
    return json(
      {
        error: 'protection-unknown',
        reason: 'could not check whether this wallet has protected mode on; nothing was changed, try again later',
      },
      503,
      corsOrigin,
    );
  }
  return json(
    {
      ok: true,
      // What happened to the Push opt-in this save carried, if any. Absent
      // from older agents, which the app reads as "stored" — the behaviour
      // those agents had. A refused NEW opt-in never reaches here (409 above).
      push,
      // What was written, and what waits for a protected account's delay.
      saved: outcome.saved,
      waiting: outcome.waiting,
      // After a request to keep the settings: what they are, for a browser
      // that did not know them.
      ...(outcome.inForce ? { in_force: outcome.inForce } : {}),
    },
    200,
    corsOrigin,
  );
}

async function handleIssueTelegramLink(
  req: Request,
  env: Env,
): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const body = read.value;
  // Unlike the other settings endpoints, issuing a link code REQUIRES
  // wallet-ownership proof: completing the handshake redirects the
  // wallet's whole alert stream to whichever chat sends the code (and
  // seeds a thresholds row for first-time wallets), so a body-trusted
  // wallet here would let any caller subscribe a victim's alerts to
  // their own Telegram. EIP-191 signature over the fixed message in
  // `linkAuth.ts`, same pattern as the erasure endpoints.
  const parsed = parseSignedLinkRequest(body);
  if (!parsed.ok) {
    return json(
      { error: 'invalid-payload', reason: parsed.reason },
      400,
      corsOrigin,
    );
  }
  const verified = await authoriseAlertRequest(req, env, parsed.req, 'link');
  if (!verified.ok) return refusal(verified, corsOrigin);

  // The wallet's `user_thresholds` row is made before any code exists (see
  // `issueTelegramLinkCode`); if it or the code cannot be made, the request
  // is refused and the app says linking failed, rather than a handshake that
  // later reports alerts working while nothing would be sent.
  // #3836 — the code is issued only when no later-signed link or unlink
  // request for the wallet and chain was applied; the order check, its mark
  // and the code are one step in the Telegram state.
  let code: string;
  try {
    const issued = await issueTelegramLinkCode(
      stateStub(env),
      (wallet, chainId) => ensureThresholdsRow(env.DB, wallet, chainId),
      parsed.req.wallet,
      parsed.req.chain_id,
      Math.floor(Date.now() / 1000),
      parsed.req.issuedAt,
    );
    if (issued.kind === 'superseded') return superseded(corsOrigin);
    code = issued.code;
  } catch (err) {
    console.error('[agent] no link code issued:', redactedError(err));
    return json({ error: 'link-unavailable' }, 503, corsOrigin);
  }
  // Build the Telegram deep link from the operator-configured bot
  // username. Both `TG_BOT_TOKEN` AND `TG_BOT_USERNAME` must be set:
  // the token authenticates message sends, the username is the
  // user-visible handle in the `https://t.me/<handle>?start=...`
  // deep link. Without the username we deliberately return a null
  // bot_url so the frontend falls back to a copy-the-code flow
  // instead of pointing users at a placeholder bot they can't reach.
  const botUrl =
    env.TG_BOT_TOKEN && env.TG_BOT_USERNAME
      ? `https://t.me/${encodeURIComponent(env.TG_BOT_USERNAME)}?start=${code}`
      : null;
  return json({ ok: true, code, bot_url: botUrl }, 200, corsOrigin);
}

/** #3246 — what the alert-channel flows need: the Telegram state object
 *  (#1722), the owner's locale, a Telegram send (none without a bot token),
 *  the chain protection reader and the clock. */
function channelDeps(env: Env): ChannelDeps {
  const token = env.TG_BOT_TOKEN;
  return {
    state: stateStub(env),
    locales: d1LocaleReader(env.DB),
    send: token ? (chatId, text) => sendMessage(token, chatId, text) : null,
    read: chainProtectionReader(env),
    now: Math.floor(Date.now() / 1000),
    pushChange: (wallet, chainId) => pushChatChanged(env, wallet, chainId),
    ...(pushMeant(env) ? { push: (wallet, chainId, text) => pushNotice(env, wallet, chainId, text) } : {}),
  };
}

/**
 * #3346 — the Push notice that a wallet's Telegram alert chat changed on a
 * network, sent by this Worker's own rail to a wallet that opted in to Push.
 * It names the network only: no phrase and no chat, and its one link is the
 * app's own origin. Best effort: a failure is logged and nothing else waits
 * on it.
 */
async function pushChatChanged(env: Env, wallet: string, chainId: number): Promise<void> {
  if (!pushSignerOf(env)) return;
  await pushNotice(env, wallet, chainId, (locale) => chatChangedPush(locale, networkName(chainId)));
}

/** One notice from this Worker's own Push rail to `wallet`, in the locale it
 *  chose, when it gets Push alerts on `chainId`; its one link is the app's
 *  own origin. Never throws: `failed` when the rail or the read did not take
 *  it, `none` when the wallet has no Push alerts. */
async function pushNotice(
  env: Env,
  wallet: string,
  chainId: number,
  text: (locale: string | null) => PushText,
): Promise<'accepted' | 'failed' | 'none'> {
  try {
    const row = await env.DB.prepare(`SELECT push_channel, locale FROM user_thresholds WHERE wallet = ? AND chain_id = ?`)
      .bind(wallet.toLowerCase(), chainId)
      .first<{ push_channel: string | null; locale: string | null }>();
    if (!row?.push_channel) return 'none';
    const attempt = await sendPush(pushRailConfigOf(env), {
      subscriber: wallet,
      ...text(row.locale),
      deepLinkUrl: linkOrigin(env.FRONTEND_ORIGIN.split(',')[0]!.trim()) ?? undefined,
    });
    return attempt === 'accepted' ? 'accepted' : 'failed';
  } catch (err) {
    console.error('[agent] Push notice not sent:', redactedError(err));
    return 'failed';
  }
}

/** #3346 — `text` led by the alert phrase each (wallet, chat) pair was last
 *  told for the network the message is about, when any. A state object that cannot be read sends the text as it
 *  is: a message without the phrase reads as suspect, never as trusted. */
async function markedText(
  env: Env,
  items: { wallet: string; chatId: string; chainId: number }[],
  locale: string | null | undefined,
  text: string,
): Promise<string> {
  if (items.length === 0) return text;
  try {
    const marks = await stateStub(env).phraseMarksOf(items.map((i) => ({ wallet: i.wallet.toLowerCase(), chatId: i.chatId, chainId: i.chainId })));
    return phraseCopy.mark(locale, marks, text);
  } catch (err) {
    console.error('[agent] phrase marks unreadable:', redactedError(err));
    return text;
  }
}

/** #3434 — the owner vault-outflow alert pass, chain by chain. One chain's
 *  failure is logged and the next chain still runs. */
async function runVaultOutflowAlerts(env: Env, budget: AlertBudget): Promise<void> {
  const routes = keeperRouteDeps(env);
  const state = stateStub(env);
  const protection = chainProtectionReader(env);
  const push = ownPassPush(env);
  for (const chain of rotated(getChainConfigs(env), 'outflow')) {
    try {
      const r = await runVaultOutflowPass({
        db: env.DB,
        chainId: chain.id,
        now: Math.floor(Date.now() / 1000),
        chatsOf: (pairs) => state.chatsOf(pairs),
        deliver: (m, chatId) => deliver(m, chatId, routes),
        protection,
        label: assetLabeler(chain.rpc, budget),
        push,
        budget,
      });
      if (r.sent > 0 || r.heldForRetry) console.log(`[agent] vault outflow chain ${chain.id}: sent ${r.sent}, held ${r.heldForRetry}`);
    } catch (err) {
      console.error(`[agent] vault outflow chain ${chain.id} failed:`, redactedError(err));
    }
  }
}

/** #3434 — the EIP-7702 delegation watch, chain by chain. The wallets' code
 *  is read in one batched request per chain, after the endpoint has shown it
 *  serves that chain (`verifyRpcChainIdentity`): a mis-pointed endpoint must
 *  not record, or announce, a delegation from another network. */
async function runDelegationWatch(env: Env, budget: AlertBudget): Promise<void> {
  const routes = keeperRouteDeps(env);
  const state = stateStub(env);
  const push = ownPassPush(env);
  for (const chain of rotated(getChainConfigs(env), 'delegation')) {
    try {
      // The identity probe: at most one request, charged before it is made.
      if (!takeBudget(budget, 1)) break;
      const client = createPublicClient({ transport: viemHttp(chain.rpc, { batch: true, retryCount: 0, timeout: 5_000 }) });
      const identity = await verifyRpcChainIdentity(client, chain.id, chain.rpc, 'delegationWatch');
      if (!identity.ok) continue;
      const r = await runDelegationPass({
        db: env.DB,
        chainId: chain.id,
        now: Math.floor(Date.now() / 1000),
        codesOf: async (wallets) => {
          const read = await Promise.allSettled(wallets.map((w) => client.getCode({ address: w as Address })));
          return read.map((x) => (x.status === 'fulfilled' ? (x.value ?? '0x') : null));
        },
        chatsOf: (pairs) => state.chatsOf(pairs),
        deliver: (m, chatId) => deliver(m, chatId, routes),
        push,
        budget,
      });
      if (r.changed > 0) console.log(`[agent] delegation watch chain ${chain.id}: ${r.changed} changed, ${r.told} told`);
    } catch (err) {
      console.error(`[agent] delegation watch chain ${chain.id} failed:`, redactedError(err));
    }
  }
}

/** #3422 — the vault code change alerts, chain by chain. The registry is the
 *  deployment's `vaultBeacon`; each owner's vault is read through it in one
 *  batched request, after the endpoint has shown it serves that chain
 *  (`verifyRpcChainIdentity`). */
async function runVaultCodeAlerts(env: Env, budget: AlertBudget): Promise<void> {
  const routes = keeperRouteDeps(env);
  const state = stateStub(env);
  const protection = chainProtectionReader(env);
  const push = ownPassPush(env);
  for (const chain of rotated(getChainConfigs(env), 'vaultCode')) {
    try {
      const beacon = getDeployment(chain.id)?.vaultBeacon?.toLowerCase() ?? null;
      if (!beacon) continue;
      // The identity probe: at most one request, charged before it is made.
      if (!takeBudget(budget, 1)) break;
      const client = createPublicClient({ transport: viemHttp(chain.rpc, { batch: true, retryCount: 0, timeout: 5_000 }) });
      const identity = await verifyRpcChainIdentity(client, chain.id, chain.rpc, 'vaultCodeAlerts');
      if (!identity.ok) continue;
      const r = await runVaultCodePass({
        db: env.DB,
        chainId: chain.id,
        beacon,
        now: Math.floor(Date.now() / 1000),
        stateOf: (vault) => readVaultCodeState(client, beacon as Address, vault as Address),
        protection,
        chatsOf: (pairs) => state.chatsOf(pairs),
        deliver: (m, chatId) => deliver(m, chatId, routes),
        push,
        budget,
      });
      if (r.read > 0 || r.told > 0 || r.retry > 0) {
        console.log(`[agent] vault code chain ${chain.id}: read ${r.read}, told ${r.told}, skipped ${r.skipped}, retry ${r.retry}`);
      }
    } catch (err) {
      console.error(`[agent] vault code chain ${chain.id} failed:`, redactedError(err));
    }
  }
}

/** #3422 — a vault's standing in the registry, in one batched request; a
 *  field whose read failed is null. */
async function readVaultCodeState(client: PublicClient, beacon: Address, vault: Address): Promise<VaultCodeState> {
  const abi = VaultBeaconABI as Abi;
  const [runs, pinned, pending, current, delay] = await Promise.allSettled([
    client.readContract({ address: beacon, abi, functionName: 'resolvedVersionOf', args: [vault] }),
    client.readContract({ address: beacon, abi, functionName: 'pinnedVersion', args: [vault] }),
    client.readContract({ address: beacon, abi, functionName: 'pendingPinOf', args: [vault] }),
    client.readContract({ address: beacon, abi, functionName: 'currentVersionId', args: [] }),
    client.readContract({ address: beacon, abi, functionName: 'pinDelay', args: [vault] }),
  ]);
  const num = (r: PromiseSettledResult<unknown>): number | null =>
    r.status === 'fulfilled' && typeof r.value === 'bigint' && r.value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(r.value) : null;
  const pinPending =
    pending.status === 'fulfilled' && Array.isArray(pending.value) && typeof pending.value[1] === 'bigint' ? pending.value[1] > 0n : null;
  return { runs: num(runs), pinned: num(pinned), pinPending, pinDelay: num(delay), current: num(current) };
}

/** #3769 — the alerts for loans a wallet watches without holding them. With
 *  no bot token nothing could be told, so nothing is checked. */
async function runWatchedLoans(env: Env, budget: AlertBudget): Promise<void> {
  // First, and whatever the bot for users can do: the operators' own notice.
  await runReplayOpsNotice(env, budget).catch((err) => console.error('[agent] replay notice failed:', redactedError(err)));
  const routes = keeperRouteDeps(env);
  if (!routes.send) return;
  const chains = rotated(getChainConfigs(env), 'watchedLoans');
  const r = await runWatchedLoanAlerts({
    chains,
    state: stateStub(env),
    loans: (chainId, ids) => d1LoansOf(env.DB, chainId, ids),
    reader: (chain) => viemWatchReader(chain, chains.find((c) => c.id === chain.id)!.rpc),
    deliver: (m, chatId) => deliver(m, chatId, routes),
    budget,
    now: Math.floor(Date.now() / 1000),
  });
  if (r.sent > 0) console.log(`[agent] watched loans: sent ${r.sent}`);
}

/** Operations learn of an index replay here (`replayOpsNotice.ts`): this
 *  minute's pass is always on and the notice needs one read when there is
 *  nothing to say. */
async function runReplayOpsNotice(env: Env, budget: AlertBudget): Promise<void> {
  const token = env.TG_OPS_BOT_TOKEN;
  const chatId = env.TG_OPS_CHAT_ID;
  if (!token || !chatId) return;
  await tellOpsOfReplays({
    db: env.DB,
    now: Math.floor(Date.now() / 1000),
    tell: async (text) => (await sendMessage(token, chatId, text)) === 'accepted',
    networkName,
    budget,
  });
}

/** #3434 / #3422 — each owner alert pass's arming switch and runner. */
const OWNER_PASS_SWITCH: Record<
  OwnerAlertPass,
  (env: Pick<Env, 'VAULT_OUTFLOW_ALERTS_ENABLED' | 'DELEGATION_WATCH_ENABLED' | 'VAULT_CODE_ALERTS_ENABLED'>) => string | undefined
> = {
  outflow: (env) => env.VAULT_OUTFLOW_ALERTS_ENABLED,
  delegation: (env) => env.DELEGATION_WATCH_ENABLED,
  vaultCode: (env) => env.VAULT_CODE_ALERTS_ENABLED,
  // #3769 — always on: it messages only wallets that asked, about the loans
  // they named, and with no watch kept it does nothing.
  watchedLoans: () => 'true',
};
const OWNER_PASS_RUN: Record<OwnerAlertPass, (env: Env, budget: AlertBudget) => Promise<void>> = {
  outflow: runVaultOutflowAlerts,
  delegation: runDelegationWatch,
  vaultCode: runVaultCodeAlerts,
  watchedLoans: runWatchedLoans,
};

/** #3434 — the networks in an order that turns each invocation of `pass`, so
 *  one busy network does not take the shared budget every time and leave the
 *  others waiting. */
function rotated<T>(chains: readonly T[], pass: OwnerAlertPass): T[] {
  if (chains.length <= 1) return [...chains];
  const start = Math.floor(Date.now() / (OWNER_PASS_CADENCE_MINUTES[pass] * 60_000)) % chains.length;
  return [...chains.slice(start), ...chains.slice(0, start)];
}

/** #3434 — the one Push sender for owner alerts, the agent's own and the
 *  keeper's. The notice itself is written by the one Push renderer
 *  (`ownerAlertPush.ts`, #4889). */
function ownerAlertPush(env: Env): OwnerAlertPush {
  return makeOwnerAlertPush({
    db: env.DB,
    appOrigin: env.FRONTEND_ORIGIN.split(',')[0]!.trim(),
    chainName: networkName,
    meant: pushMeant(env),
    send: (notice) => sendPush(pushRailConfigOf(env), notice),
  });
}

/** The same sender for the agent's own passes, which only need to know
 *  whether the notice was sent; undefined when Push alerts are not offered or this agent has no Push signer. */
function ownPassPush(env: Env): ((wallet: string, m: AddressedAlert) => Promise<boolean>) | undefined {
  if (!pushSignerOf(env)) return undefined;
  const push = ownerAlertPush(env);
  return async (wallet, m) => (await push(wallet, m)) === 'sent';
}

/** #1722 — what the keeper routes need: the token, the state object, the
 *  owner's locale, a Telegram send, a Push send, this bundle's Diamonds and the app's
 *  origin. */
function keeperRouteDeps(env: Env): KeeperRouteDeps {
  const token = env.TG_BOT_TOKEN;
  return {
    token: env.KEEPER_AGENT_TOKEN,
    state: stateStub(env),
    locales: d1LocaleReader(env.DB),
    send: token ? (chatId, text) => sendMessage(token, chatId, text) : undefined,
    push: ownerAlertPush(env),
    diamondOf: (chainId) => getDeployment(chainId)?.diamond ?? null,
    chainName: networkName,
    appOrigin: env.FRONTEND_ORIGIN.split(',')[0]!.trim(),
    now: () => Math.floor(Date.now() / 1000),
    graceRelay: (r) => handOffGraceOrder(env, r),
  };
}

/** #1033 — clear a stored wallet ↔ Telegram link. Requires the same
 *  EIP-191 wallet-ownership proof as link issuance, over the unlink-
 *  scoped message (round 5): the Origin gate is not authentication —
 *  a non-browser caller can spoof an allowed Origin, and silently
 *  stopping a victim wallet's HF / due-date alerts right before a
 *  grace window is alert suppression, not settings churn.
 *  Idempotent: unlinking a wallet with no link is still `ok`. */
async function handleUnlinkTelegram(
  req: Request,
  env: Env,
): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const body = read.value;
  const parsed = parseSignedLinkRequest(body);
  if (!parsed.ok) {
    return json(
      { error: 'invalid-payload', reason: parsed.reason },
      400,
      corsOrigin,
    );
  }
  const verified = await authoriseAlertRequest(req, env, parsed.req, 'unlink');
  if (!verified.ok) return refusal(verified, corsOrigin);
  // The clear's SCOPE follows the authority that signed (#2013 round
  // 3 P1). An ECDSA key is the wallet's universal controller, so its
  // unlink honours the privacy promise wallet-wide (see
  // requestUnlink). A smart account verified via its contract has
  // authority only on the chain whose contract approved — divergent
  // per-chain controllers are real (Safe owners drift apart) — so a
  // chain-verified unlink clears exactly the signed chain_id's rows,
  // and silencing the wallet's other chains needs each chain's own
  // controller to sign.
  //
  // #3246 — while the wallet's account is protected on a row's chain, that
  // row's chat is not removed at once: the removal waits the account's delay,
  // the chat keeps every alert until then and is told, and it may CANCEL.
  // Rows on chains without protection clear at once, as before. When any
  // row's protection cannot be read, nothing changes (503), so a failed read
  // never silences a protected account.
  const wallet = parsed.req.wallet;
  const outcome = await requestUnlink(
    channelDeps(env),
    wallet,
    verified.via === 'chain' ? parsed.req.chain_id : null,
    parsed.req.issuedAt,
  );
  if (outcome.kind === 'superseded') return superseded(corsOrigin);
  if (outcome.kind === 'unknown') {
    return json(
      {
        error: 'protection-unknown',
        reason: 'could not check whether this wallet has protected mode on; nothing was changed, try again later',
      },
      503,
      corsOrigin,
    );
  }
  // The response NAMES the scope that applied (#2013 round 4 P1), so
  // the app can confirm honestly instead of announcing a wallet-wide
  // disconnect a chain-scoped authority did not buy. `pending` lists the
  // chains whose removal waits (#3246); those chats still get alerts.
  return json(
    {
      ok: true,
      scope: verified.via === 'chain' ? 'chain' : 'wallet',
      ...(outcome.pending.length > 0 ? { pending: outcome.pending } : {}),
    },
    200,
    corsOrigin,
  );
}

/**
 * #3346 — set the wallet's alert phrase, with the recognition marker picked
 * beside it (#4888). The body carries the phrase, the marker id and the
 * request key; the signed message names none of them, only their
 * fingerprint, which is recomputed here from the three. So a signature verifies
 * only for the phrase it was made over, and a public approval (a contract
 * wallet's) never shows the phrase. A phrase that is not already in its one
 * accepted form is refused by name, before anything is claimed: it is never
 * cleaned into a phrase the owner did not type.
 *
 * The phrase, the marker and the request key never reach a log, a
 * diagnostic or an error text: every refusal below names the rule, never
 * the value.
 */
async function handleSetAlertPhrase(req: Request, env: Env): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const body = read.value as Record<string, unknown> | null;
  const parsed = parseSignedLinkRequest(body);
  if (!parsed.ok) return json({ error: 'invalid-payload', reason: parsed.reason }, 400, corsOrigin);
  const phrase = body?.phrase;
  if (typeof phrase !== 'string') return json({ error: 'invalid-payload', reason: 'phrase must be a string' }, 400, corsOrigin);
  const problem = alertPhraseProblem(phrase);
  if (problem) return json({ error: 'phrase-refused', reason: problem }, 400, corsOrigin);
  // #4888 — the recognition marker picked with the phrase: an id on the
  // fixed list, 0 (or left out) for none. The fingerprint covers it, so a
  // marker the owner did not sign is refused with the signature.
  const marker = body?.marker ?? ALERT_MARKER_NONE;
  if (!isAlertMarkerId(marker)) return json({ error: 'invalid-payload', reason: 'marker must be an id on the list' }, 400, corsOrigin);
  const fingerprint = alertPhraseFingerprint(parsed.req.requestKey, phrase, marker);
  const verified = await authoriseAlertRequest(req, env, parsed.req, { action: 'set-phrase', fingerprint });
  if (!verified.ok) return refusal(verified, corsOrigin);
  const now = Math.floor(Date.now() / 1000);
  // The scope follows the signer's authority, as unlink's does: a key's
  // signature speaks for the wallet on every network; a contract wallet's
  // approval only for the network the signed text names.
  const outcome = await stateStub(env).setPhrase(
    parsed.req.wallet.toLowerCase(),
    verified.via === 'chain' ? parsed.req.chain_id : null,
    { phrase, marker },
    parsed.req.issuedAt,
    now,
  );
  if (outcome.kind === 'superseded') return superseded(corsOrigin);
  if (outcome.kind === 'no-private-chat') {
    return json(
      { error: 'no-private-chat', reason: 'link a private Telegram chat first; nothing was changed' },
      409,
      corsOrigin,
    );
  }
  await tellPhraseNow(env);
  return json({ ok: true, groupLinked: outcome.groupLinked, scope: outcome.scope }, 200, corsOrigin);
}

/** #3346 — remove the wallet's alert phrase (its own signed text). */
async function handleClearAlertPhrase(req: Request, env: Env): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const parsed = parseSignedLinkRequest(read.value);
  if (!parsed.ok) return json({ error: 'invalid-payload', reason: parsed.reason }, 400, corsOrigin);
  const verified = await authoriseAlertRequest(req, env, parsed.req, 'clear-phrase');
  if (!verified.ok) return refusal(verified, corsOrigin);
  const outcome = await stateStub(env).setPhrase(
    parsed.req.wallet.toLowerCase(),
    verified.via === 'chain' ? parsed.req.chain_id : null,
    null,
    parsed.req.issuedAt,
    Math.floor(Date.now() / 1000),
  );
  if (outcome.kind === 'superseded') return superseded(corsOrigin);
  await tellPhraseNow(env);
  return json({ ok: true, scope: outcome.kind === 'set' ? outcome.scope : null }, 200, corsOrigin);
}

/** The notices a phrase change queued, tried at once; the tick retries
 *  what this does not send. */
async function tellPhraseNow(env: Env): Promise<void> {
  try {
    await sendPhraseNotices(channelDeps(env));
  } catch (err) {
    console.error('[agent] phrase notices deferred to the tick:', redactedError(err));
  }
}

/** #3346 — whether `wallet` has an alert phrase on `chainId`, since when,
 *  whether it is that network's own or the wallet's on every network, and
 *  whether a marker is set with it (#4888). Never the phrase itself and
 *  never the marker's id. */
async function handleAlertPhraseStatus(url: URL, env: Env, corsOrigin: string): Promise<Response> {
  const wallet = url.searchParams.get('wallet') ?? '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) return json({ error: 'invalid-wallet' }, 400, corsOrigin);
  const chainRaw = url.searchParams.get('chainId') ?? '';
  if (!/^[1-9][0-9]{0,15}$/.test(chainRaw)) return json({ error: 'invalid-chain' }, 400, corsOrigin);
  const status = await stateStub(env).phraseStatus(wallet.toLowerCase(), Number(chainRaw));
  return json({ set: status.set, setAt: status.setAt, scope: status.scope, markerSet: status.markerSet }, 200, corsOrigin);
}

/**
 * #3573 — the owner's read of the Telegram link on one network: whether a
 * chat is linked, since when, and the removal or chat move waiting there
 * under protected mode, with when it takes effect (null while the chat
 * being removed has not been told, so the wait has not started). It reads
 * the Telegram state object, the one record the alerts are sent from, so
 * the app can stop stating a link from what one browser remembers.
 *
 * Signed and accepted once, like every alert request: whether a wallet has
 * Telegram alerts, and when a protected owner's chat is about to change, is
 * the owner's to know. A contract wallet's approval speaks for the signed
 * network, and this read covers only that network anyway. The answer never
 * gives a chat id: it names the linked chat only by the label its last
 * handshake carried (the account's @username or name, or a group's title)
 * and whether it is private, so the owner can see which Telegram account
 * the alerts go to. A state object that cannot be reached is 503
 * `status-unavailable`, never an answer of "not linked".
 */
export async function handleTelegramLinkStatus(
  req: Request,
  env: Env,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  checker: ChainSigChecker = verifyOnChain,
): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const parsed = parseSignedLinkRequest(read.value);
  if (!parsed.ok) return json({ error: 'invalid-payload', reason: parsed.reason }, 400, corsOrigin);
  const verified = await authoriseAlertRequest(req, env, parsed.req, 'link-status', nowSeconds, checker);
  if (!verified.ok) return refusal(verified, corsOrigin);
  let status: LinkStatus;
  try {
    status = await stateStub(env).linkStatus(parsed.req.wallet.toLowerCase(), parsed.req.chain_id);
  } catch (err) {
    console.error('[agent] link status unreadable:', redactedError(err));
    return json({ error: 'status-unavailable' }, 503, corsOrigin);
  }
  return json(
    {
      ok: true,
      chain_id: parsed.req.chain_id,
      linked: status.linkedAt !== null,
      linked_at: status.linkedAt,
      pending: status.pending
        ? {
            kind: status.pending.kind,
            delay_seconds: status.pending.delaySeconds,
            requested_at: status.pending.requestedAt,
            effective_at: status.pending.effectiveAt,
          }
        : null,
      // Which Telegram account or group the alerts go to, as the chat's last
      // handshake saw it: told only to the owner, on this signed read, so
      // they can see whether the right account is linked. Never the chat id.
      chat: status.chat ? { kind: status.chat.kind, label: status.chat.label } : null,
    },
    200,
    corsOrigin,
  );
}

/** UX-012 — push a single test alert to the wallet's linked Telegram
 *  chat. Signature-gated over the `test-alert`-scoped message: sending
 *  a Telegram message is an outbound side-effect, so it earns the same
 *  ownership proof as link / unlink — otherwise a spoofed-Origin caller
 *  who knows a linked wallet's public address could spam that user's
 *  chat. Returns 404 `not-linked` when no chat id is stored yet (the
 *  handshake never completed), which is exactly the fumbled-handshake
 *  case this round-trip exists to catch. */
/** Minimum seconds between test-alert sends for one wallet. A signed
 *  body is replay-valid for its whole window (#3836: up to seven days
 *  for a contract's approval), and each send is a
 *  real Telegram message; this per-wallet cooldown bounds a copied body
 *  or a buggy retry loop to one message per minute (Codex #1175). One
 *  legitimate test proves the link, so a 60s floor never impedes the
 *  real flow. */
const TEST_ALERT_COOLDOWN_SECONDS = 60;

async function handleTestTelegram(req: Request, env: Env): Promise<Response> {
  const corsOrigin = resolveAllowedOrigin(req, env);
  if (!env.TG_BOT_TOKEN) {
    return json({ error: 'bot-not-configured' }, 503, corsOrigin);
  }
  const read = await readJsonBody(req, MAX_SIGNED_REQUEST_BODY_BYTES);
  if (!read.ok) return json({ error: read.error }, read.status, corsOrigin);
  const body = read.value;
  const parsed = parseSignedLinkRequest(body);
  if (!parsed.ok) {
    return json(
      { error: 'invalid-payload', reason: parsed.reason },
      400,
      corsOrigin,
    );
  }
  const now = Math.floor(Date.now() / 1000);
  const verified = await authoriseAlertRequest(req, env, parsed.req, 'test-alert', now);
  if (!verified.ok) return refusal(verified, corsOrigin);
  const linked = await getTelegramChatId(
    stateStub(env),
    d1LocaleReader(env.DB),
    parsed.req.wallet,
    parsed.req.chain_id,
  );
  if (!linked) {
    // No chat stored — the bot handshake didn't complete. Distinct 404
    // so the frontend can say "send the code to the bot first" rather
    // than pretend the test succeeded.
    return json({ error: 'not-linked' }, 404, corsOrigin);
  }
  // Replay/loop protection: a valid signature stays usable for the whole
  // 10-minute window. Reserve the per-wallet slot with an ATOMIC
  // compare-and-set BEFORE sending, so parallel replays of one body
  // can't each read the same old timestamp and all fire — only the one
  // request that flips the stamp wins; the rest get 429. Reserving
  // before the send means a failed send still holds the slot (the user
  // waits out the cooldown), the race-free trade the guarantee needs.
  const reserved = await reserveTestAlert(
    env.DB,
    parsed.req.wallet,
    parsed.req.chain_id,
    now,
    TEST_ALERT_COOLDOWN_SECONDS,
  );
  if (!reserved) {
    // Its own name (#3836): this limit applies after the request was
    // recorded as used, unlike every `rate-limited` answer, so the app
    // drops the request rather than keeping it to send again.
    return json({ error: 'test-alert-cooldown' }, 429, corsOrigin);
  }
  // `sendMessage` returns whether Telegram accepted the send. A silent
  // failure here would let the frontend mark the wallet "verified" when
  // the message never arrived, so surface a hard failure as 502 and
  // keep the round-trip honest.
  // EXPLICIT, not truthy (#2213 r24 `4015538638`). `sendMessage` now returns
  // a verdict rather than a boolean, and every non-accepted verdict is a
  // non-empty string — so a surviving `if (!ok)` would read a refusal as
  // success, which is the exact silent-misread this PR keeps finding.
  const outcome = await sendMessage(
    env.TG_BOT_TOKEN,
    linked.chatId,
    await markedText(env, [{ wallet: parsed.req.wallet, chatId: linked.chatId, chainId: parsed.req.chain_id }], linked.locale, testAlert(linked.locale)),
  );
  if (outcome !== 'accepted') {
    return json({ error: 'send-failed' }, 502, corsOrigin);
  }
  return json({ ok: true }, 200, corsOrigin);
}

async function handleTelegramWebhook(
  req: Request,
  env: Env,
): Promise<Response> {
  if (!env.TG_BOT_TOKEN) {
    return new Response('bot-not-configured', { status: 503 });
  }
  // Only Telegram's own deliveries (#2753): the webhook is registered
  // with a secret derived from the bot token, and Telegram returns it
  // on every update. Anything else is refused before its body is read.
  if (!(await isTelegramDelivery(req, env.TG_BOT_TOKEN))) {
    return new Response('unauthorized', { status: 401 });
  }

  const read = await readJsonBody(req, MAX_TELEGRAM_UPDATE_BYTES);
  if (!read.ok) return new Response(read.error, { status: read.status });
  const update = read.value as TelegramUpdate;

  // #3088 — the emergency LOCK command, before the handshake: a LOCK is
  // never a link code. Recorded for the keeper, which locks and answers.
  const lock = extractLockCommand(update);
  if (lock) {
    if (!lock.isPrivate) {
      await sendMessage(env.TG_BOT_TOKEN, lock.chatId, lockPrivateOnly('en'));
      return new Response('ok', { status: 200 });
    }
    // A request that could not be recorded is said to be so, and acked, so
    // Telegram does not redeliver it as a lock long after it was asked.
    const nowSec = Math.floor(Date.now() / 1000);
    let links: Awaited<ReturnType<typeof recordLockRequests>>;
    try {
      links = await recordLockRequests(
        stateStub(env),
        d1LocaleReader(env.DB),
        lock.chatId,
        lock.updateId,
        lock.sentAt,
        nowSec,
        CURRENT_DIAMONDS,
      );
    } catch (err) {
      console.error('[agent] LOCK not recorded:', redactedError(err));
      await sendMessage(env.TG_BOT_TOKEN, lock.chatId, lockNotRecorded('en'));
      return new Response('ok', { status: 200 });
    }
    const locale = links[0]?.locale ?? 'en';
    // Judged on the clock the record step used: a LOCK sent longer ago than
    // the keeper's age limit is answered and never recorded. One with no send
    // time cannot be dated, and is answered as not recorded.
    const lockLinks = links.map((l) => ({ wallet: l.wallet, chatId: lock.chatId, chainId: l.chainId }));
    if (links.length > 0 && lockRequestIsStale(lock.sentAt, nowSec)) {
      await sendMessage(
        env.TG_BOT_TOKEN,
        lock.chatId,
        await markedText(env, lockLinks, locale, lock.sentAt === null ? lockNotRecorded(locale) : lockStale(locale)),
      );
      return new Response('ok', { status: 200 });
    }
    const entry = (l: (typeof links)[number]) => ({ walletShort: `${l.wallet.slice(0, 8)}…${l.wallet.slice(-6)}`, chainId: l.chainId });
    const recorded = links.filter((l) => l.recorded).map(entry);
    const notRunning = links.filter((l) => !l.recorded).map(entry);
    const parts =
      links.length === 0
        ? [lockNotLinked(locale)]
        : [
            ...(recorded.length > 0 ? [lockRecorded(locale, recorded)] : []),
            ...(notRunning.length > 0 ? [lockNotRunning(locale, notRunning)] : []),
          ];
    await sendMessage(env.TG_BOT_TOKEN, lock.chatId, await markedText(env, lockLinks, locale, parts.join('\n\n')));
    return new Response('ok', { status: 200 });
  }

  // #3246 — CANCEL stops every pending removal of this chat. Only the chat
  // a change would silence may cancel it, and only from a private chat.
  const cancel = extractCancelCommand(update);
  if (cancel) {
    try {
      await cancelFromChat(channelDeps(env), cancel.chatId, cancel.isPrivate);
    } catch (err) {
      // Nothing was cancelled (the state object could not be reached).
      // Say so, like LOCK does, so the owner sends it again instead of
      // believing the change was stopped.
      console.error('[agent] CANCEL not handled:', redactedError(err));
      if (env.TG_BOT_TOKEN) {
        await sendMessage(env.TG_BOT_TOKEN, cancel.chatId, channelCopy.cancelNotRecorded(null)).catch(() => undefined);
      }
    }
    return new Response('ok', { status: 200 });
  }

  const extracted = extractLinkCode(update);
  if (!extracted) {
    const status = extractStatusCommand(update);
    if (status) {
      let links: Awaited<ReturnType<typeof linksOfChat>> | null;
      try {
        links = await linksOfChat(stateStub(env), d1LocaleReader(env.DB), status.chatId);
      } catch (err) {
        console.error('[agent] chat links unreadable:', redactedError(err));
        links = null;
      }
      const locale = links?.[0]?.locale ?? 'en';
      const entries = links?.map((l) => ({ walletShort: `${l.wallet.slice(0, 8)}…${l.wallet.slice(-6)}`, chainId: l.chainId })) ?? null;
      await sendMessage(
        env.TG_BOT_TOKEN,
        status.chatId,
        await markedText(env, (links ?? []).map((l) => ({ wallet: l.wallet, chatId: status.chatId, chainId: l.chainId })), locale, chatStatus(locale, entries)),
      );
      return new Response('ok', { status: 200 });
    }
    // Not a code or a question — ignore silently. Telegram expects 200 for acked
    // updates; replying 200 stops it from retrying the push.
    return new Response('ok', { status: 200 });
  }
  const { chatId, code, isPrivate, label } = extracted;
  // #3346 — the chat's type, recorded before the code is used, so a failure
  // here leaves the code for Telegram's redelivery: only a private chat is
  // ever shown the owner's alert phrase. Its label goes with it, for the
  // owner's signed status read.
  await stateStub(env).recordChatType(chatId, isPrivate, Math.floor(Date.now() / 1000), label);
  const match = await consumeTelegramLinkCode(stateStub(env), d1LocaleReader(env.DB), code, Math.floor(Date.now() / 1000));
  if (!match) {
    // No locale to look up (the row didn't resolve); fall back to en.
    await sendMessage(env.TG_BOT_TOKEN, chatId, handshakeExpired('en'));
    return new Response('ok', { status: 200 });
  }

  // #3246 — a different chat taking over from the one linked now waits
  // the account's delay while it is protected; `requestRelink` tells both
  // chats. Linking where none is linked, or the same chat again, is at once.
  // The wallet's `user_thresholds` row was made when this code was issued
  // (`handleIssueTelegramLink`), so the alerts the reply promises have a row
  // to be found through.
  const relink = await requestRelink(channelDeps(env), match.wallet, match.chainId, chatId, match.locale);
  if (relink !== 'linked') return new Response('ok', { status: 200 });
  const walletShort = `${match.wallet.slice(0, 8)}…${match.wallet.slice(-6)}`;
  await sendMessage(
    env.TG_BOT_TOKEN,
    chatId,
    await markedText(env, [{ wallet: match.wallet, chatId, chainId: match.chainId }], match.locale, handshakeLinked(match.locale, walletShort, match.chainId)),
  );
  return new Response('ok', { status: 200 });
}

// ─── CORS helpers ──────────────────────────────────────────────────

// The CORS policy is the one origin rule in `originGate.ts` (#4891):
// `preflight`, `isAllowedOrigin` and `resolveAllowedOrigin` are imported from
// there and read one route-class table.

function json(data: unknown, status: number, corsOrigin: string): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': corsOrigin,
    },
  });
}

// ─── Body parsers ──────────────────────────────────────────────────

interface PutThresholdsBody {
  wallet: string;
  chain_id: number;
  /** #2000 — the HF bands are optional AS A SET: all three present
   *  (validated) or all three absent, meaning "no band change" — the
   *  stored values are preserved, same contract as `push_channel`
   *  and the pre-notify flag. The bands carry the risky lane's
   *  state, so a client save that did not touch that lane omits
   *  them; before this, a fresh device's default lane state rode
   *  along with every unrelated save. */
  warn_hf?: number;
  alert_hf?: number;
  critical_hf?: number;
  push_channel?: string | null;
  /** #1033 — opt-out for the periodic-interest pre-notify. Optional
   *  boolean in the body; absent means opted in (the historical
   *  behaviour, and what rows created before the column carry). */
  notify_maturity_approaching?: boolean;
  /** #3434 — the vault outflow alert choice: true always, false never, null
   *  back to the default (on while the account's protected mode is on).
   *  Absent: unchanged. */
  notify_vault_outflow?: boolean | null;
  /** Cancel every change that waits and keep the settings as stored. Sent
   *  alone: a save that also chose a setting would say two things. */
  keep_waiting?: true;
}

export function parsePutThresholds(x: unknown): PutThresholdsBody | null {
  if (!x || typeof x !== 'object') return null;
  const b = x as Record<string, unknown>;
  if (typeof b.wallet !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(b.wallet)) {
    return null;
  }
  if (typeof b.chain_id !== 'number') return null;
  // Bands: each field is a number or absent — a present-but-malformed
  // value is a bad request, never silently read as "no change" — and
  // presence is ALL-OR-NONE (#2000): a partial set has no coherent
  // meaning (the three values are one lane state), and letting one
  // band through alone would splice it into stored values no client
  // ever proposed together.
  for (const k of ['warn_hf', 'alert_hf', 'critical_hf'] as const) {
    if (b[k] !== undefined && typeof b[k] !== 'number') return null;
  }
  const bandCount = [b.warn_hf, b.alert_hf, b.critical_hf].filter(
    (v) => v !== undefined,
  ).length;
  if (bandCount !== 0 && bandCount !== 3) return null;
  if (bandCount === 3) {
    // Sanity: warn > alert > critical > 1.0 is the sensible ordering
    // (though the watcher handles arbitrary orderings safely).
    if (
      !(
        (b.warn_hf as number) > (b.alert_hf as number) &&
        (b.alert_hf as number) > (b.critical_hf as number)
      )
    ) {
      return null;
    }
    if ((b.critical_hf as number) <= 1) return null;
  }
  // #2754 — the only Push value a save can carry is the opt-in the app
  // sends; anything else is a bad request rather than a string stored
  // under a signature that only said "switch on".
  if (b.push_channel !== undefined && b.push_channel !== null && b.push_channel !== 'subscribed') {
    return null;
  }
  // Bands must be finite: the signed message writes them with String(n).
  for (const k of ['warn_hf', 'alert_hf', 'critical_hf'] as const) {
    if (b[k] !== undefined && !Number.isFinite(b[k])) return null;
  }
  if (!Number.isSafeInteger(b.chain_id) || (b.chain_id as number) <= 0) return null;
  // #3434 — present means a choice: a boolean, or null for the default.
  // Anything else is a bad request, never read as "unchanged".
  if ('notify_vault_outflow' in b && b.notify_vault_outflow !== null && typeof b.notify_vault_outflow !== 'boolean') {
    return null;
  }
  const choosesNothing =
    bandCount === 0 && !b.push_channel && b.notify_maturity_approaching === undefined && !('notify_vault_outflow' in b);
  if (b.keep_waiting !== undefined && (b.keep_waiting !== true || !choosesNothing)) return null;
  const push = b.push_channel === 'subscribed' ? 'subscribed' : null;
  return {
    wallet: b.wallet,
    chain_id: b.chain_id,
    ...(bandCount === 3
      ? {
          warn_hf: b.warn_hf as number,
          alert_hf: b.alert_hf as number,
          critical_hf: b.critical_hf as number,
        }
      : {}),
    push_channel: push,
    // Absent/non-boolean → undefined = "no change": an older client
    // updating only its bands must not silently re-enable a stored
    // opt-out. New rows still default to opted in (column default).
    notify_maturity_approaching:
      typeof b.notify_maturity_approaching === 'boolean'
        ? b.notify_maturity_approaching
        : undefined,
    ...('notify_vault_outflow' in b ? { notify_vault_outflow: b.notify_vault_outflow as boolean | null } : {}),
    ...(b.keep_waiting === true ? { keep_waiting: true as const } : {}),
  };
}

// (The unsigned link/unlink body parser lived here until round 5 of
// #1056 — both endpoints now parse via `parseSignedLinkRequest` in
// linkAuth.ts.)
