/**
 * The certificate watch's entry point (#4460 part 3; ops/cert-watch/README.md).
 *
 *   node main.mjs                   run the watch until stopped
 *   node main.mjs --check           load every module and print "cert-watch: release ok"
 *   node main.mjs --report [days]   print the daily counts the record holds (default 14)
 *   node main.mjs --notify-failure  tell the ops chat the watch has stopped (systemd OnFailure)
 *
 * Settings come from the environment (cert-watch.env.example). The only
 * credential it ever holds is the ops bot token.
 */
import { loadState, saveState, readCache, writeCache } from './state.mjs';
import { acceptingLogs, logsToRead } from './logList.mjs';
import { parseConfusables } from './confusables.mjs';
import { parsePsl } from './psl.mjs';
import { rfc6962Log, tiledLog } from './ctClient.mjs';
import { runPass, STALE_AFTER_MS } from './watch.mjs';
import { runCrossCheck, CROSS_CHECK_EVERY_MS } from './crossCheck.mjs';
import { opsChat, outbox } from './alert.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

const DEFAULTS = {
  LOG_LIST_URL: 'https://www.gstatic.com/ct/log_list/v3/log_list.json',
  CONFUSABLES_URL: 'https://www.unicode.org/Public/security/latest/confusables.txt',
  PSL_URL: 'https://publicsuffix.org/list/public_suffix_list.dat',
};
const LIST_REFRESH_MS = 6 * 60 * 60 * 1000;
const log = (s) => console.log(s);

export function readConfig(env) {
  const errors = [];
  const stateDir = env.STATE_DIRECTORY;
  if (!stateDir) errors.push('STATE_DIRECTORY is not set (systemd sets it from StateDirectory=)');
  const ownDomains = String(env.CERT_WATCH_OWN_DOMAINS ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  if (!ownDomains.length) errors.push('CERT_WATCH_OWN_DOMAINS is empty: list the official domains and the pre-registered look-alikes');
  for (const d of ownDomains) if (!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d)) errors.push(`CERT_WATCH_OWN_DOMAINS: "${d}" is not a domain`);
  const mode = env.CERT_WATCH_MODE ?? 'silent';
  if (!['silent', 'armed'].includes(mode)) errors.push(`CERT_WATCH_MODE must be silent or armed, not "${mode}"`);
  const int = (name, def, min, max) => {
    const v = env[name] === undefined || env[name] === '' ? def : Number(env[name]);
    if (!Number.isInteger(v) || v < min || v > max) errors.push(`${name} must be a whole number from ${min} to ${max}`);
    return v;
  };
  // At most ONE operator may be left out: the browsers' policies need proofs
  // from two distinct operators' logs, so one left out still sees every
  // certificate and two would not (README §1).
  const skipOperator = String(env.CERT_WATCH_SKIP_OPERATOR ?? '').trim() || null;
  if (skipOperator && /[,;\n]/.test(skipOperator)) {
    errors.push('CERT_WATCH_SKIP_OPERATOR names more than one operator: at most one may be left out');
  }
  const searchUrl = String(env.CERT_WATCH_SEARCH_URL ?? '').trim();
  if (!/^https:\/\/[^\s]+$/.test(searchUrl) || !searchUrl.includes('{q}')) {
    errors.push('CERT_WATCH_SEARCH_URL must be an https URL template containing {q} (the daily cross-check)');
  }
  const cfg = {
    stateDir,
    skipOperator,
    searchUrl,
    ownDomains,
    armed: mode === 'armed',
    token: env.TG_OPS_BOT_TOKEN || null,
    chatId: env.TG_OPS_CHAT_ID || null,
    passIntervalSec: int('CERT_WATCH_PASS_SECONDS', 60, 10, 3600),
    concurrency: int('CERT_WATCH_CONCURRENCY', 4, 1, 32),
    maxEntriesPerLog: int('CERT_WATCH_MAX_ENTRIES_PER_PASS', 50_000, 256, 10_000_000),
    maxSecondsPerLog: int('CERT_WATCH_MAX_SECONDS_PER_LOG', 300, 10, 3600),
    urls: {
      logList: env.CERT_WATCH_LOG_LIST_URL || DEFAULTS.LOG_LIST_URL,
      confusables: env.CERT_WATCH_CONFUSABLES_URL || DEFAULTS.CONFUSABLES_URL,
      psl: env.CERT_WATCH_PSL_URL || DEFAULTS.PSL_URL,
    },
  };
  if (cfg.armed && (!cfg.token || !cfg.chatId)) errors.push('CERT_WATCH_MODE=armed needs TG_OPS_BOT_TOKEN and TG_OPS_CHAT_ID');
  return { cfg, errors };
}

