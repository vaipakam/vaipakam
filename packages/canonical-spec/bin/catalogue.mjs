#!/usr/bin/env node
/**
 * The test catalogue (#3948, CanonicalSpecDesign §10): one page per domain
 * under docs/CanonicalSpec/catalogue/, generated from the statements and the
 * models and from nothing else.
 *
 *   node packages/canonical-spec/bin/catalogue.mjs           # check: refuse a stale catalogue
 *   node packages/canonical-spec/bin/catalogue.mjs --write   # write it
 *   … --list                                                  # print every obligation id
 *
 * Exit 0 when the committed catalogue is current, 1 when it is stale, 2 on a
 * usage error.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFile } from '../src/parse.mjs';
import { catalogue, obligationId, renderDomain } from '../src/catalogue.mjs';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
export const FOLDER = join(REPO, 'docs/CanonicalSpec');
export const OUT = join(FOLDER, 'catalogue');

/** The specification's own files: the top level of the folder, which holds every domain. */
export function readFolder(folder = FOLDER) {
  return readdirSync(folder)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .map((f) => parseFile(`docs/CanonicalSpec/${f}`, readFileSync(join(folder, f), 'utf8')));
}

/** The pages the catalogue holds now: { "vault.md": "<text>" }. */
export function pages(parsed) {
  const out = {};
  for (const d of catalogue(parsed).values()) {
    const name = basename(d.file);
    out[name] = renderDomain(d, name.replace(/\.md$/, ''));
  }
  return out;
}

export function main(argv = process.argv.slice(2), { folder = FOLDER, out = OUT } = {}) {
  const write = argv.includes('--write');
  const list = argv.includes('--list');
  const unknown = argv.filter((a) => !['--write', '--list'].includes(a));
  if (unknown.length) {
    console.error(`canonical-spec catalogue: unknown argument ${unknown[0]}`);
    return 2;
  }
  const parsed = readFolder(folder);
  if (list) {
    for (const d of catalogue(parsed).values()) {
      for (const x of [...d.statements, ...d.models]) for (const o of x.obligations) console.log(obligationId(o));
    }
    return 0;
  }
  const want = pages(parsed);
  if (write) {
    mkdirSync(out, { recursive: true });
    for (const [name, text] of Object.entries(want)) writeFileSync(join(out, name), text);
    console.log(`canonical-spec catalogue: wrote ${Object.keys(want).length} page(s)`);
    return 0;
  }
  const stale = [];
  for (const [name, text] of Object.entries(want)) {
    const f = join(out, name);
    if (!existsSync(f) || readFileSync(f, 'utf8') !== text) stale.push(name);
  }
  const have = existsSync(out) ? readdirSync(out).filter((f) => f.endsWith('.md')) : [];
  for (const f of have) if (!(f in want)) stale.push(`${f} (no domain makes it)`);
  if (stale.length) {
    console.error(`canonical-spec catalogue: STALE, ${stale.join(', ')}. Run node packages/canonical-spec/bin/catalogue.mjs --write and commit the result.`);
    return 1;
  }
  console.log(`canonical-spec catalogue: current, ${Object.keys(want).length} page(s)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
