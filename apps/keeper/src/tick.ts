/**
 * apps/keeper — one scheduled tick, independent of what is hosting it.
 *
 * The Worker's `scheduled()` handler (`src/index.ts`) and the always-on
 * machine runtime (`host/main.ts`) both run exactly this, so the two hosts
 * cannot drift in what a tick does: the D1 check, the secret resolution, the
 * chain-set line and the per-pass cadence and launch.
 *
 * What differs is only how a launched pass is kept alive, so the host passes
 * that in as `launch`: the Worker hands each one to `ctx.waitUntil`, the
 * machine runtime tracks and awaits them. A pass reaches `launch` NOT yet
 * started (a thunk), so a host can decline to start a pass whose previous run
 * is still in flight without holding back the others (#2497 r9).
 */

import { closedChainNames, getChainConfigs, resolveEnv, WORKER_NAME, type WorkerEnv } from './env';
import { armSubmissionRoutes, describeSubmissionRoutes, readSubmissionRoutes } from './submissionRoute';
import { messageFeeVars } from './messageFees';
import { armSigningGuard, signGuarded, MESSAGE_FEE_ALERT_INTERVAL_SEC, SIGNING_GUARD_ALERT_INTERVAL_SEC } from './signingGuard';
import { sendOpsAlert } from './opsAlert';
import { d1NonceReservations } from './privateNonce';
import { PROVIDER_ALERT_INTERVAL_SEC, readClient, sendTransport, setProviderAlertSink } from './providers';
import { d1PrivateSendRecords } from './privateRebroadcast';
import { privateRouteEvents, runPrivateRebroadcast } from './privateRouteOps';
import {
  hasD1Binding,
  maintenanceSkipNotice,
} from '@vaipakam/lib/d1Maintenance';
import { KEEPER_PASSES, cadenceSkipReason, runDeadline } from './passSchedule';
import { claimRunnerLease, createPassLeaseFence, LEASE_NAME } from './runnerLease';
import { runUnderLeaseFence } from './signingGuard';
import { broadcastSigned } from './submissionQueue';
import {
  countReadersFor,
  d1TakeoverRecord,
  fillWithCancel,
  reconcileAccounts,
  reconcileNetwork,
  runNonceTakeoverStep,
} from './nonceTakeover';
import { createWalletClient } from 'viem';
import { adoptKeeperDeployments } from './keeperEpoch';
import { armEpochFence, assertEpochsHold, configuredDiamonds } from './epochFence';
import { unminedPrivateSends, type GoodTick } from './chainOnly/goodTick';
import { senderPoolHealth, signingKeyHealth } from './signingKeyAlert';
import { resolveSenderPool, signingAccounts } from './senderPool';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { armDecisionRecord, keeperBuild, recordedRun, recordSwitches, setRunSink } from './decisionRecord';
import { armPassPosture, reportPassPosture } from './passPosture';
import { isKeeperEnabled, keeperFlagOn, PASS_ARMING_FLAGS, passIsArmed, resolveKeeperAccount } from './keeper';
import { opsStatusOn, recordDecline, runMachineStatus } from './machineStatusPass';
/**
 * Run one pass and report what it cost.
 *
 * The card's acceptance asks for per-pass CPU **attribution** rather
 * than a guess about which pass is expensive, and asks that the numbers
 * be recorded so nobody re-derives them. One line per pass per run is
 * what makes that a read of `wrangler tail` instead of an
 * investigation.
 *
 * This measures WALL time, and the distinction matters for how the
 * numbers are read: a Worker's limit is CPU time, which excludes
 * waiting on I/O, so a pass that spends its time on RPC round-trips
 * will look expensive here and cost little against the limit. Wall time
 * is still the right thing to log — it is available without a profiler,
 * it bounds CPU from above, and a pass that is cheap here cannot be the
 * one blowing the budget. Read it to EXCLUDE suspects; use the
 * dashboard's per-invocation CPU to confirm the culprit.
 */
