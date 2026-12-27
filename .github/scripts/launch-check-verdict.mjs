#!/usr/bin/env node
// launch-check-verdict.mjs — turn one chain's LaunchCheck.s.sol output into
// the alert path's verdict (#3824).
//
// The forge script prints only `LAUNCH_CHECK_*` lines for the workflow. Every
// line of FORMAT below must be there exactly once: a part that was not read
// must never look like a part with nothing wrong. Both files come from one
// checkout, so there is no older format to accept.
//   LAUNCH_CHECK_FORMAT=<n>   (the script's OUTPUT_FORMAT)
//   LAUNCH_CHECK_ROWS=<how many row lines were printed; never 0>
//   LAUNCH_CHECK_ROW=<row>: expected <state>, observed <state>|ok|differs
//   LAUNCH_CHECK_TOPOLOGY=pass|differences|unknown|not recorded
//   LAUNCH_CHECK_PAUSES=read|unknown
//   LAUNCH_CHECK_PAUSED=<asset address>   (one per asset paused now)
//   LAUNCH_CHECK_PRICE_SOURCES=<counts>|ok|differs|unknown   (#3937)
//   LAUNCH_CHECK_PRICE_FIGURES=<counts>|ok|differs|unknown   (decimals, the
//     sequencer's state, cross-check readings; also in the run's summary)
//   LAUNCH_CHECK_FLASH=<fee bounds; probe counts>|ok|differs|unknown   (#3937)
//   LAUNCH_CHECK_GRACE=<grace read back; row counts>|ok|differs|unknown   (#4423)
//   LAUNCH_CHECK_BASKET_TIER=<basket lowest tier read back>|ok|differs|unknown   (#4829)
//   LAUNCH_CHECK_NETWORK=<open|closing|closed>: <what was read>|ok|differs|unknown
//   LAUNCH_CHECK_ADDRESS_PLAN=<counts>|ok|differs|unknown   (#4365)
//   LAUNCH_CHECK_TOKEN_IDS=<what was read>|ok|differs|unknown   (#4365)
//   LAUNCH_CHECK_TIER=<asset>: measured <m>, confidence <c>, effective <e>
//   LAUNCH_CHECK_TIERS=read|unknown   (#4083: a report for the run's summary,
//     never a problem: every asset starts at no confidence on a fresh deploy)
//   LAUNCH_CHECK_VERDICT=pass|differences|unknown
// This file reads them and nothing else, so the issue names only rows and
// states (design ruling: no finding detail in the issue).
//
// It also compares the paused assets with the open entries of the public
// pause log, docs/ops/AssetPauseLog.md (#3880): an entry opens with a
// `<!-- pause network=<folder> asset=<address> -->` marker and closes with a
// matching `<!-- lift ... -->` marker below it. An asset paused on the chain
// with no open entry, or an open entry for an asset the chain does not
// pause, is a difference that names only the network and the asset, and so
// is an open second-reason entry with no stated discrepancy (the reading,
// what it disagrees with, and the block or transaction). The
// forge script cannot read the log (forge reads only deployments/, script/
// and out/), so its own verdict covers the rows, the topology and the
// network's wind-down state (#3858), and this
// comparison is added here.
//
// Exit 0 with no outputs: the chain agrees with the list. Exit 1 with
// `problems` and `keys` outputs: it differs, or a part could not be read
// (unknown is never a pass). Exit 2 with no outputs: the log is not one whole
// output of this format, so the run itself broke; the alert path then reports the
// check as not running, state unknown.
//
// Usage: node launch-check-verdict.mjs <log> <chain slug> [<pause log>]
//        node launch-check-verdict.mjs --selftest
// The pause log defaults to docs/ops/AssetPauseLog.md beside this checkout;
// a missing file has no open entries.

import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

/** The script's OUTPUT_FORMAT this file reads. Raise both together. */
export const FORMAT = 2;

