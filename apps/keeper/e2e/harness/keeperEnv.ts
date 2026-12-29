/**
 * The keeper's environment for one scenario — what the Worker's bindings and
 * secrets are in production, built here for the scenario's node:
 *
 *   - `DB` and `KEEPER_DB`: in-memory SQLite databases built from the REAL
 *     migrations (the shared database from `apps/indexer/migrations`, the
 *     private one from `apps/keeper/migrations`), through the same harness
 *     the keeper's unit tests use (`test/helpers/schemas.ts`);
 *   - `RPC_BASE_SEPOLIA`: the scenario's node, which presents 84532 and whose
 *     Diamond the redirected deployments bundle names — so the keeper's own
 *     `getChainConfigs` resolves exactly one chain, the local one. A
 *     two-chain scenario (`e2e/mesh`) binds each of its nodes the same way,
 *     the mirror under `RPC_SEPOLIA`;
 *   - `KEEPER_ENABLED` + each pass's arming flag + `KEEPER_PRIVATE_KEY`: an
 *     Anvil well-known development key (`chain.ts`), never a real one.
 *
 * The keeper's epoch fence (`src/epochFence.ts`) refuses every send until the
 * indexer has adopted the Diamond (its `indexer_deployment` row) and a tick
 * has armed the fence for it. With `indexer: true` the REAL indexer adopts it
 * and keeps projecting the chain into the shared database (`indexer.ts`) —
 * for a pass whose candidates come from the indexer's rows. Without it, the
 * adoption row is written directly (the unit tests' `settleIndexer`), for a
 * pass that reads the chain alone.
 */
import type { Env } from '../../src/env';
import type { PassTick } from '../../src/passSchedule';
import { bindings, createKeeperD1, createSharedD1 } from '../../test/helpers/schemas';
import { armHeldFence, settleIndexer } from '../../test/helpers/epochFence';
import type { SqliteD1 } from '../../test/helpers/sqliteD1';
import { ANVIL_DEV_KEYS } from '@vaipakam/anvil-harness/devKeys';
import type { ScenarioChain } from '@vaipakam/anvil-harness/scenarioChain';
import { bindingFor, scenarioIndexer, type ScenarioIndexer } from './indexer';

export type PassFlag =
  | 'REWARD_DAY_CLOSE_ENABLED'
  | 'REWARD_HORIZON_HEARTBEAT_ENABLED'
  | 'REWARD_SANCTIONS_KEEPER_ENABLED'
  | 'REWARD_REMIT_ENABLED'
  | 'REWARD_REMIT_ACK_ENABLED'
  | 'PERIODIC_SETTLE_ENABLED'
  | 'HELD_RECOMMIT_ENABLED'
  | 'BASKET_MATCH_ENABLED'
  | 'BASKET_SERVICING_ENABLED'
  | 'BASKET_SLOT_FILL_ENABLED'
  | 'MATCH_BUNDLE_ENABLED'
  | 'AUTO_EXTEND_ENABLED'
  | 'REWARD_CLOSE_OUT_ENABLED'
  | 'REWARD_ZEROED_DAY_ENABLED'
  | 'REWARD_DELIVERY_CONFLICT_ENABLED'
  | 'REWARD_RETURN_TRANSPORT_ENABLED'
  | 'REWARD_REMAINDER_RETURN_ENABLED'
  | 'REWARD_ENTRY_SETTLE_ENABLED'
  | 'PROTOCOL_UPKEEP_ENABLED'
  | 'PREPAY_AUTO_LIST_ENABLED'
  | 'GRACE_SALE_ENABLED'
  | 'PROTECTED_ACCOUNT_ENABLED'
  | 'PROTECTED_LOCK_ENABLED'
  | 'PROTECTED_ALERTS_ENABLED'
  | 'STANDIN_REFRESH_ENABLED'
  | 'POSITION_UPKEEP_ENABLED'
  | 'EXPIRED_TEARDOWN_ENABLED'
  | 'VAULT_BEACON_UPKEEP_ENABLED'
  | 'KEEPER_FEE_BALANCE_ALERT_ENABLED'
  | 'SANCTIONS_FRESHNESS_ALERT_ENABLED'
  | 'PRICE_CHANGE_DUE_ALERT_ENABLED'
  | 'TERMS_ALERT_ENABLED'
  | 'PRICE_CHECKPOINT_ENABLED'
  | 'RATE_RECORD_ENABLED'
  | 'RATE_REFERENCE_UPDATE_ENABLED'
  | 'SEQUENCER_RECORD_ENABLED'
  | 'CROSS_CHECK_READING_ENABLED'
  | 'EXIT_RUNNER_ENABLED'
  | 'STANDING_TOPUP_ENABLED'
  | 'STANDING_PAYMENTS_ENABLED'
  | 'FALLBACK_END_ENABLED'
  | 'FALLBACK_FINISH_ENABLED'
  | 'PARKED_RELEASE_ENABLED'
  | 'PRICE_SILENCE_ENABLED'
  | 'PAUSE_RECORD_ENABLED'
  | 'PRICE_DAY_FILL_ENABLED'
  | 'ASSET_RANKINGS_ENABLED'
  | 'MARKET_DATA_COINGECKO_ENABLED'
  | 'MARKET_DATA_COINPAPRIKA_ENABLED'
  | 'MARKET_DATA_DEFILLAMA_ENABLED'
  | 'REWARD_STAGING_UPKEEP_ENABLED'
  | 'REWARD_STAGING_UNWIND_ENABLED'
  | 'PREPAY_SALE_SANCTIONS_SYNC_ENABLED'
  | 'TIER_PUSH_RETRY_ENABLED'
  | 'TIER_EXCLUSION_REFRESH_ENABLED'
  | 'REWARD_INDEX_COMPACT_ENABLED'
  | 'SANCTIONS_FLAG_REFRESH_ENABLED'
  | 'PLEDGE_SHORT_ALERT_ENABLED'
  | 'PLEDGE_COUNT_ENABLED';

