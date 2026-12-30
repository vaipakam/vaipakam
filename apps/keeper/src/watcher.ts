/**
 * Core watch loop: for each chain with RPC + Diamond configured, iterate
 * every user with thresholds, read HF for each of their active loans,
 * compare to thresholds, dispatch alerts on band-downgrade.
 *
 * Designed to be idempotent — re-running against the same on-chain state
 * (e.g. a cron over-fire or manual debug run) does NOT re-send alerts.
 * Alert fires only when `band < last_band` (user is in a worse state than
 * they were last tick). Recovery transitions are no-ops by default.
 *
 * Scope: subscription-driven NOTIFICATIONS only. The autonomous-
 * liquidation pass moved out into `liquidator.ts` so it can scan
 * **every** active loan on-chain (not just the subscribed-user subset
 * this pass walks) and batch-read HF via Multicall3 — a real coverage
 * + speed win the higher-LTV regime needs. See that file's header.
 */

import { type Address, type PublicClient } from 'viem';
import { MetricsFacetABI } from '@vaipakam/contracts/abis';
import { classifyHfReadFailure, hasNoHealthFactorByDesign } from './hfRevert';
import type { ChainConfig } from './env';
import type { Env } from './env';
import { getChainConfigs } from './env';
import { batchedRead } from './batchRead';
import { pageAsCloseOut } from './closeOutRead';
import {
  type Band,
  type UserThresholds,
  getNotifyState,
  listThresholdsForChain,
  putNotifyState,
} from './db';
import { AlertDelivery, delivered, publishRailStatus, type DeliveryOutcome } from './alertDelivery';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { readClient } from './providers';

// Diamond ABIs sourced from `@vaipakam/contracts/abis` — same per-facet
// JSONs the indexer Worker imports. Drops the hand-typed parseAbi
// strings whose `getActiveLoansByUser` typo (the actual selector is
// `getUserActiveLoans` on MetricsFacet) silently reverted every
// watcher tick before this sync. The compiled-bytecode ABI makes a
// future typo a compile-time failure.
const DIAMOND_LOANS_ABI = MetricsFacetABI;

function classifyBand(hf: number, t: UserThresholds): Band {
  if (hf <= t.critical_hf) return 'critical';
  if (hf <= t.alert_hf) return 'alert';
  if (hf <= t.warn_hf) return 'warn';
  return 'healthy';
}

const BAND_RANK: Record<Band, number> = {
  healthy: 0,
  warn: 1,
  alert: 2,
  critical: 3,
};

export async function runWatcher(env: Env): Promise<void> {
  // #2667 — say what this keeper's Push rail can do, for the agent's status
  // answer. Here because this pass is the risky-loan sender and runs every
  // tick: a row that stops being refreshed means the sender stopped too.
  await publishRailStatus(env);

  const chains = getChainConfigs(env);
  if (chains.length === 0) {
    console.log('[watcher] no chains configured — nothing to do');
    return;
  }

  const alerts = new AlertDelivery(env);
  for (const chain of chains) {
    try {
      await watchChain(env, chain, alerts);
    } catch (err) {
      // Keep the loop going — one bad RPC shouldn't kill the whole tick.
      console.error(
        `[watcher] chain=${chain.name} id=${chain.id} err=${redactedError(err, { stack: false }).slice(0, 300)}`,
      );
    }
  }
  alerts.disclose('watcher');
}