export async function timedPass(name: string, run: () => Promise<void>, cadenceMinutes = 1): Promise<void> {
  const startedAt = Date.now();
  try {
    // #3920 — every launched pass is one recorded run: its run row, its
    // decisions and its sends are written when it ends (decisionRecord.ts).
    // #4584 — and each switch judged in it is reported to the shared posture
    // table the app reads (passPosture.ts) under its own runner's name, with
    // how often the slot runs.
    await recordedRun(name, run, (runner, on) => reportPassPosture(runner, on, cadenceMinutes * 60));
    // eslint-disable-next-line no-console
    console.log(`[keeper] ${name} done in ${Date.now() - startedAt}ms`);
  } catch (err) {
    // Still reports its cost: a pass that fails slowly is a finding,
    // and the old code logged the error without any notion of how long
    // it had been running first.
    // eslint-disable-next-line no-console
    console.error(
      `[keeper] ${name} pass failed after ${Date.now() - startedAt}ms:`,
      redactedError(err),
    );
  }
}

/** Every arming switch's name and whether it reads on, by the same rule the
 *  pass gate uses (`KEEPER_ENABLED` any case; the pass flags `true` or `1`
 *  exactly). Never a value. */
export function switchStates(env: Parameters<typeof keeperFlagOn>[0]): Record<string, boolean> {
  const out: Record<string, boolean> = { KEEPER_ENABLED: keeperFlagOn(env) };
  for (const flag of PASS_ARMING_FLAGS) out[flag] = env[flag] === 'true' || env[flag] === '1';
  // #4850 — the machine's chain-only mode is a switch too, recorded the same way.
  out.CHAIN_ONLY_MODE_ENABLED = env.CHAIN_ONLY_MODE_ENABLED === 'true' || env.CHAIN_ONLY_MODE_ENABLED === '1';
  return out;
}

/** How long a takeover's cancel may take to reach the network. */
const NONCE_TAKEOVER_SEND_WINDOW_MS = 60_000;

/**
 * Run one tick. `scheduledTimeMs` is the tick's SCHEDULED epoch, not the
 * moment it ran, so a late delivery cannot make a `% n` cadence skip its
 * minute. `launch` receives every pass that is due, as a thunk already
 * wrapped so it never rejects; this function returns once they are all
 * launched, not once they finish.
 */