export interface KeeperHarness {
  env: Env;
  shared: SqliteD1;
  keeperDb: SqliteD1;
  /** Present with `indexer: true`: run it before each keeper pass, as the
   *  indexer's own schedule would have. */
  indexer: ScenarioIndexer | null;
}

export async function keeperEnvFor(
  scs: ScenarioChain | readonly ScenarioChain[],
  flags: readonly PassFlag[],
  opts: { indexer?: boolean } = {},
): Promise<KeeperHarness> {
  // One chain, or every chain of a two-chain scenario: each node is bound
  // under the RPC secret the keeper reads for the chain id it presents.
  const chains: readonly ScenarioChain[] = Array.isArray(scs) ? scs : [scs as ScenarioChain];
  const shared = createSharedD1();
  const keeperDb = createKeeperD1();
  const env = {
    ...bindings(shared, keeperDb),
    ...Object.fromEntries(chains.map((sc) => [bindingFor(sc.chain.id).rpcKey, sc.url])),
    KEEPER_ENABLED: 'true',
    KEEPER_PRIVATE_KEY: ANVIL_DEV_KEYS.keeper,
    ...Object.fromEntries(flags.map((f) => [f, 'true'])),
  } as unknown as Env;
  if (!opts.indexer) {
    for (const sc of chains) settleIndexer(shared, sc.chain.id, sc.diamond);
    // `settleIndexer` arms the fence for its own chain alone; arm it for all.
    armHeldFence(chains.map((sc) => ({ id: sc.chain.id, diamond: sc.diamond })));
    return { env, shared, keeperDb, indexer: null };
  }
  const perChain = chains.map((sc) => scenarioIndexer(sc, shared));
  const indexer: ScenarioIndexer = {
    async index() {
      let last = '';
      for (const ix of perChain) last = await ix.index(); // eslint-disable-line no-await-in-loop
      return last;
    },
  };
  await indexer.index();
  for (const sc of chains) {
    const adopted = shared.db
      .prepare('SELECT diamond FROM indexer_deployment WHERE chain_id = ?')
      .get(sc.chain.id) as { diamond: string } | undefined;
    if (adopted?.diamond.toLowerCase() !== sc.diamond.toLowerCase()) {
      throw new Error(`keeper-e2e: the indexer adopted ${adopted?.diamond ?? 'nothing'} on chain ${sc.chain.id}, not the scenario Diamond ${sc.diamond}`);
    }
  }
  armHeldFence(chains.map((sc) => ({ id: sc.chain.id, diamond: sc.diamond })));
  return { env, shared, keeperDb, indexer };
}

/** A tick as the scheduler hands one to a pass: scheduled now, with the
 *  pass's cadence (an hour, for every pass these scenarios drive) to run in. */
export function tickNow(cadenceMs = 60 * 60_000): PassTick {
  const now = Date.now();
  return { scheduledTimeMs: now, deadlineMs: now + cadenceMs - 60_000 };
}
