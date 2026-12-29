/**
 * apps/indexer Worker entry — chain → D1 sync + read-API for the
 * connected app's "indexer-first, chain-fallback" data path.
 *
 * Two entry points:
 *
 *   `scheduled()` — cron tick. It first declines, by name, until every
 *   shared D1 migration in this build is applied (#2410), then runs:
 *     - ingest: `runChainIndexer(env)` pulls the latest Offer / Loan /
 *       VPFI / NFT lifecycle events into D1, or, with Durable Object
 *       ingest on, each chain's ingest DO is pinged to do it;
 *     - `captureBackingSnapshot` — the retained-reserve backing snapshot
 *       for ONE chain per tick, round-robin (#1525);
 *     - `pruneOldCancelledOffers` / `pruneOldWebhookDeliveries` — the
 *       cancelled-offer and webhook-delivery retention prunes;
 *     - `sweepUnpublishedListings` — retries OpenSea publication of
 *       borrower-authorised listings that did not publish at request
 *       time, so marketplace publication is NOT request-only (#1725).
 *
 *   `fetch()` — the read-API (T-041) plus a few routes that are not
 *     reads. The public GET surface below is open-CORS: the connected
 *     app reads it indexer-first and falls back to direct chain reads
 *     on stale / failure, with no FRONTEND_ORIGIN gate, since the data
 *     is public on-chain anyway. The open-CORS claim covers that GET
 *     surface ONLY: the same handler also carries an HMAC-verified
 *     webhook, write-accepting POSTs and a WebSocket upgrade, each with
 *     its own posture (see "Not read-only" below and the routes
 *     themselves).
 *
 *       GET  /offers/stats        GET  /loans/active
 *       GET  /offers/active       GET  /loans/recent
 *       GET  /offers/recent       GET  /loans/stats
 *       GET  /offers/:offerId     GET  /loans/timeseries
 *       GET  /offers/:offerId/nearest
 *       GET  /intents/nearest
 *       GET  /offers/by-creator/:address     GET /loans/:loanId
 *       GET  /loans/by-lender/:address   GET /loans/by-borrower/:address
 *       GET  /loans/rate-candles  GET  /loans/by-participant
 *       GET  /loans/slot-history
 *       GET  /activity            GET  /claimables/:address
 *       GET  /rewards/claimed      GET  /terms/:address
 *       GET  /claim-candidates/:address   GET /config/:chainId
 *
 * T-078 — both entry points call `resolveEnv()` first. `RPC_*` are
 * now Cloudflare Secrets Store bindings (read asynchronously);
 * `resolveEnv` fetches them once, at this boundary, and hands every
 * downstream function the plain resolved `Env` — so the rest of the
 * Worker stays synchronous. See `env.ts` + `SecretsStoreMigration.md`.
 *
 * NO Telegram webhook, NO Frames, NO quote / scan proxies — those
 * live on apps/agent. NO HF watcher / liquidation — that's apps/keeper.
 * The indexer is free of on-chain transaction keys (NOT credential-free — it binds OPENSEA_API_KEY, which authorises upstream publication, plus three Alchemy webhook verification keys).
 *
 * **Not read-only.** This block used to say the Worker accepts ONE
 * write surface. There are TWO POST routes below —
 * `/hooks/chain-event` (HMAC-verified Alchemy webhook ingest) and
 * the signed-offer POST — plus authenticated
 * outbound publication of borrower-authorised, on-chain-bound Seaport
 * listings to OpenSea — posted with an EMPTY `0x` signature; the vault's
 * ERC-1271 check validates an order hash the borrower bound on-chain.
 *
 * A third, `/loans/:loanId/prepay-listing/match-source`, took an
 * unauthenticated breadcrumb no client still sent and anyone could
 * overwrite; it was retired in #2757 (the match breadcrumb now comes only
 * from the `PrepayListingMatched` event). No on-chain signing key is held here —
 * but that is not an isolation boundary: the D1 binding is
 * database-scoped, so writes from this Worker land in tables the
 * signing Worker reads (#1722). The GET surface stays public-read.
 */

import {
  hasD1Binding,
  maintenanceRefusal,
  maintenanceSkipNotice,
  resolveD1Binding,
} from '@vaipakam/lib/d1Maintenance';
import { handleApiIndex } from './apiIndex';
import { handleRepaymentRecord, handleRepaymentRecordPreflight } from './repaymentRecord';
import { handleStatement, handleStatementPreflight } from './statement/route';
import { handleLenderShare } from './statement/lenderShareRoute';
import { handleFlashFees } from './statement/flashFeesRoute';
import { handleIngestHealth } from './healthRoutes';
import { handleFailedTxHealth, handleFailedTxState, handleFailedTxWrite, pruneOldFailedTx } from './failedTx';
import { handleAssetRankings } from './assetRankings';
import { handleKeeperHealth, handleKeeperSteps } from './keeperHealth';
import { handleAssetIssuerPowers } from './issuerPowers';
import { PUBLIC_FEED_PREFIX, handlePublicFeed, handlePublicFeedPreflight, isPublicFeedPath } from './publicFeed';
import { withReplayEnvelope } from './replayEnvelope';
import { requestedChainId } from './servedChain';
import {
  RATE_CURVE_D1_PER_CHAIN,
  handleRateCurve,
  handleRateCurveHistory,
  handleRateCurvePreflight,
  refreshRateCurve,
} from './rateCurveRoutes';
import {
  LENDER_WAIT_D1_PER_CHAIN,
  handleLenderWait,
  handleLenderWaitPreflight,
  refreshLenderWait,
} from './lenderWaitRoutes';
import { handleLendBook, handleLendBookPreflight } from './lendBookRoute';
import { handleAssetDepth } from './assetDepthRoute';
import { handleSlotHistory } from './slotHistoryRoute';
import { handleAutoLendShare, refreshAutoLendShare, AUTO_LEND_SHARE_D1_PER_CHAIN } from './autoLendShare';
import { handleConfigSnapshot } from './configSnapshot';
import {
  resolveEnv,
  readSecret,
  getChainConfigs,
  isDoIngestEnabled,
  earlyRouteEnv,
  configuredScanChains,
  WORKER_NAME,
  type WorkerEnv,
  type Env,
  type SecretBinding,
} from './env';
import { runChainIndexer, sweepUnpublishedListings } from './chainIndexer';
import { schemaDeclineNotice, schemaGate } from './schemaGate';
import {
  affords,
  createBudget,
  meterD1,
  meterEnv,
  meterFetch,
  reportSpend,
} from './subrequestBudget';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { requestRefresh } from './receiptRefresh';
import {
  cancelledRetentionDays,
  pruneOldCancelledOffers,
  pruneOldWebhookDeliveries,
} from './cancelledOfferRetention';
import {
  MAX_WEBHOOK_BODY,
  verifyAlchemySignature,
  parseChainEventPayload,
  sha256Hex,
} from './webhookAuth';
import { readBodyText } from '@vaipakam/lib/requestBody';
import { isListedOrigin } from '@vaipakam/lib/originAllowList';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { serveHolderLookup } from './holderLookup';
import { handleOfferKeptAmounts } from './offerRefundHolds';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { pruneServiceErrors, serviceErrorRetentionDays, withRequestReference } from '@vaipakam/lib/serviceErrors';
import routeWordList from './routeWords.json';

// #757 — the per-chain ingest Durable Object. Re-exported from the Worker
// entry so `wrangler.jsonc`'s `durable_objects` binding can resolve the class.
export { ChainIngestDO } from './chainIngestDO';
import { DO_PATH_CADENCE_MINUTES, scanCadenceSec, shouldRunCronTick } from './cronRouting';
import { handleVaultArrivals, runVaultArrivalCron } from './vaultArrivals';

