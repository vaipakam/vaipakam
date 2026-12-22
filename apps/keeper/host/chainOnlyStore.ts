/**
 * Chain-only mode (#4850): the machine's files.
 *
 *   record.json      the last good tick (`src/chainOnly/record.ts`)
 *   stay.json        the current stay in the mode, so a restart continues it
 *   journal.ndjson   what the mode decided and sent, one JSON line per entry,
 *                    uploaded to the decision record when the databases answer
 *
 * All three live in the unit's state directory (`StateDirectory=` in
 * `deploy/vaipakam-keeper.service`, owned by the keeper's own user, mode 0700),
 * and every file is written with mode 0600. None holds key material.
 *
 * Writes are atomic (Security condition 4): a record or a stay is written to a
 * temporary file, flushed to disk, renamed over the old one, and the directory
 * flushed, so a crash leaves the old file or the new one, never half of one.
 * The journal is append-only and flushed after every entry (condition 7).
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/** Where the unit's state directory is on the machine. */
export const DEFAULT_STATE_DIR = '/var/lib/vaipakam-keeper';

export const RECORD_FILE = 'record.json';
export const STAY_FILE = 'stay.json';
export const JOURNAL_FILE = 'journal.ndjson';

export type ReadResult = { state: 'absent' } | { state: 'read'; value: unknown } | { state: 'unreadable'; reason: string };

export class ChainOnlyStore {
  constructor(readonly dir: string = DEFAULT_STATE_DIR) {}

  /** Make the directory (mode 0700) when it is missing. */
  ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private path(name: string): string {
    return join(this.dir, name);
  }

  /** Write `value` as JSON to `name`, atomically, mode 0600. */
  writeJson(name: string, value: unknown): void {
    this.ensureDir();
    const tmp = this.path(`.${name}.${process.pid}.tmp`);
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, JSON.stringify(value));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path(name));
    this.syncDir();
  }

  /** Read JSON from `name`. A missing file is absent; anything else that fails is unreadable. */
  readJson(name: string): ReadResult {
    let text: string;
    try {
      text = readFileSync(this.path(name), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { state: 'absent' };
      return { state: 'unreadable', reason: `could not read ${name} (${(err as NodeJS.ErrnoException)?.code ?? 'error'})` };
    }
    try {
      return { state: 'read', value: JSON.parse(text) };
    } catch {
      return { state: 'unreadable', reason: `${name} is not JSON` };
    }
  }

  /** Remove `name` when present. */
  remove(name: string): void {
    try {
      unlinkSync(this.path(name));
      this.syncDir();
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
  }

  /** Append one entry to the journal and flush it to disk before returning. */
  appendJournal(entry: object): void {
    this.ensureDir();
    const fd = openSync(this.path(JOURNAL_FILE), 'a', 0o600);
    try {
      writeSync(fd, `${JSON.stringify(entry)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /** Every journal entry, in order. A line that is not JSON is returned as `unreadable`. */
  readJournal(): ({ ok: true; entry: unknown } | { ok: false; line: number })[] {
    let text: string;
    try {
      text = readFileSync(this.path(JOURNAL_FILE), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw err;
    }
    return text
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l, i) => {
        try {
          return { ok: true as const, entry: JSON.parse(l) as unknown };
        } catch {
          return { ok: false as const, line: i + 1 };
        }
      });
  }

  /** Move the journal aside once it is uploaded, keeping it as `journal.<ms>.ndjson`. */
  archiveJournal(nowMs: number): void {
    try {
      renameSync(this.path(JOURNAL_FILE), this.path(`journal.${nowMs}.ndjson`));
      this.syncDir();
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
  }

  private syncDir(): void {
    const fd = openSync(this.dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
