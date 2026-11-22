#!/usr/bin/env node
// launch-check-verdict.mjs — turn one chain's LaunchCheck.s.sol output into
// the alert path's verdict (#3824).
//
// The forge script prints only `LAUNCH_CHECK_*` lines for the workflow:
//   LAUNCH_CHECK_ROW=<row>: expected <state>, observed <state>|ok|differs
//   LAUNCH_CHECK_TOPOLOGY=pass|differences|unknown|not recorded
//   LAUNCH_CHECK_VERDICT=pass|differences|unknown
// This file reads them and nothing else, so the issue names only rows and
// states (design ruling: no finding detail in the issue).
//
// Exit 0 with no outputs: the chain agrees with the list. Exit 1 with
// `problems` and `keys` outputs: it differs, or a part could not be read
// (unknown is never a pass). Exit 2 with no outputs: the log carries no
// verdict at all, so the run itself broke; the alert path then reports the
// check as not running, state unknown.
//
// Usage: node launch-check-verdict.mjs <log> <chain slug>
//        node launch-check-verdict.mjs --selftest

import { readFileSync, appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export function judge(log) {
  const rows = [];
  let topology = null;
  let verdict = null;
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    if ((m = /^LAUNCH_CHECK_ROW=(.*)\|(ok|differs)$/.exec(line))) rows.push({ text: m[1], ok: m[2] === 'ok' });
    else if ((m = /^LAUNCH_CHECK_TOPOLOGY=(.*)$/.exec(line))) topology = m[1];
    else if ((m = /^LAUNCH_CHECK_VERDICT=(pass|differences|unknown)$/.exec(line))) verdict = m[1];
  }
  if (verdict === null || topology === null) return { broken: true, problems: [] };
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
  // The script's own verdict and the lines must agree: a pass with a
  // difference listed (or the reverse) is a broken run, not a pass.
  if ((verdict === 'pass') !== (problems.length === 0)) return { broken: true, problems: [] };
  return { broken: false, verdict, problems };
}

function selftest() {
  let failed = 0;
  const ok = (c, m) => { if (!c) { failed++; console.error(`FAIL ${m}`); } };
  const pass = [
    'LAUNCH_CHECK_ROW=platform-token-and-transport: expected not-installed, observed not-installed|ok',
    'LAUNCH_CHECK_TOPOLOGY=not recorded',
    'LAUNCH_CHECK_VERDICT=pass',
  ].join('\n');
  ok(judge(pass).problems.length === 0 && !judge(pass).broken, 'an agreeing chain passes');
  const diff = [
    'LAUNCH_CHECK_ROW=backstop: expected off, observed unknown|differs',
    '  detail: never read',
    'LAUNCH_CHECK_TOPOLOGY=pass',
    'LAUNCH_CHECK_VERDICT=unknown',
  ].join('\n');
  const d = judge(diff);
  ok(d.problems.length === 1 && d.problems[0].key === 'row:backstop:unknown', 'an unknown row is a problem');
  ok(!d.problems[0].text.includes('never read'), 'a detail line never reaches the issue');
  ok(judge('LAUNCH_CHECK_ROW=a: expected on, observed on|ok').broken, 'no verdict is a broken run');
  ok(judge('LAUNCH_CHECK_TOPOLOGY=differences\nLAUNCH_CHECK_VERDICT=pass').broken, 'a pass beside a difference is broken');
  const t = judge('LAUNCH_CHECK_TOPOLOGY=differences\nLAUNCH_CHECK_VERDICT=differences');
  ok(t.problems[0].key === 'topology:differences', 'a topology difference is a problem');
  if (failed) process.exit(1);
  console.log('launch-check-verdict selftest: ok');
}

if (process.argv[2] === '--selftest') {
  selftest();
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const [log, slug] = process.argv.slice(2);
  const r = judge(readFileSync(log, 'utf8'));
  if (r.broken) {
    console.log(`::error title=Launch check::${slug}: the check printed no usable verdict; state unknown`);
    process.exit(2);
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