async function watchChain(env: Env, chain: ChainConfig, alerts: AlertDelivery): Promise<void> {
  const users = await listThresholdsForChain(env.DB, chain.id);
  if (users.length === 0) return;

  const client = readClient(chain.providers);
  const diamond = chain.diamond as Address;

  // BATCHED, not per-user and per-loan (#1896). This loop used to issue one
  // `getUserActiveLoans` per subscriber and then one `calculateHealthFactor`
  // per loan, sequentially: with 20 subscribers holding 25 loans each, that is
  // 20 + 500 = 520 subrequests PER CHAIN, against a 50-per-invocation ceiling
  // and a 10 ms CPU budget. The #1945 harness measured it as the single largest
  // consumer in the pass table, and the arithmetic is the same shape the
  // liquidator had before #1946 — except the liquidator at least intended to
  // batch. This one never did.
  //
  // Two multicalls replace both loops: one for the loan lists, then chunked
  // ones for every health factor across every user. 520 calls become ~7.
  const listResults = await batchedRead(
    client,
    users.map((u) => ({
      address: diamond,
      abi: DIAMOND_LOANS_ABI,
      functionName: 'getUserActiveLoans' as const,
      args: [u.wallet as Address] as const,
    })),
    `${chain.name} getUserActiveLoans`,
  );

  // Flatten to (user, loanId) pairs, preserving per-user failure isolation:
  // a user whose list read failed is logged and skipped, exactly as the old
  // per-user catch did, rather than aborting the chain.
  const pairs: { user: UserThresholds; loanId: bigint }[] = [];
  users.forEach((user, i) => {
    const r = listResults[i];
    if (!r || r.status !== 'success') {
      console.error(
        `[watcher] user=${user.wallet} chain=${chain.name} list read failed: ${String(
          r?.error ?? 'no result',
        ).slice(0, 200)}`,
      );
      return;
    }
    for (const loanIdBig of (r.result ?? []) as readonly bigint[]) {
      pairs.push({ user, loanId: loanIdBig });
    }
  });
  if (pairs.length === 0) return;

  // As a liquidation would read it (`closeOutRead.ts`): a loan that can be
  // liquidated while its price rests on one source still warns its owner.
  const hfResults = await pageAsCloseOut(
    client,
    diamond,
    pairs.map((p) => ({ id: p.loanId, kind: 'HealthFactor' })),
    `watcher chain=${chain.name} health factors`,
  );

  // Whether a warned loan's figure rests on one source: read once, for every
  // loan in a warning band, when the first warning goes out.
  let onOne: Promise<ReadonlySet<bigint>> | undefined;
  const oneSource = async (loanId: bigint): Promise<boolean> => {
    onOne ??= loansOnOneSource(client, diamond, chain.name, [
      ...new Set(
        pairs.flatMap(({ user, loanId: id }, i) => {
          const r = hfResults[i];
          return r?.status === 'success' && classifyBand(Number(r.result as bigint) / 1e18, user) !== 'healthy' ? [id] : [];
        }),
      ),
    ]);
    return (await onOne).has(loanId);
  };

  for (let i = 0; i < pairs.length; i += 1) {
    const { user, loanId: loanIdBig } = pairs[i];
    const loanId = Number(loanIdBig);
    {
      try {
        const hfRes = hfResults[i];
        if (!hfRes || hfRes.status !== 'success') {
          // An illiquid loan has no health factor by design, and a loan whose
          // asset has no price feed cannot have one computed right now: both
          // are the protocol's state, not a keeper failure (hfRevert.ts).
          const kind = classifyHfReadFailure(hfRes?.error);
          if (hasNoHealthFactorByDesign(kind)) continue;
          if (kind === 'noPriceFeed') {
            console.warn(
              `[watcher] loan=${loanId} chain=${chain.name} no band evaluated: an asset this loan needs has no price feed (NoPriceFeed)`,
            );
            continue;
          }
          throw new Error(String(hfRes?.error ?? 'no result'));
        }
        {
          const hfRaw = hfRes.result as bigint;
          const hf = Number(hfRaw) / 1e18;
          // (Autonomous liquidation moved to `runLiquidator` — its
          // own cron pass that scans ALL active loans on-chain, not
          // just this subscribed-user subset.)
          await alertOnBand(env.DB, alerts, user, chain, loanId, hf, () => oneSource(loanIdBig));
        }
      } catch (err) {
        console.error(
          `[watcher] loan=${loanId} chain=${chain.name} err=${redactedError(err, { stack: false }).slice(0, 200)}`,
        );
      }
    }
  }
}

/** Of `loanIds`, those whose figures rest on one price source now. An answer
 *  that cannot be read is logged and leaves the sentence out: the warning
 *  itself must never wait on it. */
async function loansOnOneSource(
  client: Pick<PublicClient, 'simulateContract'>,
  diamond: Address,
  chainName: string,
  loanIds: readonly bigint[],
): Promise<ReadonlySet<bigint>> {
  const answers = await pageAsCloseOut(client, diamond, loanIds.map((id) => ({ id, kind: 'PriceBasis' })), `watcher chain=${chainName} price basis`);
  const out = new Set<bigint>();
  loanIds.forEach((id, i) => {
    const r = answers[i]!;
    if (r.status === 'success') {
      if ((r.result as readonly [boolean, bigint])[0]) out.add(id);
    } else {
      console.warn(`[watcher] loan=${id} price basis unread; the warning goes out without it: ${redactedError(r.error, { stack: false }).slice(0, 200)}`);
    }
  });
  return out;
}

/** Alert the owner when the loan moved to a worse band, and record the band. */
export async function alertOnBand(
  db: D1Database,
  alerts: Pick<AlertDelivery, 'deliver'>,
  user: UserThresholds,
  chain: ChainConfig,
  loanId: number,
  hf: number,
  /** Whether the figure rests on one price source: asked only for an alert
   *  that goes out. */
  oneSource: () => Promise<boolean>,
): Promise<void> {
  const band = classifyBand(hf, user);
  const prev = await getNotifyState(db, user.wallet, chain.id, loanId);

  // Alert only on transition to a worse band. Hysteresis is
  // built-in: recovering to healthy updates last_band but does
  // NOT alert, so toggling around a threshold doesn't storm.
  if (BAND_RANK[band] > BAND_RANK[prev.last_band]) {
    const outcome = await dispatchAlert(alerts, user, chain, loanId, hf, band, band === 'healthy' ? false : await oneSource());
    // No channel took the warning: keep the old band, so the next run sees
    // the same transition and sends it again, until one does.
    if (outcome && !delivered(outcome)) return;
  }

  await putNotifyState(db, {
    wallet: user.wallet,
    chain_id: chain.id,
    loan_id: loanId,
    last_band: band,
    last_hf_milli: Math.round(hf * 1000),
    last_sent_ts: Math.floor(Date.now() / 1000),
  });
}

async function dispatchAlert(
  alerts: Pick<AlertDelivery, 'deliver'>,
  user: UserThresholds,
  chain: ChainConfig,
  loanId: number,
  hf: number,
  band: Band,
  onePriceSource: boolean,
): Promise<DeliveryOutcome | null> {
  if (band === 'healthy') return null;

  // #1722, #4889 — the band as data: the agent renders the chat message and
  // the alert seam renders Push from the same message, with its one link.
  return alerts.deliver({
    diamond: chain.diamond,
    message: { chainId: chain.id, wallet: user.wallet, alert: { kind: 'hf', band, loanId, hf, ...(onePriceSource ? { onePriceSource: true } : {}) } },
    push: user.push_channel ? { subscriber: user.wallet, locale: user.locale ?? null, chainName: chain.name } : null,
  });
}
