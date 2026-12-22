#!/usr/bin/env node
/**
 * restore-from-archive.mjs — the committed restore converter (#1477).
 *
 * Reads a DECRYPTED `archive.json` (the object `backup.ts` encrypts
 * nightly) and produces everything `docs/ops/OffChainRestore.md`
 * §4–§5 need:
 *
 *   D1 half:  one `<outdir>/d1/<table>.sql` INSERT batch per archived
 *             table, each beginning with `DELETE FROM` so the import
 *             REPLACES the table (plain INSERTs collide with surviving
 *             primary keys on a selective restore, and attacker-added
 *             rows survive insert-only imports — §4 step 2). Apply
 *             commands are printed in FK dependency order: parents
 *             before children, because `notify_state` and
 *             `pre_grace_notify_state` cascade from `user_thresholds`
 *             (`ON DELETE CASCADE`) and a parent replaced after its
 *             child silently erases the child.
 *
 *   R2 half:  every legal-vault object materialized under
 *             `<outdir>/r2/<key>` — key VALIDATED first (the archive
 *             is attacker-influenced after a compromise; a key like
 *             `../../.ssh/authorized_keys` must die here, not at
 *             upload), then base64-decoded, written, and SHA-256
 *             verified against the archive's recorded digest. With
 *             `--upload`, each object is then uploaded via wrangler
 *             spawned with an argv ARRAY — never a shell string, so a
 *             hostile key cannot inject.
 *
 * Every failure is fatal and names its context. This script never
 * guesses: an unrecognised value type, an out-of-shape key, a row
 * count that disagrees with the archive's own header — each stops the
 * run, because a restore that silently skips is worse than one that
 * stops (§4/§5).
 *
 * Usage:
 *   node scripts/restore-from-archive.mjs <decrypted-archive.json> \
 *     [--outdir restore] [--upload] [--remote|--local] [--lz-db <name>]
 */

import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
// Every rule on what an archive must be. The nightly judges by the same ones
// before it publishes, so state a new rule there, never here (#4944 r5).
import {
  RE_DERIVABLE_TABLES,
  RestoreError,
  archivedMigrations,
  assertVersion,
  fail,
  judgeR2Object,
  judgeSection,
  legalRecordRefusal,
  tableToBatch,
  validateR2Key,
} from '../src/archiveRules.mjs';

export {
  BORN_OFF_CHAIN_TABLES,
  D1_STATEMENT_LIMIT,
  RESTORE_PROJECTIONS,
  RETIRED_ARCHIVE_TABLES,
  RestoreError,
  assertIdentifier,
  assertVersion,
  invalidLegalDocRefs,
  invalidLegalRowShapes,
  reconcileLegalHolds,
  rowStatements,
  sqlLiteral,
  tableToBatch,
  tableToSql,
  validateR2Key,
} from '../src/archiveRules.mjs';

// ── Constants ─────────────────────────────────────────────────────────

// FK parents, in apply order. Children of a listed parent MUST be
// applied after it (their replace-DELETE is otherwise undone by the
// parent's cascading DELETE). The only FKs in the schema today both
// point at user_thresholds; extend this list when a migration adds a
// parent (the runbook's §4 ordering bullet is the spec).
const PARENT_TABLES_FIRST = ['user_thresholds'];

const R2_BUCKET = 'vaipakam-legal-vault';

/**
 * The shared D1 the `archive` tier restores into.
 *
 * Hoisted to one constant so it can be CHECKED. It was hard-coded at four
 * sites, and the generated `wrangler d1 execute` line reaches it through
 * interpolation — so a cutover that moved every binding and every literal
 * command could still leave an incident restore writing to the retired
 * database, with nothing red. `check-d1-name-consistency.mjs` validates
 * this constant against the single declaration in
 * `apps/indexer/wrangler.jsonc` (#1537 r6).
 */
const ARCHIVE_DATABASE = 'vaipakam-warm';

/** Create (or reuse) one staging-directory level, refusing symlinks.
 *  A pre-planted `restore/d1` (or `restore/r2`) symlink would defeat
 *  the lexical containment checks: recursive mkdir accepts an existing
 *  symlink-to-directory, chmod FOLLOWS it, and every subsequent write
 *  lands in the link's target while reporting the staging path (Codex
 *  #1484 r15). lstat (never stat) each level we own, from the outdir
 *  itself down — file-level symlinks are already killed by the
 *  rm + 'wx' write (r14). */
