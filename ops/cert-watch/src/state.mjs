/**
 * The watch's own record, one JSON file in its state folder: each log's
 * position, which registrable domains it has already reported, its daily
 * counts and when its lists were last refreshed. Written whole to a new file
 * and renamed over the old one, so a crash leaves the last good record.
 */
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const FILE = 'state.json';
const KEEP_DAYS = 120;

export function emptyState() {
  return {
    version: 1,
    startedAt: null,
    logs: {},
    seen: {},
    days: {},
    lists: { refreshedAt: null, staleAlertedAt: null, skipMissingAlertedAt: null },
    crossCheck: { lastRunAt: null },
    outbox: [],
  };
}

export function loadState(dir) {
  const path = join(dir, FILE);
  if (!existsSync(path)) return emptyState();
  const s = JSON.parse(readFileSync(path, 'utf8'));
  if (s?.version !== 1) throw new Error(`state file ${path} has an unknown version: refusing to run over it`);
  return { ...emptyState(), ...s };
}

export function saveState(dir, state) {
  const days = Object.keys(state.days).sort();
  for (const d of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete state.days[d];
  const path = join(dir, FILE);
  writeFileSync(`${path}.tmp`, JSON.stringify(state));
  renameSync(`${path}.tmp`, path);
}

/** The counts row for the UTC day of `now`. */
export function day(state, now) {
  const key = new Date(now).toISOString().slice(0, 10);
  state.days[key] ??= { entries: 0, skipped: 0, findings: 0, repeats: 0 };
  return state.days[key];
}

/** A cached copy of a fetched list, so a failed refresh keeps the last good one. */
export function readCache(dir, name) {
  const path = join(dir, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

export function writeCache(dir, name, text) {
  const path = join(dir, name);
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}
