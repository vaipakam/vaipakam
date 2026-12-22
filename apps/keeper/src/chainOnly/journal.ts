/**
 * Chain-only mode (#4850): the journal's entries, and their upload to the
 * keeper database once it answers again.
 *
 * While the mode runs, every send (the moment it is noted), every finished
 * pass run (its sends and decisions, as the decision record would have
 * written them) and every change of mode is appended to the machine's journal, flushed per entry
 * (`host/chainOnlyStore.ts`). When the databases answer again the host
 * uploads the journal BEFORE the normal passes resume, into
 * `keeper_chain_only_journal`: one row per entry, keyed by the entry's own id,
 * with `INSERT ... ON CONFLICT DO NOTHING`, so a repeated upload inserts
 * nothing twice and never overwrites (Security condition 7). Each send also
 * gets its own row keyed by network and transaction hash, and is copied into
 * `keeper_send` (the decision record's send log) unless that log already
 * holds it, so the operator's status read sees chain-only sends beside the
 * rest.
 */
import type { JournaledRun, SendNote } from '../decisionRecord';
import type { ChainOnlyCase } from './controller';

export interface JournalEntry {
  id: string;
  kind: 'mode' | 'run' | 'send';
  case: ChainOnlyCase;
  runnerId: string;
  build: string;
  atMs: number;
  body: unknown;
}

/** A journal entry for a finished pass run. */
export function runEntry(c: ChainOnlyCase, runnerId: string, run: JournaledRun, atMs: number): JournalEntry {
  return { id: `run:${run.pass}:${run.startedAt}`, kind: 'run', case: c, runnerId, build: run.build, atMs, body: run };
}

/** The entry id of one send, shared by its own entry and its run's, so the
 *  upload stores it once. */
function sendId(chainId: number, tx: string): string {
  return `send:${chainId}:${String(tx).toLowerCase()}`;
}

/** A journal entry for one send, written the moment it is noted. */
export function sendEntry(c: ChainOnlyCase, runnerId: string, build: string, pass: string, send: SendNote): JournalEntry {
  return { id: sendId(send.chainId, send.tx), kind: 'send', case: c, runnerId, build, atMs: send.at, body: { ...send, pass } };
}

/** A journal entry for a change of mode (entry, cap, exit) with its alert text. */
export function modeEntry(c: ChainOnlyCase, runnerId: string, build: string, line: string, atMs: number): JournalEntry {
  return { id: `mode:${atMs}:${line.slice(0, 40)}`, kind: 'mode', case: c, runnerId, build, atMs, body: { line } };
}

/** Check one line read back from the journal. Pure. */
export function parseJournalEntry(raw: unknown): JournalEntry | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const x = raw as Partial<JournalEntry>;
  if (typeof x.id !== 'string' || x.id.length === 0 || x.id.length > 200) return null;
  if (x.kind !== 'mode' && x.kind !== 'run' && x.kind !== 'send') return null;
  if (x.case !== 'A' && x.case !== 'B') return null;
  if (typeof x.runnerId !== 'string' || typeof x.build !== 'string') return null;
  if (typeof x.atMs !== 'number' || !Number.isSafeInteger(x.atMs)) return null;
  return x as JournalEntry;
}

/** The narrow D1 surface the upload needs. */
export interface UploadDb {
  prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
}

const INSERT_ENTRY = `INSERT INTO keeper_chain_only_journal (entry_id, kind, mode_case, runner_id, build, at_ms, body, uploaded_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(entry_id) DO NOTHING`;

const INSERT_SEND = `INSERT INTO keeper_send (chain_id, diamond, pass, step, subject, attributed, selector, tx, answered, sent_at)
  SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
   WHERE NOT EXISTS (SELECT 1 FROM keeper_send WHERE chain_id = ?1 AND tx = ?8)`;

/**
 * Upload every entry, one statement at a time (the machine reaches D1 one
 * request per statement). Throws on the first failure, leaving the journal in
 * place for the next tick; what was already inserted stays, and inserts
 * nothing twice next time.
 */
export async function uploadJournal(db: UploadDb, entries: readonly JournalEntry[], nowMs: number): Promise<number> {
  let rows = 0;
  const putSend = async (e: JournalEntry, pass: unknown, s: SendNote): Promise<void> => {
    await db
      .prepare(INSERT_ENTRY)
      .bind(sendId(s.chainId, s.tx), 'send', e.case, e.runnerId, e.build, s.at, JSON.stringify({ ...s, pass }), nowMs)
      .run();
    await db
      .prepare(INSERT_SEND)
      .bind(s.chainId, s.diamond, `${String(pass)} (chain-only)`, s.step, s.subject, s.attributed ? 1 : 0, s.selector, s.tx, s.answered ? 1 : 0, s.at)
      .run();
    rows += 2;
  };
  for (const e of entries) {
    if (e.kind === 'send') {
      // A send journaled the moment it was noted; its run's entry, if the
      // pass finished, names it again and inserts nothing twice.
      const b = e.body as SendNote & { pass?: unknown };
      await putSend(e, b.pass, b);
      continue;
    }
    await db.prepare(INSERT_ENTRY).bind(e.id, e.kind, e.case, e.runnerId, e.build, e.atMs, JSON.stringify(e.body), nowMs).run();
    rows += 1;
    if (e.kind !== 'run') continue;
    const run = e.body as Partial<JournaledRun>;
    for (const s of Array.isArray(run.sends) ? run.sends : []) await putSend(e, run.pass, s);
  }
  return rows;
}
