/**
 * What each of the keeper machine's programs may do through the keeper's own
 * database service (`apps/keeper-db`), stated once for the two sides that must
 * agree on it: the service, which refuses anything outside it, and the
 * keeper's tests, which run every statement of the programs against it.
 *
 * The rule is a list of tables, one for reading and one for writing, per
 * program and per database. A statement is read by {@link statementTables},
 * which finds the tables it names by their PLACE in the statement and refuses
 * every form it cannot place, so a form nobody thought of is refused and never
 * let through. The same holds one level down, for its characters: outside a
 * string or a comment it knows the printable ASCII ones and four blanks, and
 * refuses every other instead of guessing whether SQLite takes it for a blank
 * or for part of a name. It is not an SQL parser: it accepts the plain forms
 * the keeper writes and no others.
 */

/** The programs that hold a token of their own. */
export const KEEPER_DB_CALLERS = ['keeper', 'auto-pause', 'safety-relayer'] as const;
export type KeeperDbCaller = (typeof KEEPER_DB_CALLERS)[number];

/** The two databases: the one shared with the indexer and the agent, and the
 *  keeper's private one. */
export const KEEPER_DB_NAMES = ['shared', 'keeper'] as const;
export type KeeperDbName = (typeof KEEPER_DB_NAMES)[number];

/** The largest request the service reads, in bytes. */
export const KEEPER_DB_MAX_BODY_BYTES = 1_000_000;

interface Access {
  /** Tables the program may read. `*` is every table. */
  read: readonly string[];
  /** Tables the program may write (and read). `*` is every table. */
  write: readonly string[];
  /** Tables never written, whatever `write` says. */
  neverWrite?: readonly string[];
}

/** The record of applied migrations: read by the start checks, written only by
 *  the deploy that applies them. */
const MIGRATIONS = 'd1_migrations';

export const KEEPER_DB_POLICY: Readonly<Record<KeeperDbCaller, Readonly<Record<KeeperDbName, Access>>>> = {
  keeper: {
    shared: {
      read: [
        MIGRATIONS,
        'activity_events',
        'auto_lend_slot',
        'basket_slot_assets',
        'collateral_legs',
        'indexer_cursor',
        'indexer_deployment',
        'lending_balance',
        'loan_orphans',
        'loan_participants',
        'loans',
        'offers',
        'safety_step_queue',
        'signed_offers',
        'user_thresholds',
        'user_vaults',
        'vault_event_gap',
      ],
      write: [
        'asset_ranking',
        'asset_ranking_run',
        'keeper_pass_posture',
        'keeper_step_status',
        'notifications',
        'notify_state',
        'oracle_snapshot_state',
        'pre_grace_notify_state',
        'push_rail_status',
      ],
    },
    // Its own database: every table, since the keeper is its only writer and
    // empties the tables of a replaced Diamond by the names the schema gives.
    keeper: { read: ['*'], write: ['*'], neverWrite: [MIGRATIONS, 'sqlite_master', 'keeper_cutover', 'keeper_cutover_row'] },
  },
  'auto-pause': {
    shared: {
      read: [
        MIGRATIONS,
        'activity_events',
        'auto_lend_slot',
        'collateral_legs',
        'indexer_cursor',
        'indexer_deployment',
        'lending_balance',
        'loan_participants',
        'loans',
        'offers',
        'user_vaults',
      ],
      write: [],
    },
    keeper: {
      read: [MIGRATIONS, 'keeper_deployment'],
      write: [
        'keeper_auto_pause_mark',
        'keeper_auto_pause_send',
        'keeper_auto_pause_signal',
        'keeper_db_requests',
        'keeper_ops_alert',
        'keeper_runner_lease',
      ],
    },
  },
  'safety-relayer': {
    shared: { read: [MIGRATIONS, 'indexer_deployment'], write: ['safety_relayer_status', 'safety_step_queue'] },
    keeper: { read: [MIGRATIONS, 'safety_relayer_limits'], write: ['keeper_db_requests', 'keeper_runner_lease', 'safety_relayer_send'] },
  },
};

/** The tables one statement names, by what it does to them. */
export interface StatementTables {
  reads: string[];
  writes: string[];
}

type Token = { kind: 'word' | 'quoted' | 'other'; text: string; depth: number };