/**
 * #757 — is the DO ingest path active? The DEFINITION moved to `env.ts`
 * (#2202): the cron and the webhook route must consult the same gate as
 * everything reading the resolved env, and three route modules were deriving
 * a half of it from the one field they could see. Re-exported under the
 * local name so this module's call sites read unchanged.
 */
const doIngestEnabled = isDoIngestEnabled;
import {
  handleOffersStats,
  handleOffersActive,
  handleOffersMarkets,
  handleOffersRecent,
  handleOfferById,
  handleOfferNearest,
  handleIntentNearest,
  handleOffersByCreator,
  handleOffersByCurrentHolder,
  handleOffersPreflight,
} from './offerRoutes';
import { handleLoopClosure, handleRewardsClaimed } from './rewardRoutes';
import { handleTermsWallet } from './termsRoutes';
import { handleAssetPauses } from './assetPauses';
import { handleLoansDueOn } from './dueOnDate';
import { BACKING_SNAPSHOT_COST, captureBackingSnapshot, handleRecyclingSeries } from './recycleRoutes';
import {
  handleSignedOfferPost,
  handleSignedOffersGet,
  handleSignedOffersPreflight,
} from './signedOfferRoutes';
import { handleSignedOfferStatus, handleSignedOfferWithdrawal } from './signedOfferPublicationRoutes';
import {
  handleLoansActive,
  handleLoansRecent,
  handleLoansStats,
  handleLoansTimeseries,
  handleLoansRateCandles,
  handleLoanById,
  handleLoansByParticipant,
  handleLoansByHistoricalParticipant,
  handleLoansByCurrentHolder,
  handleActivity,
  handleClaimables,
  handleClaimCandidates,
  handleNotifications,
  handleLoansPreflight,
} from './loanRoutes';
import { runBuildHistoryPass } from './buildHistoryPass';

