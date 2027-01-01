/**
 * WHICH WORKERS TOUCH D1, AND IN WHAT ROLE — one registry, because two
 * tools were keeping separate hand-written rosters of the same Workers and
 * nothing made them grow together (#2267 r24).
 *
 * That is the failure worth stating, since it is quiet in exactly the
 * place it matters: add a fourth writer, register it in one roster and not
 * the other, and the barrier check exits `OK` having never asked about it
 * — while it keeps writing straight through the window. Both tools read
 * this file now, so there is one list to forget instead of two to keep in
 * step.
 *
 * `assertClassified()` is what makes the list self-checking. Every
 * wrangler config in the tree that declares `d1_databases` must appear
 * here; an unclassified one is an error naming the file. It cannot catch
 * the reverse — a Worker whose bindings are stripped for the barrier
 * declares no D1 and is invisible to discovery — which is exactly why the
 * roster is explicit rather than derived, and why `WRITERS` being wrong is
 * a listed-membership question and not a scan.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

/**
 * Workers that bind the SHARED database. The binding name differs by
 * Worker — the ops backup Worker reads it as `DB_ARCHIVE` — so each entry
 * is identified by binding, not by position.
 *
 * `writer` marks those the cutover barrier is about: the Workers whose
 * bindings are removed so nothing can obtain a handle while rows are
 * carried. The backup Worker is deliberately NOT one — it is hand-deployed
 * and stays on the database being left behind for the duration.
 */
export const SHARED_CONSUMERS = [
  { file: 'apps/indexer/wrangler.jsonc', binding: 'DB', writer: true },
  { file: 'apps/keeper/wrangler.jsonc', binding: 'DB', writer: true },
  { file: 'apps/agent/wrangler.jsonc', binding: 'DB', writer: true },
  // Writes for the keeper's programs, so it is held whenever they are.
  { file: 'apps/keeper-db/wrangler.jsonc', binding: 'DB', writer: true },
  { file: 'ops/offchain-data-warm/wrangler.jsonc', binding: 'DB_ARCHIVE', writer: false },
];

/** The Workers the barrier holds. Derived, so it cannot disagree above. */
export const WRITERS = new Set(
  SHARED_CONSUMERS.filter((c) => c.writer).map((c) => c.file),
);

/**
 * Worker-PRIVATE databases: a SECOND D1 that a shared consumer binds, under
 * its own binding name, for state no other Worker, the app or the backup
 * reads (#2450). Listed here, with the binding that owns it, for the same
 * reason the consumers are — every tool that has to tell "a second handle to
 * the shared database" from "the Worker's own private database" reads this
 * one list, so the two cannot be told apart differently in two places.
 *
 * Pinned by name AND id, as `cutover-databases.mjs` pins the shared pair: a
 * name can be reissued to a different database, an id cannot.
 *
 * What the entry permits and what it does not:
 *   - the owning Worker binds it under exactly `binding`, alongside its
 *     shared binding, and so does each Worker in `alsoBoundBy`: part of the
 *     same owner, never another service. NOTHING else binds it — a private
 *     database another service can write is not private;
 *   - it is never the shared database, nor either end of the #2214 cutover,
 *     by name or by id — that would be a second handle to the shared data
 *     under a name the shared-database checks do not watch;
 *   - inside the cutover barrier it is absent with the rest: the barrier is
 *     an EMPTY `d1_databases`, so a maintenance build drops this entry too.
 *
 * `migrationsDir` is the private schema's own directory; the tables its
 * migrations create are the ones that live there (`privateTables` below).
 */
export const PRIVATE_DATABASES = [
  {
    file: 'apps/keeper/wrangler.jsonc',
    binding: 'KEEPER_DB',
    // The keeper programs' own way in: it answers them alone, and only what
    // packages/lib/src/keeperDbPolicy.ts allows each of them.
    alsoBoundBy: ['apps/keeper-db/wrangler.jsonc'],
    name: 'vaipakam-keeper-db',
    id: 'f809ca7a-bc4a-4b17-b5bd-f36c3a3e9095',
    migrationsDir: 'apps/keeper/migrations',
    reason:
      "apps/keeper's private operational state (scan cursors, completion " +
      'markers, ack log, HF-band edge state, redeploy epoch) — separate ' +
      'from the shared, user-facing database by trust boundary',
  },
];

/** The Workers that bind private database `db`: its owner, then the rest. */
export const bindersOf = (db) => [db.file, ...(db.alsoBoundBy ?? [])];

/** The registered private database `file` binds as `binding`, if it is one. */
export const privateDatabaseOf = (file, binding) =>
  PRIVATE_DATABASES.find((p) => p.binding === binding && bindersOf(p).includes(file));

/**
 * Every table a private database's own migrations create, mapped to that
 * database's registry entry.
 *
 * Derived from the migration files rather than listed, so a table added to a
 * private schema is known to every tool that reads this the moment its
 * migration exists. A table name claimed by two private databases is an error:
 * a table lives in one place.
 */
export function privateTables(repo) {
  const out = new Map();
  for (const db of PRIVATE_DATABASES) {
    const dir = `${repo}/${db.migrationsDir}`;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      const sql = readFileSync(`${dir}/${f}`, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/--[^\n]*/g, ' ');
      for (const m of sql.matchAll(
        /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)/gi,
      )) {
        const table = m[1].toLowerCase();
        const prior = out.get(table);
        if (prior && prior !== db) {
          throw new Error(
            `${table} is created by both ${prior.migrationsDir} and ` +
              `${db.migrationsDir} — a table lives in one database.`,
          );
        }
        out.set(table, db);
      }
    }
  }
  return out;
}

/** Workers that must NOT bind the shared database, and why. */
export const MUST_NOT_SHARE = [
  {
    file: 'ops/mesh-watcher/wrangler.jsonc',
    reason:
      'internal ops alerts must not co-locate with user-facing data ' +
      '(CLAUDE.md, "Cloudflare D1 schema discipline")',
  },
];

/**
 * Every wrangler config in the tree that declares any `d1_databases`.
 *
 * Identified by wrangler's own filename convention rather than by content,
 * which is the same decision `check-keep-vars.mjs` records: a test on a
 * string, not an inference about what a file is for.
 */
export function discoverD1Configs(repo) {
  const tracked = execFileSync(
    'git',
    ['ls-files', '-z', '*wrangler*.json', '*wrangler*.jsonc'],
    { cwd: repo, encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean);
  return tracked.filter((f) =>
    readFileSync(`${repo}/${f}`, 'utf8').includes('"d1_databases"'),
  );
}

/**
 * Every discovered config is classified, or this returns the problems.
 *
 * Returned rather than thrown so each caller reports in its own format —
 * and so this module stays free of process exits, which is what lets a
 * test import it.
 */
export function assertClassified(repo) {
  const known = new Set([
    ...SHARED_CONSUMERS.map((c) => c.file),
    ...MUST_NOT_SHARE.map((c) => c.file),
  ]);
  return discoverD1Configs(repo)
    .filter((f) => !known.has(f))
    .map(
      (f) =>
        `${f} declares a d1_databases binding but is not classified in ` +
        `apps/indexer/scripts/lib/d1-workers.mjs.\n    Every Worker that ` +
        `touches D1 is either a consumer of the shared database — and if ` +
        `so, whether the cutover barrier holds it — or one that must not ` +
        `share it. Until it is one of those, the barrier check does not ` +
        `ask about it and exits OK while it writes straight through the ` +
        `window.`,
    );
}