/** What SQLite itself skips between words, all of which the keeper may write. */
const SPACE = /[ \t\n\f\r]/;
/** Every other character that may stand outside a string or a comment, and
 *  inside a quoted name. */
const PRINTABLE = /^[ -~]*$/;
const DIGIT = /[0-9]/;
const WORD_START = /[A-Za-z_]/;
const WORD = /[A-Za-z0-9_]/;

/** The statement's tokens, or null when it cannot be read. */
function tokens(sql: string): Token[] | null {
  // SQLite ends a statement at a zero character, wherever it stands.
  if (sql.includes('\0')) return null;
  const out: Token[] = [];
  let depth = 0;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (SPACE.test(c)) {
      i += 1;
    } else if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end + 1;
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) return null;
      i = end + 2;
    } else if (c === "'") {
      // A string. SQLite accepts one where a name is meant, so it is a token
      // that no table place accepts, never skipped.
      let j = i + 1;
      for (;;) {
        const end = sql.indexOf("'", j);
        if (end === -1) return null;
        if (sql[end + 1] !== "'") {
          j = end + 1;
          break;
        }
        j = end + 2;
      }
      out.push({ kind: 'other', text: "''", depth });
      i = j;
    } else if (c === '"') {
      const end = sql.indexOf('"', i + 1);
      if (end === -1 || sql[end + 1] === '"') return null;
      const text = sql.slice(i + 1, end);
      if (!PRINTABLE.test(text)) return null;
      out.push({ kind: 'quoted', text, depth });
      i = end + 1;
    } else if (!PRINTABLE.test(c) || NOT_READ.has(c)) {
      return null;
    } else if (WORD_START.test(c)) {
      let j = i + 1;
      while (j < sql.length && WORD.test(sql[j])) j += 1;
      out.push({ kind: 'word', text: sql.slice(i, j), depth });
      i = j;
    } else if (DIGIT.test(c) || c === '?') {
      // A number, or a parameter with its number. A letter straight after
      // either is refused: SQLite may start the next word there.
      let j = i + 1;
      while (j < sql.length && (DIGIT.test(sql[j]) || (c !== '?' && sql[j] === '.'))) j += 1;
      if (j < sql.length && WORD_START.test(sql[j])) return null;
      out.push({ kind: 'other', text: c === '?' ? '?' : '0', depth });
      i = j;
    } else {
      if (c === ')') depth -= 1;
      if (depth < 0) return null;
      out.push({ kind: 'other', text: c, depth });
      if (c === '(') depth += 1;
      i += 1;
    }
  }
  return depth === 0 ? out : null;
}

/**
 * Not used by any caller, so refused: two more ways to quote a name, and the
 * marks that start a named parameter, whose name can be any word at all.
 */
const NOT_READ = new Set(['`', '[', ':', '@', '$', '#']);

const upper = (t: Token | undefined): string => (t?.kind === 'word' ? t.text.toUpperCase() : '');
const isOther = (t: Token | undefined, text: string): boolean => t?.kind === 'other' && t.text === text;

const FIRST_WORDS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'WITH', 'REPLACE']);
/** Words that end a FROM clause at their own depth. */
const FROM_ENDS = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'UNION', 'INTERSECT', 'EXCEPT', 'RETURNING', 'SET', 'SELECT', 'VALUES']);
/** The one table-valued function the keeper reads from: a bound JSON array. */
const JSON_ROWS = 'json_each';

/**
 * The names a leading `WITH` gives, and nothing else: a name given anywhere
 * deeper is scoped to its own query, and would hide a real table of that name
 * outside it.
 */
function leadingNames(t: Token[]): Set<string> | string {
  const names = new Set<string>();
  if (upper(t[0]) !== 'WITH') return names;
  let i = upper(t[1]) === 'RECURSIVE' ? 2 : 1;
  /** Past the closing bracket of the group that opens at `i`. */
  const skipGroup = (from: number): number => {
    let j = from + 1;
    while (j < t.length && !(isOther(t[j], ')') && t[j].depth === t[from].depth)) j += 1;
    return j + 1;
  };
  for (;;) {
    if (t[i]?.kind !== 'word') return 'a WITH list it cannot read';
    names.add(t[i].text.toLowerCase());
    i += 1;
    if (isOther(t[i], '(')) i = skipGroup(i);
    if (upper(t[i]) !== 'AS') return 'a WITH list it cannot read';
    i += 1;
    if (upper(t[i]) === 'NOT') i += 1;
    if (upper(t[i]) === 'MATERIALIZED') i += 1;
    if (!isOther(t[i], '(')) return 'a WITH list it cannot read';
    i = skipGroup(i);
    if (!isOther(t[i], ',')) return names;
    i += 1;
  }
}