function secureStagingDir(p) {
  mkdirSync(p, { recursive: true, mode: 0o700 });
  if (lstatSync(p).isSymbolicLink()) {
    fail(
      `staging directory ${p} is a symlink — a pre-planted link would redirect the ` +
        `decrypted restore material outside the staging tree; remove it and rerun`,
    );
  }
  chmodSync(p, 0o700);
}

// ── D1 half ───────────────────────────────────────────────────────────

/** Order tables parents-first, preserving archive order otherwise. */
export function applyOrder(tables) {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const ordered = [];
  for (const parent of PARENT_TABLES_FIRST) {
    if (byName.has(parent)) ordered.push(byName.get(parent));
  }
  for (const t of tables) {
    if (!PARENT_TABLES_FIRST.includes(t.name)) ordered.push(t);
  }
  return ordered;
}

/** Write every archived table's SQL file; returns apply-ordered
 *  entries {name, file, rowCount, database}. */
export function convertD1(archive, outDir, { lzDatabase = 'vaipakam-lz-alerts-db' } = {}) {
  assertVersion(archive);
  // A version-1 archive ALWAYS carries d1.archive — backup.ts emits it
  // unconditionally. Treating its absence like the genuinely optional
  // legacy lzAlerts section would let a truncated or hostile archive
  // report a successful EMPTY restore (Codex #1484 r1).
  if (!Array.isArray(archive?.d1?.archive)) {
    fail('archive is missing the required d1.archive section — truncated or not a backup archive');
  }
  const entries = [];
  const migrations = archivedMigrations(archive);
  const sections = [
    {
      tables: archive.d1.archive,
      database: ARCHIVE_DATABASE,
      subdir: 'd1',
    },
    // Pre-#1440 archives still carry the lz-watcher section; its
    // target database is separate — and operator-named, since the
    // runbook permits recreating it under any name (§4).
    {
      tables: archive?.d1?.lzAlerts,
      database: lzDatabase,
      subdir: 'd1-lz-alerts',
    },
  ];
  for (const { tables, database, subdir } of sections) {
    if (tables === undefined) continue;
    if (!Array.isArray(tables)) fail(`archive d1 section for ${database} is not an array`);
    const { importable, ctx, eraLossClears } = judgeSection(tables, { main: database === ARCHIVE_DATABASE, migrations });
    // Absolute from here on: the runbook invokes the converter inside
    // a `( cd ops/offchain-data-warm && … )` subshell, so a printed
    // relative path resolves to a DIFFERENT, nonexistent file once the
    // operator copies the command at the repo root (Codex #1484 r7).
    const dir = path.resolve(outDir, subdir);
    // Owner-only staging: the archive was encrypted precisely to keep
    // this material unreadable at rest, so its DECRYPTED form must not
    // inherit a permissive umask (0644 under the common 022) where any
    // local account could read diagnostics, Telegram IDs and legal-hold
    // data (Codex #1484 r12). mode is masked by umask, but 0700/0600
    // carry no group/other bits for a umask to leave behind. Reused
    // trees are re-tightened (r13) and each level we own is refused if
    // it is a planted symlink (r15) — secureStagingDir does all three,
    // level by level from the outdir down.
    secureStagingDir(path.resolve(outDir));
    secureStagingDir(dir);
    for (const table of applyOrder(importable)) {
      const { sql, imported, setAside } = tableToBatch(table, ctx);
      const file = path.join(dir, `${table.name}.sql`);
      // Fresh inode, never write-through: a reused predictable file
      // could already be held open by another local account, and
      // chmod cannot revoke an open descriptor. rm + 'wx' also kills
      // a planted symlink instead of following it (Codex #1484 r14).
      rmSync(file, { force: true });
      writeFileSync(file, sql, { mode: 0o600, flag: 'wx' });
      entries.push({
        name: table.name,
        file,
        rowCount: imported,
        setAside,
        database,
        tier:
          database !== ARCHIVE_DATABASE
            ? 'legacy-lz'
            : RE_DERIVABLE_TABLES.has(table.name)
              ? 're-derivable'
              : 'born-off-chain',
      });
    }

    // Clear-only batches for era-gated tables THIS section's archive
    // omits. Emitted inside the section so they keep the apply ORDER the
    // runbook depends on — appending them after every section put them
    // behind the legacy-lz database's entries, which is both meaningless
    // (different database) and broke the ordering test.
    //
    // Without them the converter emits nothing for such a table and a
    // selective restore silently keeps whatever the live database already
    // holds — possibly the fabricated rows the restore exists to remove.
    if (database === ARCHIVE_DATABASE) {
      for (const name of eraLossClears) {
        const file = path.join(dir, `${name}.sql`);
        const sql =
          `-- ${name}.sql — generated by restore-from-archive.mjs (#1513).\n` +
          `-- The archive carries NO rows for this table. Expected for an\n` +
          `-- archive predating it, suspicious otherwise — either way the live\n` +
          `-- table must not keep rows this archive cannot vouch for.\n` +
          `DELETE FROM "${name}";\n`;
        rmSync(file, { force: true });
        writeFileSync(file, sql, { mode: 0o600, flag: 'wx' });
        entries.push({
          name,
          file,
          rowCount: 0,
          database,
          tier: 'born-off-chain',
          eraLoss: true,
        });
      }
    }
  }

  return entries;
}

