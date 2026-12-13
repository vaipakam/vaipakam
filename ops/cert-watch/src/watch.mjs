/**
 * One pass of the certificate watch over every accepted log, and the checks
 * that make it fail loudly. Everything outside (the logs, the lists, the
 * clock, the chat) is passed in, so the tests drive it whole.
 *
 * A pass, per log:
 *   - a log seen for the first time starts at its current size: the watch
 *     reports certificates logged from the day it starts, and the backtest
 *     covers the time before;
 *   - it reads from its position towards the log's current size, at most
 *     `maxEntriesPerLog` entries and `maxMsPerLog` of time a pass, and
 *     records how far it got;
 *   - a log whose position has not reached a size the log stated within
 *     `staleAfterMs` (2 hours) is reported once, and again when it recovers.
 *
 * Each certificate's names go through the look-alike rule. A registrable
 * domain is reported the first time any certificate names it, whichever log
 * and whether precertificate or final; later certificates for it (the final
 * after the precertificate, a renewal) are counted and written to the
 * journal, not sent. In silent mode nothing about a finding is sent.
 */
import { readCertificate, DerError } from './x509.mjs';
import { matchCertificate } from './match.mjs';
import { day } from './state.mjs';

export const STALE_AFTER_MS = 2 * 60 * 60 * 1000;
export const LIST_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

function entryLink(log, index) {
  return log.kind === 'rfc6962'
    ? `${log.url.replace(/\/?$/, '/')}ct/v1/get-entries?start=${index}&end=${index}`
    : `${log.description} entry ${index}`;
}

/** How many of a certificate's names an alert lists; the journal keeps them all. */
export const NAMES_IN_ALERT = 25;

export function namesLine(names) {
  const shown = names.slice(0, NAMES_IN_ALERT).map((n) => (n.length > 100 ? `${n.slice(0, 100)}…` : n));
  const more = names.length - shown.length;
  return `Names (${names.length}): ${shown.join(', ')}${more > 0 ? `, and ${more} more (all in the journal)` : ''}`;
}

function findingText(f, cert, log, entry) {
  return [
    `Look-alike certificate: ${f.domain}`,
    `Matched: ${f.step} (${f.name})`,
    namesLine(cert.names),
    `Issuer: ${cert.issuer ?? 'unknown'}`,
    `Valid from: ${cert.notBefore ?? 'unknown'}`,
    `Logged: ${new Date(entry.timestamp).toISOString()} (${entry.kind === 'precert' ? 'precertificate' : 'certificate'})`,
    `Log entry: ${entryLink(log, entry.index)}`,
    'Next: the look-alike routine in the incident runbook (#4324).',
  ].join('\n');
}

/** The default time budget for reading one log in a pass. */
export const MAX_MS_PER_LOG = 5 * 60 * 1000;

/**
 * How long a log that left the accepted list is still read to the end of
 * what it had taken. A log still behind after this is reported and dropped.
 */
export const RETIRED_DRAIN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * @param {object} deps
 * @param {object[]} deps.logs accepted logs (logList.acceptingLogs)
 * @param {(log: object) => {head(): Promise<number>, entries(start: number, size: number): Promise<{entries: object[], skipped: object[], next: number}>}} deps.clientFor
 * @param {object} deps.state the record (state.mjs), changed in place
 * @param {object} deps.ctx the look-alike rule's context (match.mjs)
 * @param {boolean} deps.armed whether findings are sent
 * @param {(text: string) => Promise<void>} deps.send the outbox (alert.mjs): records the alert; delivery and retry happen after the pass
 * @param {(text: string) => void} deps.log the journal
 * @param {() => number} deps.now
 * @param {number} [deps.maxEntriesPerLog]
 * @param {number} [deps.maxMsPerLog] how long one log may be read in a pass;
 *   a slow log stops at its position and goes on next pass, so it cannot
 *   hold back the health check, the record or the alerts of the others
 * @param {number} [deps.concurrency]
 * @param {() => boolean} [deps.stopping] true once a stop is asked for: no
 *   further log or batch is started, so the pass ends within one request and
 *   its work so far is saved before the service manager's stop deadline
 */
export async function runPass(deps) {
  const { logs, state, now, concurrency = 4, stopping = () => false } = deps;
  // A log that left the accepted list takes no new certificates, but what it
  // took before it left may not be read yet: it is still read, from its
  // record, until its position reaches its size, and only then forgotten.
  const current = new Set(logs.map((l) => l.id));
  const retiring = [];
  for (const [id, rec] of Object.entries(state.logs)) {
    if (current.has(id)) {
      rec.leftListAt = null;
      continue;
    }
    rec.leftListAt ??= new Date(now()).toISOString();
    if (rec.url && rec.kind) retiring.push({ id, description: rec.description ?? id, kind: rec.kind, url: rec.url, operator: rec.operator ?? '' });
  }
  const queue = [...logs, ...retiring];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (let log = queue.shift(); log && !stopping(); log = queue.shift()) await readLog(deps, log);
  });
  await Promise.all(workers);

  for (const [id, rec] of Object.entries(state.logs)) {
    if (!rec.leftListAt) continue;
    const drained = !rec.error && rec.size !== undefined && rec.pos !== null && rec.pos >= rec.size;
    if (drained) {
      deps.log(`[cert-watch] ${rec.description ?? id}: left the accepted list and is read to its end (${rec.size}); no longer read`);
      delete state.logs[id];
    } else if (!rec.url || !rec.kind || now() - Date.parse(rec.leftListAt) > RETIRED_DRAIN_MS) {
      await deps.send(
        `Certificate watch: ${rec.description ?? id} left the accepted list on ${rec.leftListAt} and could not be read to its end ` +
          `(position ${rec.pos ?? 'none'} of ${rec.size ?? 'unknown'}${rec.error ? `; last error: ${rec.error}` : ''}). ` +
          'It is no longer read; certificates in that remainder are not seen, unless another log the watch reads has them.',
      );
      delete state.logs[id];
    }
  }

  await checkStale(deps, now());
}

