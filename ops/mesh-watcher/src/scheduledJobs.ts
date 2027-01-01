/**
 * The scheduled jobs on GitHub, looked at from outside GitHub.
 *
 * Each of those jobs tells what it found from inside its own run. One that
 * GitHub never starts, because the schedule is switched off, dropped or
 * late, tells nothing, so this Worker, which shares no fault with it, reads
 * GitHub's public list of runs once an hour and says when a job has not run.
 * What a run FOUND stays the job's own alert.
 */

import { deliverFindings, type DeliveryReport } from './deliver';
import { readAlertRepeatSeconds, readTelegramTarget, type Env } from './env';
import { classify, describeFailure } from './errors';
import { makeFinding, type Finding } from './finding';
import { stepSignal } from './signal';
import { AlertStore, type StoreOp } from './store';
import { formatAlert } from './telegram';

export interface WatchedJob {
  /** The workflow file under `.github/workflows/`. */
  file: string;
  /** How often its schedule fires. A test compares this with the file. */
  everyHours: number;
  /** The age of the last run past which it is late, when not the default. */
  lateAfterHours?: number;
}

export const WATCHED_JOBS: readonly WatchedJob[] = [
  // Daily, and tighter than the rest: a day without it is a day unwatched.
  { file: 'backup-ledger.yml', everyHours: 24, lateAfterHours: 30 },
  { file: 'cert-watch.yml', everyHours: 24 },
  { file: 'launch-check.yml', everyHours: 24 },
  { file: 'wave-nightly.yml', everyHours: 8 },
  { file: 'served-build.yml', everyHours: 6 },
  { file: 'deploy-lag.yml', everyHours: 1 },
  { file: 'ingest-health.yml', everyHours: 0.25 },
];

/** Scheduled jobs deliberately not looked at, each with why. */
export const UNWATCHED_JOBS: Record<string, string> = {
  'chain-checker.yml': 'switched off by hand for now; move it to WATCHED_JOBS when it is switched on',
};

/** Twice the job's own interval plus six hours, unless it states its own. */
export function lateAfterHours(job: WatchedJob): number {
  return job.lateAfterHours ?? 2 * job.everyHours + 6;
}

/** The codes this pass raises. The mesh tick must not forget their records. */
export const JOB_ALERT_CODES = ['job-not-running', 'job-watch-unreadable'] as const;

/** Hourly readings in a row without an answer: the seventh is six hours on. */
const UNREADABLE_WINDOW = 7;
const UNREADABLE_SIGNAL = 'jobs-unreadable';

const API = 'https://api.github.com/repos/vaipakam/vaipakam/actions/workflows';
const REQUEST_TIMEOUT_MS = 10_000;

