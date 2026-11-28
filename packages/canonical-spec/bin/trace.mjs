#!/usr/bin/env node
/**
 * The trace pages (#3948): one page per statement, with the tests that carry
 * each obligation and their last result, the code that cites it and the
 * review verdict, plus the reverse view from code to statements. Generated
 * in CI, never written by hand, never committed.
 *
 *   node packages/canonical-spec/bin/trace.mjs --out <dir>
 *        [--results <forge --json output | JUnit XML>]…   test results of this run
 *        [--verdicts <"Statement | Verdict" table | JSON>] review verdicts
 *
 * What a run lacks is said on the page ("not in this report").
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFolder } from './catalogue.mjs';
import { readTags, specIndex } from './tags.mjs';
import { readResults, readVerdicts, tracePages } from '../src/trace.mjs';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

export function main(argv = process.argv.slice(2), { root = REPO } = {}) {
  let out = null;
  const results = new Map();
  let verdicts = new Map();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) out = argv[++i];
    else if (a === '--results' && argv[i + 1]) for (const [k, v] of readResults(readFileSync(argv[++i], 'utf8'))) results.set(k, v);
    else if (a === '--verdicts' && argv[i + 1]) verdicts = readVerdicts(readFileSync(argv[++i], 'utf8'));
    else {
      console.error(`canonical-spec trace: unknown argument ${a}`);
      return 2;
    }
  }
  if (!out) {
    console.error('canonical-spec trace: --out <dir> is required');
    return 2;
  }
  const parsed = readFolder(join(root, 'docs/CanonicalSpec'));
  const index = specIndex(parsed);
  const { tags, errors } = readTags(root);
  for (const e of errors) console.error(`${e.file}:${e.line}: ${e.message}`);
  const statements = parsed.flatMap((p) => p.statements).filter((s) => !s.held);
  const pages = tracePages({ statements, obligations: index.obligations, tags, results, verdicts });
  mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(pages)) writeFileSync(join(out, name), text);
  console.log(`canonical-spec trace: ${Object.keys(pages).length} page(s) in ${out}`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
