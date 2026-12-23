/**
 * The auto-pause watcher's host (#4190): `keeper-host.mjs --auto-pause`.
 *
 * The same attested bundle as the keeper, started by its own unit
 * (`vaipakam-auto-pause.service`) with its own env file and key. No two
 * services share a key:
 *   - this mode refuses to start while `KEEPER_PRIVATE_KEY` or
 *     `SAFETY_RELAYER_PRIVATE_KEY` is in its environment, and needs
 *     `AUTO_PAUSE_PRIVATE_KEY`;
 *   - the keeper and relayer modes refuse to start while
 *     `AUTO_PAUSE_PRIVATE_KEY` is in theirs (`main.ts`, `safetyRelayerHost.ts`).
 *
 * Each minute: confirm both databases' schemas, hold the `auto-pause` lease
 * (one copy per watcher, as the keeper holds `keeper`), then one run
 * (`src/autoPause.ts`). The lease is renewed at the start of the run, before
 * the send, and by the tick runner while a long run is still going. Armed only
 * by `AUTO_PAUSE_ENABLED=true`; disarmed, it reads, keeps its counts and
 * alerts, and sends nothing.
 *
 * It reads the shared database (the open pairs' assets, the vaults, the
 * activity rows that say which vaults moved) and writes only its own tables
 * in the keeper's private database (migration 0022). It writes no shared
 * table; what it did is on chain (`AutoPaused`) and in the operator chat.
 */
import { hostname as osHostname } from 'node:os';
import { createSchemaGate } from '@vaipakam/lib/d1SchemaGate';
import { getDeployment } from '@vaipakam/contracts/deployments';
import type { Address, Hex } from 'viem';
import { readAutoPauseSettings, runAutoPause, settingsLine, type MarkStore, type SignalId, type SignalRow, type SignalStore } from '../src/autoPause';
import { ANCHOR_FILES } from '../src/autoPauseAnchors';
import type { VaultSource } from '../src/autoPauseLedger';
import { getChainConfigs, type Env } from '../src/env';
import { armEpochFence } from '../src/epochFence';
import { sendOpsAlert } from '../src/opsAlert';
import { canConfirm, testConfirmPair, unusableEntries } from '../src/providers';
import { armSigningGuard, runUnderLeaseFence, SIGNING_GUARD_ALERT_INTERVAL_SEC } from '../src/signingGuard';
import { trackedPairAssets } from '../src/priceCheckpoint';
import { snapshotAssets } from '../src/dailyOracleSnapshot';
import { claimRunnerLease, createPassLeaseFence, renewHeldLease, type LeaseFence } from '../src/runnerLease';
import { PRIVATE_DB_ID } from '../scripts/lib/keeper-databases.mjs';
import { autoPauseChain } from './autoPauseChain';
import { createD1HttpDatabase } from './d1Http';
import { HOST_SETTINGS } from './hostEnv';
import { ChainOnlyStore } from './chainOnlyStore';
import { createPrivateDbGate } from './privateDbGate';
import { createProviderWatch } from './providerWatch';

export const AUTO_PAUSE_KEY = 'AUTO_PAUSE_PRIVATE_KEY';
export const AUTO_PAUSE_FLAG = 'AUTO_PAUSE_ENABLED';
export const AUTO_PAUSE_LEASE = 'auto-pause';
/** Retired (#4921): a network's own provider list names the second one now. */
const RETIRED_SECOND_RPC = /^AUTO_PAUSE_SECOND_RPC_/;

/** The unit's own state directory (`StateDirectory=`), for its provider record. */
export const AUTO_PAUSE_STATE_DIR = '/var/lib/vaipakam-auto-pause';
/** How often the pair a code change is confirmed with is asked for a read. */
export const CONFIRM_TEST_MS = 5 * 60_000;

type Vars = Record<string, string | undefined>;

/** Why this environment may not run the watcher, or null. */
export function autoPauseEnvRefusal(vars: Vars): string | null {
  if (vars.KEEPER_PRIVATE_KEY) return 'KEEPER_PRIVATE_KEY is set; the watcher never holds the keeper key';
  if (vars.SAFETY_RELAYER_PRIVATE_KEY) return 'SAFETY_RELAYER_PRIVATE_KEY is set; the watcher never holds the relayer key';
  const key = vars[AUTO_PAUSE_KEY];
  if (!key) return `${AUTO_PAUSE_KEY} is not set`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return `${AUTO_PAUSE_KEY} is not a 32-byte hex key`;
  const retired = Object.keys(vars).filter((k) => RETIRED_SECOND_RPC.test(k) && vars[k]);
  if (retired.length > 0) return `${retired.join(', ')} is retired; name that provider second in the network's RPC_ setting, then remove it`;
  // By name and position: the entry itself may carry a key.
  const unusable = getChainConfigs(vars as unknown as Env).flatMap((c) => unusableEntries(c.providers).map((p) => `${c.name} provider ${p}`));
  if (unusable.length > 0) return `not an http(s) URL in the network's RPC setting: ${unusable.join(', ')}`;
  const { refused } = readAutoPauseSettings(vars);
  if (refused.length > 0) return `settings refused: ${refused.join('; ')}`;
  return null;
}

