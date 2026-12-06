/**
 * The fee relayer's host (#4201): `keeper-host.mjs --safety-relayer`.
 *
 * The same attested bundle as the keeper, started by its own unit
 * (`vaipakam-safety-relayer.service`) with its own env file. The two never
 * share a key:
 *   - this mode refuses to start while `KEEPER_PRIVATE_KEY` is in its
 *     environment, and needs `SAFETY_RELAYER_PRIVATE_KEY`;
 *   - the keeper mode refuses to start while `SAFETY_RELAYER_PRIVATE_KEY` is
 *     in its environment (`main.ts`).
 *
 * Each minute: confirm both databases' schemas, hold the `safety-relayer`
 * lease (one copy per relayer key, as the keeper holds `keeper`), then one
 * relayer run (`src/safetyRelayer.ts`). Armed only by
 * `SAFETY_RELAYER_ENABLED=true`; disarmed, it still reports itself as not
 * armed, so the agent refuses to queue.
 */
import { hostname as osHostname } from 'node:os';
import { createSchemaGate } from '@vaipakam/lib/d1SchemaGate';
import { getChainConfigs, type Env } from '../src/env';
import { armEpochFence } from '../src/epochFence';
import { claimRunnerLease } from '../src/runnerLease';
import { runSafetyRelayer } from '../src/safetyRelayer';
import { PRIVATE_DB_ID } from '../scripts/lib/keeper-databases.mjs';
import { createD1HttpDatabase } from './d1Http';
import { HOST_SETTINGS } from './hostEnv';
import { createPrivateDbGate } from './privateDbGate';
import { safetyRelayerChain } from './safetyRelayerChain';
import type { Address, Hex } from 'viem';

export const RELAYER_KEY = 'SAFETY_RELAYER_PRIVATE_KEY';
export const RELAYER_FLAG = 'SAFETY_RELAYER_ENABLED';
export const RELAYER_LEASE = 'safety-relayer';

/** Why this environment may not run the relayer, or null. */
export function relayerEnvRefusal(vars: Record<string, string | undefined>): string | null {
  if (vars.KEEPER_PRIVATE_KEY) return 'KEEPER_PRIVATE_KEY is set; the relayer never holds the keeper key';
  const key = vars[RELAYER_KEY];
  if (!key) return `${RELAYER_KEY} is not set`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return `${RELAYER_KEY} is not a 32-byte hex key`;
  return null;
}

export function relayerArmed(vars: Record<string, string | undefined>): boolean {
  return vars[RELAYER_FLAG] === 'true';
}

/** One minute of the relayer. Rebuilt from the environment each time. */
export function createRelayerTick(deps: {
  vars: () => Record<string, string | undefined>;
  log: (line: string) => void;
  fetchFn?: typeof fetch;
  hostname?: () => string;
}) {
  const gate = createSchemaGate();
  const privateGate = createPrivateDbGate();
  return async (): Promise<void> => {
    const vars = deps.vars();
    const accountId = vars[HOST_SETTINGS.accountId];
    const databaseId = vars[HOST_SETTINGS.databaseId];
    const apiToken = vars[HOST_SETTINGS.apiToken];
    if (!accountId || !databaseId || !apiToken) {
      deps.log('[safety-relayer] run declined: the database settings are not all set');
      return;
    }
    if (databaseId.toLowerCase() === PRIVATE_DB_ID.toLowerCase()) {
      deps.log(`[safety-relayer] run declined: ${HOST_SETTINGS.databaseId} names the keeper's private database`);
      return;
    }
    const db = createD1HttpDatabase({ accountId, databaseId, apiToken, fetchFn: deps.fetchFn });
    const keeperDb = createD1HttpDatabase({ accountId, databaseId: PRIVATE_DB_ID, apiToken, fetchFn: deps.fetchFn });
    const schema = await gate.check(db);
    if (schema.state !== 'current') {
      deps.log(`[safety-relayer] run declined: the shared database schema is ${schema.state === 'unknown' ? 'unreadable' : `missing ${schema.missing.join(', ')}`}`);
      return;
    }
    const priv = await privateGate.check(keeperDb);
    if (!priv.ok) {
      deps.log(priv.line.replace('[keeper-host] tick', '[safety-relayer] run'));
      return;
    }
    const holder = vars.SAFETY_RELAYER_RUNNER_ID || `host:${(deps.hostname ?? osHostname)()}`;
    const lease = await claimRunnerLease(keeperDb, holder, undefined, undefined, RELAYER_LEASE);
    if (!lease.held) {
      deps.log(`[safety-relayer] run declined: ${lease.reason}`);
      return;
    }
    const key = vars[RELAYER_KEY] as Hex;
    const configs = getChainConfigs(vars as unknown as Env);
    // The epoch fence, as the keeper's tick arms it: every write the relayer
    // makes to a shared table the indexer resets on a Diamond change carries
    // the guard in its statement, so it lands only while the indexer is
    // settled on the Diamond this run was started for (epochFence.ts).
    armEpochFence(db, configs);
    const chains = configs.map((c) =>
      safetyRelayerChain({ chainId: c.id, rpc: c.rpc, diamond: c.diamond as Address, privateKey: key }),
    );
    await runSafetyRelayer({
      db,
      keeperDb,
      chains,
      armed: relayerArmed(vars),
      nowSec: () => Math.floor(Date.now() / 1000),
      log: deps.log,
    });
  };
}
