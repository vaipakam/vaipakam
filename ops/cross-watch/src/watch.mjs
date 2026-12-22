/**
 * The machine cross-watch (#4429): from a separate, keyless machine, check
 * every few minutes that each watched machine still answers, and tell the
 * operators' chat once when one has been silent for 15 minutes, and once when
 * it answers again.
 *
 * It complements the keeper's own watch (#4795): the keeper's lease holder
 * alerts on a silent standby, and the standby alerts when no machine holds
 * the lease. Neither can speak when the machine that would raise the alert is
 * the one that went down, or when both keeper machines are down at once, and
 * neither watches the services machine. This watch runs on a third machine,
 * holds no signing key and sends nothing to any chain.
 *
 * "Answers" means: a TCP connection to the machine's SSH port opens and the
 * machine's SSH server sends its greeting (`SSH-...`) within the timeout. That
 * proves the machine is running and its network and SSH server are up. It
 * needs no account or key on the watched machine. It does not prove the
 * keeper process is running; the keeper's lease and readiness checks do that.
 *
 * Every function that touches the network or the disk is passed in, so the
 * tests drive {@link runOnce} without either; `main` wires the real ones.
 *
 * Host names and addresses live only in the machine's env file. The journal
 * and the chat name each machine by its label alone.
 */
import net from 'node:net';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

/** How long a machine may be silent before the chat is told: the card's 15 minutes. */
export const DEFAULT_SILENCE_MIN = 15;
export const MIN_SILENCE_MIN = 5;
export const MAX_SILENCE_MIN = 120;
/** How long one probe waits for the greeting. */
export const PROBE_TIMEOUT_MS = 10_000;
/** A probe that fails is tried once more after this gap, so one dropped packet is not silence. */
export const PROBE_RETRY_GAP_MS = 5_000;
/** The most machines one watch takes: it is meant for a handful. */
export const MAX_TARGETS = 16;
/**
 * How long one run may spend sending, all messages together. The unit stops a
 * run after 3 minutes (TimeoutStartSec); probing takes at most about 25 s, so
 * sending stops well before then and whatever is left is owed next run.
 */
export const SEND_BUDGET_MS = 120_000;
/** The longest one send may take. */
export const SEND_TIMEOUT_MS = 20_000;

const LABEL_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** True for `true` or `1` exactly, as the keeper reads its flags. */
export function armed(vars) {
  const v = vars.CROSS_WATCH_ENABLED;
  return v === 'true' || v === '1';
}

/**
 * Read the settings. Throws with a message naming the setting (never its
 * value) when one is malformed.
 *
 * CROSS_WATCH_TARGETS: `label=host[:port]` entries separated by commas or
 * whitespace. A label is lower-case letters, digits and hyphens. The port
 * defaults to 22.
 */
export function readConfig(vars) {
  const raw = String(vars.CROSS_WATCH_TARGETS ?? '').trim();
  if (raw === '') throw new Error('CROSS_WATCH_TARGETS is empty: name at least one machine');
  const targets = [];
  const labels = new Set();
  for (const entry of raw.split(/[\s,]+/).filter(Boolean)) {
    const eq = entry.indexOf('=');
    if (eq <= 0) throw new Error(`CROSS_WATCH_TARGETS entry ${targets.length + 1} is not label=host[:port]`);
    const label = entry.slice(0, eq);
    const rest = entry.slice(eq + 1);
    if (!LABEL_RE.test(label)) throw new Error(`CROSS_WATCH_TARGETS entry ${targets.length + 1}: the label must be lower-case letters, digits and hyphens`);
    if (labels.has(label)) throw new Error(`CROSS_WATCH_TARGETS names "${label}" twice`);
    let host = rest;
    let port = 22;
    const m = /^(.*):(\d{1,5})$/.exec(rest);
    if (m && !rest.startsWith('[')) {
      host = m[1];
      port = Number(m[2]);
    } else if (rest.startsWith('[')) {
      // An IPv6 address, written [addr] or [addr]:port.
      const v6 = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(rest);
      if (!v6) throw new Error(`CROSS_WATCH_TARGETS entry "${label}": an IPv6 address is written [address] or [address]:port`);
      host = v6[1];
      if (v6[2] !== undefined) port = Number(v6[2]);
    }
    if (host === '' || /[\s/]/.test(host)) throw new Error(`CROSS_WATCH_TARGETS entry "${label}" has no usable host`);
    if (!(port >= 1 && port <= 65535)) throw new Error(`CROSS_WATCH_TARGETS entry "${label}" has a port outside 1-65535`);
    labels.add(label);
    targets.push({ label, host, port });
  }
  if (targets.length > MAX_TARGETS) throw new Error(`CROSS_WATCH_TARGETS names ${targets.length} machines; at most ${MAX_TARGETS}`);

  let silenceMin = DEFAULT_SILENCE_MIN;
  const s = String(vars.CROSS_WATCH_SILENCE_MINUTES ?? '').trim();
  if (s !== '') {
    silenceMin = Number(s);
    if (!Number.isInteger(silenceMin) || silenceMin < MIN_SILENCE_MIN || silenceMin > MAX_SILENCE_MIN) {
      throw new Error(`CROSS_WATCH_SILENCE_MINUTES must be a whole number from ${MIN_SILENCE_MIN} to ${MAX_SILENCE_MIN}`);
    }
  }
  const token = String(vars.TG_OPS_BOT_TOKEN ?? '').trim();
  const chatId = String(vars.TG_OPS_CHAT_ID ?? '').trim();
  if (token === '' || chatId === '') throw new Error('TG_OPS_BOT_TOKEN and TG_OPS_CHAT_ID are both needed: an armed watch that cannot tell anyone is refused');
  return { targets, silenceMs: silenceMin * 60_000, token, chatId };
}

