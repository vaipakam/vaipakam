/**
 * The last published status (#4430): what the twice-running rule and every
 * carried difference depend on. It is either read whole or the run stops.
 * "Nothing before this run" is a fact the workflow establishes (the status
 * branch does not exist) and states by handing over an empty folder; a folder
 * that is absent, or holds part of a status, is a read that failed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { StatedFailure } from '@vaipakam/lib/nodeRpc';
import type { ChainStatus } from '../src/run';

function readJson(dir: string, name: string): Record<string, unknown> {
  const path = join(dir, name);
  if (!existsSync(path)) throw new StatedFailure(`the previous status has no ${name}`);
  try {
    const v: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (v && typeof v === 'object') return v as Record<string, unknown>;
  } catch {
    /* said below */
  }
  throw new StatedFailure(`the previous status's ${name} cannot be read`);
}

/** Every chain's last status, by chain id; empty only on a first run. */
export function readPrevious(dir: string): Map<number, ChainStatus> {
  const out = new Map<number, ChainStatus>();
  if (!existsSync(dir)) throw new StatedFailure('the previous status was not fetched');
  if (readdirSync(dir).filter((n) => n !== '.git').length === 0) return out;
  const chains = readJson(dir, 'summary.json').chains;
  if (!Array.isArray(chains)) throw new StatedFailure("the previous status's summary.json names no chains");
  for (const id of chains) {
    const s = readJson(dir, `${Number(id)}.json`);
    for (const list of ['findings', 'confirmed', 'activityRecheck', 'autoLendPairs']) {
      if (!Array.isArray(s[list])) throw new StatedFailure(`the previous status's ${Number(id)}.json has no ${list}`);
    }
    // Each row to read again names the difference it carries.
    if (!(s.activityRecheck as unknown[]).every((r) => typeof (r as { key?: unknown } | null)?.key === 'string')) {
      throw new StatedFailure(`the previous status's ${Number(id)}.json lists an activity row to read again without its key`);
    }
    out.set(Number(id), s as unknown as ChainStatus);
  }
  return out;
}