/**
 * Fetches the three lists, keeps a copy of each that parsed, and falls back
 * to the kept copy when a fetch or parse fails. Returns null for a list with
 * neither.
 */
export async function loadLists(cfg, { fetchImpl = fetch, now = Date.now } = {}) {
  const sources = [
    ['log-list.json', cfg.urls.logList, (t) => acceptingLogs(JSON.parse(t), now())],
    ['confusables.txt', cfg.urls.confusables, parseConfusables],
    ['public-suffix-list.dat', cfg.urls.psl, parsePsl],
  ];
  const out = {};
  let allFresh = true;
  for (const [file, url, parse] of sources) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      out[file] = parse(text);
      writeCache(cfg.stateDir, file, text);
    } catch (e) {
      allFresh = false;
      log(`[cert-watch] could not refresh ${file} from ${url}: ${e.message}; using the kept copy`);
      const kept = readCache(cfg.stateDir, file);
      out[file] = kept === null ? null : parse(kept);
    }
  }
  return {
    logs: out['log-list.json'],
    confusables: out['confusables.txt'],
    psl: out['public-suffix-list.dat'],
    allFresh,
  };
}

/**
 * The logs to read after a list load. A skip setting that names no operator
 * in the list leaves nothing out, and the ops chat is told once per day it
 * stays so: the setting is stale, and the watch reads more than it needs.
 */
async function chooseLogs(cfg, logs, state, send) {
  const r = logsToRead(logs, cfg.skipOperator);
  if (!r.skipFound) {
    const last = Date.parse(state.lists.skipMissingAlertedAt ?? '');
    if (!(Date.now() - last < 24 * 60 * 60 * 1000)) {
      state.lists.skipMissingAlertedAt = new Date().toISOString();
      await send(`Certificate watch: CERT_WATCH_SKIP_OPERATOR names "${cfg.skipOperator}", which runs no accepted log now; every log is being read. Re-measure (README §1) and update the setting.`);
    }
  } else {
    state.lists.skipMissingAlertedAt = null;
  }
  return r;
}

