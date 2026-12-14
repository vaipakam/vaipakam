/**
 * Asking a public certificate search for the name and every spelling one
 * edit away from it, for the daily run and the backtest (README).
 *
 * The search template's `{q}` is replaced by the URL-encoded pattern; `%` is
 * the search's wildcard (any run of characters, none included). Its answer
 * must be a JSON list of rows with `name_value` (names, one per line),
 * `entry_timestamp` (when the entry was logged) and `serial_number`. A row
 * without a logging time is never dated by the certificate's validity
 * instead: it is counted as untimed and reported. The search matches letters
 * as written, so it is blind to look-alikes in other alphabets.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { BRAND, matchName } from './match.mjs';

/**
 * The search patterns, few by using the wildcard (the card's "queries stay
 * few"): the name itself anywhere; per letter, the letter replaced by a
 * wildcard (that letter dropped or changed); per gap between letters, a
 * wildcard put in (a letter added); and each pair of neighbours swapped.
 * Every spelling one edit away matches at least one (search.test.mjs); the
 * wildcards also let through many other names, which the rule then drops.
 */
export function searchPatterns(word = BRAND) {
  const out = new Set([`%${word}%`]);
  for (let i = 0; i < word.length; i++) out.add(`%${word.slice(0, i)}%${word.slice(i + 1)}%`);
  for (let i = 1; i < word.length; i++) out.add(`%${word.slice(0, i)}%${word.slice(i)}%`);
  for (let i = 0; i < word.length - 1; i++) out.add(`%${word.slice(0, i)}${word[i + 1]}${word[i]}${word.slice(i + 2)}%`);
  return [...new Set([...out].map((p) => p.replace(/%+/g, '%')))];
}

/** Whether `text` matches a search pattern (`%` any run, the rest as written). */
export function patternMatches(pattern, text) {
  const re = new RegExp(`^${pattern.split('%').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(text);
}

/**
 * When a row's entry was logged, or NaN when the search did not say; a time
 * without a zone is UTC, as the searches write it.
 */
export function rowTime(row) {
  if (row.entry_timestamp === undefined || row.entry_timestamp === null || row.entry_timestamp === '') return NaN;
  const raw = String(row.entry_timestamp);
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}Z`);
}

/**
 * The first sighting of each matching registrable domain at or after
 * `sinceMs`, how many were first seen each day, and the matching domains on
 * rows with no logging time (`untimed`), which cannot be placed in the
 * window either way.
 *
 * With `firstEver` (the backtest), a domain counts only when its earliest
 * row of all is in the window, so an old look-alike's renewal is not counted
 * as new. Without it (the daily run), any sighting in the window counts, and
 * the run's record of what it told keeps a domain from being told twice.
 */
export function countFirstSeen(rows, ctx, sinceMs, { firstEver = false } = {}) {
  const first = new Map();
  const untimed = new Set();
  for (const row of rows) {
    const t = rowTime(row);
    if (!firstEver && Number.isFinite(t) && t < sinceMs) continue;
    for (const name of String(row.name_value ?? '').split('\n')) {
      const m = matchName(name, ctx);
      if (!m) continue;
      if (!Number.isFinite(t)) {
        untimed.add(m.domain);
        continue;
      }
      const prev = first.get(m.domain);
      if (prev === undefined || t < prev.t) first.set(m.domain, { t, step: m.step, name: m.name });
    }
  }
  if (firstEver) for (const [d, v] of first) if (v.t < sinceMs) first.delete(d);
  const perDay = {};
  for (const { t } of first.values()) {
    const d = new Date(t).toISOString().slice(0, 10);
    perDay[d] = (perDay[d] ?? 0) + 1;
  }
  for (const d of first.keys()) untimed.delete(d);
  return { domains: first, perDay, untimed: [...untimed] };
}

/** How often one search is asked before it counts as failed, and the wait between. */
export const SEARCH_ATTEMPTS = 3;
export const RETRY_WAIT_MS = 30_000;
/** The longest one request may take. */
export const REQUEST_TIMEOUT_MS = 180_000;

/**
 * Every pattern's search, one at a time with a pause between, so the search
 * is never pressed. A search that fails is asked again after a wait, up to
 * SEARCH_ATTEMPTS times; one that still fails is reported, never taken as
 * "nothing found". Nothing is asked after `deadlineMs` (an absolute time),
 * and no request runs past it: a search not finished by then is reported as
 * failed, and what earlier searches found is still returned.
 */
export async function searchPatternsAll({ template, patterns = searchPatterns(), delayMs = 5000, retryWaitMs = RETRY_WAIT_MS, deadlineMs = Infinity, clock = Date.now, fetchImpl = fetch }) {
  if (!template || !template.includes('{q}')) throw new Error('the search URL must be a template containing {q}');
  const rows = [];
  const failed = [];
  for (const [i, p] of patterns.entries()) {
    const url = template.replace('{q}', encodeURIComponent(p));
    let error = null;
    for (let attempt = 1; attempt <= SEARCH_ATTEMPTS; attempt++) {
      const left = deadlineMs - clock();
      if (left <= 0) {
        error ??= 'not reached before the time limit';
        break;
      }
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, left)) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        if (!Array.isArray(body)) throw new Error('answer is not a list');
        // One by one: spreading a large answer into push() overruns the
        // argument limit and would fail the search every run.
        for (const row of body) rows.push(row);
        error = null;
        break;
      } catch (e) {
        error = e.message;
        if (attempt < SEARCH_ATTEMPTS && retryWaitMs && deadlineMs - clock() > retryWaitMs) await sleep(retryWaitMs);
      }
    }
    if (error) failed.push(`${p}: ${error}`);
    if (delayMs && i < patterns.length - 1 && deadlineMs - clock() > delayMs) await sleep(delayMs);
  }
  return { rows, failed, searches: patterns.length };
}
