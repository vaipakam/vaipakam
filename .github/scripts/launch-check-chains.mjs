#!/usr/bin/env node
// launch-check-chains.mjs — the daily launch check's chain set (#3824).
//
// The set is contracts/deployments/.active-chains, the same allow-list the
// deployments export reads, intersected with the artifacts on disk. Nothing
// else decides it: not the folders alone, and never the RPC secret.
//   - a listed chain whose folder records a Diamond is checked;
//   - a folder with a Diamond that the list does not carry is named in the
//     run's summary as retired and not checked (no issue);
//   - a listed chain with no artifact recording a Diamond, and a list that
//     names no chain, fail the run: the networks are named, and the
//     workflow's coverage alert says the check is not running for them. The
//     other listed chains are still planned and checked;
//   - a key in LAUNCH_CHECK_RPC_URLS for a chain outside the set is ignored
//     and only counted in the summary. The secret may have been filled in the
//     wrong way round, and then its key is an address with the provider's key
//     in it, so no text from the secret is ever printed. A listed chain with
//     no key is still checked, and its job reports "check not running, state
//     unknown".
//
// Exit 0: every listed chain is planned. Exit 1: the `slugs` output holds what
// can be checked and `problems` / `keys` name what cannot, or the list itself
// could not be read (no outputs).
//
// Usage: node launch-check-chains.mjs <deployments dir>
//        node launch-check-chains.mjs --selftest
// Env:   RPC_URLS (optional) — the LAUNCH_CHECK_RPC_URLS secret.

import { readFileSync, readdirSync, existsSync, appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The allow-list's chain ids. A line that is not a chain id is refused,
 *  so a typo cannot silently drop a chain from the check. */
export function parseActiveChains(text) {
  const ids = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#', 1)[0].trim();
    if (!line) continue;
    if (!/^\d+$/.test(line)) throw new Error(`.active-chains: '${line}' is not a chain id`);
    ids.add(line);
  }
  return ids;
}

/** The secret's key names, and `usable` the ones with a URL to try, by the
 *  same test the per-chain probe makes; `ok` is false when it is set but not a
 *  JSON object. The names are for comparing with the listed folders and are
 *  never printed: see the header. */
export function secretKeys(raw) {
  if (raw === undefined || raw === '') return { ok: true, keys: [], usable: [] };
  try {
    const v = JSON.parse(raw);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, keys: [], usable: [] };
    return { ok: true, keys: Object.keys(v), usable: Object.keys(v).filter((k) => typeof v[k] === 'string' && v[k] !== '') };
  } catch {
    return { ok: false, keys: [], usable: [] };
  }
}

/**
 * @param {Set<string>} active the listed chain ids
 * @param {{slug: string, chainId: string|null, diamond: boolean}[]} folders
 * @param {{ok: boolean, keys: string[], usable: string[]}} secret
 */
export function plan(active, folders, secret) {
  const slugs = [];
  const retired = [];
  const covered = new Set();
  for (const f of folders) {
    if (!f.diamond || f.chainId === null) continue;
    if (active.has(f.chainId)) {
      if (covered.has(f.chainId)) throw new Error(`chain ${f.chainId} is recorded by more than one listed folder`);
      covered.add(f.chainId);
      slugs.push(f.slug);
    } else {
      retired.push(f.slug);
    }
  }
  const missing = [...active].filter((id) => !covered.has(id)).sort();
  const ignoredKeys = secret.keys.filter((k) => !slugs.includes(k)).length;
  const noKey = secret.ok ? slugs.filter((s) => !secret.usable.includes(s)) : [...slugs];
  return { slugs: slugs.sort(), retired: retired.sort(), missing, ignoredKeys, noKey: noKey.sort(), listed: active.size, secretOk: secret.ok };
}

/** What keeps the plan from covering every listed chain; empty when it does. */
export function coverageProblems(p) {
  if (p.listed === 0) return [{ text: '.active-chains lists no chain; nothing is checked', key: 'empty-list' }];
  return p.missing.map((id) => ({
    text: `chain ${id} is listed in .active-chains, but no artifact records its Diamond; state unknown`,
    key: `chain-${id}:no-record`,
  }));
}

export function summary(p) {
  const out = ['## Launch check: chain set', '', `Checked (listed in .active-chains): ${p.slugs.join(', ') || 'none'}`];
  for (const s of p.retired) out.push(`- ${s}: retired in .active-chains, not checked`);
  for (const c of coverageProblems(p)) out.push(`- ${c.text}`);
  if (!p.secretOk) out.push('- LAUNCH_CHECK_RPC_URLS is not a JSON object; every chain reports "check not running, state unknown"');
  for (const s of p.noKey) out.push(`- ${s}: no URL in LAUNCH_CHECK_RPC_URLS; check not running, state unknown`);
  if (p.ignoredKeys) out.push(`- LAUNCH_CHECK_RPC_URLS: ${p.ignoredKeys} key(s) name no listed chain; ignored`);
  return out.join('\n') + '\n';
}