const worker = {
  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    // Keep the one-minute trigger. Intermediate DO ticks run only the
    // scans of the chains in MINUTE_SCAN_CHAINS, behind the same maintenance and schema gates.
    const fullTick = shouldRunCronTick(controller.scheduledTime, doIngestEnabled(env));
    // #2239 — decline the whole tick when this build has no D1 binding. Every
    // pass below reads or writes the database, so one line here beats a
    // separate failure from each `waitUntil` continuation — and declining
    // before the budget is created keeps a maintenance tick from spending
    // Secrets Store reads it has no use for.
    if (!hasD1Binding(env.DB)) {
      // eslint-disable-next-line no-console
      console.warn(maintenanceSkipNotice(WORKER_NAME, 'this tick'));
      // AND NOTHING ELSE — in particular, this tick does NOT reach out to the
      // ingest Durable Objects to make them drop their inherited sockets.
      //
      // It did, for one round (#2252 r10), and removing it again is the root
      // fix for a seam that produced a correct finding three rounds running.
      // Each round found a different path by which the wake failed to reach
      // every socket: the alarm that closes them is not pending on an idle DO
      // (r9→r10), the cadence gate above skips four ticks in five so the wake
      // would not run at all on those (r11), and reaching every DO without
      // resolving any secret means keeping a hand-written list of chain ids
      // beside the real one (r11). That last cost is the tell: the wake could
      // only be made complete by ENUMERATING the chains — the same unfinishable
      // list this whole change exists to stop writing, reproduced one level
      // down inside it.
      //
      // What the wake actually bought was LATENCY, not correctness, because
      // the client does not depend on the socket closing. `railHealth` demotes
      // to polling unless BOTH the last cursor-carrying frame and the last
      // cursor ADVANCE are inside `cadenceSec × 1.5`; an auto-answered `ping`
      // carries no cursor and nothing advances while ingest is stopped, so a
      // held-open socket goes unhealthy on its own within that window — 450s
      // on the 5-minute DO cadence. That bound is client-side, needs nothing
      // from this Worker, and is MEASURED, unlike the in-flight residual.
      //
      // So the honest shape is: a socket inherited by a maintenance build may
      // keep auto-answering `ping` until the client demotes it, bounded by the
      // server-reported cadence × 1.5. The alarm still closes sockets on any DO
      // that has an alarm pending — which is every DO that was mid-catch-up
      // when the window opened — and that path costs nothing and enumerates
      // nothing. The remainder is named rather than chased.
      return;
    }
    // THE TICK'S SUBREQUEST COUNTER (#2221), created at the entry point
    // because the ceiling it tracks is the INVOCATION's, not any one pass's.
    // Every pass below draws on this one object, so the figure reported is
    // the tick's total — which is the number the platform is comparing
    // against its ceilings. A per-pass budget would give each pass a fresh 50 and
    // report four comfortable numbers for an invocation that had already
    // been killed (#2194 is that condition, measured rather than argued).
    const budget = createBudget('cron tick');
    // THE SCHEMA GATE (schemaGate.ts): decline the whole tick while the newest
    // migration in this build is not applied, before any pass writes D1 and
    // before the Secrets Store reads below are spent. The ingest DO runs the
    // same check inside its own pass, so a webhook-driven scan is held too.
    const schema = await schemaGate.check(meterD1(env.DB as D1Database, budget));
    if (schema.state !== 'current') {
      // eslint-disable-next-line no-console
      console.warn(schemaDeclineNotice('this tick', schema));
      return;
    }
    const ping = async (chainId: number) => {
      const ns = env.CHAIN_INGEST_DO;
      if (!ns) return;
      try {
        const stub = ns.get(ns.idFromName(String(chainId)));
        const send = meterFetch(budget, stub.fetch.bind(stub), 'internal');
        const response = await send('https://chain-ingest-do/trigger', {
          method: 'POST',
          body: JSON.stringify({ chainId, targetBlock: '0' }),
        });
        if (!response.ok) throw new Error('Trigger declined');
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`[indexer] DO ping failed for chain ${chainId}:`, redactedError(err));
      }
    };
    if (!fullTick) {
      // The DO resolves its own bindings. Avoid resolving unrelated secrets
      // in the parent or running the maintenance queue on these ticks.
      const ids = configuredScanChains(env).filter((id) => scanCadenceSec(id) === 60);
      await Promise.all(ids.map(ping));
      reportSpend(budget, 'tick exit');
      return;
    }
    // Every pass registered below is ALSO collected here, so the tick can
    // report what it spent once they have all settled (#2227 r1
    // `4033546280`). Reporting it is the point of measuring it: the passes
    // run concurrently and share one allowance, so no single pass can say
    // what the invocation cost, and until something says it out loud the
    // constants this lane is tuned to stay arguments rather than evidence.
    const passes: Promise<unknown>[] = [];
    const runPass = (p: Promise<unknown>): void => {
      passes.push(p);
      ctx.waitUntil(p);
    };
    // T-078 — resolve the Secrets Store RPC bindings once, here at
    // the entry point; both passes get the plain resolved env.
    //
    // COUNTED: up to a dozen Secrets Store reads happen here, before any pass
    // starts, on the same counter (the internal-services meter).
    const resolved = meterEnv(await resolveEnv(env, budget), budget);
    // ── ORDER (#2194) ─────────────────────────────────────────────────────
    //
    // INGEST FIRST, then the passes that take what ingest left. They used to
    // be registered side by side and drawn concurrently from the one
    // allowance, and on the legacy inline path that was over by
    // construction: the scan's ~38 requests, the backing snapshot's few and
    // the listing sweep's up to 35 (5 rows x 7) all raced for 50, so whichever
    // lost the race could be the scan — the dropped-event condition the
    // round-robin exists to prevent. Now the scan runs on its own, and the
    // snapshot and the sweep each ASK the live budget before they start
    // (`affords`), so after a heavy scan they wait for a later tick instead of
    // crowding it. On the DO path ingest is one ping per chain (internal
    // requests; the scan runs in the Durable Object's own invocation), so the
    // order costs that path nothing.
    //
    // #757 — chain ingest. When the per-chain ingest Durable Object is bound,
    // the cron PINGS each chain's DO (target 0 ⇒ "scan to safe head"): every
    // chain is serviced each tick (not one per round-robin tick), and the DO
    // is the single serialized writer that the webhook also routes through.
    // Without the DO binding, fall back to the legacy inline round-robin scan.
    const ingest: Promise<unknown>[] = [];
    if (doIngestEnabled(env) && env.CHAIN_INGEST_DO) {
      for (const chain of getChainConfigs(resolved)) ingest.push(ping(chain.id));
    } else {
      // Each pass is wrapped so a transient D1 / RPC blip on one pass can't
      // wedge the next — ticks fail one-at-a-time rather than tick-wide.
      ingest.push(
        runChainIndexer(resolved, budget).catch((err) => {
          // eslint-disable-next-line no-console
          console.error('[indexer] runChainIndexer pass failed:', redactedError(err));
        }),
      );
    }
    ingest.forEach(runPass);
    const ingestSettled = Promise.allSettled(ingest);
    // ONE QUEUE for everything that spends what ingest left (#2647 r1). A
    // pass's `affords` check is only true while nothing else is spending, so
    // two consumers each started off `ingestSettled` could both pass their
    // check on the same headroom and then overspend it together (13 left:
    // the snapshot's 7 and a sweep row's 7 both fit, and both ran). Chaining
    // each consumer behind the previous one makes every check see what the
    // earlier ones actually spent. A consumer that fails still releases the
    // queue — its own `.catch` handles it, and the queue continues on
    // `allSettled` semantics.
    let afterIngest: Promise<unknown> = ingestSettled;
    const afterIngestPass = (pass: () => unknown): void => {
      afterIngest = afterIngest.then(pass, pass);
      runPass(afterIngest);
    };

    // #1525 — capture the retained-reserve backing snapshot for ONE chain
    // per tick, round-robin by scheduled minute. Not a fan-out over every
    // chain: its reads are external requests, the scarce kind, and one
    // chain's worth (`BACKING_SNAPSHOT_COST`) is what a tick can spare after
    // ingest. Per-chain cadence is therefore `len(chains) × tick`, which the
    // surface discloses as its capture time rather than implying live.
    const backingChains = getChainConfigs(resolved);
    if (backingChains.length > 0) {
      // The ordinal must advance by ONE PER EXECUTED TICK, not per
      // minute. `shouldRunCronTick` skips 4 of every 5 minutes on the DO
      // path, so a raw-minute index advances by 5 each time it runs: with
      // three chains that is a 15-minute cadence rather than the three
      // this comment claims, and with FIVE chains the index never moves
      // at all and four chains are captured never. Dividing by the
      // cadence restores a step of one in both modes.
      // `shouldRunCronTick` FAILS OPEN on an undefined or non-finite
      // scheduled time (manual invocation), so this must too. Deriving an
      // ordinal from it unguarded produced NaN, `target` undefined, and a
      // throw before any `waitUntil` was registered — turning a
      // deliberate fail-open into a whole-tick outage.
      const t = controller.scheduledTime;
      const minute = Number.isFinite(t) ? Math.floor((t as number) / 60_000) : 0;
      // ONE decision, used for both the rotation and the row's recorded
      // cadence — `doIngestEnabled` needs the binding, which only this
      // scope has.
      const tickMinutes = doIngestEnabled(env) ? DO_PATH_CADENCE_MINUTES : 1;
      const ordinal = Math.floor(minute / tickMinutes);
      const target = backingChains[Math.abs(ordinal) % backingChains.length];
      afterIngestPass(() => {
        if (!affords(budget, BACKING_SNAPSHOT_COST)) {
          // eslint-disable-next-line no-console
          console.warn(
            `[indexer] backing snapshot for chain ${target.id} skipped this tick: ` +
              `ingest left too little of the invocation's allowance. Its next turn captures it.`,
          );
          return;
        }
        return captureBackingSnapshot(resolved, target.id, tickMinutes).catch((err) => {
          // One chain's RPC blip must not wedge the tick.
          // eslint-disable-next-line no-console
          console.error(`[indexer] backing snapshot failed for ${target.id}:`, redactedError(err));
        });
      });
    }

    // #3751 — the public rate curve's daily rows, once an hour (the first
    // executed tick of each hour; a manual invocation with no scheduled time
    // runs it, like every gate here fails open). D1 only, four statements a
    // chain, queued behind ingest and asked of the live budget first, so a
    // heavy scan pushes it to the next hour instead of crowding the tick.
    {
      const t = controller.scheduledTime;
      const tickMinutes = doIngestEnabled(env) ? DO_PATH_CADENCE_MINUTES : 1;
      const minuteOfHour = Number.isFinite(t) ? Math.floor((t as number) / 60_000) % 60 : 0;
      const curveChains = getChainConfigs(resolved).map((c) => c.id);
      if (minuteOfHour < tickMinutes && curveChains.length > 0) {
        afterIngestPass(() => {
          const cost = { external: 0, d1Queries: RATE_CURVE_D1_PER_CHAIN * curveChains.length };
          if (!affords(budget, cost)) {
            // eslint-disable-next-line no-console
            console.warn('[indexer] rate curve skipped this hour: ingest left too little of the allowance.');
            return;
          }
          // The reference reading's external reads are asked of the live
          // budget per network, before they are sent.
          return refreshRateCurve(resolved, curveChains, Math.floor(Date.now() / 1000), (c) => affords(budget, c)).catch((err) => {
            // eslint-disable-next-line no-console
            console.error('[indexer] rate curve pass failed:', redactedError(err));
          });
        });
        // #4145 — the lender waiting-time figure, the same hour and the same
        // budget rule, after the curve.
        afterIngestPass(() => {
          const cost = { external: 0, d1Queries: LENDER_WAIT_D1_PER_CHAIN * curveChains.length };
          if (!affords(budget, cost)) {
            // eslint-disable-next-line no-console
            console.warn('[indexer] lender wait skipped this hour: ingest left too little of the allowance.');
            return;
          }
          return refreshLenderWait(
            resolved.DB,
            curveChains,
            Math.floor(Date.now() / 1000),
            cancelledRetentionDays(resolved),
          ).catch((err) => {
            // eslint-disable-next-line no-console
            console.error('[indexer] lender wait pass failed:', redactedError(err));
          });
        });
        // #4145 part 2a — one reading a day of the market ledger per lending
        // asset, for the first network still lacking today's; its external
        // reads are asked of the live budget before they are sent.
        afterIngestPass(() => {
          const cost = { external: 0, d1Queries: AUTO_LEND_SHARE_D1_PER_CHAIN * curveChains.length };
          if (!affords(budget, cost)) {
            // eslint-disable-next-line no-console
            console.warn('[indexer] auto-lend share skipped this hour: ingest left too little of the allowance.');
            return;
          }
          return refreshAutoLendShare(resolved, curveChains, Math.floor(Date.now() / 1000), (c) => affords(budget, c)).catch(
            (err) => {
              // eslint-disable-next-line no-console
              console.error('[indexer] auto-lend share pass failed:', redactedError(err));
            },
          );
        });
      }
    }

    runPass(
      pruneOldCancelledOffers(resolved).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[indexer] pruneOldCancelledOffers pass failed:', redactedError(err));
      }),
    );
    // #3918 — the failed transaction record is kept 400 days.
    runPass(
      pruneOldFailedTx(resolved.DB).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[indexer] pruneOldFailedTx pass failed:', redactedError(err));
      }),
    );
    // #3922 — the service error record is kept 90 days unless the operator
    // sets SERVICE_ERROR_RETENTION_DAYS (held to 7..400).
    runPass(
      pruneServiceErrors(resolved.DB, serviceErrorRetentionDays(resolved.SERVICE_ERROR_RETENTION_DAYS)).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[indexer] pruneServiceErrors pass failed:', redactedError(err));
      }),
    );
    // #757 — prune the webhook delivery dedupe table (short retention window).
    runPass(
      pruneOldWebhookDeliveries(resolved).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[indexer] pruneOldWebhookDeliveries pass failed:', redactedError(err));
      }),
    );
    // T-086 step 14 round 2 — retry the OpenSea publish for rows whose inline
    // publish at event-ingest time failed (e.g. transient OpenSea outage).
    // Codex round-1 P2 fix on PR #312. Capped at a small batch per tick.
    //
    // #757 (Codex #764 round 3): this runs on BOTH paths. It writes
    // `prepay_listings`, which the scan also writes — but the sweep has ALWAYS
    // raced the scan here (both are concurrent `ctx.waitUntil`), so the DO path
    // is no different in kind. The genuine read-modify-write hazard (marking a
    // concurrently re-priced row as published) is closed at the source: the
    // sweep's published-marker UPDATE is order_hash-guarded (see
    // `sweepUnpublishedListings`). Gating it off on the DO path would instead
    // DROP the OpenSea retry safety net the moment an operator enables DO
    // ingest — so it stays on. (Routing the global sweep per-chain THROUGH the
    // DO remains a nice-to-have follow-up, no longer a correctness gate.)
    //
    // #3921 — the build history: this Worker's own build, and hourly the
    // static builds' build files. In the post-ingest queue; it asks the live
    // budget first (`buildHistoryPass.ts`).
    afterIngestPass(() =>
      runBuildHistoryPass(resolved, budget).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[indexer] build history pass failed:', redactedError(err));
      }),
    );
    // #2194 — in the post-ingest queue, behind the snapshot, and it asks the
    // live budget before each row (`sweepUnpublishedListings`).
    afterIngestPass(() =>
      sweepUnpublishedListings(resolved, budget).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[indexer] sweepUnpublishedListings pass failed:', redactedError(err));
      }),
    );
    // #3435 — keep the vaults whose arrivals were asked about current. Last
    // in the post-ingest queue, and it asks the live budget before each range.
    afterIngestPass(() =>
      runVaultArrivalCron(resolved, budget).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[indexer] runVaultArrivalCron pass failed:', redactedError(err));
      }),
    );
    // WHAT THE TICK ACTUALLY SPENT, once every pass has settled. `allSettled`
    // rather than `all`: a failed pass still spent what it spent, and the
    // number is most worth having on the tick that went wrong.
    ctx.waitUntil(
      Promise.allSettled(passes).then(() => reportSpend(budget, 'tick exit')),
    );
  },

  async fetch(
    req: Request,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(req.url);

    // #2239 — one answer for every route while this build has no D1 binding.
    //
    // Blunt ON PURPOSE, and it sits above the early routes deliberately. A
    // per-route list of which routes touch D1 is the enumeration this whole
    // mechanism exists to stop, and this Worker is the clearest case for the
    // blunt rule: its read-API answers FROM the database, so during a binding
    // move there is nothing truthful for it to serve. A 503 that says so is
    // better than a 200 carrying rows from a database about to be discarded.
    //
    // The WebSocket upgrade below is covered by the same refusal. A socket
    // accepted now would be fed by an ingest lane that is not running, which
    // is the "live socket, stale data" state that route's own comment calls
    // out as the thing to avoid.
    if (!hasD1Binding(env.DB)) {
      // CARRY THE NORMAL CORS POLICY (#2252 r3 P1). This branch sits above
      // every route's preflight, and a 503 with no
      // `Access-Control-Allow-Origin` is invisible to a browser: the caller
      // sees an opaque network failure, never the status and never the body
      // saying nothing read here would be current. This Worker's CORS is open
      // (T-041), so the header is `*` whatever the route.
      //
      // The preflight must SUCCEED for the same reason — a refused `OPTIONS`
      // means the browser never issues the real request, so there is no 503
      // for anyone to read. `handleLoansPreflight` is reused rather than a
      // fourth copy of the policy being written here: it is the most
      // permissive of this Worker's three preflight shapes, and during a
      // maintenance window every route answers the same way regardless.
      if (req.method === 'OPTIONS') return handleLoansPreflight();
      const { body, status, headers } = maintenanceRefusal(WORKER_NAME);
      return new Response(body, {
        status,
        headers: { ...headers, 'Access-Control-Allow-Origin': '*' },
      });
    }

    if (url.pathname.startsWith("/refresh/84532/") && req.method === "POST") {
      return requestRefresh(req, env);
    }

    // #757 — inbound chain webhook. Dispatched BEFORE the global `resolveEnv`
    // so an unauthenticated POST never triggers the other Secrets-Store
    // fetches: the handler reads ONLY the signing key from the raw env, caps
    // the body, and HMAC-verifies before any further work.
    if (url.pathname === '/hooks/chain-event' && req.method === 'POST') {
      return handleChainEventWebhook(req, env);
    }

    // #757 Phase B — browser WebSocket subscribe: `GET /ws/chain/:chainId` with
    // an `Upgrade: websocket` header. Dispatched BEFORE `resolveEnv` (the DO
    // resolves its own env; no Secrets-Store fetch needed just to route the
    // upgrade) and forwarded to that chain's ingest DO, which holds the
    // Hibernatable sockets. Degradable by construction: with no DO binding (or
    // DO ingest disabled) the socket is silent and the dapp keeps polling.
    const wsMatch = url.pathname.match(/^\/ws\/chain\/(\d+)$/);
    if (wsMatch) {
      if (req.headers.get('Upgrade') !== 'websocket') {
        return new Response('expected websocket upgrade', { status: 426 });
      }
      // #2756 — only the app's own pages subscribe. A WebSocket upgrade is
      // not subject to CORS, so without this any site could hold sockets
      // open on the ingest DO through its visitors' browsers. A script can
      // forge the header, which is what the per-IP budget below and the
      // DO's subscriber caps bound.
      const origin = req.headers.get('Origin');
      if (!isListedOrigin(origin, env.FRONTEND_ORIGIN) && !isListedOrigin(origin, env.WS_EXTRA_ORIGINS)) {
        return new Response('origin not allowed', { status: 403 });
      }
      // Reject inactive subscriptions BEFORE touching the DO (Codex P2). While
      // DO ingest is off (the default rollout state) there's no push channel —
      // returning 503 keeps the client honestly on polling and avoids the DO
      // resolving secrets + accepting a never-fed socket on every app load.
      if (!doIngestEnabled(env) || !env.CHAIN_INGEST_DO) {
        return new Response('realtime push unavailable', { status: 503 });
      }
      const chainId = Number(wsMatch[1]);
      // Reject unknown chains BEFORE `idFromName`, so a client can't spray
      // `/ws/chain/<random>` and spin up per-id DO instances. `getDeployment`
      // is the static (no-secret) "is this a real Vaipakam chain" gate.
      if (!getDeployment(chainId)) {
        return new Response('unknown chain', { status: 404 });
      }
      // The per-IP subscribe budget, last of the Worker's checks because it
      // is the one that costs a binding call (`@vaipakam/lib/rateLimit`;
      // fails closed). The DO then applies its own caps on how many sockets
      // it holds (`chainIngestDO.ts`).
      const refusal = slotRefusalStatus(await takeCallerSlot(req, env.WS_SUBSCRIBE_RATELIMIT));
      if (refusal) return new Response(refusal.error, { status: refusal.status });
      const ns = env.CHAIN_INGEST_DO;
      const stub = ns.get(ns.idFromName(String(chainId)));
      // Reconstruct the request against the DO-internal URL so the DO can read
      // `?chain=` for its `hello` frame; `new Request(url, req)` preserves the
      // upgrade headers that signal the WebSocket handshake.
      return stub.fetch(
        new Request(`https://chain-ingest-do/ws?chain=${chainId}`, req),
      );
    }

    // ─── / — public API index ───────────────────────────────────
    // Self-describing catalog of the keyless GET surface, for AI
    // agents / integrators arriving via vaipakam.com/llms.txt.
    // Static JSON, no D1/RPC reads — dispatched BEFORE `resolveEnv`
    // (like the webhook and WebSocket routes) so a root fetch never
    // fans out to the Secrets Store bindings it doesn't need
    // (Codex #1309 r1).
    if (url.pathname === '/') {
      if (req.method === 'GET' || req.method === 'OPTIONS') {
        return handleApiIndex(req);
      }
      return new Response('Not found', { status: 404 });
    }

    // ─── /metrics/recycling ─────────────────────────────────────
    // Dispatched BEFORE `resolveEnv` deliberately. The handler performs no
    // network I/O — that was the whole point of moving the chain read to
    // the scheduled pass — but awaiting the Secrets Store fan-out below
    // would reintroduce exactly the failure the recut removed: a degraded
    // secrets binding could push the response past the browser's abort and
    // discard a valid D1 series. It needs D1, the resolved ingest gate and
    // the deployment artifact; none of those come from Secrets Store. A chain
    // this Worker is not configured to scan is refused inside the handler
    // with the pre-resolve guard (#2654, `servedChain.ts`).
    if (url.pathname === '/metrics/recycling') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') {
        // Skips `resolveEnv` — see `earlyRouteEnv` for why it is a named
        // function rather than a cast (#2202 r1).
        // Built from events like the chain reads below, so it states the
        // chain's replay state too (#3733).
        const early = earlyRouteEnv(env);
        return withReplayEnvelope(await handleRecyclingSeries(req, early), early.DB, requestedChainId(url));
      }
      return new Response('Not found', { status: 404 });
    }

    // ─── /health/ingest ─────────────────────────────────────────
    // #2469 — whether scheduled ingest is advancing, and the schema gate's
    // answer when it is not. Dispatched BEFORE `resolveEnv` for the reason
    // a health signal must be: it reads D1 only, and it must still answer
    // while the Secrets Store fan-out — one of the things that can stall
    // ingest — is degraded.
    if (url.pathname === '/health/ingest') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') {
        return handleIngestHealth(earlyRouteEnv(env).DB, configuredScanChains(env));
      }
      return new Response('Not found', { status: 404 });
    }

    // ─── /internal/failed-tx, /health/failed-tx ──────────────────
    // #3918 — the failed transaction record. The write is the failed-tx
    // pass's ONE route (records, its cursor, a replaced range), under its own
    // token, read from the raw env before any Secrets Store fetch: an
    // unauthenticated POST is refused from the header alone. Its state read
    // (#3919: the pass has no database, so its cursor and checkpoints come
    // back from here) is under the same token and reads only its own tables.
    // The health read is D1 only, like /health/ingest.
    if (url.pathname === '/internal/failed-tx') {
      if (req.method === 'POST') {
        return handleFailedTxWrite(req, earlyRouteEnv(env).DB, env.FAILED_TX_WRITER_TOKEN, readBodyText);
      }
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname === '/internal/failed-tx/state') {
      if (req.method === 'GET') return handleFailedTxState(req, earlyRouteEnv(env).DB, env.FAILED_TX_WRITER_TOKEN);
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname === '/health/failed-tx') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') return handleFailedTxHealth(earlyRouteEnv(env).DB);
      return new Response('Not found', { status: 404 });
    }

    // ─── /health/keeper ─────────────────────────────────────────
    // #4584 — whether each keeper pass is on, as the keeper last reported it
    // (keeper_step_status). D1 only, before `resolveEnv`, like the other
    // health reads.
    if (url.pathname === '/keeper/steps') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') return handleKeeperSteps(req, earlyRouteEnv(env).DB);
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname === '/health/keeper') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') return handleKeeperHealth(req, earlyRouteEnv(env).DB);
      return new Response('Not found', { status: 404 });
    }

    // ─── /assets/rankings ───────────────────────────────────────
    // #3446 — public market-cap rankings of tokens, by token chain, as the
    // keeper's daily fetch stored them. D1 only, so dispatched before
    // `resolveEnv` like /health/ingest: a degraded Secrets Store must not
    // take down a list the app reads to warn about unfamiliar tokens.
    if (url.pathname === '/assets/rankings') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') return handleAssetRankings(req, earlyRouteEnv(env).DB);
      return new Response('Not found', { status: 404 });
    }

    // ─── /assets/issuer-powers ──────────────────────────────────
    // #3433 — what the keeper's issuer-power checker found per token or
    // collection (what was checked, when, and the evidence). D1 only, like
    // /assets/rankings beside it.
    if (url.pathname === '/assets/issuer-powers') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') return handleAssetIssuerPowers(req, earlyRouteEnv(env).DB);
      return new Response('Not found', { status: 404 });
    }

    // T-078 — resolve the Secrets Store RPC bindings once, at the
    // boundary; every route handler receives the plain resolved env.
    const resolved = await resolveEnv(env);

    // ─── /assets/pauses ─────────────────────────────────────────
    // #3978 — the per-asset pauses in force on one network, each with its
    // ground and notice hash, and the record of pauses, notices and lifts.
    if (url.pathname === '/assets/pauses') {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') return handleAssetPauses(req, resolved);
      return new Response('Not found', { status: 404 });
    }

    // ─── /config/:chainId ───────────────────────────────────────
    // RPC read-diet PR B — display protocol-config snapshot (public,
    // open CORS like /offers: the bundle is re-derivable from chain).
    // No `ingest` here: the snapshot is one whole read of the chain at its
    // `sourceBlock`, not rows built up by the scan. A reset removes it, and
    // the route then says there is none, never a part of one.
    {
      const m = url.pathname.match(/^\/config\/(\d+)$/);
      if (m && req.method === 'GET') {
        return handleConfigSnapshot(Number(m[1]), resolved);
      }
      if (m && req.method === 'OPTIONS') return handleOffersPreflight();
    }

    // ─── /public/v1 — the feed's catalogue ──────────────────────
    // It describes the feed and names no chain, so it is answered here and
    // not among the chain reads below.
    if (url.pathname === PUBLIC_FEED_PREFIX && req.method === 'GET') {
      return handlePublicFeed(req, resolved);
    }

    // ─── /vaults/:chainId/:owner/unrecognised ───────────────────
    // #3435 — token arrivals in the owner's vault (vaultArrivals.ts). Read
    // from the token contracts by its own scan, not from the indexed rows, so
    // it states its own block range and completeness instead of `ingest`.
    if (url.pathname.startsWith('/vaults/')) {
      if (req.method === 'OPTIONS') return handleLoansPreflight();
      const m = url.pathname.match(/^\/vaults\/([^/]+)\/([^/]+)\/unrecognised$/);
      if (m && req.method === 'GET') return handleVaultArrivals(req, resolved, m[1]!, m[2]!);
      return new Response('Not found', { status: 404 });
    }

    // ─── every other route reads one chain's indexed rows ───────
    // #3733 — a 200 JSON answer states that chain's replay state under
    // `ingest` (replayEnvelope.ts), so a caller that never asks
    // /health/ingest is still told when a list may be incomplete. Added
    // here, once: a route added to `routeChainReads` carries it too. It
    // wraps the holder lookups OUTSIDE their edge cache, so a cached answer
    // still states the replay as it is now.
    const read = await routeChainReads(req, url, resolved, ctx);
    return req.method === 'GET' ? withReplayEnvelope(read, resolved.DB, requestedChainId(url)) : read;
  },
} satisfies ExportedHandler<WorkerEnv>;

