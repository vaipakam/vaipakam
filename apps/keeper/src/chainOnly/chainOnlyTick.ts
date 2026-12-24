/**
 * Chain-only mode (#4850): one tick while a database is down.
 *
 * The host's controller (`controller.ts`) decides the case; this runs it:
 *
 *   - every pass gets an env whose shared database is a stub that throws on
 *     any use (Security condition 3), and in case B the keeper database too,
 *     so nothing reads or writes a database the mode does not trust, and a
 *     pass that would have needed one fails by name instead of waiting;
 *   - the epoch fence is held by the local record (it must name every
 *     configured Diamond, or the host never called this);
 *   - only the passes in `allowedPasses.ts` launch, each under its own fence:
 *       case A  the ordinary lease fence (the keeper database answers), the
 *               ordinary nonce and private-route machinery, plus the spend cap;
 *       case B  a fence that holds only while the stay is active, the spend
 *               cap, every network on the public route with nonces from the
 *               chain, sale passes paused where the network sends sales
 *               privately with no public fallback, and nothing sent on a
 *               network until the record's own private sends are out of their
 *               nonce window;
 *   - in case B the decision record writes to the machine's journal.
 */
import { maintenanceD1Stub } from '@vaipakam/lib/d1Maintenance';
import { getChainConfigs, resolveEnv, type ChainConfig, type WorkerEnv } from '../env';
import { readClient } from '../providers';
import { armEpochFenceWith, configuredDiamonds, type IndexerAdoptionRow } from '../epochFence';
import { armDecisionRecord, setRunSink, type JournaledRun, type SendNote } from '../decisionRecord';
import { disarmPassPosture } from '../passPosture';
import { messageFeeVars } from '../messageFees';
import { armSigningGuard, armedGasCeiling, runUnderLeaseFence, type LeaseFence, type LeaseVerdict, type PreparedFees } from '../signingGuard';
import { armSubmissionRoutes, readSubmissionRoutes } from '../submissionRoute';
import { d1NonceReservations } from '../privateNonce';
import { d1PrivateSendRecords } from '../privateRebroadcast';
import { privateRouteEvents, runPrivateRebroadcast } from '../privateRouteOps';
import { claimRunnerLease, createPassLeaseFence, LEASE_NAME } from '../runnerLease';
import { d1TakeoverRecord } from '../nonceTakeover';
import { type Address, type PublicClient } from 'viem';
import { getTransactionCount } from 'viem/actions';
import { KEEPER_PASSES, cadenceSkipReason, runDeadline } from '../passSchedule';
import { timedPass } from '../tick';
import { parseChainIdList } from '../chainIdList';
import { CHAIN_ONLY_PASSES, chainOnlyPass, salePausedReason } from './allowedPasses';
import { runFallbackEnd } from '../fallbackEnd';
import type { ChainOnlyCase } from './controller';
import type { ChainOnlyRecord } from './record';
import { worstCaseFee, type ChainOnlySpend } from './spendCap';

const STUB_NAME = 'vaipakam-keeper (chain-only mode)';

/** A pass that shares another pass's slot runs its own body alone in the mode. */
const OWN_RUN: Readonly<Record<string, (env: Parameters<typeof runFallbackEnd>[0], tick: Parameters<typeof runFallbackEnd>[1]) => Promise<void>>> = {
  fallbackEnd: runFallbackEnd,
};

export interface ChainOnlyTickDeps {
  case: ChainOnlyCase;
  record: ChainOnlyRecord;
  spend: ChainOnlySpend;
  /** True while the stay is active and under its cap; read before every signature and broadcast. */
  stayActive: () => boolean;
  /** Make a finished pass run durable in the journal (case B). */
  journalRun: (run: JournaledRun) => void;
  /** Make one send durable in the journal the moment it is noted (case B). */
  journalSend: (pass: string, send: SendNote) => void;
  /** Post an operator alert without any database (the mode's own alerts). */
  alert: (line: string) => Promise<void>;
  now?: () => number;
  /** The mined-count read case B holds private sends on; defaults to each network's RPC. */
  minedCount?: MinedCount;
}

/** An allowed pass's schedule slot and the body the mode runs for it, or null when it has no slot. */
export function chainOnlyRun(pass: string): { slot: (typeof KEEPER_PASSES)[number]; run: (typeof KEEPER_PASSES)[number]['run'] } | null {
  const allowed = chainOnlyPass(pass);
  if (allowed === undefined) return null;
  const slot = KEEPER_PASSES.find((p) => p.name === (allowed.runsIn ?? allowed.pass));
  const run = OWN_RUN[allowed.pass] ?? slot?.run;
  return slot === undefined || run === undefined ? null : { slot, run };
}

