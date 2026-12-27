#!/usr/bin/env node
// launch-check-verdict.mjs — turn one chain's LaunchCheck.s.sol output into
// the alert path's verdict (#3824).
//
// The forge script prints only `LAUNCH_CHECK_*` lines for the workflow:
//   LAUNCH_CHECK_ROW=<row>: expected <state>, observed <state>|ok|differs
//   LAUNCH_CHECK_TOPOLOGY=pass|differences|unknown|not recorded
//   LAUNCH_CHECK_PAUSES=read|unknown
//   LAUNCH_CHECK_PAUSED=<asset address>   (one per asset paused now)
//   LAUNCH_CHECK_PRICE_SOURCES=<counts>|ok|differs|unknown   (#3937)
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
// (unknown is never a pass). Exit 2 with no outputs: the log carries no
// verdict at all, so the run itself broke; the alert path then reports the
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

/** The assets with an open pause log entry for network `slug`, lower case.
 *  Markers are read in file order; a lift closes the entry above it. */
export function openPauses(logText, slug) {
  const open = new Set();
  const marker = /<!--\s*(pause|lift)\s+network=([a-z0-9-]+)\s+asset=(0x[0-9a-fA-F]{40})\s*-->/g;
  for (const m of logText.matchAll(marker)) {
    if (m[2] !== slug) continue;
    const asset = m[3].toLowerCase();
    if (m[1] === 'pause') open.add(asset);
    else open.delete(asset);
  }
  return open;
}

/** Open second-reason entries for `slug` that do not state their
 *  discrepancy (#3880): an entry whose "Reason:" line starts with 2 must
 *  carry filled "Reading", "Disagrees with" and "Shown by" lines. Returns
 *  the assets, lower case. */
export function undisclosedSecondReason(logText, slug) {
  const marker = /<!--\s*(pause|lift)\s+network=([a-z0-9-]+)\s+asset=(0x[0-9a-fA-F]{40})\s*-->/g;
  const marks = [...logText.matchAll(marker)];
  const open = openPauses(logText, slug);
  const out = new Set();
  marks.forEach((m, i) => {
    if (m[1] !== 'pause' || m[2] !== slug) return;
    const asset = m[3].toLowerCase();
    if (!open.has(asset)) return;
    const end = i + 1 < marks.length ? marks[i + 1].index : logText.length;
    const body = logText.slice(m.index, end);
    if (!/^- Reason:\s*2\b/m.test(body)) return;
    const filled = (label) => {
      const f = new RegExp(`^- ${label}(?: \\(reason 2 only\\))?:\\s*(.+)$`, 'm').exec(body);
      return f !== null && f[1].trim() !== '' && !f[1].trim().startsWith('<');
    };
    if (!filled('Reading') || !filled('Disagrees with') || !filled('Shown by')) out.add(asset);
  });
  return out;
}

