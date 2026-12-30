/**
 * apps/keeper — the always-on machine runtime.
 *
 * Runs the same tick the Worker runs (`src/tick.ts`), on a minute clock in
 * one long-lived Node process, so the keeper can be hosted off Cloudflare
 * Workers without forking what it does. See `host/README.md` for how to run
 * it, what it needs, and what changes against the Worker.
 *
 *   pnpm --filter @vaipakam/keeper start:host
 *
 * Configuration is environment variables only (see `hostEnv.ts`). Run
 * exactly ONE copy per keeper key: two copies sign with the same key, and
 * the per-network send ordering (#2486) holds only within one process.
 *
 * SIGTERM / SIGINT stop the clock and wait for the tick in flight, so a
 * restart does not cut a send off between signing and broadcast.
 *
 * Each tick first confirms the shared database's schema (`hostTick.ts`),
 * because on a machine there is no deploy step to do it.
 *
 * `--safety-relayer` runs the fee relayer for signed safety steps (#4201)
 * instead of the keeper: the same bundle, its own unit, env file, key and
 * lease (`safetyRelayerHost.ts`). `--auto-pause` runs the auto-pause watcher
 * (#4190) the same way (`autoPauseHost.ts`). No mode starts with another
 * mode's key in its environment.
 *
 * `--readiness` runs the standby readiness check once and exits (#4795,
 * `readinessHost.ts`; started by `vaipakam-keeper-readiness.timer` with the
 * keeper's env file); `--status` prints the private operator status once.
 * Neither claims the lease nor signs anything. `--gas-readiness` checks, per
 * network, that a transaction fee can be valued now (#4855,
 * `gasReadinessHost.ts`); it reads only.
 *
 * `--check` loads everything, reports the configuration it would run with,
 * and exits 0 without starting the clock or touching the database. CI runs
 * each new bundle this way before publishing it, and the machine's updater
 * (`host/deploy/update.sh`) runs it again on the machine's own Node before
 * switching to it, so a bundle that cannot even load never replaces the
 * one that is running.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { discountPathPosture } from '../src/discountPath';
import { describePostures, sourcePostures, type MarketDataSettings } from '../src/marketDataSources';
import { keeperBuild, setKeeperBuild } from '../src/decisionRecord';
import { reportRequestCounts, underJob } from '../src/requestCounts';
import { buildHostEnv } from './hostEnv';
import { createHostLeaseRenewal, createHostTick } from './hostTick';
import { createTickRunner, minuteFloor, msUntilNextMinute } from './scheduler';
import { RELAYER_KEY, createRelayerLeaseRenewal, createRelayerTick, relayerArmed, relayerEnvRefusal } from './safetyRelayerHost';
import { parseUpdateRecord, setUpdateRecordReader } from '../src/machineStatus';
import { runReadiness, runStatus } from './readinessHost';
import { runGasReadiness } from './gasReadinessHost';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { AUTO_PAUSE_KEY, autoPauseEnvRefusal, autoPauseStartLines, createAutoPauseLeaseRenewal, createAutoPausePasses } from './autoPauseHost';

function log(line: string): void {
  // eslint-disable-next-line no-console
  console.log(line);
}

/**
 * #3920 — the build this process runs, as the decision record's run rows name
 * it: the commit in `SOURCE_COMMIT` beside the bundle, which the update script
 * writes into each release and the unit already compares with the kit. A
 * bundle run from anywhere else (a test, a local build) names itself unknown.
 */
function readBuild(): string {
  try {
    return readFileSync(fileURLToPath(new URL('SOURCE_COMMIT', import.meta.url)), 'utf8').trim();
  } catch {
    return 'unknown';
  }
}

/**
 * #4795 — where the updater records its last run: the update unit's
 * `ExecStopPost` writes `<unix seconds> <result> <exit status>` here, world
 * readable, beside the releases (update.sh's ROOT). Read fresh each time.
 */
const UPDATE_STATUS_FILE = '/opt/vaipakam-keeper/update-status';