/**
 * The routes that read one chain's indexed rows. Each names its chain the one
 * way, the `chainId` query read by `servedChain.requestedChainId`, which is
 * what lets the caller attach that chain's replay state. A route that names
 * its chain otherwise, or none, belongs in `fetch` above.
 */
async function routeChainReads(
  req: Request,
  url: URL,
  resolved: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  // ─── /metrics/loop-closure ──────────────────────────────────
  // RL-2 (#1303) — reward loop-closure ratios (daily flow +
  // cumulative stock) from the ingest-maintained retention ledger.
  // Top-level on purpose (Codex #1310 P1): the /offers block below is
  // guarded by a pathname prefix this route doesn't share.
  if (url.pathname === '/metrics/loop-closure') {
    if (req.method === 'OPTIONS') return handleOffersPreflight();
    if (req.method === 'GET') return handleLoopClosure(req, resolved);
    return new Response('Not found', { status: 404 });
  }

  // ─── /rewards/claimed ───────────────────────────────────────
  // RW-31 (#3216) — one wallet's lifetime claimed rewards on a chain,
  // from the same ledger rows as the loop-closure metric.
  if (url.pathname === '/rewards/claimed') {
    if (req.method === 'OPTIONS') return handleOffersPreflight();
    if (req.method === 'GET') return handleRewardsClaimed(req, resolved);
    return new Response('Not found', { status: 404 });
  }

  // ─── /intents/nearest (#3660) ───────────────────────────────
  if (url.pathname === '/intents/nearest') {
    if (req.method === 'OPTIONS') return handleOffersPreflight();
    if (req.method === 'GET') return handleIntentNearest(req, resolved);
    return new Response('Not found', { status: 404 });
  }

  // ─── /terms/:address ────────────────────────────────────────
  // #3734 — one wallet's Terms acceptances and standing on one network.
  {
    const terms = url.pathname.match(/^\/terms\/(0x[0-9a-fA-F]{40})$/);
    if (terms) {
      if (req.method === 'OPTIONS') return handleOffersPreflight();
      if (req.method === 'GET') return handleTermsWallet(req, resolved, terms[1]);
      return new Response('Not found', { status: 404 });
    }
  }

  // ─── /offers/* ──────────────────────────────────────────────
  if (url.pathname.startsWith('/offers')) {
    if (req.method === 'OPTIONS') return handleOffersPreflight();
    if (req.method === 'GET') {
      if (url.pathname === '/offers/stats') {
        return handleOffersStats(req, resolved);
      }
      if (url.pathname === '/offers/active') {
        return handleOffersActive(req, resolved);
      }
      if (url.pathname === '/offers/markets') {
        // Rate Desk (#1129) — market discovery for the pair/tenor chips.
        return handleOffersMarkets(req, resolved);
      }
      if (url.pathname === '/offers/recent') {
        return handleOffersRecent(req, resolved);
      }
      const byCreator = url.pathname.match(
        /^\/offers\/by-creator\/(0x[0-9a-fA-F]{40})$/,
      );
      if (byCreator) return handleOffersByCreator(req, resolved, byCreator[1]);
      const byHolder = url.pathname.match(
        /^\/offers\/by-current-holder\/(0x[0-9a-fA-F]{40})$/,
      );
      if (byHolder) {
        // #4358 — per-IP budget and a short edge cache (holderLookup.ts).
        return serveHolderLookup(req, resolved, ctx, () =>
          handleOffersByCurrentHolder(req, resolved, byHolder[1]),
        );
      }
      const kept = url.pathname.match(/^\/offers\/kept-amounts\/(0x[0-9a-fA-F]{40})$/);
      if (kept) {
        return serveHolderLookup(req, resolved, ctx, () => handleOfferKeptAmounts(req, resolved, kept[1]));
      }
      const nearest = url.pathname.match(/^\/offers\/(\d+)\/nearest$/);
      if (nearest) return handleOfferNearest(req, resolved, nearest[1]);
      const byId = url.pathname.match(/^\/offers\/(\d+)$/);
      if (byId) return handleOfferById(req, resolved, byId[1]);
    }
    return new Response('Not found', { status: 404 });
  }

  // ─── /signed-offers ─────────────────────────────────────────
  // #1131 Rate Desk phase 3 — the gasless signed-offer book. POST
  // publishes an EIP-712-signed order (verified locally before
  // acceptance, rate-limited per IP); GET serves one (pair, tenor)
  // market's active book for takers to replay on-chain.
  // #4810 — one order's place in the book, by its hash: the maker's final
  // withdrawal, and the publication and state read.
  if (url.pathname === '/signed-offers/withdrawal') {
    if (req.method === 'OPTIONS') return handleSignedOffersPreflight();
    if (req.method === 'POST') return handleSignedOfferWithdrawal(req, resolved);
    return new Response('Not found', { status: 404 });
  }
  if (url.pathname === '/signed-offers/status') {
    if (req.method === 'OPTIONS') return handleSignedOffersPreflight();
    if (req.method === 'GET') return handleSignedOfferStatus(req, resolved);
    return new Response('Not found', { status: 404 });
  }
  if (url.pathname === '/signed-offers') {
    if (req.method === 'OPTIONS') return handleSignedOffersPreflight();
    if (req.method === 'POST') return handleSignedOfferPost(req, resolved);
    if (req.method === 'GET') return handleSignedOffersGet(req, resolved);
    return new Response('Not found', { status: 404 });
  }

  // ─── /loans/* ───────────────────────────────────────────────
  if (url.pathname.startsWith('/loans')) {
    if (req.method === 'OPTIONS') return handleLoansPreflight();
    if (req.method === 'GET') {
      if (url.pathname === '/loans/active') {
        return handleLoansActive(req, resolved);
      }
      if (url.pathname === '/loans/recent') {
        return handleLoansRecent(req, resolved);
      }
      if (url.pathname === '/loans/stats') {
        return handleLoansStats(req, resolved);
      }
      if (url.pathname === '/loans/due-on') {
        // #3822 — open loans of a pair due on one UTC date.
        return handleLoansDueOn(req, resolved);
      }
      if (url.pathname === '/loans/timeseries') {
        return handleLoansTimeseries(req, resolved);
      }
      if (url.pathname === '/loans/rate-candles') {
        // Rate Desk phase 2 (#1130) — per-market executed-rate OHLC series.
        return handleLoansRateCandles(req, resolved);
      }
      if (url.pathname === '/loans/slot-history') {
        // One Auto-lend slot's history card (slotHistoryRoute.ts).
        return handleSlotHistory(req, resolved);
      }
      if (url.pathname === '/loans/by-participant') {
        // Rate Desk phase 2 (#1130) — historical-participation view (History
        // tab): every loan the wallet EVER held a position of, all statuses.
        return handleLoansByHistoricalParticipant(req, resolved);
      }
      const byLender = url.pathname.match(
        /^\/loans\/by-lender\/(0x[0-9a-fA-F]{40})$/,
      );
      if (byLender) {
        return handleLoansByParticipant(req, resolved, byLender[1], 'lender');
      }
      const byBorrower = url.pathname.match(
        /^\/loans\/by-borrower\/(0x[0-9a-fA-F]{40})$/,
      );
      if (byBorrower) {
        return handleLoansByParticipant(
          req,
          resolved,
          byBorrower[1],
          'borrower',
        );
      }
      const byHolder = url.pathname.match(
        /^\/loans\/by-current-holder\/(0x[0-9a-fA-F]{40})$/,
      );
      if (byHolder) {
        // #4358 — per-IP budget and a short edge cache (holderLookup.ts).
        return serveHolderLookup(req, resolved, ctx, () =>
          handleLoansByCurrentHolder(req, resolved, byHolder[1]),
        );
      }
      const byId = url.pathname.match(/^\/loans\/(\d+)$/);
      if (byId) return handleLoanById(req, resolved, byId[1]);
    }
    return new Response('Not found', { status: 404 });
  }

  // ─── /public/v1* ────────────────────────────────────────────
  // #3774 — the public data feed: a versioned, documented subset of the
  // reads above, each wrapped with its block and its sources (publicFeed.ts).
  if (isPublicFeedPath(url.pathname)) {
    if (req.method === 'OPTIONS') return handlePublicFeedPreflight();
    if (req.method === 'GET') return handlePublicFeed(req, resolved);
    return new Response('Not found', { status: 404 });
  }

  // ─── /rates/curve* ──────────────────────────────────────────
  // #3751 — the public rate curve and its daily history (rateCurveRoutes.ts).
  if (url.pathname === '/rates/curve' || url.pathname === '/rates/curve/history') {
    if (req.method === 'OPTIONS') return handleRateCurvePreflight();
    if (req.method === 'GET') {
      return url.pathname === '/rates/curve'
        ? handleRateCurve(req, resolved)
        : handleRateCurveHistory(req, resolved);
    }
    return new Response('Not found', { status: 404 });
  }

  // ─── /lenders/wait ──────────────────────────────────────────
  // #4145 — how long lender offers took to fill, per pair (lenderWaitRoutes.ts).
  // #4145 part 2a — the share of Auto-lend money lent, per lending asset.
  if (url.pathname === '/lenders/auto-lend-share') {
    if (req.method === 'OPTIONS') return handleLenderWaitPreflight();
    if (req.method === 'GET') return handleAutoLendShare(req, resolved);
    return new Response('Not found', { status: 404 });
  }
  // #4147 — what one pair's Auto-lend slots, on-book lender offers and
  // signed lender offers could lend now, per term range (lendBookRoute.ts).
  if (url.pathname === '/market/lend-book') {
    if (req.method === 'OPTIONS') return handleLendBookPreflight();
    if (req.method === 'GET') return handleLendBook(req, resolved);
    return new Response('Not found', { status: 404 });
  }
  // #4147 — the open lender offers in one asset on one network, on-book and
  // signed apart (assetDepthRoute.ts); the app reads the Auto-lend and
  // already-lent figures from the chain's market ledger beside it.
  if (url.pathname === '/market/asset-depth') {
    if (req.method === 'OPTIONS') return handleLendBookPreflight();
    if (req.method === 'GET') return handleAssetDepth(req, resolved);
    return new Response('Not found', { status: 404 });
  }
  if (url.pathname === '/lenders/wait') {
    if (req.method === 'OPTIONS') return handleLenderWaitPreflight();
    if (req.method === 'GET') return handleLenderWait(req, resolved);
    return new Response('Not found', { status: 404 });
  }

  // ─── /repayment-record/{address} ────────────────────────────
  // #3778 — a count of what an address did as a borrower or renter here,
  // from the platform's own events, with its limits stated.
  {
    const m = url.pathname.match(/^\/repayment-record\/([^/]+)$/);
    if (m) {
      if (req.method === 'OPTIONS') return handleRepaymentRecordPreflight();
      if (req.method === 'GET') return handleRepaymentRecord(req, resolved, m[1]);
      return new Response('Not found', { status: 404 });
    }
  }

  // ─── /statements/{address}/lender-share ─────────────────────
  // #4145 part 2b — the wallet's own share of money lent over the period,
  // shown beside its statement.
  {
    const m = url.pathname.match(/^\/statements\/([^/]+)\/lender-share$/);
    if (m) {
      if (req.method === 'OPTIONS') return handleStatementPreflight();
      if (req.method === 'GET') return handleLenderShare(req, resolved, m[1]);
      return new Response('Not found', { status: 404 });
    }
  }

  // ─── /statements/{address}/flash-fees ───────────────────────
  // #4547 — what single-transaction lending has paid the wallet, per
  // lending asset, shown beside its Auto-lend balances.
  {
    const m = url.pathname.match(/^\/statements\/([^/]+)\/flash-fees$/);
    if (m) {
      if (req.method === 'OPTIONS') return handleStatementPreflight();
      if (req.method === 'GET') return handleFlashFees(req, resolved, m[1]);
      return new Response('Not found', { status: 404 });
    }
  }

  // ─── /statements/{address} ──────────────────────────────────
  // #4103 — one wallet's activity statement (CSV or JSON). An app read for
  // the connected wallet, not part of the public feed catalogue.
  {
    const m = url.pathname.match(/^\/statements\/([^/]+)$/);
    if (m) {
      if (req.method === 'OPTIONS') return handleStatementPreflight();
      if (req.method === 'GET') return handleStatement(req, resolved, m[1]);
      return new Response('Not found', { status: 404 });
    }
  }

  // ─── /activity ──────────────────────────────────────────────
  if (url.pathname === '/activity') {
    if (req.method === 'OPTIONS') return handleLoansPreflight();
    if (req.method === 'GET') return handleActivity(req, resolved);
    return new Response('Not found', { status: 404 });
  }

  // ─── /claim-candidates/:address ─────────────────────────────
  // RPC read-diet PR C — additive claim-candidate hint (§4.2.3).
  // Capture ANY single path segment and let the handler validate:
  // an address-shaped regex here would 404 malformed addresses
  // before the handler's documented 400 {error:'bad-address'} could
  // ever run (Codex #1232 r3).
  if (url.pathname.startsWith('/claim-candidates/')) {
    if (req.method === 'OPTIONS') return handleLoansPreflight();
    if (req.method === 'GET') {
      const m = url.pathname.match(/^\/claim-candidates\/([^/]+)$/);
      if (m) return handleClaimCandidates(req, resolved, m[1]);
    }
    return new Response('Not found', { status: 404 });
  }

  // ─── /claimables/:address ───────────────────────────────────
  if (url.pathname.startsWith('/claimables/')) {
    if (req.method === 'OPTIONS') return handleLoansPreflight();
    if (req.method === 'GET') {
      const m = url.pathname.match(/^\/claimables\/(0x[0-9a-fA-F]{40})$/);
      if (m) return handleClaimables(req, resolved, m[1]);
    }
    return new Response('Not found', { status: 404 });
  }

  // ─── /notifications/:address ────────────────────────────────
  // #1213 / E-11 — the in-app inbox feed (GET). Read/unread state is
  // client-side (a per-wallet last-seen cursor), so there is no server
  // mutation route.
  if (url.pathname.startsWith('/notifications/')) {
    if (req.method === 'OPTIONS') return handleLoansPreflight();
    const feedMatch = url.pathname.match(
      /^\/notifications\/(0x[0-9a-fA-F]{40})$/,
    );
    if (feedMatch && req.method === 'GET') {
      return handleNotifications(req, resolved, feedMatch[1]);
    }
    return new Response('Not found', { status: 404 });
  }

  return new Response('Not found', { status: 404 });
}

