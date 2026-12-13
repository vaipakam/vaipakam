/**
 * The backtest the card asks for before the watch is armed (#4460 part 3):
 * how often the look-alike rule would have fired over the last 90 days.
 *
 *   node backtest.mjs --search-url '<template with {q}>' [--days 90] [--delay-ms 5000] [--own vaipakam.com,...]
 *
 * It asks a public certificate search for the name and for every spelling
 * one edit away from it (one letter added, removed, changed or two
 * neighbours swapped: about 650 searches), passes every name found through
 * the watch's own rule, and counts the registrable domains first seen per
 * day. Over 1 a day means the narrowing rule applies before arming.
 *
 * The search template's `{q}` is replaced by the URL-encoded pattern
 * `%<spelling>%` (`%` the search's wildcard); its answer must be a JSON list
 * of rows with `name_value` (names, one per line) and `entry_timestamp` or
 * `not_before`. The search matches letters as written, so it is blind to
 * look-alikes in other alphabets; the 14-day silent run of the watch itself
 * covers those (README §4).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { BRAND, matchName } from './match.mjs';
import { loadLists, readConfig } from './main.mjs';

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
 * Counts the first sighting of each matching registrable domain per day.
 * `rows` are the search's rows, `ctx` the rule's context.
 */
export function countFirstSeen(rows, ctx, sinceMs) {
  const first = new Map();
  for (const row of rows) {
    // A time without a zone is UTC, as the searches write it.
    const raw = String(row.entry_timestamp ?? row.not_before ?? '');
    const t = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}Z`);
    if (!Number.isFinite(t) || t < sinceMs) continue;
    for (const name of String(row.name_value ?? '').split('\n')) {
      const m = matchName(name, ctx);
      if (!m) continue;
      const prev = first.get(m.domain);
      if (prev === undefined || t < prev.t) first.set(m.domain, { t, step: m.step, name: m.name });
    }
  }
  const perDay = {};
  for (const { t } of first.values()) {
    const d = new Date(t).toISOString().slice(0, 10);
    perDay[d] = (perDay[d] ?? 0) + 1;
  }
  return { domains: first, perDay };
}

function arg(argv, name, def) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
}

async function main(argv) {
  const template = arg(argv, '--search-url', process.env.CERT_WATCH_SEARCH_URL);
  if (!template || !template.includes('{q}')) throw new Error('--search-url must be a URL template containing {q}');
  const days = Number(arg(argv, '--days', 90));
  const delayMs = Number(arg(argv, '--delay-ms', 5000));
  const own = arg(argv, '--own', process.env.CERT_WATCH_OWN_DOMAINS ?? 'vaipakam.com');
  const { cfg, errors } = readConfig({ STATE_DIRECTORY: mkdtempSync(join(tmpdir(), 'cert-backtest-')), CERT_WATCH_OWN_DOMAINS: own });
  if (errors.length) throw new Error(errors.join('; '));
  const lists = await loadLists(cfg);
  if (!lists.confusables || !lists.psl) throw new Error('could not fetch the look-alike characters or the public suffix list');
  const ctx = { confusables: lists.confusables, psl: lists.psl, ownDomains: cfg.ownDomains };

  const spellings = oneEditSpellings();
  const rows = [];
  const failed = [];
  for (const [i, s] of spellings.entries()) {
    const url = template.replace('{q}', encodeURIComponent(`%${s}%`));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (Array.isArray(body)) rows.push(...body);
    } catch (e) {
      failed.push(`${s}: ${e.message}`);
    }
    if ((i + 1) % 50 === 0) console.error(`[backtest] ${i + 1}/${spellings.length} searches`);
    await sleep(delayMs);
  }

  const since = Date.now() - days * 86_400_000;
  const { domains, perDay } = countFirstSeen(rows, ctx, since);
  for (const [domain, v] of [...domains].sort((a, b) => a[1].t - b[1].t)) {
    console.log(`${new Date(v.t).toISOString().slice(0, 10)}  ${v.step.padEnd(8)}  ${domain}  (${v.name})`);
  }
  const total = domains.size;
  const rate = total / days;
  console.log(`\n${spellings.length} searches, ${failed.length} failed; ${total} look-alike domains first seen in ${days} days; ${rate.toFixed(2)} a day; busiest day ${Math.max(0, ...Object.values(perDay))}.`);
  console.log(rate > 1 ? 'Over 1 a day: apply the narrowing rule before arming.' : 'At most 1 a day: no narrowing needed by this count.');
  for (const f of failed) console.log(`failed search: ${f}`);
  return failed.length ? 1 : 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`[backtest] ${e.message}`);
      process.exit(2);
    },
  );
}