function readFolders(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (!statSync(path).isDirectory()) continue;
    const a = join(path, 'addresses.json');
    if (!existsSync(a)) continue;
    let j;
    try {
      j = JSON.parse(readFileSync(a, 'utf8'));
    } catch {
      out.push({ slug: name, chainId: null, diamond: false });
      continue;
    }
    const chainId = j.chainId === undefined || j.chainId === null ? null : String(j.chainId);
    out.push({ slug: name, chainId, diamond: typeof j.diamond === 'string' && j.diamond !== '' });
  }
  return out;
}

function selftest() {
  let failed = 0;
  const ok = (c, m) => {
    if (!c) {
      failed++;
      console.error(`FAIL ${m}`);
    }
  };
  const active = parseActiveChains('# header\n84532 # base\n\n421614\n# 11155111 # retired\n');
  ok(active.size === 2 && active.has('84532') && active.has('421614'), 'comments and blank lines are skipped');
  let threw = false;
  try {
    parseActiveChains('84532\nbase-sepolia\n');
  } catch {
    threw = true;
  }
  ok(threw, 'a line that is not a chain id is refused');
  const folders = [
    { slug: 'anvil', chainId: '31337', diamond: true },
    { slug: 'base-sepolia', chainId: '84532', diamond: true },
    { slug: 'sepolia', chainId: '11155111', diamond: true },
    { slug: 'empty', chainId: '5', diamond: false },
  ];
  const p = plan(active, folders, secretKeys('{"base-sepolia":"u","sepolia":"u"}'));
  ok(p.slugs.length === 1 && p.slugs[0] === 'base-sepolia', 'only listed chains with a Diamond are checked');
  ok(p.retired.includes('sepolia') && p.retired.includes('anvil'), 'unlisted Diamonds are named as retired');
  ok(p.missing.length === 1 && p.missing[0] === '421614', 'a listed chain with no artifact is named');
  ok(p.ignoredKeys === 1, 'a secret key outside the set is ignored and counted');
  ok(coverageProblems(p).map((c) => c.key).join() === 'chain-421614:no-record', 'a listed chain with no record is a coverage problem');
  ok(coverageProblems(plan(new Set(['84532']), folders, secretKeys(''))).length === 0, 'full coverage has no problem');
  ok(coverageProblems(plan(parseActiveChains('# none\n'), folders, secretKeys(''))).map((c) => c.key).join() === 'empty-list', 'an empty list is a coverage problem');
  const turned = summary(plan(active, folders, secretKeys('{"https://rpc.example/v2/not-a-real-key":"base-sepolia"}')));
  ok(!turned.includes('rpc.example') && !turned.includes('not-a-real-key') && turned.includes('1 key(s)'), 'a setting filled in the wrong way round prints none of its text');
  const none = plan(active, folders, secretKeys(undefined));
  ok(none.slugs.length === 1 && none.noKey[0] === 'base-sepolia', 'no secret never drops a chain; it is reported');
  for (const v of ['""', '7', 'null', '{}']) {
    ok(plan(active, folders, secretKeys(`{"base-sepolia":${v}}`)).noKey[0] === 'base-sepolia', `a value that is no URL (${v}) is reported as no URL`);
  }
  const bad = plan(active, folders, secretKeys('not json'));
  ok(!bad.secretOk && bad.slugs.length === 1, 'a malformed secret keeps the set');
  const text = summary(p);
  ok(!text.includes('"u"') && text.includes('retired in .active-chains, not checked'), 'the summary names, never prints a URL');
  threw = false;
  try {
    plan(active, [...folders, { slug: 'base-sepolia-2', chainId: '84532', diamond: true }], secretKeys(''));
  } catch {
    threw = true;
  }
  ok(threw, 'two folders for one listed chain are refused');
  if (failed) process.exit(1);
  console.log('launch-check-chains selftest: ok');
}

if (process.argv[2] === '--selftest') {
  selftest();
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  const listPath = join(dir, '.active-chains');
  if (!existsSync(listPath)) {
    console.log('::error title=Launch check::contracts/deployments/.active-chains is missing; the check takes its chain set from it');
    process.exit(1);
  }
  const p = plan(parseActiveChains(readFileSync(listPath, 'utf8')), readFolders(dir), secretKeys(process.env.RPC_URLS));
  const problems = coverageProblems(p);
  for (const c of problems) console.log(`::error title=Launch check::${c.text}`);
  const text = summary(p);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (process.env.GITHUB_OUTPUT) {
    // For the alert job: the whole list is read and placed on every run that
    // gets this far; one that couldn't read it stops above, stating nothing.
    let out = `slugs=${JSON.stringify(p.slugs)}\njudged=all\n`;
    if (problems.length) out += `problems<<EOF_COVERAGE\n${problems.map((c) => c.text).join('\n')}\nEOF_COVERAGE\nkeys=${problems.map((c) => c.key).join(',')}\n`;
    appendFileSync(process.env.GITHUB_OUTPUT, out);
  }
  if (problems.length) process.exit(1);
}