export function emptyState() {
  return { version: 1, machines: {} };
}

/** A state read from disk, or a fresh one when it is missing or unreadable. */
export function parseState(text) {
  try {
    const s = JSON.parse(text);
    if (s && s.version === 1 && s.machines && typeof s.machines === 'object') return s;
  } catch {
    // unreadable: start fresh
  }
  return emptyState();
}

const NEW_MACHINE = Object.freeze({ lastAnswerAt: null, silentSince: null, alerted: false, recoveredAt: null });

/** A machine's saved state, read as an own entry only (a label is never looked up on the prototype). */
function machineState(machines, label) {
  return Object.hasOwn(machines, label) ? machines[label] : NEW_MACHINE;
}

const minutes = (ms) => `${Math.max(0, Math.round(ms / 60_000))} min`;
const utc = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The one rule. Given the state, this run's probe results (label -> answered)
 * and the time, return the next state and the messages owed to the chat.
 * A message is recorded as told only once the chat accepts it
 * ({@link applyAccepted}), so a send that fails is owed again next run.
 *
 * Per machine the state holds:
 *   - `lastAnswerAt`: the last run it answered (null: not since the watch began);
 *   - `silentSince`: the first run of the current silence (null: answering);
 *   - `alerted`: the chat has accepted the silence alert for this silence;
 *   - `recoveredAt`: the first run that found it answering again after an
 *     accepted alert, kept until the chat accepts the recovery message, so a
 *     retried message reports the silence as it was, not up to the retry.
 *
 * The clock for silence starts at its last answer, or, for a machine that has
 * not answered since the watch began, at the first run that found it silent.
 * A machine no longer configured is dropped.
 */
export function judge(state, results, nowMs, silenceMs) {
  const machines = {};
  const messages = [];
  for (const [label, answered] of Object.entries(results)) {
    const m = { ...NEW_MACHINE, ...machineState(state.machines, label) };
    if (answered) {
      if (m.alerted) {
        if (m.recoveredAt === null) m.recoveredAt = nowMs;
        const since = m.silentSince ?? m.recoveredAt;
        messages.push({
          label,
          kind: 'recovered',
          text: `✅ Cross-watch: machine "${label}" answers again (since ${utc(m.recoveredAt)}), after about ${minutes(m.recoveredAt - since)} without an answer.`,
        });
      } else {
        m.silentSince = null;
      }
      m.lastAnswerAt = nowMs;
    } else {
      // Silent again before the chat took the recovery: still the one silence.
      m.recoveredAt = null;
      if (m.silentSince === null) m.silentSince = m.lastAnswerAt ?? nowMs;
      const silentFor = nowMs - m.silentSince;
      if (!m.alerted && silentFor >= silenceMs) {
        const last = m.lastAnswerAt === null ? 'it has not answered since this watch started' : `last answer ${utc(m.lastAnswerAt)}`;
        messages.push({
          label,
          kind: 'silent',
          text: `⚠️ Cross-watch: machine "${label}" has not answered for about ${minutes(silentFor)} (${last}). Its SSH port gave no greeting, so the machine, its network or its SSH server is down. Check it in the cloud console. Anything it runs (keeper, standby, services) is not running there while it is down.`,
        });
      }
    }
    machines[label] = m;
  }
  return { state: { version: 1, machines }, messages };
}

