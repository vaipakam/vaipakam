/**
 * The command-line options every job script shares, read one way.
 *
 *   --model <id>        a model from the price table (the script's default otherwise)
 *   --effort <level>    low | medium | high (default low)
 *   --batch             send through the Message Batches API (half price, slower)
 *   --budget-usd <n>    the run's spend cap in dollars
 *                       (default: CLAUDE_JOBS_BUDGET_USD, else 5)
 *   --spend-log <file>  the run's JSON-lines spend log
 *                       (default: CLAUDE_JOBS_SPEND_LOG, else none)
 *
 * A script lists these among the flags it accepts, so an unknown flag is
 * still refused there.
 */
import path from 'node:path';
import { profileFor } from './pricing.ts';
import type { Effort } from './run.ts';

export interface JobCliOptions {
  readonly model: string;
  readonly effort: Effort;
  readonly batch: boolean;
  readonly capUsd: number;
  readonly logFile?: string;
}

export const JOB_VALUE_FLAGS = ['--model', '--effort', '--budget-usd', '--spend-log'] as const;
export const JOB_BOOLEAN_FLAGS = ['--batch'] as const;

const DEFAULT_CAP_USD = 5;

export function jobOptionsFromArgs(
  argv: readonly string[],
  defaults: { model: string },
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = env.INIT_CWD ?? process.cwd(),
): JobCliOptions {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i === -1) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value.`);
    return v;
  };
  const model = value('--model') ?? defaults.model;
  profileFor(model); // refuses an unpriced model before any work
  const effort = (value('--effort') ?? 'low') as Effort;
  if (!['low', 'medium', 'high'].includes(effort)) {
    throw new Error(`--effort must be low, medium or high, got "${effort}".`);
  }
  const capText = value('--budget-usd') ?? env.CLAUDE_JOBS_BUDGET_USD ?? String(DEFAULT_CAP_USD);
  const capUsd = Number(capText);
  if (!Number.isFinite(capUsd) || capUsd <= 0) {
    throw new Error(`The spend cap must be a positive number of dollars, got "${capText}".`);
  }
  const log = value('--spend-log') ?? env.CLAUDE_JOBS_SPEND_LOG;
  return {
    model,
    effort,
    batch: argv.includes('--batch'),
    capUsd,
    logFile: log ? path.resolve(cwd, log) : undefined,
  };
}