function main(): void {
  if (process.argv.includes('--safety-relayer')) return relayerMain();
  if (process.argv.includes('--auto-pause')) return autoPauseMain();
  setKeeperBuild(readBuild());
  setUpdateRecordReader(() => parseUpdateRecord(readFileSync(UPDATE_STATUS_FILE, 'utf8')));
  for (const [other, what] of [
    [RELAYER_KEY, 'relayer'],
    [AUTO_PAUSE_KEY, 'auto-pause watcher'],
  ] as const) {
    if (process.env[other]) {
      // #4201, #4190 — the keeper never holds another service's key.
      log(`[keeper-host] ${other} is set in the keeper's environment; the keeper never holds the ${what} key. Not starting.`);
      process.exit(1);
    }
  }
  if (process.argv.includes('--gas-readiness')) {
    // #4855 — one read-only run over every network, then exit.
    void runGasReadiness({ vars: () => process.env, log }).then(
      (code) => process.exit(code),
      (err: unknown) => {
        log(`[keeper-host] gas readiness failed: ${redactedError(err, { stack: false })}`);
        process.exit(1);
      },
    );
    return;
  }
  if (process.argv.includes('--readiness') || process.argv.includes('--status')) {
    // #4795 — one run, then exit. Never the clock, never the lease.
    const run = process.argv.includes('--readiness') ? runReadiness : runStatus;
    void run({ vars: () => process.env, log }).then(
      (code) => process.exit(code),
      (err: unknown) => {
        log(`[keeper-host] ${process.argv.includes('--readiness') ? 'readiness' : 'status'} failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      },
    );
    return;
  }
  log(`[keeper-host] build: ${keeperBuild()}`);
  const { env, missingD1, refusedD1 } = buildHostEnv(process.env);
  if (refusedD1 !== null) log(`[keeper-host] ${refusedD1}; every tick will decline`);
  // #2633 — the discount path's arming, stated once from the parser the
  // passes use, so it is readable without waiting for a loan to reach it.
  log(`[keeper-host] discount path: ${discountPathPosture(env.DISCOUNT_PATH_CHAIN_IDS)}`);
  // #4077 — the outside market-data sources, stated once from the rule every
  // pass runs. On a mainnet keeper a source switched on without its plan's
  // key is refused here by name, and again on every run; no pass reads it.
  log(`[keeper-host] market-data sources: ${describePostures(sourcePostures(process.env as MarketDataSettings))}`);
  if (process.argv.includes('--check')) {
    log(
      `[keeper-host] check: build loads; database ${missingD1.length > 0 ? `not configured (${missingD1.join(', ')} unset)` : 'configured'}`,
    );
    return;
  }
  if (missingD1.length > 0) {
    // Not fatal, and the tick says so too: with no database every tick
    // declines as a maintenance build. Said here once, at start-up, naming
    // the settings, so the cause is not left to be inferred from the tick.
    log(`[keeper-host] no D1 database: ${missingD1.join(', ')} unset; every tick will decline`);
  }

  const runner = createTickRunner({
    runTick: createHostTick({ vars: () => process.env, log }),
    onSkip: createHostLeaseRenewal({ vars: () => process.env, log }),
    log,
  });

  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    timer = setTimeout(() => {
      if (stopping) return;
      runner.fire(minuteFloor(Date.now()));
      schedule();
    }, msUntilNextMinute(Date.now()));
  };

  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    if (timer !== undefined) clearTimeout(timer);
    const inFlight = runner.inFlight();
    log(
      `[keeper-host] ${signal}: no further ticks; waiting for ${inFlight.length > 0 ? inFlight.join(', ') : 'nothing in flight'}`,
    );
    void runner.idle().then(() => {
      log('[keeper-host] stopped');
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));

  log(`[keeper-host] started pid=${process.pid}; first tick at the next minute boundary`);
  schedule();
}

/** The fee relayer's clock: its passes each minute, the same stop handling. */
function relayerMain(): void {
  log(`[safety-relayer] build: ${readBuild()}`);
  const refused = relayerEnvRefusal(process.env);
  if (process.argv.includes('--check')) {
    log(`[safety-relayer] check: build loads; ${refused ?? 'key set'}; ${relayerArmed(process.env) ? 'armed' : 'not armed'}`);
    return;
  }
  if (refused !== null) {
    log(`[safety-relayer] not starting: ${refused}`);
    process.exit(1);
  }
  log(`[safety-relayer] ${relayerArmed(process.env) ? 'armed' : 'not armed (SAFETY_RELAYER_ENABLED unset): reports only, sends nothing'}`);
  // A run longer than the lease's TTL renews it instead of letting a
  // failover host take it and send beside this one (Codex #4260 r4).
  runEveryMinute('safety-relayer', { safetyRelayer: createRelayerTick({ vars: () => process.env, log }) }, createRelayerLeaseRenewal({ vars: () => process.env, log }));
}

/** The auto-pause watcher's clock (#4190): one run per minute, the same stop handling. */
function autoPauseMain(): void {
  log(`[auto-pause] build: ${readBuild()}`);
  const refused = autoPauseEnvRefusal(process.env);
  if (process.argv.includes('--check')) {
    log(`[auto-pause] check: build loads; ${refused ?? 'key and settings accepted'}`);
    return;
  }
  if (refused !== null) {
    log(`[auto-pause] not starting: ${refused}`);
    process.exit(1);
  }
  for (const line of autoPauseStartLines(process.env)) log(`[auto-pause] ${line}`);
  runEveryMinute('auto-pause', createAutoPausePasses({ vars: () => process.env, log }), createAutoPauseLeaseRenewal({ vars: () => process.env, log }));
}

/**
 * A service beside the keeper: each of its passes runs each minute unless its
 * own last run is still going, a run still going when the next minute comes renews its lease (`onSkip`), and SIGTERM / SIGINT
 * stop the clock and wait for the run in flight.
 */
function runEveryMinute(tag: string, passes: Record<string, () => Promise<void>>, onSkip: () => Promise<void>): void {
  const runner = createTickRunner({
    runTick: async (_at, launch) => {
      reportRequestCounts((l) => log(`[${tag}] ${l}`));
      for (const [pass, run] of Object.entries(passes)) launch(pass, () => underJob(pass, run));
    },
    onSkip,
    log,
  });
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    timer = setTimeout(() => {
      if (stopping) return;
      runner.fire(minuteFloor(Date.now()));
      schedule();
    }, msUntilNextMinute(Date.now()));
  };
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    if (timer !== undefined) clearTimeout(timer);
    log(`[${tag}] ${signal}: no further runs; waiting for the one in flight`);
    void runner.idle().then(() => {
      log(`[${tag}] stopped`);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  log(`[${tag}] started pid=${process.pid}; first run at the next minute boundary`);
  schedule();
}

main();