/** Every `LAUNCH_CHECK_<name>=<text>|<status>` line, the words its problem
 *  opens with and its stable key. A key holds the status and never a count,
 *  so tomorrow's same difference is the same issue. */
const PARTS = [
  {
    name: 'NETWORK',
    title: 'network',
    // The state and what failed, never a count or a day, so a closed network
    // with one more open loan tomorrow is the same issue.
    key: ({ text }) => {
      const state = text.split(':')[0];
      return `network:${state}:${text.slice(state.length + 1).trim().replace(/ \d+$/, '')}`;
    },
  },
  { name: 'PRICE_SOURCES', title: 'price sources', key: ({ status }) => `price-sources:${status}` },
  { name: 'PRICE_FIGURES', title: 'price figures', key: ({ status }) => `price-figures:${status}` },
  { name: 'FLASH', title: 'flash lending', key: ({ status }) => `flash:${status}` },
  { name: 'GRACE', title: 'grace schedule', key: ({ status }) => `grace:${status}` },
  { name: 'BASKET_TIER', title: 'basket lowest tier', key: ({ status }) => `basket-tier:${status}` },
  { name: 'ADDRESS_PLAN', title: 'same addresses', key: ({ status }) => `address-plan:${status}` },
  { name: 'TOKEN_IDS', title: 'position token ids', key: ({ status }) => `token-ids:${status}` },
];

/** The lines that carry one word and no status. */
const WORDS = {
  FORMAT: /^\d+$/,
  ROWS: /^\d+$/,
  TOPOLOGY: /^(pass|differences|unknown|not recorded)$/,
  PAUSES: /^(read|unknown)$/,
  TIERS: /^(read|unknown)$/,
  VERDICT: /^(pass|differences|unknown)$/,
};

/** The one reading of the pause log: the current entry of each asset on
 *  network `slug`, keyed by asset in lower case. Markers are taken in file
 *  order. A pause opens an entry (a second one for the same asset replaces
 *  it), a lift removes it, so an entry already lifted is never judged. An
 *  entry's text runs to the next marker, whatever network that is for. */
export function currentPauses(logText, slug) {
  const marks = [...logText.matchAll(/<!--\s*(pause|lift)\s+network=([a-z0-9-]+)\s+asset=(0x[0-9a-fA-F]{40})\s*-->/g)];
  const current = new Map();
  marks.forEach((m, i) => {
    if (m[2] !== slug) return;
    const asset = m[3].toLowerCase();
    if (m[1] === 'lift') current.delete(asset);
    else current.set(asset, logText.slice(m.index, marks[i + 1]?.index ?? logText.length).split(/\r?\n/));
  });
  return current;
}

/** The value of an entry's `- <label>:` line, or '' when there is none, it is
 *  empty or it still holds the template's `<...>`. One line at a time: the
 *  next line is never this one's value. */
function field(lines, label) {
  for (const line of lines) {
    const m = /^- ([^:]+):(.*)$/.exec(line);
    if (!m || m[1].replace(/\s*\(reason 2 only\)$/, '') !== label) continue;
    const value = m[2].trim();
    return value.startsWith('<') ? '' : value;
  }
  return '';
}

/** Whether an entry gives the second reason without stating its discrepancy
 *  (#3880): such an entry must fill all three lines. */
function undisclosed(lines) {
  return /^2\b/.test(field(lines, 'Reason')) && ['Reading', 'Disagrees with', 'Shown by'].some((l) => field(lines, l) === '');
}