export async function runKeeperTick(
  env: WorkerEnv,
  scheduledTimeMs: number | undefined,
  launch: (passName: string, run: () => Promise<void>) => void,
  /** #4850 — told once per tick that reached its passes with both databases
   *  answering, so the host can refresh its chain-only record. Never awaited
   *  past a failure: the record is a permission, and a failure to write it
   *  costs the tick nothing (the old record ages out of every window). */
  onGoodTick?: (good: GoodTick) => Promise<void>,
): Promise<void> {
  // #2239 — decline the whole tick when this build has no D1 binding.
  //
  // Every pass below reads or writes the database, so without this the tick
  // would launch a dozen `waitUntil` continuations that each discover the
  // refusal separately and each log a failure. One line, at the one place
  // that can see the whole tick, is what an operator can actually read —
  // and declining before `resolveEnv` also means a maintenance build stops
  // fetching secrets it has no use for.
  //
  // #2450 — BOTH bindings, not just `DB`. A maintenance build omits every
  // `d1_databases` entry, so it lacks both; one present without the other is
  // the barrier half-applied (a CI check refuses that config), and running on
  // it would leave the keeper-private passes each discovering a refusal while
  // the rest act on half the state. Declining costs this tick's liquidations
  // too, exactly as a maintenance build already does — the fail-closed shape,
  // said once. The machine host supplies both the same way (host/hostEnv.ts).
  const unbound = (['DB', 'KEEPER_DB'] as const).filter((b) => !hasD1Binding(env[b]));
  if (unbound.length > 0 || env.DB === undefined || env.KEEPER_DB === undefined) {
    // eslint-disable-next-line no-console
    console.warn(maintenanceSkipNotice(WORKER_NAME, `this tick (unbound: ${unbound.join(', ')})`));
    return;
  }

  // #2503 — one runner at a time. Claimed before anything else reads a
  // secret or the chain, so a runner that is not the holder does no work and
  // says whose lease it is waiting on. A failure to claim declines too.
  // #1722 — in the keeper's PRIVATE database, which nothing but the keeper
  // can write; both bindings are confirmed present just above.
  // #4850 — taken BEFORE the claim, so the time a chain-only record keeps
  // for the renewal is never later than the renewal itself.
  const claimStartedAt = Date.now();
  const lease = await claimRunnerLease(env.KEEPER_DB, env.KEEPER_RUNNER_ID);
  if (!lease.held) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] tick declined: ${lease.reason}`);
    // #4795 — a second runner beside the holder is stated in the machine
    // status, naming the holder, rather than left to a log nobody tails.
    if (opsStatusOn(env) && env.KEEPER_RUNNER_ID) {
      await recordDecline(env.KEEPER_DB, env.KEEPER_RUNNER_ID, lease.reason, Date.now());
    }
    return;
  }
  if (lease.acquired) {
    // eslint-disable-next-line no-console
    console.log(`[keeper] runner "${env.KEEPER_RUNNER_ID}" acquired the one-runner lease`);
  }

  // #4320 — the fence. Every pass this tick launches signs only while this
  // claim still holds: each signature renews the lease under this tick's own
  // acquisition first and refuses if it lapsed, and each broadcast needs the
  // broadcast margin still left, else the signed bytes are discarded. So a
  // stalled pass sends nothing once a standby host may take over.
  const keeperDb = env.KEEPER_DB;
  const fence = { lease: LEASE_NAME, holder: env.KEEPER_RUNNER_ID as string, acquiredAt: lease.acquiredAt };
  const launchUnfenced = launch;
  // Filled in by the takeover step below, before any pass launches.
  let takeoverBlocked = new Map<number, string>();
  launch = (passName, run) => {
    const held = takeoverBlocked;
    launchUnfenced(passName, () =>
      runUnderLeaseFence({ ...createPassLeaseFence(keeperDb, fence), refusal: (id) => held.get(id) ?? null }, run),
    );
  };

  // T-078 — resolve the Secrets Store bindings once, here at the
  // entry point; every scheduled pass gets the plain resolved env.
  const resolved = await resolveEnv(env);

  // #1896 — name the RESOLVED chain set, once per tick.
  //
  // A chain drops out silently: `readSecrets` (@vaipakam/lib/secretsStore)
  // collapses an absent binding or a failing Secrets Store fetch to
  // `undefined` (deliberately; it logs the failed names, not per pass), and
  // `getChainConfigs` then skips any chain with no RPC. The
  // passes log per-chain, so a dropped chain produces NO line at all, and
  // absence is not something an operator can read off a tail.
  //
  // That matters most for the CPU validation this Worker is unscheduled
  // for: a tick can end `ok` purely because it ran against fewer chains
  // than production will once the binding recovers, and the work scales
  // with the chain set. This line turns that into a positive assertion to
  // check against the expected deployments (Codex #1924 r13).
  const chains = getChainConfigs(resolved);
  // eslint-disable-next-line no-console
  console.log(
    `[keeper] chains resolved: ${chains.length} — ${
      chains.map((c) => `${c.name}(${c.id})`).join(', ') || 'NONE'
    }`,
  );
  // #3858 — a network recorded Closed is left out of the chain set; say so,
  // so the keeper stopping there is a stated fact rather than an absence.
  const closed = closedChainNames(resolved);
  if (closed.length > 0) {
    // eslint-disable-next-line no-console
    console.log(`[keeper] closed networks, not served: ${closed.join(', ')}`);
  }
  // #4921 — a provider that refuses the keeper's credentials is an operator's
  // to fix; and entries past the served ones are named, never silently unused.
  setProviderAlertSink(async (chainId, position, line) => {
    await sendOpsAlert(resolved, `provider-auth:${chainId}:${position}`, `Keeper network ${chainId}: ${line}`, PROVIDER_ALERT_INTERVAL_SEC, Math.floor(Date.now() / 1000), chainId);
  });
  const unserved = chains.filter((c) => c.providers.configured > c.providers.served);
  if (unserved.length > 0) {
    // eslint-disable-next-line no-console
    console.log(`[keeper] providers not served yet: ${unserved.map((c) => `${c.name} uses the first ${c.providers.served} of ${c.providers.configured}`).join(', ')}`);
  }

  // #2497 r10 — the keeper's own deployment epochs, before any pass reads its
  // private state: a chain whose Diamond changed has its keyed-by-chain rows
  // cleared, as the indexer clears its own. Fail closed — a pass must never act
  // on another Diamond's rows — so a failure declines the tick.
  try {
    await adoptKeeperDeployments(resolved, chains);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] tick declined: could not reconcile the private state with each chain's Diamond (${redactedError(err, { stack: false })})`);
    return;
  }

  // #2569 r4 — the epoch fence, armed for the process with the chains just
  // reconciled. A pass launched now, or still running from an earlier tick,
  // acts only while the indexer's epoch it was launched under holds: every
  // send and alert asserts it, and every shared write carries it inside its
  // statement; see epochFence.ts.
  armEpochFence(resolved.DB, chains);

  // #3920 — the decision record, armed for the tick before any pass launches,
  // and the switch history: names and on/off only, never a value. A failure
  // to record the switches is said and costs the tick nothing.
  armDecisionRecord(resolved.KEEPER_DB, chains);
  // #4850 — the normal tick records its runs in the database, never through a
  // chain-only journal sink a stay left behind (the host starts a normal tick
  // only once no chain-only pass is still running).
  setRunSink(null);
  // #4584 — the shared posture report, armed for the same networks, after
  // the epoch fence its writes carry.
  armPassPosture(resolved.DB, chains.map((c) => c.id), keeperBuild);
  try {
    await recordSwitches(switchStates(resolved));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] switch history not written (${redactedError(err, { stack: false })})`);
  }

  // #3240 — where each chain's sends are broadcast, armed for the process
  // before any pass launches, and named once per tick so the run's log says
  // which route its sends took. Unreadable settings send nothing anywhere.
  const routes = readSubmissionRoutes(
    resolved.PRIVATE_TX_RPCS,
    resolved.PRIVATE_TX_FALLBACK_CHAIN_IDS,
    resolved.PRIVATE_TX_PUBLIC_AFTER_SECONDS,
  );
  const privateSends = d1PrivateSendRecords(resolved.KEEPER_DB);
  armSubmissionRoutes(routes, d1NonceReservations(resolved.KEEPER_DB), privateRouteEvents(resolved, chains, privateSends));
  // #3543 — the ceilings every send is held to before the key signs it, and
  // where a held send is reported: one ops alert per chain per ten minutes,
  // naming the action and the figure, so a real fee spike above a ceiling is
  // an operator's decision rather than a silent stall.
  armSigningGuard(
    {
      GAS_MAX_FEE_PER_GAS_WEI: resolved.GAS_MAX_FEE_PER_GAS_WEI,
      GAS_MAX_PRIORITY_FEE_PER_GAS_WEI: resolved.GAS_MAX_PRIORITY_FEE_PER_GAS_WEI,
      GAS_MAX_TX_FEE_WEI: resolved.GAS_MAX_TX_FEE_WEI,
      ...messageFeeVars(resolved),
    },
    {
      held: async (chainId, line, messageFee) => {
        const [key, every] =
          messageFee === undefined
            ? [`signing-guard-held:${chainId}`, SIGNING_GUARD_ALERT_INTERVAL_SEC]
            : [`message-fee-held:${chainId}:${messageFee}`, MESSAGE_FEE_ALERT_INTERVAL_SEC];
        await sendOpsAlert(resolved, key, `Keeper send held on chain ${chainId}: ${line}`, every, Math.floor(Date.now() / 1000), chainId);
      },
    },
  );
  // eslint-disable-next-line no-console
  console.log(`[keeper] submission routes: ${describeSubmissionRoutes(routes, chains)}`);


  // #4320 — a new holder of the lease reconciles each network's nonces with
  // the chain before its first send there; until a network is done, the
  // fence refuses every signature on it (`nonceTakeover.ts`). The state is in
  // the private database, so a restart mid-takeover still finds it pending.
  const reservations = d1NonceReservations(resolved.KEEPER_DB);
  takeoverBlocked = await runNonceTakeoverStep({
    record: d1TakeoverRecord(resolved.KEEPER_DB),
    reservations,
    lease: LEASE_NAME,
    acquiredAt: lease.acquiredAt,
    networks: chains.map((c) => ({ id: c.id, name: c.name, providers: c.providers })),
    checkRpcsText: resolved.NONCE_CHECK_RPCS,
    keeperBlocked: () => (isKeeperEnabled(resolved) ? null : 'the keeper is not armed'),
    reconcile: (network, checkRpcs) => {
      const key = resolveKeeperAccount(resolved.KEEPER_PRIVATE_KEY ?? '');
      if ('problem' in key) return Promise.resolve({ ok: false, reason: `KEEPER_PRIVATE_KEY ${key.problem}` });
      // #4783 — every account this keeper may sign with on the network: the
      // primary key, then the sender pool's when it is on. A pool that is off
      // or unusable sends nothing, so it has nothing to reconcile.
      const accounts = signingAccounts(key.account, resolveSenderPool(resolved));
      const byAddress = new Map(accounts.map((a) => [a.address, a]));
      const own = readClient(network.providers);
      return runUnderLeaseFence(createPassLeaseFence(keeperDb, fence), () =>
        reconcileAccounts([...byAddress.keys()], (address) => {
          const account = byAddress.get(address)!;
          const wallet = createWalletClient({ account, transport: sendTransport(network.providers) });
          return reconcileNetwork({
            chainId: network.id,
            address,
            countReaders: countReadersFor(own, checkRpcs),
            reservations,
            fillNonce: (nonce) =>
              fillWithCancel(
                wallet,
                network.id,
                nonce,
                (request) => signGuarded(network.id, account, request),
                (serialized) => broadcastSigned(wallet, network.id, serialized, Date.now() + NONCE_TAKEOVER_SEND_WINDOW_MS),
              ),
          });
        }),
      );
    },
    alert: async (network, reason) => {
      await sendOpsAlert(
        resolved,
        `nonce-takeover:${network.id}`,
        `Keeper lease takeover on ${network.name} (${network.id}) is not done, so the keeper sends nothing there: ${reason}`,
        SIGNING_GUARD_ALERT_INTERVAL_SEC,
        Math.floor(Date.now() / 1000),
        network.id,
      );
    },
  });
  if (takeoverBlocked.size > 0) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] networks held for the lease takeover: ${[...takeoverBlocked].map(([id, r]) => `${id} (${r})`).join('; ')}`);
  }

  // #4850 — a good tick: both databases answered, the lease is held and the
  // indexer's epochs are read now (not remembered) to match every configured
  // Diamond. Only then may the host refresh its chain-only record, which also
  // names the networks still owed the lease takeover just above.
  if (onGoodTick !== undefined) {
    try {
      await assertEpochsHold();
      await onGoodTick({
        runnerId: fence.holder,
        leaseRenewedAt: claimStartedAt,
        leaseAcquiredAt: lease.acquiredAt,
        diamonds: configuredDiamonds(chains),
        takeoverPending: [...takeoverBlocked.keys()],
        unminedPrivateSends: () => unminedPrivateSends(resolved.KEEPER_DB),
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(`[keeper] chain-only record not refreshed (${redactedError(err, { stack: false })})`);
    }
  }

  // #3408 — a public copy of every private send still unmined after its
  // chain's stated time, where the operator allows the fallback. Every tick,
  // with a one-minute run deadline; a chain with no such route costs nothing.
  launch('privateRebroadcast', () =>
    timedPass('privateRebroadcast', () =>
      runPrivateRebroadcast(resolved, chains, routes, privateSends, runDeadline({ cadenceMinutes: 1 }, scheduledTimeMs)),
    ),
  );

  // #3119 — a key that cannot sign leaves every pass below unable to send a
  // transaction, each gated pass saying so only in its own skip line. One ops
  // alert says it for the machine.
  launch('signingKeyHealth', async () => {
    await signingKeyHealth(resolved);
    // #4783 — the sender pool's state, and an alert when it is armed but unusable.
    await senderPoolHealth(resolved);
  });

  // #4795 — this machine's row in the private machine status, and an ops
  // alert for a standby that is not ready or silent, or an updater that
  // failed. Read-only on chain.
  if (passIsArmed(resolved, 'machineStatus', 'OPS_STATUS_ENABLED')) {
    launch('machineStatus', async () => {
      await runMachineStatus(resolved, keeperDb, fence.holder, Date.now());
    });
  }

  // ONE loop over the declared table (#1896), rather than ten
  // hand-written blocks. Each pass still gets its own `launch` and
  // its own `.catch`, so a transient failure in one cannot wedge the
  // next — that property is now structural instead of being repeated
  // ten times and relied upon to stay repeated.
  for (const pass of KEEPER_PASSES) {
    const skip = cadenceSkipReason(pass, scheduledTimeMs);
    if (skip !== null) {
      // Legible, not silent — the contract `passIsArmed` established
      // for arming (#1475), extended to cadence. A pass that is idle
      // because it is not due and a pass that is idle because it is
      // wedged must never look the same in `wrangler tail`.
      // eslint-disable-next-line no-console
      console.log(`[keeper] ${pass.name} skipped: ${skip}`);
      continue;
    }
    launch(pass.name, () =>
      timedPass(pass.name, () => pass.run(resolved, { scheduledTimeMs, deadlineMs: runDeadline(pass, scheduledTimeMs) }), pass.cadenceMinutes),
    );
  }
}