export function judge(log, pauseLogText = '', slug = '') {
  const rows = [];
  let topology = null;
  let verdict = null;
  let pauses = null;
  let network = null;
  let sources = null;
  let flash = null;
  // #4365: the same-address plan and the position token id base. Read when
  // printed; a run that predates them prints neither.
  let plan = null;
  let tokenIds = null;
  // #4423: the grace schedule. Read when printed; a run that predates it
  // does not print it.
  let grace = null;
  // #4829: the lowest tier allowed in a basket. Read when printed.
  let basketTier = null;
  const paused = new Set();
  const tiers = [];
  let tiersRead = null;
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    if ((m = /^LAUNCH_CHECK_ROW=(.*)\|(ok|differs)$/.exec(line))) rows.push({ text: m[1], ok: m[2] === 'ok' });
    else if ((m = /^LAUNCH_CHECK_TOPOLOGY=(.*)$/.exec(line))) topology = m[1];
    else if ((m = /^LAUNCH_CHECK_VERDICT=(pass|differences|unknown)$/.exec(line))) verdict = m[1];
    else if ((m = /^LAUNCH_CHECK_PAUSES=(read|unknown)$/.exec(line))) pauses = m[1];
    else if ((m = /^LAUNCH_CHECK_NETWORK=(.*)\|(ok|differs|unknown)$/.exec(line))) network = { text: m[1], status: m[2] };
    else if ((m = /^LAUNCH_CHECK_PRICE_SOURCES=(.*)\|(ok|differs|unknown)$/.exec(line))) sources = { text: m[1], status: m[2] };
    else if ((m = /^LAUNCH_CHECK_FLASH=(.*)\|(ok|differs|unknown)$/.exec(line))) flash = { text: m[1], status: m[2] };
    else if ((m = /^LAUNCH_CHECK_ADDRESS_PLAN=(.*)\|(ok|differs|unknown)$/.exec(line))) plan = { text: m[1], status: m[2] };
    else if ((m = /^LAUNCH_CHECK_GRACE=(.*)\|(ok|differs|unknown)$/.exec(line))) grace = { text: m[1], status: m[2] };
    else if ((m = /^LAUNCH_CHECK_BASKET_TIER=(.*)\|(ok|differs|unknown)$/.exec(line))) basketTier = { text: m[1], status: m[2] };
    else if ((m = /^LAUNCH_CHECK_TOKEN_IDS=(.*)\|(ok|differs|unknown)$/.exec(line))) tokenIds = { text: m[1], status: m[2] };
    else if ((m = /^LAUNCH_CHECK_PAUSED=(0x[0-9a-fA-F]{40})$/.exec(line))) paused.add(m[1].toLowerCase());
    else if ((m = /^LAUNCH_CHECK_TIER=(0x[0-9a-fA-F]{40}): (measured [0-3], confidence [0-3], effective [0-3])$/.exec(line))) tiers.push(`${m[1].toLowerCase()}: ${m[2]}`);
    else if ((m = /^LAUNCH_CHECK_TIERS=(read|unknown)$/.exec(line))) tiersRead = m[1];
  }
  if (verdict === null || topology === null || pauses === null || network === null || sources === null || flash === null) return { broken: true, problems: [] };
  if (pauses === 'unknown' && paused.size !== 0) return { broken: true, problems: [] };
  const problems = [];
  for (const r of rows) {
    if (r.ok) continue;
    const id = r.text.split(':')[0];
    const observed = (/observed (.*)$/.exec(r.text) || [])[1] || 'unknown';
    problems.push({ text: `launch list — ${r.text}`, key: `row:${id}:${observed}` });
  }
  if (topology === 'differences' || topology === 'unknown') {
    problems.push({ text: `governance topology — ${topology}`, key: `topology:${topology}` });
  }
  // The key carries the state and what failed, never a count or a day, so a
  // closed network with one more open loan tomorrow is the same issue.
  if (network.status !== 'ok') {
    const state = network.text.split(':')[0];
    const what = network.text.slice(state.length + 1).trim().replace(/ \d+$/, '');
    problems.push({ text: `network — ${network.text}`, key: `network:${state}:${what}` });
  }
  // The price guard's secondary sources (#3937): counts only, and a key
  // with no count, so tomorrow's same weakness is the same issue.
  if (sources.status !== 'ok') {
    problems.push({ text: `price sources — ${sources.text}`, key: `price-sources:${sources.status}` });
  }
  // Flash lending (#3937): the fee bounds and the five simulated probes,
  // where the list expects it on. Counts only, and a key with no count.
  if (flash.status !== 'ok') {
    problems.push({ text: `flash lending — ${flash.text}`, key: `flash:${flash.status}` });
  }
  // The address plan and the token id base (#4365): counts only, and a key
  // with no count.
  if (plan && plan.status !== 'ok') {
    problems.push({ text: `same addresses — ${plan.text}`, key: `address-plan:${plan.status}` });
  }
  if (tokenIds && tokenIds.status !== 'ok') {
    problems.push({ text: `position token ids — ${tokenIds.text}`, key: `token-ids:${tokenIds.status}` });
  }
  // The grace schedule (#4423): the key carries the status only.
  if (grace && grace.status !== 'ok') {
    problems.push({ text: `grace schedule — ${grace.text}`, key: `grace:${grace.status}` });
  }
  // The lowest tier allowed in a basket (#4829): the key carries the status only.
  if (basketTier && basketTier.status !== 'ok') {
    problems.push({ text: `basket lowest tier — ${basketTier.text}`, key: `basket-tier:${basketTier.status}` });
  }
  // The script's own verdict and the lines must agree: a pass with a
  // difference listed (or the reverse) is a broken run, not a pass.
  if ((verdict === 'pass') !== (problems.length === 0)) return { broken: true, problems: [] };
  let combined = verdict;
  if (pauses === 'unknown') {
    problems.push({ text: 'paused assets — unknown', key: 'pauses:unknown' });
    if (combined === 'pass') combined = 'unknown';
  } else {
    const open = openPauses(pauseLogText, slug);
    for (const a of [...paused].sort()) {
      if (open.has(a)) continue;
      problems.push({ text: `paused assets — ${a} is paused on ${slug} with no open entry in the pause log`, key: `pause:${a}:unlogged` });
      combined = 'differences';
    }
    for (const a of [...undisclosedSecondReason(pauseLogText, slug)].sort()) {
      problems.push({ text: `paused assets — the pause log's entry for ${a} on ${slug} gives the second reason with no stated discrepancy`, key: `pause:${a}:no-discrepancy` });
      combined = 'differences';
    }
    for (const a of [...open].sort()) {
      if (paused.has(a)) continue;
      problems.push({ text: `paused assets — the pause log has an open entry for ${a} on ${slug}, but the asset is not paused`, key: `pause:${a}:not-paused` });
      combined = 'differences';
    }
  }
  // The liquidity tiers are reported, never judged (#4083, PRC-529).
  const tierReport = tiersRead === 'read' ? tiers : ['not read'];
  return { broken: false, verdict: combined, problems, network: network.text, tiers: tierReport };
}

