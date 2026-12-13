/**
 * Asking a public certificate search for the name and every spelling one
 * edit away from it, for the backtest before arming and the daily
 * cross-check (README §4, §5).
 *
 * The search template's `{q}` is replaced by the URL-encoded pattern
 * `%<spelling>%` (`%` the search's wildcard); its answer must be a JSON list
 * of rows with `name_value` (names, one per line) and `entry_timestamp` (when
 * the entry was logged). A row without it is never dated by the
 * certificate's validity instead: it is counted as untimed and reported.
 * The search matches letters as written, so it is blind to
 * look-alikes in other alphabets.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { BRAND, matchName } from './match.mjs';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789-';

/** The brand and every spelling one edit away from it. */
export function oneEditSpellings(word = BRAND) {
  const out = new Set([word]);
  for (let i = 0; i <= word.length; i++) {
    for (const c of ALPHABET) out.add(word.slice(0, i) + c + word.slice(i));
    if (i < word.length) {
      out.add(word.slice(0, i) + word.slice(i + 1));
      for (const c of ALPHABET) out.add(word.slice(0, i) + c + word.slice(i + 1));
    }
    if (i < word.length - 1) out.add(word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2));
  }
  // A spelling starting or ending in a hyphen is no DNS label.
  return [...out].filter((s) => s.length > 1 && !s.startsWith('-') && !s.endsWith('-'));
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
 */
export function countFirstSeen(rows, ctx, sinceMs) {
  const first = new Map();
  const untimed = new Set();
  for (const row of rows) {
    const t = rowTime(row);
    if (Number.isFinite(t) && t < sinceMs) continue;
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
  const perDay = {};
  for (const { t } of first.values()) {
    const d = new Date(t).toISOString().slice(0, 10);
    perDay[d] = (perDay[d] ?? 0) + 1;
  }
  for (const d of first.keys()) untimed.delete(d);
  return { domains: first, perDay, untimed: [...untimed] };
}

/**
 * Every spelling's search, one at a time with a pause between, so the
 * search is never pressed. A failed search is reported, never retried
 * silently or taken as "nothing found".
 */
export async function searchSpellings({ template, spellings = oneEditSpellings(), delayMs = 5000, fetchImpl = fetch, onProgress = () => {} }) {
  if (!template || !template.includes('{q}')) throw new Error('the search URL must be a template containing {q}');
  const rows = [];
  const failed = [];
  for (const [i, s] of spellings.entries()) {
    const url = template.replace('{q}', encodeURIComponent(`%${s}%`));
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body)) throw new Error('answer is not a list');
      rows.push(...body);
    } catch (e) {
      failed.push(`${s}: ${e.message}`);
    }
    onProgress(i + 1, spellings.length);
    if (delayMs && i < spellings.length - 1) await sleep(delayMs);
  }
  return { rows, failed, searches: spellings.length };
}
