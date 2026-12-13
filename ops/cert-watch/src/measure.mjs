/**
 * Which operator to leave out (README §1): the one whose accepted logs took
 * the most new entries over the last 7 days.
 *
 *   node measure.mjs [--days 7] [--skip '<operator>']
 *
 * For every log the browsers accept now (logList.acceptingLogs: usable or
 * qualified, its window not closed), it reads the current size and finds,
 * by halving, the first entry logged at or after the start of the period.
 * The difference is that log's new entries. It prints them by operator, the
 * operator to name in CERT_WATCH_SKIP_OPERATOR, and the rate the watch reads
 * with that operator left out (or with `--skip`'s, to re-measure a setting).
 */
import { rfc6962Log, tiledLog } from './ctClient.mjs';
import { acceptingLogs } from './logList.mjs';

const LIST_URL = process.env.CERT_WATCH_LOG_LIST_URL || 'https://www.gstatic.com/ct/log_list/v3/log_list.json';

/**
 * The first index in [0, size) whose entry was logged at or after `since`,
 * by halving; `timeAt(i)` reads entry i's log timestamp. Entries are logged
 * roughly in order, so this is an estimate to within a batch; it stops
 * once the range is `tolerance` entries wide (each probe of a tiled log
 * downloads a whole tile).
 */
export async function firstIndexAtOrAfter(size, since, timeAt, tolerance = 1) {
  let lo = 0;
  let hi = size;
  while (hi - lo > tolerance - 1 && lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await timeAt(mid)) < since) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** New entries per operator, the busiest operator, and the totals with and without it. */
export function byOperator(perLog, skip = null) {
  const ops = new Map();
  for (const l of perLog) ops.set(l.operator, (ops.get(l.operator) ?? 0) + l.added);
  const ranked = [...ops].sort((a, b) => b[1] - a[1]);
  const busiest = ranked[0]?.[0] ?? null;
  const left = skip ?? busiest;
  const total = ranked.reduce((s, [, n]) => s + n, 0);
  return { ranked, busiest, total, read: total - (ops.get(left) ?? 0), leftOut: left };
}

async function main(argv) {
  const i = argv.indexOf('--days');
  const days = i >= 0 ? Number(argv[i + 1]) : 7;
  const j = argv.indexOf('--skip');
  const skip = j >= 0 ? argv[j + 1] : null;
  const since = Date.now() - days * 86_400_000;
  const logs = acceptingLogs(await (await fetch(LIST_URL)).json());

  const perLog = [];
  const queue = [...logs];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let l = queue.shift(); l; l = queue.shift()) {
        const c = l.kind === 'tiled' ? tiledLog(l.url) : rfc6962Log(l.url, { batch: 1 });
        try {
          const size = await c.head();
          const timeAt = async (idx) => {
            const { entries } = await c.entries(idx, size);
            const e = entries.find((x) => x.index >= idx) ?? entries[0];
            if (!e) throw new Error(`no entry at ${idx}`);
            return e.timestamp;
          };
          const first = await firstIndexAtOrAfter(size, since, timeAt, 50_000);
          perLog.push({ ...l, added: size - first });
        } catch (e) {
          console.error(`[measure] ${l.description}: ${e.message} (left out of the count)`);
        }
      }
    }),
  );
  const r = byOperator(perLog, skip);
  const secs = days * 86_400;
  for (const [op, n] of r.ranked) console.log(`${String(Math.round(n / secs)).padStart(6)} entries/s  ${op}`);
  console.log(`\nall accepted logs: ${Math.round(r.total / secs)} entries/s over ${days} days`);
  console.log(`busiest operator: ${r.busiest}`);
  console.log(`read with "${r.leftOut}" left out: ${Math.round(r.read / secs)} entries/s`);
  if (perLog.length < logs.length) console.log(`${logs.length - perLog.length} of ${logs.length} logs could not be measured; the figures leave them out`);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`[measure] ${e.message}`);
    process.exit(1);
  });
}
