/**
 * Which logs the watch reads: every log the browsers' published log list
 * (version 3 of its format) marks `usable` or `qualified`, of either
 * interface, whose accepting window has not closed. A `readonly`, `retired`
 * or `rejected` log takes no new certificates, so a look-alike cannot appear
 * there first.
 */

const ACCEPTING = ['usable', 'qualified'];

function stateOf(log) {
  return Object.keys(log.state ?? {})[0] ?? null;
}

/**
 * @param {object} list the parsed log list
 * @param {number} now milliseconds
 * @returns {{id: string, description: string, operator: string, kind: 'rfc6962'|'tiled', url: string, state: string}[]}
 */
export function acceptingLogs(list, now = Date.now()) {
  if (!list || !Array.isArray(list.operators)) throw new Error('unreadable log list: no operators');
  const out = [];
  for (const op of list.operators) {
    const all = [
      ...(op.logs ?? []).map((l) => ({ l, kind: 'rfc6962', url: l.url })),
      ...(op.tiled_logs ?? []).map((l) => ({ l, kind: 'tiled', url: l.monitoring_url })),
    ];
    for (const { l, kind, url } of all) {
      const state = stateOf(l);
      if (!ACCEPTING.includes(state) || !url || !l.log_id) continue;
      const end = l.temporal_interval?.end_exclusive;
      if (end && Date.parse(end) <= now) continue;
      out.push({ id: l.log_id, description: l.description ?? l.log_id, operator: op.name ?? '', kind, url, state });
    }
  }
  if (!out.length) throw new Error('log list names no accepting log');
  return out;
}

/**
 * The logs the watch reads: every accepted log except those of the ONE
 * operator the settings name (README §1). The browsers' policies require
 * every certificate to carry proofs from logs of at least two distinct
 * operators, so leaving out one operator's logs still sees every
 * certificate; leaving out two would not. A setting that names no operator
 * in the list leaves nothing out, and says so.
 *
 * @param {ReturnType<typeof acceptingLogs>} logs
 * @param {string|null} skipOperator
 */
export function logsToRead(logs, skipOperator) {
  if (!skipOperator) return { logs, skipped: [], skipFound: true };
  const skipped = logs.filter((l) => l.operator === skipOperator);
  if (!skipped.length) return { logs, skipped: [], skipFound: false };
  return { logs: logs.filter((l) => l.operator !== skipOperator), skipped, skipFound: true };
}
