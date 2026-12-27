#!/usr/bin/env node
/**
 * Is the mesh watcher's scheduled run still doing its work?
 *
 * The mesh watcher on Cloudflare looks at the scheduled checks on GitHub, and
 * this looks back at it, so neither can stop without the other saying so. It
 * reads the watcher's `GET /health`, `{ lastCompletedAt }`, which only a
 * scheduled run that did its work moves, and fails when that is too old or
 * cannot be read twice in a row.
 *
 * With no address set it judges nothing and does not fail.
 *
 *   MESH_WATCHER_ORIGIN=https://<worker>.workers.dev WATCHER_STALE_SECONDS=1800 \
 *     node .github/scripts/check-watcher-health.mjs
 *   node .github/scripts/check-watcher-health.mjs --selftest
 */

/** How far ahead of this run's clock a time may be before it is not believed. */
const CLOCK_SLACK_SECONDS = 300;

/**
 * The verdict on one read. Pure, so the selftest pins it.
 *
 * @param {{ status: number, body: unknown } | { error: true }} read
 * @param {{ now: number, staleSeconds: number }} opts `now` in milliseconds.
 * @returns {{ key: string, text: string } | null} `null` when healthy. The
 *   key has no ages in it, so a continuing condition keeps its key.
 */
export function judgeWatcher(read, { now, staleSeconds }) {
  const unreadable = (why) => ({ key: 'unreadable', text: `the mesh watcher's /health could not be read (${why})` });
  if (read.error) return unreadable('no answer');
  if (read.status !== 200) return unreadable(`HTTP ${read.status}`);
  const last = read.body?.lastCompletedAt;
  if (last === null) return { key: 'never', text: 'the mesh watcher reports that no scheduled run has done its work yet' };
  const at = typeof last === 'string' ? Date.parse(last) : NaN;
  if (!Number.isFinite(at)) return unreadable('not the documented answer');
  const age = Math.round((now - at) / 1000);
  if (age < -CLOCK_SLACK_SECONDS) return unreadable('its time is ahead of this run\'s clock');
  if (age > staleSeconds) {
    return {
      key: 'stale',
      text:
        `the mesh watcher's last scheduled run that did its work was ${Math.round(age / 60)} min ago, ` +
        `over the ${Math.round(staleSeconds / 60)} min allowed`,
    };
  }
  return null;
}

/** Judge, reading a second time before an unreadable answer is believed. */
export async function checkWatcher({ readOnce, wait, staleSeconds, now = Date.now }) {
  let problem = judgeWatcher(await readOnce(), { now: now(), staleSeconds });
  if (problem?.key === 'unreadable') {
    await wait();
    problem = judgeWatcher(await readOnce(), { now: now(), staleSeconds });
  }
  return problem;
}

async function selftest() {
  const ok = (cond, what) => {
    if (!cond) throw new Error(`selftest: ${what}`);
  };
  const now = Date.parse('2026-01-01T12:00:00Z');
  const opts = { now, staleSeconds: 1800 };
  const at = (min) => ({ status: 200, body: { lastCompletedAt: new Date(now - min * 60_000).toISOString() } });
  ok(judgeWatcher(at(4), opts) === null, 'a recent run passes');
  ok(judgeWatcher(at(29), opts) === null, 'a run inside the allowed age passes');
  ok(judgeWatcher(at(31), opts)?.key === 'stale', 'a run past the allowed age fails');
  ok(judgeWatcher(at(90), opts).key === judgeWatcher(at(31), opts).key, 'a continuing condition keeps its key');
  ok(judgeWatcher({ status: 200, body: { lastCompletedAt: null } }, opts)?.key === 'never', 'no run yet fails');
  for (const bad of [{ error: true }, { status: 503, body: null }, { status: 200, body: {} }, { status: 200, body: { lastCompletedAt: 'x\ny' } }, at(-60)]) {
    const p = judgeWatcher(bad, opts);
    ok(p?.key === 'unreadable' && !p.text.includes('\n'), `unreadable: ${JSON.stringify(bad)}`);
  }
  const reads = (...answers) => {
    let n = 0;
    return { readOnce: async () => answers[Math.min(n++, answers.length - 1)], count: () => n };
  };
  const check = (r) => checkWatcher({ readOnce: r.readOnce, wait: async () => {}, staleSeconds: 1800, now: () => now });
  const once = reads({ error: true }, at(4));
  ok((await check(once)) === null && once.count() === 2, 'one unreadable answer alone does not fail');
  ok((await check(reads({ error: true })))?.key === 'unreadable', 'two in a row fail');
  const stale = reads(at(60));
  ok((await check(stale))?.key === 'stale' && stale.count() === 1, 'a readable answer is judged at once');
  console.log('check-watcher-health selftest: OK');
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const { appendFileSync } = await import('node:fs');
  const output = (text) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, text);
  const origin = (process.env.MESH_WATCHER_ORIGIN ?? '').trim();
  if (!origin) {
    console.log('mesh watcher check not configured: the repository variable MESH_WATCHER_ORIGIN is not set');
    output('judged=none\n');
    return;
  }
  const url = new URL('/health', origin);
  if (url.protocol !== 'https:') throw new Error('MESH_WATCHER_ORIGIN must be an https address');
  const staleSeconds = Number(process.env.WATCHER_STALE_SECONDS ?? 1800);
  if (!Number.isFinite(staleSeconds) || staleSeconds <= 0) throw new Error('WATCHER_STALE_SECONDS must be a positive number');
  const readOnce = async () => {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      let body = null;
      try {
        body = JSON.parse(await res.text());
      } catch {
        body = null;
      }
      return { status: res.status, body };
    } catch {
      return { error: true };
    }
  };
  const problem = await checkWatcher({
    readOnce,
    wait: () => new Promise((resolve) => setTimeout(resolve, 60_000)),
    staleSeconds,
  });
  output('judged=all\n');
  if (!problem) {
    console.log('mesh watcher healthy');
    return;
  }
  console.log(`::error title=Mesh watcher::${problem.text}`);
  output(`problems=${problem.text}\nkeys=${problem.key}\n`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.message);
  process.exit(2);
});