/** What the tick did, for the host's log line. */
export type ChainOnlyTickOutcome = { ran: string[]; skipped: string[] } | { declined: string };

/** The pass env: the shared database always a throwing stub; the keeper database too in case B. */
export function chainOnlyWorkerEnv(env: WorkerEnv, c: ChainOnlyCase): WorkerEnv {
  const stub = maintenanceD1Stub(STUB_NAME) as never;
  return { ...env, DB: stub, ...(c === 'B' ? { KEEPER_DB: stub } : {}) };
}

/** The indexer adoptions as the record last read them: what holds the epoch fence in the mode. */
export function recordAdoptions(record: ChainOnlyRecord): IndexerAdoptionRow[] {
  return record.chains.map((c) => ({ chain_id: c.chainId, diamond: c.indexerDiamond, reset_pending: 0 }));
}

/** Reads an account's MINED transaction count on a network's ordinary RPC. */
export type MinedCount = (chainId: number, account: string) => Promise<number>;

/** The case B hold on networks with a recorded private send, read without blocking the tick. */
export interface PrivateSendHolds {
  /** Why nothing may be sent on a network now, or null when it is free. */
  reason(chainId: number): string | null;
  /** Settles once every network's read has answered (tests and logs only; the tick never waits on it). */
  settled: Promise<void>;
}

/**
 * Networks with a recorded private send whose nonce the chain has not mined
 * past yet (Security, #4853: no age limit). A count that cannot be read holds
 * the network too: whether the send is still pending is then unknown.
 *
 * Each network is read on its own and at once, and nothing waits on the reads
 * (Codex #4853 r5): until a network's read answers, that network alone is held
 * as not read yet, and every other network, and the passes' discovery window,
 * goes on untouched. A slow or dead RPC therefore holds only its own network.
 * One read per account and network.
 */
export function privateSendHolds(record: ChainOnlyRecord, minedCount: MinedCount): PrivateSendHolds {
  const byChain = new Map<number, ChainOnlyRecord['privateSends']>();
  for (const p of record.privateSends) {
    const list = byChain.get(p.chainId) ?? [];
    list.push(p);
    byChain.set(p.chainId, list);
  }
  const verdicts = new Map<number, string | null>();
  const settles: Promise<void>[] = [];
  for (const [chainId, sends] of byChain) {
    // Each read's failure is caught the moment it starts (Codex #4853 r6): a
    // read the verdict below never reaches (an earlier send already holds the
    // network) can still reject, and must never be an unhandled rejection.
    type Read = { mined: number } | { failed: true };
    const counts = new Map<string, Promise<Read>>();
    for (const p of sends) {
      if (counts.has(p.account)) continue;
      let read: Promise<number>;
      try {
        read = minedCount(chainId, p.account);
      } catch {
        read = Promise.reject(new Error('mined count read threw'));
      }
      counts.set(p.account, read.then((mined): Read => ({ mined }), (): Read => ({ failed: true })));
    }
    settles.push(
      (async () => {
        let verdict: string | null = null;
        for (const p of sends) {
          const read = await counts.get(p.account)!;
          if ('failed' in read) {
            verdict = `whether a private send (nonce ${p.nonce}) made before the outage is mined cannot be read on network ${chainId}, so nothing is sent there`;
            break;
          }
          if (read.mined <= p.nonce) {
            verdict = `a private send (nonce ${p.nonce}) made before the outage is not mined yet on network ${chainId} (mined count ${read.mined}), so nothing is sent there until it is`;
            break;
          }
        }
        verdicts.set(chainId, verdict);
      })(),
    );
  }
  return {
    reason: (chainId) => {
      if (!byChain.has(chainId)) return null;
      if (!verdicts.has(chainId)) return `whether a private send made before the outage is mined on network ${chainId} is not read yet, so nothing is sent there until it is`;
      return verdicts.get(chainId)!;
    },
    settled: Promise.all(settles).then(() => undefined),
  };
}

/** The mined count read through each network's configured RPC. */
function chainMinedCount(chains: readonly Pick<ChainConfig, 'id' | 'providers'>[]): MinedCount {
  const clients = new Map<number, PublicClient>();
  return async (chainId, account) => {
    let c = clients.get(chainId);
    if (c === undefined) {
      const providers = chains.find((x) => x.id === chainId)?.providers;
      if (!providers) throw new Error(`network ${chainId} has no configured RPC`);
      c = readClient(providers, { retryCount: 0, timeout: 10_000 });
      clients.set(chainId, c);
    }
    return getTransactionCount(c, { address: account as Address, blockTag: 'latest' });
  };
}