// ── R2 half ───────────────────────────────────────────────────────────

/** Decode, write under <outDir>/r2/<key>, verify SHA-256. */
export function materializeR2(archive, outDir) {
  assertVersion(archive);
  // Like d1.archive, backup.ts always emits r2.objects (possibly
  // empty for a vault with no documents — but the FIELD is present).
  // A missing field means a truncated/wrong archive, and reporting it
  // as "zero objects restored, success" would hide missing legal
  // documents (Codex #1484 r1).
  const objects = archive?.r2?.objects;
  if (!Array.isArray(objects)) {
    fail('archive is missing the required r2.objects section — truncated or not a backup archive');
  }
  const root = path.resolve(outDir, 'r2');
  const written = [];
  for (const obj of objects) {
    validateR2Key(obj.key);
    const local = path.resolve(root, obj.key);
    // Belt over braces: even a key that passed validation must still
    // resolve inside the staging tree.
    if (local !== root && !local.startsWith(root + path.sep)) {
      fail(`r2 key ${JSON.stringify(obj.key)}: resolves outside ${root} — refusing`);
    }
    const bytes = Buffer.from(obj.base64Body, 'base64');
    judgeR2Object(obj, bytes, createHash('sha256').update(bytes).digest('hex'));
    // Owner-only, same as the D1 staging: these are the decrypted
    // legal documents themselves (Codex #1484 r12). Reused trees are
    // re-tightened (r13), planted symlink DIRECTORIES are refused at
    // every level we own (r15), and the file itself is always a FRESH
    // inode — chmod cannot revoke a descriptor another account already
    // holds, and rm + 'wx' refuses to follow a planted symlink (r14).
    secureStagingDir(path.resolve(outDir));
    secureStagingDir(root);
    secureStagingDir(path.dirname(local));
    rmSync(local, { force: true });
    writeFileSync(local, bytes, { mode: 0o600, flag: 'wx' });
    written.push({ key: obj.key, local, size: bytes.length });
  }
  return written;
}

/** Upload each materialized object. argv ARRAY, never a shell string —
 *  no shell parsing means no escape rules to get wrong (§5 pitfall 2).
 *  `--content-type application/pdf` restores the httpMetadata the
 *  originals were stored with (`diagLegalDoc.ts`) — wrangler only
 *  forwards an explicitly supplied value, and the key shape already
 *  guarantees every vault object is a PDF (Codex #1484 r2). */
export function uploadR2(written, { remote = true, spawn = spawnSync } = {}) {
  for (const { key, local } of written) {
    const args = [
      'r2', 'object', 'put', `${R2_BUCKET}/${key}`,
      '--file', local,
      '--content-type', 'application/pdf',
    ];
    if (remote) args.push('--remote');
    const r = spawn('wrangler', args, { stdio: 'inherit' });
    if (r.status !== 0) {
      fail(`wrangler r2 object put failed for ${key} (exit ${r.status})`);
    }
  }
}

// ── CLI ───────────────────────────────────────────────────────────────

