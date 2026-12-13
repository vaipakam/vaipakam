/**
 * The backtest the card asks for before the watch is armed (#4460 part 3):
 * how often the look-alike rule would have fired over the last 90 days.
 *
 *   node backtest.mjs --search-url '<template with {q}>' [--days 90] [--delay-ms 5000] [--own vaipakam.com,...]
 *
 * It searches for the name and every spelling one edit away from it (about
 * 650 searches; search.mjs), passes every name found through the watch's own
 * rule, and counts the registrable domains first seen per day. Over 1 a day
 * means the narrowing rule applies before arming. The search is blind to
 * look-alikes in other alphabets; the 14-day silent run covers those.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countFirstSeen, searchSpellings } from './search.mjs';
import { loadLists, readConfig } from './main.mjs';

function arg(argv, name, def) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
}

async function main(argv) {
  const days = Number(arg(argv, '--days', 90));
  const delayMs = Number(arg(argv, '--delay-ms', 5000));
  const { cfg, errors } = readConfig({
    STATE_DIRECTORY: mkdtempSync(join(tmpdir(), 'cert-backtest-')),
    CERT_WATCH_OWN_DOMAINS: arg(argv, '--own', process.env.CERT_WATCH_OWN_DOMAINS ?? 'vaipakam.com'),
    CERT_WATCH_SEARCH_URL: arg(argv, '--search-url', process.env.CERT_WATCH_SEARCH_URL),
  });
  if (errors.length) throw new Error(errors.join('; '));
  const lists = await loadLists(cfg);
  if (!lists.confusables || !lists.psl) throw new Error('could not fetch the look-alike characters or the public suffix list');
  const ctx = { confusables: lists.confusables, psl: lists.psl, ownDomains: cfg.ownDomains };

  const { rows, failed, searches } = await searchSpellings({
    template: cfg.searchUrl,
    delayMs,
    onProgress: (n, of) => n % 50 === 0 && console.error(`[backtest] ${n}/${of} searches`),
  });
  const { domains, perDay, untimed } = countFirstSeen(rows, ctx, Date.now() - days * 86_400_000);
  for (const [domain, v] of [...domains].sort((a, b) => a[1].t - b[1].t)) {
    console.log(`${new Date(v.t).toISOString().slice(0, 10)}  ${v.step.padEnd(8)}  ${domain}  (${v.name})`);
  }
  const rate = domains.size / days;
  console.log(`\n${searches} searches, ${failed.length} failed; ${domains.size} look-alike domains first seen in ${days} days; ${rate.toFixed(2)} a day; busiest day ${Math.max(0, ...Object.values(perDay))}.`);
  console.log(rate > 1 ? 'Over 1 a day: apply the narrowing rule before arming.' : 'At most 1 a day: no narrowing needed by this count.');
  if (untimed.length) console.log(`${untimed.length} look-alike domain(s) had no logging time in the search and are not counted: ${untimed.join(', ')}`);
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
