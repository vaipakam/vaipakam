#!/usr/bin/env node
/**
 * rehearsal-offchain-summary.mjs — the rehearsal report's section for the
 * off-chain stage (#3896, deploy rehearsal design sections 7 and 8).
 *
 * Usage: node script/rehearsal-offchain-summary.mjs <run-folder> <chain>...
 *
 * Reads what the stage's runners wrote under `<run-folder>/reports/`: one
 * `offchain-<chain>.json` per fork (apps/keeper/e2e/rehearsal) and
 * `publish-dry.json`. Prints Markdown lines for the report: per chain, how
 * each keeper pass ended (ran, not armed, not rehearsed with the services it
 * tried, failed) and what the stage changed on the fork (bot keys funded and
 * granted, blocks mined); then which Workers built by dry run. A report that
 * is missing is said to be missing, never read as a pass.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function readJson(path) {
  if (!existsSync(path)) return { missing: true };
  try {
    return { value: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (err) {
    return { unreadable: String(err?.message ?? err) };
  }
}

/** The lines for one chain's off-chain report. */
export function chainLines(chain, read) {
  if (read.missing) return [`- ${chain}: no report; the stage stopped before writing it.`];
  if (read.unreadable) return [`- ${chain}: the report could not be read (${read.unreadable}).`];
  const r = read.value;
  const passes = r.keeper?.passes ?? [];
  const by = (kind) => passes.filter((p) => p.result === kind);
  const lines = [];
  lines.push(
    `- ${chain}: ${r.passed ? 'passed' : 'FAILED'}. Keeper passes: ${by('ran').length} ran, ${by('not-armed').length} not armed, ` +
      `${by('not-rehearsed').length} not rehearsed, ${by('failed').length} failed (${passes.length} in all).`,
  );
  for (const p of by('not-rehearsed')) {
    lines.push(`  - not rehearsed: ${p.pass}, which reaches ${(p.services ?? []).join(', ') || 'a service off the fork'}`);
  }
  for (const p of by('failed')) lines.push(`  - failed: ${p.pass}: ${p.detail}`);
  for (const f of r.failures ?? []) {
    if (!String(f).startsWith('keeper pass ')) lines.push(`  - failure: ${f}`);
  }
  const fc = r.forkChanges;
  if (fc) {
    const bots = fc.botKeys;
    const grants = bots?.roleGrants?.length ?? 0;
    const funded = bots?.funded?.length ?? 0;
    lines.push(`  - changed on the fork: ${funded} bot key(s) made for the run and funded, ${grants} role grant(s), ${fc.blocksMined ?? 0} block(s) mined`);
  }
  if (r.keeperPrivateDatabase) lines.push(`  - the keeper's private database: ${r.keeperPrivateDatabase}`);
  return lines;
}

/** The lines for the Workers' publish dry runs. */
export function publishLines(read) {
  if (read.missing) return ['- Publish dry runs: no report; the step did not run or stopped before writing it.'];
  if (read.unreadable) return [`- Publish dry runs: the report could not be read (${read.unreadable}).`];
  const r = read.value;
  const results = r.results ?? [];
  const built = results.filter((w) => w.ok).map((w) => w.worker);
  const failed = results.filter((w) => !w.ok);
  const lines = [`- Publish dry runs: ${built.length} of ${results.length} Worker(s) built, nothing published${built.length ? ` (${built.join(', ')})` : ''}.`];
  for (const w of failed) lines.push(`  - failed: ${w.worker} (exit ${w.exit})`);
  if (r.note) lines.push(`  - ${r.note}`);
  return lines;
}

export function summary(runFolder, chains) {
  const reports = join(runFolder, 'reports');
  const lines = [];
  for (const c of chains) lines.push(...chainLines(c, readJson(join(reports, `offchain-${c}.json`))));
  lines.push(...publishLines(readJson(join(reports, 'publish-dry.json'))));
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [runFolder, ...chains] = process.argv.slice(2);
  if (!runFolder || chains.length === 0) {
    console.error('usage: rehearsal-offchain-summary.mjs <run-folder> <chain>...');
    process.exit(2);
  }
  console.log(summary(runFolder, chains));
}