async function run(cfg) {
  const state = loadState(cfg.stateDir);
  // Every alert is recorded first and delivered after each pass; one the
  // chat did not accept stays in the record and is tried again (alert.mjs).
  const box = outbox(state, opsChat({ token: cfg.token, chatId: cfg.chatId }), { log });
  const send = box.send;
  let lists = await loadLists(cfg);
  if (!lists.logs || !lists.confusables || !lists.psl) throw new Error('a list could not be fetched and no copy is kept: cannot start');
  if (lists.allFresh) state.lists.refreshedAt = new Date().toISOString();
  let lastRefreshTry = Date.now();
  state.startedAt ??= new Date().toISOString();
  let reading = await chooseLogs(cfg, lists.logs, state, send);
  log(
    `[cert-watch] started: ${reading.logs.length} logs read, ${reading.skipped.length} left out` +
      `${cfg.skipOperator ? ` (operator ${cfg.skipOperator})` : ''}, mode ${cfg.armed ? 'armed' : 'silent'}, own domains ${cfg.ownDomains.join(', ')}`,
  );
  let crossCheckRunning = null;

  // A stop (systemd allows 60 s) ends the pass within one request: the
  // readers start no further batch, the record is saved, and alerts not yet
  // delivered stay in the outbox for the next start instead of being sent now.
  let stopping = false;
  const wake = new AbortController();
  const stop = () => {
    stopping = true;
    wake.abort();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  const clients = new Map();
  const clientFor = (l) => {
    const key = `${l.kind} ${l.url}`;
    if (!clients.has(key)) clients.set(key, l.kind === 'tiled' ? tiledLog(l.url) : rfc6962Log(l.url));
    return clients.get(key);
  };

  while (!stopping) {
    if (Date.now() - lastRefreshTry > LIST_REFRESH_MS) {
      lastRefreshTry = Date.now();
      const fresh = await loadLists(cfg);
      if (fresh.logs && fresh.confusables && fresh.psl) lists = fresh;
      if (fresh.allFresh) state.lists.refreshedAt = new Date().toISOString();
      reading = await chooseLogs(cfg, lists.logs, state, send);
    }
    const ctx = { confusables: lists.confusables, psl: lists.psl, ownDomains: cfg.ownDomains };
    const lastCheck = Date.parse(state.crossCheck.lastRunAt ?? '');
    if (!crossCheckRunning && !(Date.now() - lastCheck < CROSS_CHECK_EVERY_MS)) {
      // Runs beside the passes (about an hour of paced searches); the record
      // is saved with the next pass.
      crossCheckRunning = runCrossCheck({ state, ctx, send, log, now: Date.now, template: cfg.searchUrl, lagMs: STALE_AFTER_MS })
        .catch(async (e) => {
          state.crossCheck = { lastRunAt: new Date().toISOString(), error: e.message };
          await send(`Certificate watch cross-check failed to run: ${e.message}`);
        })
        .finally(() => {
          crossCheckRunning = null;
        });
    }
    await runPass({
      logs: reading.logs,
      clientFor,
      state,
      ctx,
      armed: cfg.armed,
      send,
      log,
      now: Date.now,
      maxEntriesPerLog: cfg.maxEntriesPerLog,
      maxMsPerLog: cfg.maxSecondsPerLog * 1000,
      concurrency: cfg.concurrency,
      stopping: () => stopping,
    });
    saveState(cfg.stateDir, state);
    if (stopping) break;
    await box.flush();
    saveState(cfg.stateDir, state);
    if (!stopping) await sleep(cfg.passIntervalSec * 1000, undefined, { ref: true, signal: wake.signal }).catch(() => {});
  }
  if (crossCheckRunning) log('[cert-watch] stopping with a cross-check unfinished; it runs again after the restart');
  saveState(cfg.stateDir, state);
  log('[cert-watch] stopped');
}

function report(cfg, days) {
  const state = loadState(cfg.stateDir);
  const keys = Object.keys(state.days).sort().slice(-days);
  let findings = 0;
  for (const k of keys) {
    const d = state.days[k];
    findings += d.findings;
    console.log(`${k}  entries ${d.entries}  skipped ${d.skipped}  new look-alike domains ${d.findings}  repeats ${d.repeats}`);
  }
  const perDay = keys.length ? findings / keys.length : 0;
  console.log(`${keys.length} days, ${findings} new look-alike domains, ${perDay.toFixed(2)} a day${perDay > 1 ? ' (over 1 a day: apply the narrowing rule)' : ''}`);
}

export async function main(argv, env) {
  const cmd = argv[0] ?? 'run';
  if (cmd === '--check') {
    // Reached only once every module above has loaded; needs no settings and
    // no network, so the installer runs it on a release before using it.
    console.log('cert-watch: release ok');
    return 0;
  }
  const { cfg, errors } = readConfig(env);
  if (cmd === '--notify-failure') {
    // Runs from the OnFailure unit; the settings may be what failed, so send
    // with whatever is there.
    await opsChat({ token: cfg.token, chatId: cfg.chatId })(
      'Certificate watch has stopped and systemd gave up restarting it. Look-alike certificates are not being seen. journalctl -u vaipakam-cert-watch',
    );
    return 0;
  }
  if (cmd === '--report') {
    // Reads only the record, so it needs only the state directory: an
    // operator's shell does not have the service's credential file.
    if (!cfg.stateDir) {
      console.error('[cert-watch] STATE_DIRECTORY is not set: set it to the watch\'s state directory');
      return 2;
    }
    report(cfg, Number(argv[1] ?? 14));
    return 0;
  }
  if (errors.length) {
    for (const e of errors) console.error(`[cert-watch] ${e}`);
    return 2;
  }
  if (cmd !== 'run') {
    console.error(`[cert-watch] unknown argument ${cmd}`);
    return 2;
  }
  await run(cfg);
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`[cert-watch] ${e.stack ?? e}`);
      process.exit(1);
    },
  );
}