/** Record the messages the chat accepted. */
export function applyAccepted(state, accepted) {
  const machines = { ...state.machines };
  for (const msg of accepted) {
    if (!Object.hasOwn(machines, msg.label)) continue;
    const m = machines[msg.label];
    if (msg.kind === 'silent') machines[msg.label] = { ...m, alerted: true };
    if (msg.kind === 'recovered') machines[msg.label] = { ...m, alerted: false, silentSince: null, recoveredAt: null };
  }
  return { ...state, machines };
}

/**
 * Does the machine answer? Opens a TCP connection to `host:port` and waits
 * for an SSH greeting. Never throws: any failure is "no answer".
 */
export function probeSsh({ host, port }, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let done = false;
    let got = '';
    const sock = net.connect({ host, port });
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.setEncoding('latin1');
    sock.on('data', (chunk) => {
      got += chunk;
      if (got.length >= 4) finish(got.startsWith('SSH-'));
    });
    sock.on('error', () => finish(false));
    sock.on('close', () => finish(false));
  });
}

/** Probe with one retry, so a single lost packet is not counted as silence. */
export async function probeWithRetry(target, { probe = probeSsh, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (await probe(target)) return true;
  await sleep(PROBE_RETRY_GAP_MS);
  return probe(target);
}

/**
 * The ops chat (TG_OPS_BOT_TOKEN, never the user-facing bot). Answers whether
 * Telegram accepted the message. That is acceptance, not delivery, and the
 * journal says so. The token is in the URL, so a failure names the status only.
 */
export function opsChat({ token, chatId, fetchImpl = fetch, log = console.log }) {
  return async (text, timeoutMs = SEND_TIMEOUT_MS) => {
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        log(`[cross-watch] ops chat send failed: HTTP ${res.status}`);
        return false;
      }
      return true;
    } catch (e) {
      log(`[cross-watch] ops chat send failed: ${e?.name ?? 'error'}`);
      return false;
    }
  };
}

/**
 * One run: probe every machine at once, judge, save, send what is owed. The
 * observations are saved before any send, and each accepted message is saved
 * as it is accepted, so a run stopped part-way loses neither. Sending stops
 * once {@link SEND_BUDGET_MS} is spent; what is left is owed next run.
 * Returns what happened, for the journal and the tests.
 */
export async function runOnce({ config, probe, send, readState, writeState, clock = Date.now, log = console.log, sendBudgetMs = SEND_BUDGET_MS }) {
  const state = readState();
  const answers = await Promise.all(config.targets.map((t) => probe(t)));
  const results = Object.fromEntries(config.targets.map((t, i) => [t.label, answers[i]]));
  const { state: next, messages } = judge(state, results, clock(), config.silenceMs);
  let saved = next;
  writeState(saved);
  const deadline = clock() + sendBudgetMs;
  const accepted = [];
  for (const msg of messages) {
    const left = deadline - clock();
    if (left < 1_000) {
      log(`[cross-watch] ${msg.kind} alert for "${msg.label}" not sent: this run's send time is spent; owed again next run`);
      continue;
    }
    if (await send(msg.text, Math.min(SEND_TIMEOUT_MS, left))) {
      accepted.push(msg);
      saved = applyAccepted(saved, [msg]);
      writeState(saved);
      log(`[cross-watch] ${msg.kind} alert for "${msg.label}" accepted by Telegram`);
    } else {
      log(`[cross-watch] ${msg.kind} alert for "${msg.label}" not accepted; owed again next run`);
    }
  }
  const silent = Object.entries(results).filter(([, ok]) => !ok).map(([l]) => l);
  log(`[cross-watch] ${config.targets.length - silent.length}/${config.targets.length} machines answered${silent.length ? `; no answer: ${silent.join(', ')}` : ''}`);
  return { results, sent: accepted.map((m) => `${m.kind}:${m.label}`), owed: messages.length - accepted.length };
}

export async function main(vars = process.env) {
  if (!armed(vars)) {
    console.log('[cross-watch] CROSS_WATCH_ENABLED is not set: the watch is off, nothing checked');
    return 0;
  }
  let config;
  try {
    config = readConfig(vars);
  } catch (e) {
    console.error(`[cross-watch] ${e.message}`);
    return 2;
  }
  const dir = vars.STATE_DIRECTORY;
  if (!dir) {
    console.error('[cross-watch] STATE_DIRECTORY is not set: the service unit provides it');
    return 2;
  }
  const file = join(dir, 'state.json');
  await runOnce({
    config,
    probe: (t) => probeWithRetry(t),
    send: opsChat({ token: config.token, chatId: config.chatId }),
    readState: () => {
      try {
        return parseState(readFileSync(file, 'utf8'));
      } catch {
        return emptyState();
      }
    },
    writeState: (s) => {
      writeFileSync(`${file}.tmp`, JSON.stringify(s));
      renameSync(`${file}.tmp`, file);
    },
  });
  return 0;
}
