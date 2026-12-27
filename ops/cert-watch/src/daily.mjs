/**
 * The daily run of the certificate watch (#4460 part 3), as the card states
 * it: ask a public certificate search for the name and every spelling one
 * edit away (search.mjs), pass every name found through the look-alike rule
 * (match.mjs), and tell the ops chat about each look-alike domain it has not
 * told before. It fails loudly, never quietly:
 *
 *   - a search that cannot be read, or lists that cannot be fetched, fail
 *     the run (the run is then not complete);
 *   - a day with no complete run is reported once, by date ("blind");
 *   - the official site's live certificate missing from the search two days
 *     after it was issued is reported ("behind"): the search is behind or
 *     incomplete, so an empty answer proves nothing;
 *   - an alert the chat did not take is reported, and sent again next run.
 *
 * A failure's text names no domain: it goes to a public issue (the alert job,
 * .github/workflows/alert-issue.yml). Look-alike domains go to the ops chat
 * only, and the run's log carries counts only, because the log is public.
 *
 * `runDaily` takes everything that touches the network as a function, so the
 * tests drive it without one; `main` wires the real ones.
 */
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { randomUUID, randomBytes, createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { readConfig, loadLists } from './config.mjs';
import { countFirstSeen, searchPatterns, searchPatternsAll } from './search.mjs';
import { matchName } from './match.mjs';
import { opsChat, MESSAGE_LIMIT } from './alert.mjs';

const DAY_MS = 86_400_000;
/** The window the card names: the last 2 days, or back to the last complete run if that is older. */
export const WINDOW_MS = 2 * DAY_MS;
/** How far back a gap is looked for, and how far a catch-up search reaches. */
export const LOOKBACK_DAYS = 30;
/** How long the official site's certificate may take to show in the search. */
export const BEHIND_AFTER_MS = 2 * DAY_MS;
/** How long the searches may take in all, inside the workflow's 60-minute limit. */
export const SEARCH_BUDGET_MS = 40 * 60_000;
/**
 * How long after the start alerts may still be sent. It leaves about ten
 * minutes of the workflow's 60 for the last message (a rate-limit wait is at
 * most a minute) and for writing the state, so the progress a long backlog
 * made is always saved and the next run carries on from there.
 */
export const SEND_BUDGET_MS = 50 * 60_000;
/** The name the manual test alert uses; `.invalid` can never be registered. */
export const TEST_NAME = 'vaipakam-drill.invalid';

export function emptyState() {
  return { version: 1, firstDay: null, lastCompleteMs: null, completeDays: [], toldBlind: [], seen: {}, pending: [] };
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The days from `fromDay` to the day before `today`, oldest first. */
function daysBetween(fromDay, today) {
  const out = [];
  for (let t = Date.parse(`${fromDay}T00:00:00Z`); dayOf(t) < today; t += DAY_MS) out.push(dayOf(t));
  return out;
}

/** A certificate serial as hex without leading zeros or separators. */
export function normalSerial(s) {
  return String(s ?? '').toLowerCase().replace(/[^0-9a-f]/g, '').replace(/^0+/, '');
}

/** The ops-chat text for the domains found; the only place a domain is written. */
export function alertText(found, { test = false } = {}) {
  const head = test
    ? 'Certificate watch TEST: this is the drill alert, not a finding.'
    : `Certificate watch: ${found.length} new look-alike domain(s) in public certificates.`;
  const lines = found.map((f) => {
    const when = f.t === null ? 'logging time not given by the search' : `first logged ${new Date(f.t).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    return `- ${f.domain} (${f.step}; ${when}; name ${f.name})`;
  });
  return [head, ...lines, '', 'Check each one and follow the anti-impersonation steps (#4460).'].join('\n');
}

/**
 * Cut the findings into groups whose alert fits in one chat message, oldest
 * first, so each message stands alone and its findings can be recorded as
 * told the moment the chat takes it.
 */
export function alertBatches(found, limit = MESSAGE_LIMIT) {
  const batches = [];
  let cur = [];
  for (const f of found) {
    if (cur.length && alertText([...cur, f]).length > limit) {
      batches.push(cur);
      cur = [];
    }
    cur.push(f);
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/**
 * Send the findings one message at a time. Each message the chat takes is
 * recorded as told at once, so a send that stops part-way (a rate limit, an
 * outage) leaves only the findings not yet told in `pending`, and the next
 * run carries on from there instead of sending the same first messages again.
 * Returns how many were told.
 */
async function deliver(found, send, state, today, problems, { sendUntilMs = Infinity, clock = Date.now } = {}) {
  let told = 0;
  const batches = alertBatches(found);
  for (let i = 0; i < batches.length; i++) {
    const outOfTime = clock() >= sendUntilMs;
    if (outOfTime || !send || !(await send(alertText(batches[i])))) {
      state.pending = batches.slice(i).flat();
      // Kept in the state, which is encrypted, and sent first next run.
      problems.push({
        key: 'delivery',
        text: outOfTime
          ? `The run's time for sending ran out with ${state.pending.length} look-alike domain(s) not yet told; they are kept and sent first on the next run.`
          : `The ops chat did not take the alert for ${state.pending.length} look-alike domain(s); they are kept and sent again on the next run.`,
      });
      return told;
    }
    for (const f of batches[i]) state.seen[f.domain] = today;
    told += batches[i].length;
  }
  state.pending = [];
  return told;
}

