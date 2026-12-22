/**
 * The spend ledger: the per-run cap and the per-run spend log.
 *
 * Every request is RESERVED at its worst case before it is sent (its
 * estimated prompt and every output token it may write) and refused when the
 * run's spend so far, plus what is already reserved, plus this request would
 * pass the cap. Once the request returns, the reservation is replaced by the
 * real cost from the API's own token counts, and one line is appended to the
 * spend log. So the cap holds even when every request writes its longest
 * answer, and the log states what was actually spent.
 *
 * Several processes in one workflow run share one cap by sharing the log
 * file: a ledger opened on a log that already holds lines counts them as
 * spent. The log carries token counts and dollars only, never a prompt, a
 * reply or a credential.
 *
 * A request that was SENT but whose cost never came back (a batch whose
 * results could not be read, a reply cut off mid-stream) may still be
 * billed. Its worst case is then written to the log as an UNKNOWN entry and
 * counted as spent, so no later process in the run can spend that money
 * again, and the summary states it as held rather than as known spend.
 */
import fs from 'node:fs';
import path from 'node:path';
import { costOf, type TokenUsage } from './pricing.ts';

/** One line of the spend log. */
export interface SpendEntry {
  readonly time: string;
  /** The job that sent it (`translate:apps/www`, `release-notes-intro`). */
  readonly job: string;
  /** The request's own id within the job. */
  readonly id: string;
  readonly model: string;
  readonly batch: boolean;
  readonly input_tokens: number;
  readonly output_tokens: number;
  /**
   * Dollars, from the API's token counts and the recorded prices; for an
   * `unknown` entry, the request's worst case.
   */
  readonly usd: number;
  /** Sent, but its cost never came back: `usd` is its worst case, held. */
  readonly unknown?: boolean;
}

export class BudgetExceededError extends Error {
  constructor(
    readonly capUsd: number,
    readonly spentUsd: number,
    readonly reservedUsd: number,
    readonly requestUsd: number,
  ) {
    super(
      `Spend cap reached: this request's worst case is $${requestUsd.toFixed(4)}, ` +
        `the run has spent $${spentUsd.toFixed(4)} and holds $${reservedUsd.toFixed(4)} ` +
        `for requests in flight, against a cap of $${capUsd.toFixed(2)}. Nothing was sent.`,
    );
    this.name = 'BudgetExceededError';
  }
}

export interface Reservation {
  readonly usd: number;
  /** Set once settled or released, so neither can happen twice. */
  closed: boolean;
}

export interface LedgerOptions {
  /** The most this run may spend, in dollars. */
  readonly capUsd: number;
  /** The job name written on each log line. */
  readonly job: string;
  /** The JSON-lines spend log, shared by every job in the run. Optional. */
  readonly logFile?: string;
}

/** Read a spend log, skipping nothing: a line that does not parse is an error. */
export function readSpendLog(file: string): SpendEntry[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, i) => {
      try {
        return JSON.parse(line) as SpendEntry;
      } catch {
        throw new Error(`${file}:${i + 1}: not a spend log line`);
      }
    });
}

export class SpendLedger {
  readonly capUsd: number;
  readonly job: string;
  readonly logFile?: string;
  /** Spent by earlier processes in this run, read from the log at open. */
  private readonly priorUsd: number;
  private readonly entries: SpendEntry[] = [];
  private reservedUsd = 0;

  constructor(opts: LedgerOptions) {
    if (!Number.isFinite(opts.capUsd) || opts.capUsd <= 0) {
      throw new Error(`The spend cap must be a positive number of dollars, got ${opts.capUsd}.`);
    }
    this.capUsd = opts.capUsd;
    this.job = opts.job;
    this.logFile = opts.logFile;
    this.priorUsd = opts.logFile
      ? readSpendLog(opts.logFile).reduce((sum, e) => sum + e.usd, 0)
      : 0;
  }

  /** Dollars spent in this run so far, earlier processes included. */
  spentUsd(): number {
    return this.priorUsd + this.entries.reduce((sum, e) => sum + e.usd, 0);
  }

  /** Dollars still free under the cap, net of reservations. */
  remainingUsd(): number {
    return this.capUsd - this.spentUsd() - this.reservedUsd;
  }