async function readLog(deps, log) {
  const { state, now, maxEntriesPerLog = 50_000, maxMsPerLog = MAX_MS_PER_LOG, stopping = () => false } = deps;
  const rec = (state.logs[log.id] ??= {
    pos: null,
    firstSeenAt: new Date(now()).toISOString(),
    caughtUpAt: null,
    staleAlertedAt: null,
    error: null,
  });
  rec.kind = log.kind;
  rec.description = log.description;
  rec.url = log.url;
  rec.operator = log.operator;
  try {
    const headAt = now();
    const size = await deps.clientFor(log).head();
    rec.size = size;
    if (rec.pos === null || rec.pos > size) {
      if (rec.pos !== null) deps.log(`[cert-watch] ${log.description}: position ${rec.pos} is past the log's size ${size}; restarting at ${size}`);
      rec.pos = size;
    }
    let read = 0;
    const until = now() + maxMsPerLog;
    while (rec.pos < size && read < maxEntriesPerLog && now() < until && !stopping()) {
      const { entries, skipped, next } = await deps.clientFor(log).entries(rec.pos, size);
      if (next <= rec.pos) break; // the log gave nothing new; try again next pass
      const counts = day(state, now());
      counts.entries += entries.length;
      counts.skipped += skipped.length;
      for (const s of skipped) deps.log(`[cert-watch] ${log.description}: skipped entry ${s.index}: ${s.reason}`);
      for (const entry of entries) await examine(deps, log, entry);
      read += next - rec.pos;
      rec.pos = next;
    }
    if (rec.pos >= size) rec.caughtUpAt = new Date(headAt).toISOString();
    rec.error = null;
  } catch (e) {
    rec.error = `${e.name}: ${e.message}`;
    deps.log(`[cert-watch] ${log.description}: ${rec.error}`);
  }
}

async function examine(deps, log, entry) {
  let cert;
  try {
    cert = readCertificate(entry.der, { tbs: entry.tbs });
  } catch (e) {
    if (!(e instanceof DerError)) throw e;
    day(deps.state, deps.now()).skipped += 1;
    deps.log(`[cert-watch] ${log.description}: entry ${entry.index} not readable: ${e.message}`);
    return;
  }
  for (const f of matchCertificate(cert.names, deps.ctx)) {
    const counts = day(deps.state, deps.now());
    const seen = deps.state.seen[f.domain];
    if (seen) {
      seen.lastAt = new Date(deps.now()).toISOString();
      seen.count += 1;
      counts.repeats += 1;
      deps.log(`[cert-watch] again: ${f.domain} (${entry.kind}, ${log.description} entry ${entry.index}); reported ${seen.firstAt}`);
      continue;
    }
    deps.state.seen[f.domain] = {
      firstAt: new Date(deps.now()).toISOString(),
      lastAt: new Date(deps.now()).toISOString(),
      count: 1,
      step: f.step,
      names: cert.names.slice(0, 20),
      log: log.id,
      index: entry.index,
    };
    counts.findings += 1;
    const text = findingText(f, cert, log, entry);
    if (cert.names.length > NAMES_IN_ALERT) deps.log(`[cert-watch] all names of ${f.domain} (${log.description} entry ${entry.index}): ${cert.names.join(', ')}`);
    if (deps.armed) await deps.send(text);
    else deps.log(`[cert-watch] silent finding:\n${text}`);
  }
}

async function checkStale(deps, t) {
  const { state } = deps;
  for (const [id, rec] of Object.entries(state.logs)) {
    // A log never read up to date counts from when the watch first saw it.
    const since = Date.parse(rec.caughtUpAt ?? rec.firstSeenAt);
    const stale = !(t - since <= STALE_AFTER_MS);
    if (stale && !rec.staleAlertedAt) {
      rec.staleAlertedAt = new Date(t).toISOString();
      await deps.send(
        `Certificate watch: ${rec.description ?? id} has not been read up to date since ${rec.caughtUpAt ?? `it was added (${rec.firstSeenAt})`}` +
          `${rec.error ? ` (last error: ${rec.error})` : ''}. Look-alike certificates in it are not being seen.`,
      );
    } else if (!stale && rec.staleAlertedAt) {
      rec.staleAlertedAt = null;
      await deps.send(`Certificate watch: ${rec.description ?? id} is read up to date again.`);
    }
  }
  const refreshed = state.lists.refreshedAt ? Date.parse(state.lists.refreshedAt) : null;
  const listStale = refreshed === null || t - refreshed > LIST_STALE_AFTER_MS;
  const lastAlert = state.lists.staleAlertedAt ? Date.parse(state.lists.staleAlertedAt) : null;
  if (listStale && (lastAlert === null || t - lastAlert > LIST_STALE_AFTER_MS)) {
    state.lists.staleAlertedAt = new Date(t).toISOString();
    await deps.send(
      `Certificate watch: its lists (accepted logs, look-alike characters, public suffixes) were last refreshed ` +
        `${state.lists.refreshedAt ?? 'never'}. A log added since is not being read.`,
    );
  } else if (!listStale && lastAlert !== null) {
    state.lists.staleAlertedAt = null;
  }
}