/**
 * One daily run. Returns the problems for the alert job and counts for the
 * public log; changes `state` in place.
 *
 * @param {object} d
 * @param {object} d.cfg readConfig's cfg
 * @param {object|null} d.state the state from the last run, or null when none was found
 * @param {number} d.now
 * @param {() => Promise<object>} d.lists the confusables table and the public suffix list
 * @param {(patterns: string[]) => Promise<{rows: object[], failed: string[], searches: number}>} d.search
 * @param {(host: string) => Promise<{serial: string, validFromMs: number}>} d.probeCert
 * @param {((text: string) => Promise<boolean>)|null} d.send the ops chat, or null when it is not set up
 * @param {boolean} d.armed whether findings are sent (silent records them only)
 * @param {boolean} [d.test] add the test name and send it as a TEST alert
 * @param {number} [d.sendUntilMs] no alert message is started after this time
 * @param {() => number} [d.clock]
 */
export async function runDaily({ cfg, state: loaded, now, lists, search, probeCert, send, armed, test = false, sendUntilMs = Infinity, clock = Date.now }) {
  const timing = { sendUntilMs, clock };
  const state = loaded ?? emptyState();
  const today = dayOf(now);
  const problems = [];
  const counts = { searches: 0, failedSearches: 0, rows: 0, matched: 0, new: 0, told: 0, untimed: 0 };
  if (!loaded) {
    problems.push({ key: 'state', text: 'No readable state from an earlier run was found, so days before today cannot be checked for gaps and recent look-alikes may be told again. Expected on the first run only, or after the ops bot token changed.' });
  }
  state.firstDay ??= today;

  let complete = true;
  let ctx = null;
  try {
    const l = await lists();
    ctx = { confusables: l.confusables, psl: l.psl, ownDomains: cfg.ownDomains, narrow: cfg.narrow };
  } catch (e) {
    complete = false;
    problems.push({ key: 'lists', text: `The look-alike lists could not be had, so no search was judged: ${e.message}.` });
  }

  let rows = [];
  if (ctx) {
    const patterns = searchPatterns();
    const res = await search(patterns);
    rows = res.rows;
    counts.searches = res.searches;
    counts.failedSearches = res.failed.length;
    counts.rows = rows.length;
    if (res.failed.length) {
      complete = false;
      problems.push({ key: 'search', text: `${res.failed.length} of ${res.searches} certificate searches failed after retries, so this run is incomplete.` });
    } else if (rows.length === 0) {
      complete = false;
      problems.push({ key: 'empty', text: 'The certificate search answered nothing for any pattern. Even the official site\'s certificates should show, so the search is taken as broken.' });
    }
  }

  // The window reaches back to the last complete run when that is older than
  // two days, so a run after a gap looks at the days the gap missed.
  const floor = now - LOOKBACK_DAYS * DAY_MS;
  // Before the first complete run, the start of the first run's window holds,
  // so failed first runs do not let the window slide past what they missed.
  // A certificate can reach the search a while after it was logged, so a
  // catch-up keeps the same two-day overlap behind the last complete run that
  // the daily window has; the seen record stops a repeat.
  const covered = (state.lastCompleteMs ?? Date.parse(`${state.firstDay}T00:00:00Z`)) - WINDOW_MS;
  const since = Math.max(floor, Math.min(now - WINDOW_MS, covered));

  if (ctx) {
    if (test) rows = [...rows, { name_value: TEST_NAME, entry_timestamp: new Date(now).toISOString() }];
    const { domains, untimed } = countFirstSeen(rows, ctx, since);
    counts.matched = domains.size + untimed.length;
    counts.untimed = untimed.length;
    const fresh = [
      ...[...domains].map(([domain, v]) => ({ domain, t: v.t, step: v.step, name: v.name })),
      ...untimed.map((domain) => ({ domain, t: null, step: matchName(domain, ctx)?.step ?? 'match', name: domain })),
    ]
      .filter((f) => !state.seen[f.domain])
      .sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
    const testFound = fresh.filter((f) => f.domain === TEST_NAME);
    const newFound = fresh.filter((f) => f.domain !== TEST_NAME);
    counts.new = newFound.length;
    // Findings an earlier run could not deliver come first, whatever the
    // window now covers, until the chat takes them.
    const known = new Set(newFound.map((f) => f.domain));
    const found = [...state.pending.filter((f) => !state.seen[f.domain] && !known.has(f.domain)), ...newFound];
    if (test) {
      if (!send) problems.push({ key: 'test', text: 'The test alert was asked for, but the ops chat is not set up, so it was not sent.' });
      else if (!testFound.length) problems.push({ key: 'test', text: 'The test name did not pass the look-alike rule, so no test alert was sent.' });
      else if (!(await send(alertText(testFound, { test: true })))) problems.push({ key: 'delivery', text: 'The ops chat did not take the test alert.' });
    }
    if (found.length) {
      if (armed) {
        counts.told = await deliver(found, send, state, today, problems, timing);
      } else {
        // Silent: recorded, never sent, so arming does not replay the backlog.
        for (const f of found) state.seen[f.domain] = today;
        state.pending = [];
      }
    }
  }

  // Findings an earlier run could not deliver do not wait for the lists or
  // the search: they were judged then, and are sent again now.
  if (!ctx && armed && state.pending.length) {
    const waiting = state.pending.filter((f) => !state.seen[f.domain]);
    if (waiting.length) {
      counts.told = await deliver(waiting, send, state, today, problems, timing);
    } else {
      state.pending = [];
    }
  }

  // The official site's live certificate must show in the search once it is
  // two days old: otherwise the search is behind and its silence means nothing.
  if (ctx && rows.length && cfg.probeHost) {
    try {
      const live = await probeCert(cfg.probeHost);
      const serial = normalSerial(live.serial);
      const listed = rows.some((r) => normalSerial(r.serial_number) === serial);
      if (!listed && now - live.validFromMs > BEHIND_AFTER_MS) {
        complete = false;
        problems.push({ key: 'behind', text: `The official site's live certificate, issued ${dayOf(live.validFromMs)}, is not in the certificate search two days on, so the search is behind or incomplete.` });
      }
    } catch (e) {
      problems.push({ key: 'probe', text: `The official site's live certificate could not be read (${e.message}), so whether the search is current is unknown.` });
    }
  }

  if (complete) {
    state.lastCompleteMs = now;
    if (!state.completeDays.includes(today)) state.completeDays.push(today);
  }
  // A day with no complete run is told once, by date.
  const start = state.firstDay > dayOf(floor) ? state.firstDay : dayOf(floor);
  const blind = daysBetween(start, today).filter((d) => !state.completeDays.includes(d) && !state.toldBlind.includes(d));
  if (blind.length) {
    // The dates are in the key, so each new blind day changes the alert
    // condition and reaches the issue and the chat (alert-issue.yml compares keys).
    problems.push({ key: `blind:${blind.join('+')}`, text: `No complete run on ${blind.join(', ')}: the watch was blind on those days. This run searched back to ${dayOf(since)}.` });
    state.toldBlind.push(...blind);
  }
  const keep = dayOf(floor - DAY_MS);
  state.completeDays = state.completeDays.filter((d) => d >= keep).sort();
  state.toldBlind = state.toldBlind.filter((d) => d >= keep).sort();
  return { state, problems, counts, complete };
}