  /** Hold `usd` for a request about to be sent, or refuse it. */
  reserve(usd: number): Reservation {
    if (usd > this.remainingUsd()) {
      throw new BudgetExceededError(this.capUsd, this.spentUsd(), this.reservedUsd, usd);
    }
    this.reservedUsd += usd;
    return { usd, closed: false };
  }

  /** Give a reservation back without spending it (the request never ran). */
  release(r: Reservation): void {
    if (r.closed) return;
    r.closed = true;
    this.reservedUsd -= r.usd;
  }

  /**
   * Replace a reservation by the request's real cost and log it. A request
   * the API billed (a refusal, a truncated reply) is settled too, even when
   * its result is unusable: it was spent.
   */
  settle(
    r: Reservation,
    req: { id: string; model: string; batch: boolean; usage: TokenUsage },
  ): SpendEntry {
    this.release(r);
    return this.append({
      time: new Date().toISOString(),
      job: this.job,
      id: req.id,
      model: req.model,
      batch: req.batch,
      input_tokens:
        req.usage.input_tokens +
        (req.usage.cache_creation_input_tokens ?? 0) +
        (req.usage.cache_read_input_tokens ?? 0),
      output_tokens: req.usage.output_tokens,
      usd: costOf(req.model, req.usage, req.batch),
    });
  }

  /**
   * A request that was sent but whose cost is unknown: its reservation turns
   * into spend at the worst case and is logged as such (fail closed).
   */
  holdUnknown(r: Reservation, req: { id: string; model: string; batch: boolean }): SpendEntry {
    this.release(r);
    return this.append({
      time: new Date().toISOString(),
      job: this.job,
      id: req.id,
      model: req.model,
      batch: req.batch,
      input_tokens: 0,
      output_tokens: 0,
      usd: r.usd,
      unknown: true,
    });
  }

  private append(entry: SpendEntry): SpendEntry {
    this.entries.push(entry);
    if (this.logFile) {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
      fs.appendFileSync(this.logFile, JSON.stringify(entry) + '\n');
    }
    return entry;
  }

  /** This process's own entries. */
  ownEntries(): readonly SpendEntry[] {
    return this.entries;
  }
}

/**
 * A spend log as a short Markdown table, one row per job, with the run's
 * total and the cap. For the workflow's job summary and the PR body.
 */
export function spendSummaryMarkdown(entries: readonly SpendEntry[], capUsd?: number): string {
  const byJob = new Map<string, { requests: number; input: number; output: number; usd: number; models: Set<string> }>();
  for (const e of entries) {
    const row = byJob.get(e.job) ?? { requests: 0, input: 0, output: 0, usd: 0, models: new Set<string>() };
    row.requests += 1;
    row.input += e.input_tokens;
    row.output += e.output_tokens;
    row.usd += e.usd;
    row.models.add(e.batch ? `${e.model} (batch)` : e.model);
    byJob.set(e.job, row);
  }
  const total = entries.reduce((sum, e) => sum + e.usd, 0);
  const unknown = entries.filter((e) => e.unknown);
  const unknownUsd = unknown.reduce((sum, e) => sum + e.usd, 0);
  const lines = [
    '| Job | Model | Requests | Input tokens | Output tokens | Cost |',
    '| --- | --- | ---: | ---: | ---: | ---: |',
  ];
  for (const [job, r] of byJob) {
    lines.push(
      `| ${job} | ${[...r.models].join(', ')} | ${r.requests} | ${r.input} | ${r.output} | $${r.usd.toFixed(4)} |`,
    );
  }
  if (byJob.size === 0) lines.push('| (no requests sent) | | 0 | 0 | 0 | $0.0000 |');
  const cap = capUsd === undefined ? '' : ` of a $${capUsd.toFixed(2)} cap`;
  if (unknown.length === 0) {
    lines.push('', `Total spent this run: $${total.toFixed(4)}${cap}.`);
  } else {
    lines.push(
      '',
      `Total counted this run: $${total.toFixed(4)}${cap}, of which $${unknownUsd.toFixed(4)} is the worst case ` +
        `of ${unknown.length} request(s) that were sent but whose cost never came back. ` +
        'Their real cost is in the Console; it is at most that figure.',
    );
  }
  return lines.join('\n');
}