/** One public read, without a token. Throws on anything but a JSON answer. */
async function read(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'vaipakam-mesh-watcher',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Each workflow's state by file name, or `null` when the list is unreadable. */
async function readStates(): Promise<Map<string, string> | null> {
  try {
    const body = (await read(`${API}?per_page=100`)) as {
      workflows?: { path?: unknown; state?: unknown }[];
    };
    if (!Array.isArray(body.workflows)) return null;
    return new Map(
      body.workflows.map((w) => [String(w.path).split('/').pop()!, String(w.state)]),
    );
  } catch {
    return null;
  }
}

/**
 * When the job's last completed scheduled run on `main` started: a time,
 * `never` when there is none, or `null` when GitHub did not answer. Runs by
 * hand and on a pull request do not count.
 */
async function readLastRun(file: string): Promise<number | 'never' | null> {
  try {
    const body = (await read(
      `${API}/${file}/runs?event=schedule&branch=main&status=completed&per_page=1`,
    )) as { workflow_runs?: { run_started_at?: unknown }[] };
    if (!Array.isArray(body.workflow_runs)) return null;
    const run = body.workflow_runs[0];
    if (!run) return 'never';
    const at = Date.parse(String(run.run_started_at));
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

export interface JobWatchSummary {
  /** Jobs found not running. */
  notRunning: string[];
  /** Jobs GitHub did not answer for. */
  unreadable: string[];
  delivery: DeliveryReport | null;
  error?: string;
}

const notRunningKey = (file: string) => `job-not-running/${file}:0`;
const UNREADABLE_KEY = 'job-watch-unreadable/github:0';

/**
 * One hourly pass. Never throws: a failure is in the summary, and the
 * scheduled handler ends the run on it.
 */
export async function runJobWatch(env: Env, slot: number): Promise<JobWatchSummary> {
  const summary: JobWatchSummary = { notRunning: [], unreadable: [], delivery: null };
  try {
    const now = Date.now();
    const [states, ...lastRuns] = await Promise.all([
      readStates(),
      ...WATCHED_JOBS.map((job) => readLastRun(job.file)),
    ]);

    const findings: Finding[] = [];
    /** Records of alerts this pass found no longer true. */
    const cleared: string[] = [];
    WATCHED_JOBS.forEach((job, i) => {
      const last = lastRuns[i]!;
      const state = states?.get(job.file);
      // A workflow the list no longer names is not running either.
      const off = states !== null && state !== 'active';
      const late =
        last === 'never' || (last !== null && now - last > lateAfterHours(job) * 3_600_000);
      if (!off && !late) {
        // Only a complete reading says the job is running.
        if (states === null || last === null) summary.unreadable.push(job.file);
        else cleared.push(notRunningKey(job.file));
        return;
      }
      summary.notRunning.push(job.file);
      const lastText =
        last === null
          ? 'unknown (GitHub did not answer)'
          : last === 'never'
            ? 'none found'
            : new Date(last).toISOString();
      findings.push(
        makeFinding({
          code: 'job-not-running',
          variant: job.file,
          severity: 'critical',
          chainId: 0,
          title: 'A scheduled check is not running',
          identity: [off ? 'off' : 'late'],
          detail:
            `${job.file}: ${off ? 'switched off on GitHub' : 'no scheduled run in time'}\n` +
            `Last scheduled run: ${lastText}\n` +
            `It is scheduled every ${job.everyHours} h and counts as late after ${lateAfterHours(job)} h.\n` +
            `Until it runs again, nothing it watches is being looked at.`,
        }),
      );
    });

    const store = new AlertStore(env.DB);
    const writes: StoreOp[] = [];
    const prior = await store.loadStreaks(UNREADABLE_SIGNAL);
    const unreadable = summary.unreadable.length > 0;
    if (prior.ok) {
      const outcome = stepSignal(
        prior.value.get(0) ?? null,
        unreadable ? { state: 'holds', marker: 'github' } : { state: 'clear' },
        UNREADABLE_WINDOW,
        true,
        slot,
      );
      const { transition } = outcome;
      if (transition.action === 'save') {
        writes.push({
          kind: 'saveStreak',
          signal: UNREADABLE_SIGNAL,
          chainId: 0,
          state: transition.state,
          at: Math.floor(now / 1000),
          slot,
        });
      } else if (transition.action === 'clear') {
        writes.push({ kind: 'clearStreak', signal: UNREADABLE_SIGNAL, chainId: 0, slot });
      }
      if (outcome.fire) {
        findings.push(
          makeFinding({
            code: 'job-watch-unreadable',
            variant: 'github',
            severity: 'advisory',
            chainId: 0,
            title: 'The scheduled checks cannot be looked at',
            identity: ['github'],
            detail:
              `GitHub's list of runs could not be read for six hours in a row, ` +
              `so whether these jobs run is unknown:\n${summary.unreadable.join('\n')}`,
          }),
        );
      }
    }
    if (!unreadable) cleared.push(UNREADABLE_KEY);
    if (cleared.length > 0) writes.push({ kind: 'forgetAlerts', keys: cleared });

    summary.delivery = await deliverFindings({
      store,
      telegram: readTelegramTarget(env),
      findings,
      repeatSeconds: readAlertRepeatSeconds(env),
      now: Math.floor(now / 1000),
      dedupAvailable: prior.ok,
      writes,
      probeText: null,
      format: (finding) =>
        formatAlert({
          severity: finding.severity,
          title: finding.title,
          chainLabel: 'n/a',
          detail: finding.detail,
        }),
    });
  } catch (err) {
    summary.error = describeFailure(classify(err, 'scheduled job watch'));
  }
  return summary;
}