/** POSIX single-quote for display in printed commands — the emitted
 *  text must be ONE shell argument even when --outdir carried spaces
 *  or metacharacters (the upload path avoids this class structurally
 *  with an argv array; printed commands can only quote). */
export function shQuote(s) {
  return `'${String(s).replaceAll("'", `'\\''`)}'`;
}

export function main(argv) {
  const args = argv.slice(2);
  const positional = [];
  let outDir = 'restore';
  let upload = false;
  let remote = true;
  let lzDatabase = 'vaipakam-lz-alerts-db';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--outdir') outDir = args[++i] ?? fail('--outdir needs a value');
    else if (a === '--upload') upload = true;
    else if (a === '--local') remote = false;
    else if (a === '--remote') remote = true; // explicit form of the default
    else if (a === '--lz-db') lzDatabase = args[++i] ?? fail('--lz-db needs a value');
    else if (a.startsWith('--')) fail(`unknown flag ${a}`);
    else positional.push(a);
  }
  if (positional.length !== 1) {
    console.error(
      'Usage: node scripts/restore-from-archive.mjs <decrypted-archive.json> ' +
        '[--outdir restore] [--upload] [--remote|--local] [--lz-db <name>]',
    );
    return 2;
  }

  const archive = JSON.parse(readFileSync(positional[0], 'utf8'));
  const d1 = convertD1(archive, outDir, { lzDatabase });
  const r2 = materializeR2(archive, outDir);

  const legal = legalRecordRefusal(archive);
  if (legal) {
    for (const line of legal.lines) console.error(`✗ ${line}`);
    fail(legal.message);
  }

  const locality = remote ? '--remote' : '--local';
  const cmd = (e) =>
    `wrangler d1 execute ${shQuote(e.database)} --file=${shQuote(e.file)} ${locality}   # ${e.rowCount} rows`;
  const born = d1.filter((e) => e.tier === 'born-off-chain');
  const derived = d1.filter((e) => e.tier === 're-derivable');
  const legacy = d1.filter((e) => e.tier === 'legacy-lz');

  console.log(`\nD1 (born-off-chain): ${born.length} batch(es). Apply IN THIS ORDER`);
  console.log('(parents before children — OffChainRestore.md §4), then verify');
  console.log('each post-import COUNT(*) EQUALS the row count printed here:\n');
  for (const [i, e] of born.entries()) console.log(`  ${i + 1}. ${cmd(e)}`);
  // Rows left out on purpose, so the figure above is less than the manifest's.
  const aside = d1.flatMap((e) => Object.entries(e.setAside ?? {}).map(([reason, n]) => ({ table: e.name, reason, n })));
  if (aside.length > 0) {
    console.log('\nLeft out on purpose, and not in the counts above (OffChainRestore.md §4):');
    for (const { table, reason, n } of aside) console.log(`  ${table}: ${n} row(s) ${reason}`);
  }

  if (derived.length > 0) {
    console.log(`\nD1 (re-derivable): ${derived.length} batch(es) written but SKIP BY DEFAULT.`);
    console.log('The runbook restores these via §6 clear-and-replay from chain —');
    console.log('these batches are a STALE cross-query snapshot, archived only as a');
    console.log('restore-performance optimisation. Use them only where §6 explicitly');
    console.log('permits the fast path, never on a tampering recovery:\n');
    for (const [i, e] of derived.entries()) console.log(`  (${i + 1}.) ${cmd(e)}`);
  }
  if (legacy.length > 0) {
    console.log(`\nD1 (legacy lz-alerts): ${legacy.length} batch(es) — see §4's lz section:\n`);
    for (const [i, e] of legacy.entries()) console.log(`  ${i + 1}. ${cmd(e)}`);
  }
  const r2Bytes = r2.reduce((n, o) => n + o.size, 0);
  console.log(`\nR2: ${r2.length} object(s), ${r2Bytes} bytes, SHA-verified under ${path.join(outDir, 'r2')}/`);
  if (upload) {
    uploadR2(r2, { remote });
    console.log(`R2: ${r2.length} object(s) uploaded to ${R2_BUCKET}.`);
  } else if (r2.length > 0) {
    console.log('R2: re-run with --upload to push them via wrangler (argv-array, no shell).');
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exit(main(process.argv));
  } catch (e) {
    if (e instanceof RestoreError) {
      console.error(`FATAL: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}