function selftest() {
  let failed = 0;
  const ok = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
  const pass = [
    'LAUNCH_CHECK_ROW=platform-token-and-transport: expected not-installed, observed not-installed|ok',
    'LAUNCH_CHECK_TOPOLOGY=not recorded',
    'LAUNCH_CHECK_PAUSES=read',
    'LAUNCH_CHECK_NETWORK=open: closing switch not routed|ok',
    'LAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok',
    'LAUNCH_CHECK_FLASH=not expected on|ok',
    'LAUNCH_CHECK_VERDICT=pass',
  ].join('\n');
  ok(judge(pass).problems.length === 0 && !judge(pass).broken, 'an agreeing chain passes');
  const diff = [
    'LAUNCH_CHECK_ROW=backstop: expected off, observed unknown|differs',
    '  detail: never read',
    'LAUNCH_CHECK_TOPOLOGY=pass',
    'LAUNCH_CHECK_PAUSES=read',
    'LAUNCH_CHECK_NETWORK=open: closing switch not routed|ok',
    'LAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok',
    'LAUNCH_CHECK_FLASH=not expected on|ok',
    'LAUNCH_CHECK_VERDICT=unknown',
  ].join('\n');
  const d = judge(diff);
  ok(d.problems.length === 1 && d.problems[0].key === 'row:backstop:unknown', 'an unknown row is a problem');
  ok(!d.problems[0].text.includes('never read'), 'a detail line never reaches the issue');
  ok(judge('LAUNCH_CHECK_ROW=a: expected on, observed on|ok').broken, 'no verdict is a broken run');
  ok(judge('LAUNCH_CHECK_TOPOLOGY=differences\nLAUNCH_CHECK_PAUSES=read\nLAUNCH_CHECK_NETWORK=open: closing switch not routed|ok\nLAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok\nLAUNCH_CHECK_FLASH=not expected on|ok\nLAUNCH_CHECK_VERDICT=pass').broken, 'a pass beside a difference is broken');
  ok(judge('LAUNCH_CHECK_TOPOLOGY=pass\nLAUNCH_CHECK_VERDICT=pass').broken, 'no pause read is a broken run');
  const t = judge('LAUNCH_CHECK_TOPOLOGY=differences\nLAUNCH_CHECK_PAUSES=read\nLAUNCH_CHECK_NETWORK=open: closing switch not routed|ok\nLAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok\nLAUNCH_CHECK_FLASH=not expected on|ok\nLAUNCH_CHECK_VERDICT=differences');
  ok(t.problems[0].key === 'topology:differences', 'a topology difference is a problem');
  const A = '0x' + 'ab'.repeat(20);
  const B = '0x' + 'cd'.repeat(20);
  const clean = 'LAUNCH_CHECK_TOPOLOGY=pass\nLAUNCH_CHECK_PAUSES=read\nLAUNCH_CHECK_NETWORK=open: closing switch not routed|ok\nLAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok\nLAUNCH_CHECK_FLASH=not expected on|ok\nLAUNCH_CHECK_VERDICT=pass';
  const logged = `<!-- pause network=base-sepolia asset=${A} -->\n<!-- pause network=base-sepolia asset=${B} -->\n<!-- lift network=base-sepolia asset=${B} -->`;
  const p1 = judge(`${clean}\nLAUNCH_CHECK_PAUSED=${A}`, logged, 'base-sepolia');
  ok(p1.problems.length === 0 && p1.verdict === 'pass', 'a logged pause passes');
  const p2 = judge(`${clean}\nLAUNCH_CHECK_PAUSED=${B}`, logged, 'base-sepolia');
  ok(p2.verdict === 'differences' && p2.problems.map((p) => p.key).join() === `pause:${B}:unlogged,pause:${A}:not-paused`, 'an unlogged pause and a stale entry both differ');
  const p3 = judge(`${clean}\nLAUNCH_CHECK_PAUSED=${A}`, logged, 'arb-sepolia');
  ok(p3.problems[0].key === `pause:${A}:unlogged`, 'an entry for another network does not cover this one');
  const p4 = judge('LAUNCH_CHECK_TOPOLOGY=pass\nLAUNCH_CHECK_PAUSES=unknown\nLAUNCH_CHECK_NETWORK=open: closing switch not routed|ok\nLAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok\nLAUNCH_CHECK_FLASH=not expected on|ok\nLAUNCH_CHECK_VERDICT=pass', '', 'x');
  ok(p4.verdict === 'unknown' && p4.problems[0].key === 'pauses:unknown', 'an unread pause list is unknown');
  ok(openPauses('<!-- pause network=x asset=0x<address> -->', 'x').size === 0, 'a template marker opens nothing');
  const r2 = (fields) => `<!-- pause network=base-sepolia asset=${A} -->\n### x\n\n- Reason: 2 (the platform's own reading). Feed stale.\n${fields}`;
  const full = '- Reading (reason 2 only): the price feed\n- Disagrees with (reason 2 only): two venues, 9%\n- Shown by (reason 2 only): block 123\n';
  ok(judge(`${clean}\nLAUNCH_CHECK_PAUSED=${A}`, r2(full), 'base-sepolia').problems.length === 0, 'a second-reason entry with its discrepancy passes');
  const bare = judge(`${clean}\nLAUNCH_CHECK_PAUSED=${A}`, r2('- Reading (reason 2 only): <the reading>\n'), 'base-sepolia');
  ok(bare.problems.length === 1 && bare.problems[0].key === `pause:${A}:no-discrepancy`, 'a second-reason entry with no discrepancy differs');
  const one = `<!-- pause network=base-sepolia asset=${A} -->\n- Reason: 1 (the asset's own code). Seizes balances.\n- Evidence: Evidence follows.\n`;
  ok(judge(`${clean}\nLAUNCH_CHECK_PAUSED=${A}`, one, 'base-sepolia').problems.length === 0, 'a first-reason entry may say evidence follows');
  const head = 'LAUNCH_CHECK_TOPOLOGY=pass\nLAUNCH_CHECK_PAUSES=read\nLAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok\nLAUNCH_CHECK_FLASH=not expected on|ok\n';
  ok(judge(`${head}LAUNCH_CHECK_VERDICT=pass`).broken, 'no network line is a broken run');
  const closing = judge(`${head}LAUNCH_CHECK_NETWORK=closing: open loans 2, open offers 5, earliest closed 2030-03-17|ok\nLAUNCH_CHECK_VERDICT=pass`);
  ok(!closing.broken && closing.problems.length === 0 && closing.network.startsWith('closing:'), 'closing is reported, never a problem');
  const ca = judge(`${head}LAUNCH_CHECK_NETWORK=closed: open loans 3|differs\nLAUNCH_CHECK_VERDICT=differences`);
  const cb = judge(`${head}LAUNCH_CHECK_NETWORK=closed: open loans 4|differs\nLAUNCH_CHECK_VERDICT=differences`);
  ok(ca.problems[0].key === 'network:closed:open loans' && ca.problems[0].key === cb.problems[0].key, 'a closed network fails by name, with a key that holds no count');
  const cu = judge(`${head}LAUNCH_CHECK_NETWORK=closed: closing switch unknown|unknown\nLAUNCH_CHECK_VERDICT=unknown`);
  ok(cu.problems.length === 1 && cu.verdict === 'unknown', 'an unknown network is a problem');
  ok(judge(`${head}LAUNCH_CHECK_NETWORK=closed: closing switch off|differs\nLAUNCH_CHECK_VERDICT=pass`).broken, 'a pass beside a closed difference is broken');
  const net = 'LAUNCH_CHECK_TOPOLOGY=pass\nLAUNCH_CHECK_PAUSES=read\nLAUNCH_CHECK_NETWORK=open|ok\nLAUNCH_CHECK_FLASH=not expected on|ok\n';
  ok(judge(`${net}LAUNCH_CHECK_VERDICT=pass`).broken, 'no price-sources line is a broken run');
  const sa = judge(`${net}LAUNCH_CHECK_PRICE_SOURCES=5 assets read, 1 with a source that does not take part|differs\nLAUNCH_CHECK_VERDICT=differences`);
  const sb = judge(`${net}LAUNCH_CHECK_PRICE_SOURCES=6 assets read, 2 with a source that does not take part|differs\nLAUNCH_CHECK_VERDICT=differences`);
  ok(sa.problems.length === 1 && sa.problems[0].key === 'price-sources:differs' && sa.problems[0].key === sb.problems[0].key, 'a source that does not take part differs, with a key that holds no count');
  const su = judge(`${net}LAUNCH_CHECK_PRICE_SOURCES=not read|unknown\nLAUNCH_CHECK_VERDICT=unknown`);
  ok(su.verdict === 'unknown' && su.problems[0].key === 'price-sources:unknown', 'unread price sources are unknown');
  ok(judge(`${net}LAUNCH_CHECK_PRICE_SOURCES=5 assets read, 1 with a source that does not take part|differs\nLAUNCH_CHECK_VERDICT=pass`).broken, 'a pass beside a source difference is broken');
  ok(!/0x[0-9a-f]{40}/i.test(sa.problems[0].text), 'the price-sources problem names no asset');
  const fl = 'LAUNCH_CHECK_TOPOLOGY=pass\nLAUNCH_CHECK_PAUSES=read\nLAUNCH_CHECK_NETWORK=open|ok\nLAUNCH_CHECK_PRICE_SOURCES=2 assets read, 0 with a source that does not take part|ok\n';
  ok(judge(`${fl}LAUNCH_CHECK_VERDICT=pass`).broken, 'no flash line is a broken run');
  const fo = judge(`${fl}LAUNCH_CHECK_FLASH=fee bounds 5-5 bps (holds); platform part 0 bps (in force 0) (holds); probes 5 hold, 0 differ, 0 unknown|ok\nLAUNCH_CHECK_VERDICT=pass`);
  ok(!fo.broken && fo.problems.length === 0, 'flash lending that holds passes');
  const fa = judge(`${fl}LAUNCH_CHECK_FLASH=fee bounds 1-100 bps, expected 5-5 (differs); probes 4 hold, 1 differ, 0 unknown|differs\nLAUNCH_CHECK_VERDICT=differences`);
  const fb = judge(`${fl}LAUNCH_CHECK_FLASH=fee bounds 5-5 bps (holds); platform part 0 bps (in force 0) (holds); probes 3 hold, 2 differ, 0 unknown|differs\nLAUNCH_CHECK_VERDICT=differences`);
  ok(fa.problems.length === 1 && fa.problems[0].key === 'flash:differs' && fa.problems[0].key === fb.problems[0].key, 'a flash difference is a problem, with a key that holds no count');
  const fu = judge(`${fl}LAUNCH_CHECK_FLASH=fee bounds 5-5 bps (holds); platform part 0 bps (in force 0) (holds); probes 4 hold, 0 differ, 1 unknown|unknown\nLAUNCH_CHECK_VERDICT=unknown`);
  ok(fu.verdict === 'unknown' && fu.problems[0].key === 'flash:unknown', 'an unset-up probe is unknown');
  ok(judge(`${fl}LAUNCH_CHECK_FLASH=fee bounds 5-5 bps (holds); platform part 0 bps (in force 0) (holds); probes 4 hold, 1 differ, 0 unknown|differs\nLAUNCH_CHECK_VERDICT=pass`).broken, 'a pass beside a flash difference is broken');
  const ap = `${fl}LAUNCH_CHECK_FLASH=not expected on|ok\n`;
  const apOk = judge(`${ap}LAUNCH_CHECK_ADDRESS_PLAN=7 rows: 7 hold, 0 differ, 0 unknown|ok\nLAUNCH_CHECK_TOKEN_IDS=base 845320000000000 (holds)|ok\nLAUNCH_CHECK_VERDICT=pass`);
  ok(!apOk.broken && apOk.problems.length === 0, 'a held address plan and token id base pass');
  const apD = judge(`${ap}LAUNCH_CHECK_ADDRESS_PLAN=7 rows: 6 hold, 1 differ, 0 unknown|differs\nLAUNCH_CHECK_TOKEN_IDS=base 845320000000000 (holds)|ok\nLAUNCH_CHECK_VERDICT=differences`);
  ok(apD.problems.length === 1 && apD.problems[0].key === 'address-plan:differs', 'a planned address that differs is a problem');
  const tiU = judge(`${ap}LAUNCH_CHECK_ADDRESS_PLAN=7 rows: 7 hold, 0 differ, 0 unknown|ok\nLAUNCH_CHECK_TOKEN_IDS=base not read|unknown\nLAUNCH_CHECK_VERDICT=unknown`);
  ok(tiU.verdict === 'unknown' && tiU.problems[0].key === 'token-ids:unknown', 'an unread token id base is unknown');
  ok(judge(`${ap}LAUNCH_CHECK_ADDRESS_PLAN=7 rows: 6 hold, 1 differ, 0 unknown|differs\nLAUNCH_CHECK_VERDICT=pass`).broken, 'a pass beside a plan difference is broken');
  const grOk = judge(`${ap}LAUNCH_CHECK_GRACE=grace 1d 21600s, 6d 21600s, 7d 86400s; 6 rows, 0 differ|ok\nLAUNCH_CHECK_VERDICT=pass`);
  ok(!grOk.broken && grOk.problems.length === 0, 'the expected grace schedule passes');
  const grD = judge(`${ap}LAUNCH_CHECK_GRACE=grace 1d 3600s, 6d 3600s, 7d 86400s; 0 rows, 6 differ|differs\nLAUNCH_CHECK_VERDICT=differences`);
  ok(grD.problems.length === 1 && grD.problems[0].key === 'grace:differs', 'the compiled 1-hour default differs');
  ok(judge(`${ap}LAUNCH_CHECK_GRACE=the grace rows are unreadable|unknown\nLAUNCH_CHECK_VERDICT=unknown`).problems[0].key === 'grace:unknown', 'unread grace is unknown');
  ok(judge(`${ap}LAUNCH_CHECK_GRACE=grace 1d 3600s; 0 rows, 6 differ|differs\nLAUNCH_CHECK_VERDICT=pass`).broken, 'a pass beside a grace difference is broken');
  const btOk = judge(`${ap}LAUNCH_CHECK_BASKET_TIER=basket lowest tier 3 (holds)|ok\nLAUNCH_CHECK_VERDICT=pass`);
  ok(!btOk.broken && btOk.problems.length === 0, 'the expected basket lowest tier passes');
  const btD = judge(`${ap}LAUNCH_CHECK_BASKET_TIER=basket lowest tier 1, expected 3|differs\nLAUNCH_CHECK_VERDICT=differences`);
  ok(btD.problems.length === 1 && btD.problems[0].key === 'basket-tier:differs', 'a basket lowest tier that differs is a problem');
  ok(judge(`${ap}LAUNCH_CHECK_BASKET_TIER=basket lowest tier not read|unknown\nLAUNCH_CHECK_VERDICT=unknown`).problems[0].key === 'basket-tier:unknown', 'an unread basket lowest tier is unknown');
  ok(judge(`${ap}LAUNCH_CHECK_BASKET_TIER=basket lowest tier 1, expected 3|differs\nLAUNCH_CHECK_VERDICT=pass`).broken, 'a pass beside a basket tier difference is broken');
  const T = '0x' + 'ef'.repeat(20);
  const withTiers = judge(`${clean}\nLAUNCH_CHECK_TIER=${T}: measured 3, confidence 0, effective 0\nLAUNCH_CHECK_TIERS=read`);
  ok(withTiers.verdict === 'pass' && withTiers.problems.length === 0, 'an asset with no confidence yet is a report, not a problem');
  ok(withTiers.tiers.length === 1 && withTiers.tiers[0] === `${T}: measured 3, confidence 0, effective 0`, 'the tier line is reported');
  const tu = judge(`${clean}\nLAUNCH_CHECK_TIERS=unknown`);
  ok(tu.verdict === 'pass' && tu.tiers[0] === 'not read', 'unread tiers are reported as not read, never a problem');
  ok(judge(clean).tiers[0] === 'not read', 'a run with no tier lines reports them as not read');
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
    console.log(`::error title=Launch check::${slug}: the check printed no usable verdict; state unknown`);
    process.exit(2);
  }
  // For the alert job: a usable verdict covers every row of the list.
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'judged=all\n');
  // The network line goes to the run's summary every day: in Closing it is
  // the daily count of open loans and offers and the earliest Closed day.
  console.log(`${slug}: network ${r.network}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${slug}: network ${r.network}\n`);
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