export function autoPauseArmed(vars: Vars): boolean {
  return vars[AUTO_PAUSE_FLAG] === 'true';
}

/** The start-up lines: posture and settings, said once. */
export function autoPauseStartLines(vars: Vars): string[] {
  const { settings } = readAutoPauseSettings(vars);
  return [
    autoPauseArmed(vars) ? 'armed' : `not armed (${AUTO_PAUSE_FLAG} unset): reads and alerts, sends nothing`,
    `settings: ${settingsLine(settings)}`,
    ...getChainConfigs(vars as unknown as Env).map((c) =>
      canConfirm(c.providers)
        ? `${c.name}: a code change counts once two different providers read the same code`
        : `${c.name}: one provider only, so a code change counts on its word alone`,
    ),
  ];
}

function holder(vars: Vars, hostname?: () => string): string {
  return vars.AUTO_PAUSE_RUNNER_ID || `host:${(hostname ?? osHostname)()}`;
}

async function claimLease(keeperDb: D1Database, vars: Vars, hostname?: () => string) {
  return claimRunnerLease(keeperDb, holder(vars, hostname), undefined, undefined, AUTO_PAUSE_LEASE);
}

/** The tick runner's `onSkip`: a run still going at the next minute renews the lease. */
export function createAutoPauseLeaseRenewal(deps: { vars: () => Vars; log: (line: string) => void; fetchFn?: typeof fetch; hostname?: () => string }) {
  return async (): Promise<void> => {
    const vars = deps.vars();
    const accountId = vars[HOST_SETTINGS.accountId];
    const apiToken = vars[HOST_SETTINGS.apiToken];
    if (!accountId || !apiToken) return;
    const keeperDb = createD1HttpDatabase({ accountId, databaseId: PRIVATE_DB_ID, apiToken, fetchFn: deps.fetchFn });
    const lease = await claimLease(keeperDb, vars, deps.hostname);
    if (!lease.held) deps.log(`[auto-pause] lease not renewed during a long run: ${lease.reason}`);
  };
}

