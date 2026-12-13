/**
 * The backtest the card asks for before the watch is armed (#4460 part 3):
 * how often the look-alike rule would have fired over the last 90 days,
 * with the daily run's own searches and rule.
 *
 *   node backtest.mjs --search-url '<template with {q}>' [--days 90] [--delay-ms 5000] [--own vaipakam.com,...] [--narrow]
 *
 * Run it by hand, not in a workflow: it prints the domains it finds, and a
 * workflow's log is public. Over 1 new domain a day means the narrowing rule
 * (--narrow, CERT_WATCH_NARROW=1) applies before arming. The search matches
 * letters as written, so it is blind to look-alikes in other alphabets.
 */
import { fileURLToPath } from 'node:url';
import { countFirstSeen, searchPatternsAll } from './search.mjs';
import { loadLists, readConfig } from './config.mjs';

function arg(argv, name, def) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
}

async function main(argv) {
  const days = Number(arg(argv, '--days', 90));
  const delayMs = Number(arg(argv, '--delay-ms', 5000));
  const { cfg, errors } = readConfig({
    CERT_WATCH_STATE_FILE: '(not used by the backtest)',
    TG_OPS_BOT_TOKEN: '(not used by the backtest)',
    TG_OPS_CHAT_ID: '(not used by the backtest)',
    CERT_WATCH_OWN_DOMAINS: arg(argv, '--own', process.env.CERT_WATCH_OWN_DOMAINS ?? 'vaipakam.com'),
    CERT_WATCH_SEARCH_URL: arg(argv, '--search-url', process.env.CERT_WATCH_SEARCH_URL),
    CERT_WATCH_NARROW: argv.includes('--narrow') ? '1' : process.env.CERT_WATCH_NARROW,
  });
  if (errors.length) throw new Error(errors.join('; '));
  const lists = await loadLists(cfg);
  const ctx = { confusables: lists.confusables, psl: lists.psl, ownDomains: cfg.ownDomains, narrow: cfg.narrow };

  const { rows, failed, searches } = await searchPatternsAll({ template: cfg.searchUrl, delayMs });
  const { domains, perDay, untimed } = countFirstSeen(rows, ctx, Date.now() - days * 86_400_000, { firstEver: true });
  for (const [domain, v] of [...domains].sort((a, b) => a[1].t - b[1].t)) {
    console.log(`${new Date(v.t).toISOString().slice(0, 10)}  ${v.step.padEnd(8)}  ${domain}  (${v.name})`);
  }
  const rate = domains.size / days;
  console.log(`\n${searches} searches, ${failed.length} failed; ${rows.length} rows; ${domains.size} look-alike domains first seen in ${days} days${cfg.narrow ? ' (narrowed)' : ''}; ${rate.toFixed(2)} a day; busiest day ${Math.max(0, ...Object.values(perDay))}.`);
  console.log(rate > 1 ? 'Over 1 a day: apply the narrowing rule before arming.' : 'At most 1 a day: no narrowing needed by this count.');
  if (untimed.length) console.log(`${untimed.length} look-alike domain(s) had no logging time in the search and are not counted: ${untimed.join(', ')}`);
  for (const f of failed) console.log(`failed search: ${f}`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`[backtest] ${e.message}`);
      process.exit(2);
    },
  );
}
