/**
 * What a reorg rebuild does with each chain-scoped table: the check of
 * `src/reorgRebuildDecisions.json`, as a pure function so it can be tested.
 *
 * The rule: every table carrying a `chain_id` column has exactly one decision
 * for a rebuild, with its reason. A table the Diamond keep list names is kept
 * by a rebuild too and is decided there. The decision is a question of its
 * own: the restore class says what happens to an ARCHIVED copy, and "do not
 * bring back an old copy" is not "delete the live rows". The two do meet in
 * two places, which are checked: rows born off chain can never be cleared, and
 * a hybrid table is projected exactly as the restore converter projects it.
 *
 * Keep this module free of file reads and process exits.
 */
const IDENTIFIER = /^[a-z][a-z0-9_]*$/;
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const FIELDS = {
  keep: ['do', 'reason'],
  clear: ['do', 'reason', 'keepWhereNull'],
  restart: ['do', 'reason', 'set'],
  project: ['do', 'reason', 'set', 'pendingThrough', 'touch'],
};

/**
 * The tables carrying a `chain_id` column once every migration is applied in
 * order: a table a later migration drops is not one any more.
 *
 * @param {string[]} migrations the SQL of each migration, in order
 * @returns {Set<string>}
 */
export function chainScopedTables(migrations) {
  const out = new Set();
  const step =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?([a-z][a-z0-9_]*)["`\]]?\s*\(([\s\S]*?)\n\s*\)[\s,]*(?:(?:STRICT|WITHOUT\s+ROWID)[\s,]*)*;|DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`\[]?([a-z][a-z0-9_]*)["`\]]?\s*;/gi;
  for (const sql of migrations) {
    for (const m of sql.replace(/--[^\n]*/g, '').matchAll(step)) {
      if (m[3]) out.delete(m[3]);
      else if (/(^|[\s,(])chain_id\b/i.test(m[2])) out.add(m[1]);
    }
  }
  return out;
}

/**
 * @param {{
 *   chainScoped: Iterable<string>,
 *   recordTable: string,
 *   keptOnDiamondChange: Record<string, string>,
 *   decisions: unknown,
 *   classOf: (table: string) => string | undefined,
 *   projectionOf: (table: string) => Record<string, unknown> | null,
 * }} input `recordTable` is the epoch record itself, which a reset is about
 *   and never clears
 * @returns {string[]} what is wrong; empty when every table is decided
 */
export function rebuildDecisionProblems({ chainScoped, recordTable, keptOnDiamondChange, decisions, classOf, projectionOf }) {
  if (!isObject(decisions)) return ['expected { decisions: { table: { do, reason } } }'];
  const problems = [];
  const tables = new Set(chainScoped);
  for (const t of [...tables].sort()) {
    if (t === recordTable || Object.hasOwn(keptOnDiamondChange, t) || Object.hasOwn(decisions, t)) continue;
    problems.push(`${t} has no decision for a rebuild: add keep, clear, restart or project, with the reason`);
  }
  for (const [t, d] of Object.entries(decisions)) {
    if (!isObject(d) || !Object.hasOwn(FIELDS, d.do)) {
      problems.push(`${t}: "do" must be one of ${Object.keys(FIELDS).join(', ')}`);
      continue;
    }
    if (!tables.has(t)) problems.push(`${t}: no such table with a chain_id column`);
    if (t === recordTable) problems.push(`${t}: the epoch record itself is never cleared; remove it here`);
    if (Object.hasOwn(keptOnDiamondChange, t)) problems.push(`${t}: already kept on every Diamond change; remove it here`);
    if (typeof d.reason !== 'string' || d.reason.trim() === '') problems.push(`${t}: needs a reason`);
    for (const f of Object.keys(d)) if (!FIELDS[d.do].includes(f)) problems.push(`${t}: "${f}" means nothing for ${d.do}`);

    const cls = classOf(t);
    if (cls === 'born-off-chain' && d.do !== 'keep') problems.push(`${t}: its rows are born off chain, so a rebuild must keep them`);
    if ((cls === 'hybrid') !== (d.do === 'project')) problems.push(`${t}: project is for the hybrid tables, and only for them (class ${cls})`);

    if (d.do === 'clear' && d.keepWhereNull !== undefined && !IDENTIFIER.test(String(d.keepWhereNull))) {
      problems.push(`${t}: keepWhereNull must name one column`);
    }
    if (d.do !== 'restart' && d.do !== 'project') continue;
    const set = isObject(d.set) ? d.set : {};
    if (Object.keys(set).length === 0) problems.push(`${t}: needs a non-empty set`);
    if (!Object.keys(set).every((c) => IDENTIFIER.test(c))) problems.push(`${t}: set must name columns`);
    if (d.do !== 'project') continue;
    for (const f of ['pendingThrough', 'touch']) if (!IDENTIFIER.test(String(d[f]))) problems.push(`${t}: ${f} must name one column`);
    const restore = projectionOf(t);
    if (!restore || JSON.stringify(Object.entries(set).sort()) !== JSON.stringify(Object.entries(restore).sort())) {
      problems.push(`${t}: set must equal the restore converter's RESTORE_PROJECTIONS.${t}`);
    }
  }
  return problems;
}