/** The signal rows, in the keeper's private database. */
export function d1SignalStore(db: D1Database): SignalStore {
  return {
    async open(chainId) {
      const rows = await db
        .prepare('SELECT signal, subject, since, last_seen, reads, first_block FROM keeper_auto_pause_signal WHERE chain_id = ?1')
        .bind(chainId)
        .all<{ signal: string; subject: string; since: number; last_seen: number; reads: number; first_block: string }>();
      const out = new Map<string, SignalRow>();
      for (const r of rows.results ?? []) {
        out.set(`${r.signal}|${r.subject}`, { since: Number(r.since), lastSeen: Number(r.last_seen), reads: Number(r.reads), firstBlock: BigInt(r.first_block) });
      }
      return out;
    },
    async upsert(chainId, signal, subject, row) {
      await db
        .prepare(
          `INSERT INTO keeper_auto_pause_signal (chain_id, signal, subject, since, last_seen, reads, first_block)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT (chain_id, signal, subject) DO UPDATE SET
             since = excluded.since, last_seen = excluded.last_seen, reads = excluded.reads, first_block = excluded.first_block`,
        )
        .bind(chainId, signal, subject.toLowerCase(), row.since, row.lastSeen, row.reads, row.firstBlock.toString())
        .run();
    },
    async clear(chainId, signal: SignalId, subject) {
      await db.prepare('DELETE FROM keeper_auto_pause_signal WHERE chain_id = ?1 AND signal = ?2 AND subject = ?3').bind(chainId, signal, subject.toLowerCase()).run();
    },
    async recordSend(r) {
      await db
        .prepare(
          `INSERT INTO keeper_auto_pause_send (chain_id, diamond, at, signal, subject, reason, tx_hash, outcome)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
        )
        .bind(r.chainId, r.diamond.toLowerCase(), r.at, r.signal, r.subject, r.reason, r.hash, r.outcome)
        .run();
    },
    async clearChain(chainId) {
      await db.prepare('DELETE FROM keeper_auto_pause_signal WHERE chain_id = ?1').bind(chainId).run();
    },
  };
}

/** The named marks, in the keeper's private database. */
export function d1MarkStore(db: D1Database, nowSec: () => number): MarkStore {
  return {
    async get(chainId, name) {
      const row = await db.prepare('SELECT value FROM keeper_auto_pause_mark WHERE chain_id = ?1 AND name = ?2').bind(chainId, name).first<{ value: string }>();
      return row ? row.value : null;
    },
    async set(chainId, name, value) {
      await db
        .prepare(
          `INSERT INTO keeper_auto_pause_mark (chain_id, name, value, updated_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (chain_id, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(chainId, name, value, nowSec())
        .run();
    },
    async remove(chainId, name) {
      await db.prepare('DELETE FROM keeper_auto_pause_mark WHERE chain_id = ?1 AND name = ?2').bind(chainId, name).run();
    },
    async clearChain(chainId) {
      await db.prepare('DELETE FROM keeper_auto_pause_mark WHERE chain_id = ?1').bind(chainId).run();
    },
  };
}

/**
 * The Diamond the keeper has adopted for a network, lower-case, or null when
 * it has recorded none (keeperEpoch.ts writes keeper_deployment). A failed
 * read throws, and the run fails for that network: an unread record is not
 * a match.
 */
export function d1KeeperAdoption(db: D1Database): (chainId: number) => Promise<string | null> {
  return async (chainId) => {
    const row = await db.prepare('SELECT diamond FROM keeper_deployment WHERE chain_id = ?1').bind(chainId).first<{ diamond: string }>();
    return row?.diamond ? row.diamond.toLowerCase() : null;
  };
}

/** The vaults, from the shared database the indexer writes (read only). */
export function d1VaultSource(db: D1Database): VaultSource {
  return {
    async movedVaults(chainId, afterBlock, toBlock) {
      const rows = await db
        .prepare(
          `SELECT DISTINCT uv.vault AS vault
             FROM activity_events ae
             JOIN user_vaults uv
               ON uv.chain_id = ae.chain_id
              AND (lower(uv.account) = lower(ae.actor) OR lower(uv.vault) = lower(ae.vault_emitter))
            WHERE ae.chain_id = ?1 AND ae.block_number > ?2 AND ae.block_number <= ?3`,
        )
        .bind(chainId, afterBlock, toBlock)
        .all<{ vault: string }>();
      return (rows.results ?? []).map((r) => r.vault.toLowerCase() as Address);
    },
    async latestActivityBlock(chainId) {
      const row = await db.prepare('SELECT MAX(block_number) AS b FROM activity_events WHERE chain_id = ?1').bind(chainId).first<{ b: number | null }>();
      return row?.b == null ? null : Number(row.b);
    },
    async vaultCount(chainId) {
      const row = await db.prepare('SELECT COUNT(*) AS n FROM user_vaults WHERE chain_id = ?1').bind(chainId).first<{ n: number }>();
      return Number(row?.n ?? 0);
    },
    async vaultsPage(chainId, offset, limit) {
      const rows = await db
        .prepare('SELECT vault FROM user_vaults WHERE chain_id = ?1 ORDER BY vault LIMIT ?2 OFFSET ?3')
        .bind(chainId, limit, offset)
        .all<{ vault: string }>();
      return (rows.results ?? []).map((r) => r.vault.toLowerCase() as Address);
    },
  };
}

/**
 * The ERC-20 assets any loan or open offer on the network has named: the
 * only assets a vault record can carry a lien or a held amount in.
 */
export async function ledgerAssets(db: D1Database, chainId: number, extra: readonly string[] = []): Promise<Address[]> {
  // A lien or a held amount is only ever opened in an asset a loan, an offer
  // (on the book or signed off it), an Auto-lend slot or a lending balance
  // names: a plain deposit opens neither, so an asset only deposited cannot
  // read short. The treasury record also takes fees in VPFI and conversion
  // outputs; the caller adds VPFI from the bundle and the operator's
  // AUTO_PAUSE_LEDGER_EXTRA_ASSETS for the rest.
  // signed-offer-read: never served; which assets the watcher checks. Every
  // order names one, held, filled, expired or in an older shape alike.
  const rows = await db
    .prepare(
      `SELECT lending_asset AS asset FROM loans WHERE chain_id = ?1 AND asset_type = 0
       UNION SELECT collateral_asset FROM loans WHERE chain_id = ?1 AND collateral_asset_type = 0
       UNION SELECT lending_asset FROM offers WHERE chain_id = ?1 AND asset_type = 0 AND is_stub = 0
       UNION SELECT collateral_asset FROM offers WHERE chain_id = ?1 AND collateral_asset_type = 0 AND is_stub = 0
       UNION SELECT lending_asset FROM signed_offers WHERE chain_id = ?1 AND asset_type = 0
       UNION SELECT collateral_asset FROM signed_offers WHERE chain_id = ?1 AND collateral_asset_type = 0
       UNION SELECT lending_asset FROM auto_lend_slot WHERE chain_id = ?1
       UNION SELECT collateral_asset FROM auto_lend_slot WHERE chain_id = ?1
       UNION SELECT lending_asset FROM lending_balance WHERE chain_id = ?1`,
    )
    .bind(chainId)
    .all<{ asset: string }>();
  return snapshotAssets([...(rows.results ?? []).map((r) => r.asset), ...extra], chainId, 'autoPause');
}

/** The assets a chain's treasury record may hold that no book names: VPFI, and the operator's list. */
export function extraLedgerAssets(chainId: number, settings: { ledgerExtraAssets: readonly string[] }, vpfi: readonly (string | undefined)[]): string[] {
  const listed = settings.ledgerExtraAssets.filter((e) => e.startsWith(`${chainId}:`)).map((e) => e.slice(e.indexOf(':') + 1));
  return [...vpfi.filter((a): a is string => typeof a === 'string'), ...listed];
}

/**
 * The watcher's look at its providers, one per minute, with no database. A
 * code change is rare, so the pair that must confirm one is also asked for a
 * read every {@link CONFIRM_TEST_MS}: a second provider that stopped answering
 * is known before it is needed.
 */
export function createAutoPauseProviderWatch(deps: { log: (line: string) => void; fetchFn?: typeof fetch; watch?: ReturnType<typeof createProviderWatch>; now?: () => number }) {
  const log = (line: string) => deps.log(`[auto-pause] ${line}`);
  const watch = deps.watch ?? createProviderWatch({ log, service: 'Auto-pause watcher', store: new ChainOnlyStore(AUTO_PAUSE_STATE_DIR) });
  const now = deps.now ?? Date.now;
  let tested = Number.NEGATIVE_INFINITY;
  return async (vars: Vars): Promise<void> => {
    if (now() - tested >= CONFIRM_TEST_MS) {
      tested = now();
      await Promise.all(
        getChainConfigs(vars as unknown as Env)
          .filter((c) => canConfirm(c.providers))
          // What failed is in the providers' health, which the watch reads.
          .map((c) => testConfirmPair(c.providers, { timeout: 15_000, retryCount: 1, fetchFn: deps.fetchFn }, c.diamond as Hex, now).catch(() => log(`${c.name}: a code change could not be confirmed now; one of its two providers could not be read`))),
      );
    }
    await watch(vars);
  };
}

/** One minute of the watcher. Rebuilt from the environment each time. */
export function createAutoPauseTick(deps: { vars: () => Vars; log: (line: string) => void; fetchFn?: typeof fetch; hostname?: () => string; providerWatch?: ReturnType<typeof createAutoPauseProviderWatch> }) {
  const providerWatch = deps.providerWatch ?? createAutoPauseProviderWatch({ log: deps.log, fetchFn: deps.fetchFn });
  const gate = createSchemaGate();
  const privateGate = createPrivateDbGate();
  return async (): Promise<void> => {
    const vars = deps.vars();
    const refused = autoPauseEnvRefusal(vars);
    if (refused !== null) {
      deps.log(`[auto-pause] run declined: ${refused}`);
      return;
    }
    // Before any database is asked, and never waited for: it holds back no pause.
    void providerWatch(vars);
    const accountId = vars[HOST_SETTINGS.accountId];
    const databaseId = vars[HOST_SETTINGS.databaseId];
    const apiToken = vars[HOST_SETTINGS.apiToken];
    if (!accountId || !databaseId || !apiToken) {
      deps.log('[auto-pause] run declined: the database settings are not all set');
      return;
    }
    if (databaseId.toLowerCase() === PRIVATE_DB_ID.toLowerCase()) {
      deps.log(`[auto-pause] run declined: ${HOST_SETTINGS.databaseId} names the keeper's private database`);
      return;
    }
    const db = createD1HttpDatabase({ accountId, databaseId, apiToken, fetchFn: deps.fetchFn });
    const keeperDb = createD1HttpDatabase({ accountId, databaseId: PRIVATE_DB_ID, apiToken, fetchFn: deps.fetchFn });
    const schema = await gate.check(db);
    if (schema.state !== 'current') {
      deps.log(`[auto-pause] run declined: the shared database schema is ${schema.state === 'unknown' ? 'unreadable' : `missing ${schema.missing.join(', ')}`}`);
      return;
    }
    const priv = await privateGate.check(keeperDb);
    if (!priv.ok) {
      deps.log(priv.line.replace('[keeper-host] tick', '[auto-pause] run'));
      return;
    }
    const lease = await claimLease(keeperDb, vars, deps.hostname);
    if (!lease.held) {
      deps.log(`[auto-pause] run declined: ${lease.reason}`);
      return;
    }
    // The run answers for this acquisition (#4320): every signature renews
    // it and every broadcast checks the margin left, so a run that outlives
    // its lease (a suspended machine, a stalled read) sends nothing once a
    // standby may hold it.
    const fence: LeaseFence = { lease: AUTO_PAUSE_LEASE, holder: holder(vars, deps.hostname), acquiredAt: lease.acquiredAt };
    const { settings } = readAutoPauseSettings(vars);
    const key = vars[AUTO_PAUSE_KEY] as Hex;
    const configs = getChainConfigs(vars as unknown as Env);
    // The epoch fence, as the keeper arms it: a chain-scoped operator alert
    // is posted only while the indexer is settled on the Diamond this run
    // was started for (epochFence.ts).
    armEpochFence(db, configs);
    const now = () => Math.floor(Date.now() / 1000);
    const alertEnv = { TG_OPS_BOT_TOKEN: vars.TG_OPS_BOT_TOKEN, TG_OPS_CHAT_ID: vars.TG_OPS_CHAT_ID, KEEPER_DB: keeperDb } as unknown as Env;
    // The signing guard, as the keeper arms it (#3543): the pause is signed
    // only within the chain's gas ceilings, read from this service's own
    // environment (the built-in ceilings when unset), and a held pause is
    // reported to the operator chat.
    armSigningGuard(
      {
        GAS_MAX_FEE_PER_GAS_WEI: vars.GAS_MAX_FEE_PER_GAS_WEI,
        GAS_MAX_PRIORITY_FEE_PER_GAS_WEI: vars.GAS_MAX_PRIORITY_FEE_PER_GAS_WEI,
        GAS_MAX_TX_FEE_WEI: vars.GAS_MAX_TX_FEE_WEI,
      },
      {
        held: async (chainId, line) => {
          await sendOpsAlert(alertEnv, `auto-pause-signing-held:${chainId}`, `Auto-pause watcher send held on chain ${chainId}: ${line}`, SIGNING_GUARD_ALERT_INTERVAL_SEC, now(), chainId);
        },
      },
    );
    const chains = configs.flatMap((c) => {
      const dep = getDeployment(c.id);
      if (!dep) return [];
      return [
        autoPauseChain({
          chainId: c.id,
          name: c.name,
          providers: c.providers,
          diamond: c.diamond as Address,
          privateKey: key,
          admin: dep.admin as Address,
          timelock: dep.timelock as Address | undefined,
          pairAssets: () => trackedPairAssets({ DB: db } as unknown as Env, c.id),
          ledgerAssets: () => ledgerAssets(db, c.id, extraLedgerAssets(c.id, settings, [dep.vpfiToken, dep.vpfiMirror])),
          anchorJson: ANCHOR_FILES[c.id]?.json,
        }),
      ];
    });
    await runUnderLeaseFence(createPassLeaseFence(keeperDb, fence), () => runAutoPause({
      chains,
      store: d1SignalStore(keeperDb),
      marks: d1MarkStore(keeperDb, now),
      vaults: d1VaultSource(db),
      settings,
      armed: autoPauseArmed(vars),
      adopted: d1KeeperAdoption(keeperDb),
      holdLease: async () => {
        const renewed = await renewHeldLease(keeperDb, fence);
        if (!renewed.held) deps.log(`[auto-pause] lease lost mid-run: ${renewed.reason}`);
        return renewed.held;
      },
      alert: async (chainId, alertKey, text, minIntervalSec) => {
        const outcome = await sendOpsAlert(alertEnv, alertKey, text, minIntervalSec, now(), chainId);
        return outcome === 'sent' || outcome === 'suppressed';
      },
      nowSec: now,
      log: deps.log,
    }));
  };
}
