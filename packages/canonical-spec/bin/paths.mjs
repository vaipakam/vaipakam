#!/usr/bin/env node
/**
 * The path runner's data (#3949, CanonicalSpecDesign §10.3): one file per
 * lifecycle model under contracts/test/paths/data/, generated from the models
 * and from nothing else. Each runner reads its model's file through its
 * reference model, which writes the runner's tests.
 *
 *   node packages/canonical-spec/bin/paths.mjs           # check: refuse stale data
 *   node packages/canonical-spec/bin/paths.mjs --write   # write it
 *
 * Exit 0 when the committed data is current, 1 when it is stale, 2 on a
 * usage error.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFolder } from './catalogue.mjs';
import { modelKeyOf, renderModelPaths } from '../src/paths.mjs';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
export const OUT = join(REPO, 'contracts/test/paths/data');

/** The files the data holds now: { "allowance.json": "<text>" }. */
export function pathFiles(parsed) {
  const statements = parsed.flatMap((p) => p.statements).filter((s) => !s.held);
  const fundIds = new Set(statements.filter((s) => s.kind === 'fund movement').map((s) => s.id));
  const out = {};
  for (const m of parsed.flatMap((p) => p.models)) out[`${modelKeyOf(m)}.json`] = renderModelPaths(m, fundIds);
  return out;
}

export function main(argv = process.argv.slice(2), { folder, out = OUT } = {}) {
  const write = argv.includes('--write');
  const unknown = argv.filter((a) => a !== '--write');
  if (unknown.length) {
    console.error(`canonical-spec paths: unknown argument ${unknown[0]}`);
    return 2;
  }
  const want = pathFiles(folder ? readFolder(folder) : readFolder());
  if (write) {
    mkdirSync(out, { recursive: true });
    for (const [name, text] of Object.entries(want)) writeFileSync(join(out, name), text);
    console.log(`canonical-spec paths: wrote ${Object.keys(want).length} model file(s)`);
    return 0;
  }
  const stale = [];
  for (const [name, text] of Object.entries(want)) {
    const f = join(out, name);
    if (!existsSync(f) || readFileSync(f, 'utf8') !== text) stale.push(name);
  }
  const have = existsSync(out) ? readdirSync(out).filter((f) => f.endsWith('.json')) : [];
  for (const f of have) if (!(f in want)) stale.push(`${f} (no model makes it)`);
  if (stale.length) {
    console.error(`canonical-spec paths: STALE, ${stale.join(', ')}. Run node packages/canonical-spec/bin/paths.mjs --write and commit the result.`);
    return 1;
  }
  console.log(`canonical-spec paths: current, ${Object.keys(want).length} model file(s)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