/** The run's lines, or null when it is not one whole output of FORMAT. */
export function parse(log) {
  const words = {};
  const parts = {};
  const rows = [];
  const paused = new Set();
  const tiers = [];
  for (const raw of log.split(/\r?\n/)) {
    const m = /^LAUNCH_CHECK_([A-Z_]+)=(.*)$/.exec(raw.trim());
    if (!m) continue;
    const [, name, value] = m;
    if (name === 'ROW') {
      const r = /^(.*)\|(ok|differs)$/.exec(value);
      if (!r) return null;
      rows.push({ text: r[1], ok: r[2] === 'ok' });
    } else if (name === 'PAUSED') {
      if (!/^0x[0-9a-fA-F]{40}$/.test(value)) return null;
      paused.add(value.toLowerCase());
    } else if (name === 'TIER') {
      const t = /^(0x[0-9a-fA-F]{40}): (measured [0-3], confidence [0-3], effective [0-3])$/.exec(value);
      if (!t) return null;
      tiers.push(`${t[1].toLowerCase()}: ${t[2]}`);
    } else if (Object.hasOwn(WORDS, name)) {
      if (Object.hasOwn(words, name) || !WORDS[name].test(value)) return null;
      words[name] = value;
    } else if (PARTS.some((p) => p.name === name)) {
      const r = /^(.+)\|(ok|differs|unknown)$/.exec(value);
      if (Object.hasOwn(parts, name) || !r) return null;
      parts[name] = { text: r[1], status: r[2] };
    } else {
      return null; // a line this format does not know
    }
  }
  if (Object.keys(WORDS).some((n) => !Object.hasOwn(words, n))) return null;
  if (PARTS.some((p) => !Object.hasOwn(parts, p.name))) return null;
  if (Number(words.FORMAT) !== FORMAT || rows.length === 0 || Number(words.ROWS) !== rows.length) return null;
  if (words.PAUSES === 'unknown' && paused.size !== 0) return null;
  return { words, parts, rows, paused, tiers };
}

export function judge(log, pauseLogText = '', slug = '') {
  const broken = { broken: true, problems: [] };
  const run = parse(log);
  if (run === null) return broken;
  const { words, parts, rows, paused } = run;
  const problems = [];
  for (const r of rows) {
    if (r.ok) continue;
    const id = r.text.split(':')[0];
    const observed = (/observed (.*)$/.exec(r.text) || [])[1] || 'unknown';
    problems.push({ text: `launch list — ${r.text}`, key: `row:${id}:${observed}` });
  }
  if (words.TOPOLOGY === 'differences' || words.TOPOLOGY === 'unknown') {
    problems.push({ text: `governance topology — ${words.TOPOLOGY}`, key: `topology:${words.TOPOLOGY}` });
  }
  for (const p of PARTS) {
    const part = parts[p.name];
    if (part.status !== 'ok') problems.push({ text: `${p.title} — ${part.text}`, key: p.key(part) });
  }
  // The script's own verdict and the lines must agree: a pass with a
  // difference listed (or the reverse) is a broken run, not a pass.
  if ((words.VERDICT === 'pass') !== (problems.length === 0)) return broken;
  let combined = words.VERDICT;
  if (words.PAUSES === 'unknown') {
    problems.push({ text: 'paused assets — unknown', key: 'pauses:unknown' });
    if (combined === 'pass') combined = 'unknown';
  } else {
    const open = currentPauses(pauseLogText, slug);
    for (const a of [...paused].sort()) {
      if (open.has(a)) continue;
      problems.push({ text: `paused assets — ${a} is paused on ${slug} with no open entry in the pause log`, key: `pause:${a}:unlogged` });
      combined = 'differences';
    }
    for (const [a, lines] of [...open].sort()) {
      if (undisclosed(lines)) {
        problems.push({ text: `paused assets — the pause log's entry for ${a} on ${slug} gives the second reason with no stated discrepancy`, key: `pause:${a}:no-discrepancy` });
        combined = 'differences';
      }
      if (!paused.has(a)) {
        problems.push({ text: `paused assets — the pause log has an open entry for ${a} on ${slug}, but the asset is not paused`, key: `pause:${a}:not-paused` });
        combined = 'differences';
      }
    }
  }
  // The liquidity tiers are reported, never judged (#4083, PRC-529).
  const tiers = words.TIERS === 'read' ? run.tiers : ['not read'];
  return { broken: false, verdict: combined, problems, network: parts.NETWORK.text, figures: parts.PRICE_FIGURES.text, tiers };
}