const ROUTE_WORDS: ReadonlySet<string> = new Set(routeWordList);

/**
 * #3922 — every request goes through the request reference and the service
 * error record (`@vaipakam/lib/serviceErrors`): the response carries the
 * reference, and a failed or refused request leaves one log line and one row.
 * Wrapped here, around the whole handler, so no route can be missed.
 */
export default {
  ...worker,
  fetch: withRequestReference(worker.fetch, {
    service: 'indexer',
    // The words this Worker's routing code names (test/routeWords.test.ts
    // re-derives them); every other path segment is recorded as a placeholder.
    routeWords: ROUTE_WORDS,
    db: (env: WorkerEnv) => (hasD1Binding(env.DB) ? (env.DB as D1Database) : null),
    frontendOrigins: (env: WorkerEnv) => env.FRONTEND_ORIGIN,
    // The REST routes' CORS is open (T-041).
    corsOrigin: () => '*',
    version: (env: WorkerEnv) => env.CF_VERSION_METADATA,
  }),
} satisfies ExportedHandler<WorkerEnv>;

/**
 * #757 — `POST /hooks/chain-event`. Authenticate the Alchemy delivery, then
 * forward a (chainId, target-block) hint to that chain's ingest DO. Reads ONLY
 * the signing key from the raw env (no `resolveEnv`), so an unauthenticated
 * POST never triggers the other Secrets-Store fetches. No CORS (caller is
 * Alchemy's edge, not a browser). Fails closed at every step; the cron + DO
 * backstop means a dropped/failed webhook only loses latency, never data.
 */