/**
 * The tables `sql` reads and writes, lower case, or why it is refused. One
 * statement only. Every place a table can stand is either read or refused:
 * after FROM, JOIN, INTO and UPDATE; after a comma in a FROM clause; inside
 * brackets around either; after `IN`.
 */
export function statementTables(sql: string): StatementTables | { refused: string } {
  const read = tokens(sql);
  if (read === null) return { refused: 'text it cannot read' };
  const t = isOther(read.at(-1), ';') ? read.slice(0, -1) : read;
  if (t.length === 0) return { refused: 'no statement' };
  if (t.some((x) => isOther(x, ';'))) return { refused: 'more than one statement' };
  if (!FIRST_WORDS.has(upper(t[0]))) return { refused: 'a statement that is not a read or a row write' };
  const given = leadingNames(t);
  if (typeof given === 'string') return { refused: given };

  const reads = new Set<string>();
  const writes = new Set<string>();
  /** Depths whose FROM clause is open: a comma there names another table. */
  const fromOpen = new Set<number>();

  /** Read the table place at `at`. Returns why it is refused, or null. */
  const place = (at: number, writing: boolean): string | null => {
    const x = t[at];
    if (isOther(x, '(')) {
      if (writing) return 'a write that names no table';
      const inside = upper(t[at + 1]);
      if (inside === 'SELECT' || inside === 'VALUES') return null;
      // Brackets around tables, not a query: what is inside is a FROM clause.
      fromOpen.add(x.depth + 1);
      return place(at + 1, false);
    }
    if (x === undefined || x.kind === 'other') return 'a table place without a name';
    if (isOther(t[at + 1], '.')) return 'a name with a schema';
    const name = x.text.toLowerCase();
    if (!writing && isOther(t[at + 1], '(')) return name === JSON_ROWS ? null : 'a table function';
    if (writing) writes.add(name);
    else if (!given.has(name)) reads.add(name);
    return null;
  };

  for (let i = 0; i < t.length; i += 1) {
    const w = upper(t[i]);
    const { depth } = t[i];
    let refused: string | null = null;
    if (isOther(t[i], ')')) fromOpen.delete(depth + 1);
    else if (isOther(t[i], ',') && fromOpen.has(depth)) refused = place(i + 1, false);
    else if (w === '') continue;
    else if (FROM_ENDS.has(w)) fromOpen.delete(depth);
    else if (w === 'WITH' && i > 0) refused = 'a WITH that does not start the statement';
    else if (w === 'WINDOW') refused = 'a WINDOW clause';
    else if (w === 'IN' && !isOther(t[i + 1], '(')) refused = 'IN without a bracket';
    else if (w === 'INTO') refused = place(i + 1, true);
    else if (w === 'UPDATE' && upper(t[i - 1]) !== 'DO') refused = place(upper(t[i + 1]) === 'OR' ? i + 3 : i + 1, true);
    else if (w === 'FROM' && upper(t[i - 1]) === 'DELETE') refused = place(i + 1, true);
    else if (w === 'FROM' || w === 'JOIN') {
      fromOpen.add(depth);
      refused = place(i + 1, false);
    }
    if (refused !== null) return { refused };
  }
  return { reads: [...reads], writes: [...writes] };
}

const covers = (list: readonly string[], table: string): boolean => list.includes('*') || list.includes(table);

/** Why `caller` may not run `sql` on `db`, or null when it may. */
export function refusalFor(caller: KeeperDbCaller, db: KeeperDbName, sql: string): string | null {
  const access = KEEPER_DB_POLICY[caller][db];
  const found = statementTables(sql);
  if ('refused' in found) return found.refused;
  for (const table of found.writes) {
    if (!covers(access.write, table) || (access.neverWrite ?? []).includes(table)) return `a write to ${table}`;
  }
  for (const table of found.reads) {
    if (!covers(access.read, table) && !covers(access.write, table)) return `a read of ${table}`;
  }
  return null;
}