function selftest() {
  let failed = 0;
  const ok = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
  // One whole output. A test changes named lines (null drops one), so every
  // other line stays as the script prints it.
  const lines = {
    FORMAT: '2',
    ROW: 'flash-lending: expected on, observed on|ok',
    ROWS: '1',
    TOPOLOGY: 'not recorded',
    NETWORK: 'open: closing switch not routed|ok',
    PRICE_SOURCES: '2 assets read, 0 with a source that does not take part|ok',
    PRICE_FIGURES: 'decimals of 4 feeds: 0 differ, 0 unread|ok',
    FLASH: 'not expected on|ok',
    GRACE: 'grace 1d 21600s; 6 rows, 0 differ|ok',
    BASKET_TIER: 'basket lowest tier 1 (holds)|ok',
    ADDRESS_PLAN: '7 rows: 7 hold, 0 differ, 0 unknown|ok',
    TOKEN_IDS: 'base 845320000000000 (holds)|ok',
    PAUSES: 'read',
    TIERS: 'read',
    VERDICT: 'pass',
  };
  const output = (change = {}, extra = []) =>
    [...Object.entries({ ...lines, ...change }).filter(([, v]) => v !== null).map(([k, v]) => `  LAUNCH_CHECK_${k}=${v}`), ...extra].join('\n');
  const run = (change, extra, log = '', slug = 'base-sepolia') => judge(output(change, extra), log, slug);

  ok(!run().broken && run().problems.length === 0 && run().verdict === 'pass', 'a whole output that agrees passes');
  for (const name of Object.keys(lines)) {
    ok(run({ [name]: null }).broken, `an output without its ${name} line is refused`);
    if (name !== 'ROW') ok(judge(`${output()}\nLAUNCH_CHECK_${name}=${lines[name]}`).broken, `a second ${name} line is refused`);
  }
  ok(run({ ROW: null, ROWS: '0' }).broken, 'an output that compared no row is refused');
  ok(run({ ROWS: '2' }).broken, 'fewer rows than the script counted is refused');
  ok(judge(`${output()}\nLAUNCH_CHECK_ROW=other: expected on, observed on|ok`).broken, 'more rows than the script counted is refused');
  ok(run({ FORMAT: '1' }).broken && run({ FORMAT: '3' }).broken, 'another format is refused');
  ok(run({}, ['LAUNCH_CHECK_SOMETHING=new|ok']).broken, 'a line this format does not know is refused');
  ok(run({ GRACE: '|ok' }).broken, 'a part with no text is refused');
  const old = ['TOPOLOGY', 'PAUSES', 'NETWORK', 'PRICE_SOURCES', 'FLASH', 'VERDICT'].map((k) => `LAUNCH_CHECK_${k}=${lines[k]}`).join('\n');
  ok(judge(old).broken, 'the six core lines alone are refused');

  const d = run({ ROW: 'backstop: expected off, observed unknown|differs', VERDICT: 'unknown' }, ['  detail: never read']);
  ok(d.problems.length === 1 && d.problems[0].key === 'row:backstop:unknown', 'an unknown row is a problem');
  ok(!d.problems[0].text.includes('never read'), 'a detail line never reaches the issue');
  ok(run({ TOPOLOGY: 'differences', VERDICT: 'differences' }).problems[0].key === 'topology:differences', 'a topology difference is a problem');
  ok(run({ TOPOLOGY: 'differences' }).broken, 'a pass beside a topology difference is broken');
  ok(run({ VERDICT: 'differences' }).broken, 'a difference with nothing listed is broken');

  // Every part: a difference and an unread part are each one problem, the key
  // holds no count, and a pass beside either is a broken run.
  for (const p of PARTS) {
    if (p.name === 'NETWORK') continue;
    const one = run({ [p.name]: '3 read, 1 differ|differs', VERDICT: 'differences' });
    const two = run({ [p.name]: '4 read, 2 differ|differs', VERDICT: 'differences' });
    ok(one.problems.length === 1 && one.problems[0].key === two.problems[0].key, `${p.name}: a difference is one problem, with a key that holds no count`);
    const u = run({ [p.name]: 'not read|unknown', VERDICT: 'unknown' });
    ok(u.verdict === 'unknown' && u.problems[0].key.endsWith(':unknown'), `${p.name}: unread is unknown`);
    ok(run({ [p.name]: '3 read, 1 differ|differs' }).broken, `${p.name}: a pass beside a difference is broken`);
  }
  const closing = run({ NETWORK: 'closing: open loans 2, open offers 5, earliest closed 2030-03-17|ok' });
  ok(!closing.broken && closing.problems.length === 0 && closing.network.startsWith('closing:'), 'closing is reported, never a problem');
  const ca = run({ NETWORK: 'closed: open loans 3|differs', VERDICT: 'differences' });
  const cb = run({ NETWORK: 'closed: open loans 4|differs', VERDICT: 'differences' });
  ok(ca.problems[0].key === 'network:closed:open loans' && ca.problems[0].key === cb.problems[0].key, 'a closed network fails by name, with a key that holds no count');
  const cu = run({ NETWORK: 'closed: closing switch unknown|unknown', VERDICT: 'unknown' });
  ok(cu.problems.length === 1 && cu.verdict === 'unknown', 'an unknown network is a problem');

  // The script prints what this file reads: one number, one list of parts.
  const script = readFileSync(new URL('../../contracts/script/LaunchCheck.s.sol', import.meta.url), 'utf8');
  ok(Number((/OUTPUT_FORMAT = (\d+);/.exec(script) || [])[1]) === FORMAT, "the script's format number is this file's");
  ok([...script.matchAll(/p\[\d+\]\.name = "([A-Z_]+)";/g)].map((m) => m[1]).join() === PARTS.map((p) => p.name).join(), "the script's parts are this file's");

  // The pause log.
  const A = '0x' + 'ab'.repeat(20);
  const B = '0x' + 'cd'.repeat(20);
  const mark = (kind, asset, network = 'base-sepolia') => `<!-- ${kind} network=${network} asset=${asset} -->`;
  const withPaused = (log, assets = [A], slug = 'base-sepolia') => run({}, assets.map((a) => `LAUNCH_CHECK_PAUSED=${a}`), log, slug);
  const logged = [mark('pause', A), mark('pause', B), mark('lift', B)].join('\n');
  ok(withPaused(logged).verdict === 'pass', 'a logged pause passes');
  const p2 = withPaused(logged, [B]);
  ok(p2.verdict === 'differences' && p2.problems.map((p) => p.key).join() === `pause:${B}:unlogged,pause:${A}:not-paused`, 'an unlogged pause and a stale entry both differ');
  ok(withPaused(logged, [A], 'arb-sepolia').problems[0].key === `pause:${A}:unlogged`, 'an entry for another network does not cover this one');
  const pu = run({ PAUSES: 'unknown' });
  ok(pu.verdict === 'unknown' && pu.problems[0].key === 'pauses:unknown', 'an unread pause list is unknown');
  ok(run({ PAUSES: 'unknown' }, [`LAUNCH_CHECK_PAUSED=${A}`]).broken, 'a paused asset beside an unread list is broken');
  ok(currentPauses('<!-- pause network=x asset=0x<address> -->', 'x').size === 0, 'a template marker opens nothing');
  const full = { Reading: 'the price feed', 'Disagrees with': 'two venues, 9%', 'Shown by': 'block 123' };
  const second = (f, network) =>
    `${mark('pause', A, network)}\n### x\n\n- Reason: 2 (the platform's own reading). Feed stale.\n${Object.entries(f).map(([k, v]) => `- ${k} (reason 2 only):${v}`).join('\n')}\n- What the pause stops today: new positions.\n`;
  const bare = (log) => withPaused(log).problems.map((p) => p.key).join() === `pause:${A}:no-discrepancy`;
  ok(withPaused(second(full)).verdict === 'pass', 'a second-reason entry with its discrepancy passes');
  for (const k of Object.keys(full)) {
    ok(bare(second({ ...full, [k]: '' })), `an empty "${k}" followed by a filled line is empty`);
    ok(bare(second({ ...full, [k]: ' <to fill>' })), `a "${k}" that still holds the template is empty`);
    const without = { ...full };
    delete without[k];
    ok(bare(second(without)), `a missing "${k}" is empty`);
  }
  const first = `${mark('pause', A)}\n- Reason: 1 (the asset's own code). Seizes balances.\n- Evidence: Evidence follows.\n`;
  ok(withPaused(first).verdict === 'pass', 'a first-reason entry may say evidence follows');
  ok(withPaused([second({}), mark('lift', A), first].join('\n')).verdict === 'pass', 'a lifted entry is history: only the current one is judged');
  ok(bare([first, mark('lift', A), second({})].join('\n')), 'the current entry is judged, whatever the lifted one said');
  ok(withPaused([second({}, 'arb-sepolia'), first].join('\n')).verdict === 'pass', "another network's entry is not this one's");

  const T = '0x' + 'ef'.repeat(20);
  const withTiers = run({}, [`LAUNCH_CHECK_TIER=${T}: measured 3, confidence 0, effective 0`]);
  ok(withTiers.verdict === 'pass' && withTiers.tiers[0] === `${T}: measured 3, confidence 0, effective 0`, 'an asset with no confidence yet is a report, not a problem');
  const tu = run({ TIERS: 'unknown' });
  ok(tu.verdict === 'pass' && tu.tiers[0] === 'not read', 'unread tiers are reported as not read, never a problem');
  if (failed) process.exit(1);
  console.log('launch-check-verdict selftest: ok');
}