/** The spend cap's charge for one request. A refusal by the cap itself is
 *  also an ops alert, one stable line per network (the poster keeps a repeat
 *  of the same line to one in ten minutes), so a budget that stops protective
 *  sends is never a silence. */
function chargeFor(spend: ChainOnlySpend, now: () => number, alert: (line: string) => Promise<void>) {
  return (chainId: number, request: PreparedFees): string | null => {
    const cost = worstCaseFee(request);
    if (cost === null) return 'the send has no bounded fee';
    const ceiling = armedGasCeiling(chainId);
    if ('unread' in ceiling) return `the network's gas ceiling cannot be read (${ceiling.unread})`;
    const refused = spend.charge(chainId, cost, ceiling.ceiling.maxTxFeeWei, now());
    if (refused !== null) {
      void alert(`Keeper chain-only mode: the spend cap stopped a send on network ${chainId}; nothing more is sent there until the cap allows it (CHAIN_ONLY_SENDS_PER_HOUR, CHAIN_ONLY_SENDS_PER_MODE).`).catch(() => undefined);
    }
    return refused;
  };
}

/** Run one chain-only tick. */
export async function runChainOnlyTick(
  env: WorkerEnv,
  scheduledTimeMs: number | undefined,
  launch: (passName: string, run: () => Promise<void>) => void,
  deps: ChainOnlyTickDeps,
): Promise<ChainOnlyTickOutcome> {
  const now = deps.now ?? Date.now;
  const c = deps.case;
  const passEnv = chainOnlyWorkerEnv(env, c);
  const resolved = await resolveEnv(passEnv);
  const chains = getChainConfigs(resolved);

  // The epoch fence, held by the record. The host checked that the record
  // names exactly these Diamonds; a mismatch here still refuses every send.
  armEpochFenceWith(async () => recordAdoptions(deps.record), configuredDiamonds(chains));
  // #4584 — the pass posture goes to the shared database, which this stay does
  // not use. Nothing is reported from here, so the app's rows age to unknown.
  disarmPassPosture();

  armSigningGuard(
    {
      GAS_MAX_FEE_PER_GAS_WEI: resolved.GAS_MAX_FEE_PER_GAS_WEI,
      GAS_MAX_PRIORITY_FEE_PER_GAS_WEI: resolved.GAS_MAX_PRIORITY_FEE_PER_GAS_WEI,
      GAS_MAX_TX_FEE_WEI: resolved.GAS_MAX_TX_FEE_WEI,
      ...messageFeeVars(resolved),
    },
    { held: (chainId, line) => deps.alert(`Keeper send held on chain ${chainId} (chain-only mode): ${line}`) },
  );

  const charge = chargeFor(deps.spend, now, deps.alert);
  // Every send checks the stay is still active, in both cases: a pass still
  // running when a later tick ends or caps the stay sends nothing more.
  const stayVerdict = () =>
    deps.stayActive() ? null : 'the chain-only stay ended or reached its cap';
  let baseFence: (pass: string) => LeaseFence;
  // Case A keeps the private route's public fallback, as the normal tick runs it.
  let rebroadcast: (() => Promise<void>) | null = null;

  if (c === 'A') {
    // The keeper database answers: the lease is claimed and renewed as ever.
    const keeperDb = resolved.KEEPER_DB;
    const lease = await claimRunnerLease(keeperDb, env.KEEPER_RUNNER_ID);
    if (!lease.held) return { declined: lease.reason };
    // A new acquisition owes the nonce takeover, which the normal tick runs;
    // the mode does not start on one.
    if (lease.acquired || lease.acquiredAt !== deps.record.leaseAcquiredAt) {
      return { declined: 'the lease is not the hold the last good tick ran under; chain-only mode continues only that hold' };
    }
    const fence = { lease: LEASE_NAME, holder: env.KEEPER_RUNNER_ID as string, acquiredAt: lease.acquiredAt };
    // The lease takeover's state is in the keeper database, which answers:
    // a network it still holds sends nothing, as in the normal tick.
    let takeover: Set<number>;
    try {
      takeover = await d1TakeoverRecord(keeperDb).pending(LEASE_NAME, lease.acquiredAt);
    } catch {
      return { declined: 'the lease takeover record could not be read' };
    }
    const routes = readSubmissionRoutes(resolved.PRIVATE_TX_RPCS, resolved.PRIVATE_TX_FALLBACK_CHAIN_IDS, resolved.PRIVATE_TX_PUBLIC_AFTER_SECONDS);
    const privateSends = d1PrivateSendRecords(keeperDb);
    armSubmissionRoutes(routes, d1NonceReservations(keeperDb), privateRouteEvents(resolved, chains, privateSends));
    // A private send accepted but not mined gets its public copy after the
    // chain's stated time, exactly as in the normal tick: the keeper database
    // that records it answers.
    rebroadcast = () => runPrivateRebroadcast(resolved, chains, routes, privateSends, runDeadline({ cadenceMinutes: 1 }, scheduledTimeMs));
    armDecisionRecord(keeperDb, chains);
    setRunSink(null);
    const takeoverRefusal = (chainId: number) =>
      takeover.has(chainId) ? `the lease takeover is not done on network ${chainId}, so nothing is sent there` : null;
    baseFence = () => {
      const lease = createPassLeaseFence(keeperDb, fence);
      const gated = (check: () => Promise<LeaseVerdict>) => async (): Promise<LeaseVerdict> => {
        const ended = stayVerdict();
        return ended === null ? check() : { held: false, reason: ended };
      };
      return { ...lease, renew: gated(() => lease.renew()), beforeBroadcast: gated(() => lease.beforeBroadcast()), refusal: takeoverRefusal, charge };
    };
  } else {
    // The keeper database is down: public route everywhere, nonces from the
    // chain, no reservation record, and the journal in place of the record.
    const privateRoutes = readSubmissionRoutes(resolved.PRIVATE_TX_RPCS, resolved.PRIVATE_TX_FALLBACK_CHAIN_IDS, resolved.PRIVATE_TX_PUBLIC_AFTER_SECONDS);
    if ('unread' in privateRoutes) return { declined: `the private route settings cannot be read (${privateRoutes.unread}), so which sales to pause is unknown` };
    const fallback = parseChainIdList('PRIVATE_TX_FALLBACK_CHAIN_IDS', resolved.PRIVATE_TX_FALLBACK_CHAIN_IDS);
    if ('unread' in fallback) return { declined: `PRIVATE_TX_FALLBACK_CHAIN_IDS cannot be read (${fallback.unread})` };
    const privateChains = new Set(privateRoutes.routes.keys());
    const fallbackChains: ReadonlySet<number> = fallback.chains;
    armSubmissionRoutes({ routes: new Map() }, null, null);
    armDecisionRecord(resolved.KEEPER_DB, chains);
    setRunSink({ run: deps.journalRun, send: deps.journalSend });
    // Read without waiting: a network whose read has not answered is held alone.
    const holds = privateSendHolds(deps.record, deps.minedCount ?? chainMinedCount(chains));
    const active = async (): Promise<LeaseVerdict> => {
      const ended = stayVerdict();
      return ended === null ? { held: true } : { held: false, reason: ended };
    };
    baseFence = (pass) => {
      const row = chainOnlyPass(pass)!;
      return {
        renew: active,
        beforeBroadcast: active,
        refusal: (chainId) =>
          holds.reason(chainId) ??
          (deps.record.takeoverPending.includes(chainId)
            ? `the lease takeover was not done on network ${chainId} at the last good tick, so nothing is sent there`
            : null) ??
          salePausedReason(row, chainId, privateChains, fallbackChains),
        charge,
      };
    };
  }

  const ran: string[] = [];
  const skipped: string[] = [];
  if (rebroadcast !== null) {
    const copy = rebroadcast;
    const fence = baseFence('privateRebroadcast');
    ran.push('privateRebroadcast');
    launch('privateRebroadcast', () => runUnderLeaseFence(fence, () => timedPass('privateRebroadcast', copy)));
  }
  for (const allowed of CHAIN_ONLY_PASSES) {
    const found = chainOnlyRun(allowed.pass);
    if (found === null) {
      skipped.push(`${allowed.pass} (no schedule slot)`);
      continue;
    }
    const { slot, run } = found;
    const skip = cadenceSkipReason(slot, scheduledTimeMs);
    if (skip !== null) {
      skipped.push(`${allowed.pass} (${skip})`);
      continue;
    }
    const fence = baseFence(allowed.pass);
    ran.push(allowed.pass);
    launch(allowed.pass, () =>
      runUnderLeaseFence(fence, () =>
        timedPass(allowed.pass, () => run(resolved, { scheduledTimeMs, deadlineMs: runDeadline(slot, scheduledTimeMs) })),
      ),
    );
  }
  return { ran, skipped };
}