/** The live certificate of `host`, read over TLS without trusting or sending anything. */
export function probeCert(host, { timeoutMs = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port: 443, servername: host, timeout: timeoutMs }, () => {
      const c = socket.getPeerCertificate();
      socket.end();
      if (!c || !c.serialNumber) return reject(new Error('no certificate'));
      resolve({ serial: c.serialNumber, validFromMs: Date.parse(c.valid_from) });
    });
    socket.on('timeout', () => socket.destroy(new Error('timed out')));
    socket.on('error', (e) => reject(new Error(e.code ?? e.message)));
  });
}

/**
 * The state holds look-alike domains (those told and those waiting to be),
 * and the Actions cache it travels in can be read by others (a fork's pull
 * request can read the base branch's caches). So it is stored only
 * encrypted, AES-256-GCM, under a key derived from the ops bot token: one
 * secret fewer to keep, and a changed token reads as "no state", reported.
 */
export function stateKey(token) {
  return Buffer.from(hkdfSync('sha256', token, 'vaipakam-cert-watch', 'state v1', 32));
}

export function sealState(state, key) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(state), 'utf8'), c.final()]);
  return JSON.stringify({ sealed: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}

/** The state, or null when there is none or it cannot be opened with this key. */
export function openState(text, key) {
  try {
    const box = JSON.parse(text);
    if (box?.sealed !== 1) return null;
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    d.setAuthTag(Buffer.from(box.tag, 'base64'));
    const s = JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'));
    return s && s.version === 1 ? { ...emptyState(), ...s } : null;
  } catch {
    return null;
  }
}

/** Problems and keys for the alert job, in the shape the other probes write. */
function writeOutputs(problems) {
  if (!process.env.GITHUB_OUTPUT) return;
  // Anything a run could not do is one of its problems, so a run that reaches
  // here has answered for the whole watch.
  appendFileSync(process.env.GITHUB_OUTPUT, 'judged=all\n');
  if (!problems.length) return;
  const delimiter = `EOF_${randomUUID()}`;
  const lines = problems.map((p) => p.text.replace(/[\r\n]+/g, ' ').slice(0, 500));
  const keys = [...new Set(problems.map((p) => p.key))].sort().join(',');
  appendFileSync(process.env.GITHUB_OUTPUT, `problems<<${delimiter}\n${lines.join('\n')}\n${delimiter}\nkeys=${keys}\n`);
}

async function main(env) {
  const { cfg, errors } = readConfig(env);
  if (errors.length) {
    // Names the settings only, never their values.
    writeOutputs(errors.map((e) => ({ key: 'config', text: e })));
    for (const e of errors) console.log(`[cert-watch] ${e}`);
    return 1;
  }
  const test = env.CERT_WATCH_TEST === '1';
  const send = opsChat({ token: cfg.token, chatId: cfg.chatId });
  const key = stateKey(cfg.token);
  // Read in one step: a missing file means no state from an earlier run.
  let sealed = null;
  try {
    sealed = readFileSync(cfg.stateFile, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const loaded = sealed === null ? null : openState(sealed, key);
  const startMs = Date.now();
  const deadlineMs = startMs + SEARCH_BUDGET_MS;
  const { state, problems, counts, complete } = await runDaily({
    cfg,
    state: loaded,
    now: Date.now(),
    lists: () => loadLists(cfg),
    search: (patterns) => searchPatternsAll({ template: cfg.searchUrl, patterns, deadlineMs }),
    probeCert: (host) => probeCert(host),
    send,
    armed: cfg.armed,
    test,
    sendUntilMs: startMs + SEND_BUDGET_MS,
  });
  writeFileSync(cfg.stateFile, sealState(state, key));
  // Counts only: the log is public.
  console.log(`[cert-watch] mode ${cfg.armed ? 'armed' : 'silent'}; ${counts.searches} searches, ${counts.failedSearches} failed; ${counts.rows} rows; ${counts.matched} look-alike domains in the window, ${counts.new} new, ${counts.told} told; run ${complete ? 'complete' : 'INCOMPLETE'}.`);
  for (const p of problems) console.log(`::error title=Certificate watch::${p.text}`);
  writeOutputs(problems);
  return problems.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.env).then(
    (code) => process.exit(code),
    (e) => {
      // A crash names its kind only; the message could carry a fetched value.
      console.log(`[cert-watch] the run stopped: ${e.name}`);
      process.exit(2);
    },
  );
}