if (process.argv[2] === '--selftest') {
  selftest();
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const [log, slug, pauseLogArg] = process.argv.slice(2);
  const pauseLog = pauseLogArg
    ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../docs/ops/AssetPauseLog.md');
  const pauseText = existsSync(pauseLog) ? readFileSync(pauseLog, 'utf8') : '';
  const r = judge(readFileSync(log, 'utf8'), pauseText, slug);
  if (r.broken) {
    console.log(`::error title=Launch check::${slug}: the check did not print one whole result; state unknown`);
    process.exit(2);
  }
  // For the alert job: a usable verdict covers every row of the list.
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'judged=all\n');
  // The network line goes to the run's summary every day: in Closing it is
  // the daily count of open loans and offers and the earliest Closed day.
  console.log(`${slug}: network ${r.network}`);
  console.log(`${slug}: price figures ${r.figures}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${slug}: network ${r.network}\n  - ${slug}: price figures ${r.figures}\n`);
  }
  // Each priced asset's measured, confidence and effective tier: before
  // the network is unpaused, whether its launch assets hold their first
  // steps (#4083, PRC-529). A report only.
  for (const t of r.tiers) {
    console.log(`${slug}: tier ${t}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `  - ${slug}: tier ${t}\n`);
  }
  if (r.problems.length === 0) {
    console.log(`${slug}: agrees with the launch list`);
    process.exit(0);
  }
  for (const p of r.problems) console.log(`::error title=Launch check (${slug})::${p.text}`);
  if (process.env.GITHUB_OUTPUT) {
    const delimiter = `EOF_${randomBytes(8).toString('hex')}`;
    const lines = r.problems.map((p) => p.text.replace(/[\r\n]+/g, ' ').slice(0, 300));
    const keys = r.problems.map((p) => p.key.replace(/[^0-9A-Za-z_.:,-]/g, '-')).sort().join(',');
    appendFileSync(process.env.GITHUB_OUTPUT, `problems<<${delimiter}\n${lines.join('\n')}\n${delimiter}\nkeys=${keys}\n`);
  }
  process.exit(1);
}