async function handleChainEventWebhook(
  req: Request,
  env: WorkerEnv,
): Promise<Response> {
  // 1. Cap the body before any hashing (`@vaipakam/lib/requestBody`).
  const read = await readBodyText(req, MAX_WEBHOOK_BODY);
  if (!read.ok) return new Response(read.error, { status: read.status });
  const rawBody = read.text;

  // Resolve the chain from the TRUSTED `?chain=<chainId>` URL param FIRST — it's
  // operator-configured on the webhook target (not payload-derived), so it can
  // safely drive per-chain signing-key selection below. Alchemy's *Custom
  // Webhook* payload also carries no `network` field, so pinning the chainId in
  // the URL is the design's per-chain rollout shape either way.
  const urlChainRaw = Number(new URL(req.url).searchParams.get('chain'));
  const urlChain =
    Number.isInteger(urlChainRaw) && urlChainRaw > 0 ? urlChainRaw : null;

  // 2. HMAC-verify (fail-closed). Alchemy Notify V2 mints a DISTINCT signing key
  // per webhook (no team/app-shared key — Custom Webhooks are single-network
  // too), so a multi-chain deploy needs one key PER chain. Prefer the per-chain
  // binding `ALCHEMY_WEBHOOK_SIGNING_KEY_<chainId>` selected by the trusted
  // `?chain=` param, falling back to the generic key (single-chain / legacy
  // deploys). `readSecret` maps a REJECTED Secrets-Store fetch (transient
  // outage, deleted/deactivated secret, permission issue) to `undefined` → 401,
  // never a Worker 500 before verification (Codex #764 round 4). A wrong-chain
  // POST just selects a key its HMAC can't match → 401; the route stays
  // fail-closed at every step.
  const perChainBinding = urlChain
    ? (env as unknown as Record<string, SecretBinding | undefined>)[
        `ALCHEMY_WEBHOOK_SIGNING_KEY_${urlChain}`
      ]
    : undefined;
  const signingKey = await readSecret(
    perChainBinding ? `ALCHEMY_WEBHOOK_SIGNING_KEY_${urlChain}` : 'ALCHEMY_WEBHOOK_SIGNING_KEY',
    perChainBinding ?? env.ALCHEMY_WEBHOOK_SIGNING_KEY,
  );
  const ok = await verifyAlchemySignature(
    rawBody,
    req.headers.get('x-alchemy-signature'),
    signingKey,
  );
  if (!ok) return new Response('unauthorized', { status: 401 });

  // 3. Parse the hint (max delivered block, delivery id, network if present).
  const parsed = parseChainEventPayload(rawBody);
  if (!parsed) return new Response('bad payload', { status: 400 });
  // Resolve the chain: the pinned `?chain=` param wins (Codex #764 P1), else the
  // payload network (Address Activity carries it).
  const chainId = urlChain ?? parsed.chainId;
  // Unmapped/absent chain / DO ingest not enabled ⇒ accept + no-op (cron
  // covers it). The SAME gate as the cron keeps the two consistent — never
  // webhook→DO while the cron still scans inline (which would be two writers).
  if (chainId === null || !doIngestEnabled(env) || !env.CHAIN_INGEST_DO) {
    return new Response('ok (no-op)', { status: 200 });
  }

  // Dedupe key: prefer the provider's delivery id; otherwise a hash of the RAW
  // body, namespaced by the resolved chain (Codex #764 round 4). The old
  // `<network>:<maxBlock>` fallback collapsed every block-less Custom Webhook to
  // `unknown:0`, so the first delivery in the retention window dup-dropped all
  // later ones. A body hash collides only on a byte-identical payload — exactly
  // a provider retry of the same delivery, which is the dedupe we want.
  const deliveryId =
    parsed.providerId ?? `${chainId}:sha256:${await sha256Hex(rawBody)}`;

  // 4. Early dedupe — drop a delivery already recorded (no DO work).
  // Through the maintenance seam (#2239): this route is dispatched BEFORE
  // `resolveEnv`, so it is one of the paths that would otherwise read an
  // absent binding directly.
  const db = resolveD1Binding(env.DB, WORKER_NAME);
  const seen = await db.prepare(
    `SELECT 1 FROM webhook_deliveries WHERE delivery_id = ?`,
  )
    .bind(deliveryId)
    .first();
  if (seen) return new Response('ok (dup)', { status: 200 });

  // 5. Durable forward to the chain's ingest DO (enqueue-only ack).
  const ns = env.CHAIN_INGEST_DO;
  const stub = ns.get(ns.idFromName(String(chainId)));
  let forwarded: Response;
  try {
    forwarded = await stub.fetch('https://chain-ingest-do/trigger', {
      method: 'POST',
      body: JSON.stringify({
        chainId,
        targetBlock: parsed.maxBlock.toString(),
      }),
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[indexer] webhook DO forward threw:', redactedError(err));
    // Don't record the dedupe row → Alchemy's retry re-forwards (5xx).
    return new Response('forward failed', { status: 502 });
  }
  if (!forwarded.ok) {
    return new Response('forward rejected', { status: 502 });
  }

  // 6. Record the dedupe row ONLY after a durable accept, then ack.
  await db.prepare(
    `INSERT OR IGNORE INTO webhook_deliveries (delivery_id, seen_at) VALUES (?, ?)`,
  )
    .bind(deliveryId, Math.floor(Date.now() / 1000))
    .run();
  return new Response('queued', { status: 200 });
}
