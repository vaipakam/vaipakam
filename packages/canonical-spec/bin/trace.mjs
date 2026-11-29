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
 *        [--private]   the private copy: verdicts as written, held statements in
 *
 * The public pages say only whether a statement was reviewed and leave held
 * statements out (CanonicalSpecDesign §10.4). Never publish a --private run.
 *
 * What a run lacks is said on the page ("not in this report").
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFolder } from './catalogue.mjs';
import { readTags, specIndex } from './tags.mjs';
import { readResults, readVerdicts, tracePages } from '../src/trace.mjs';

/** The file that marks a directory as this tool's output. */
const MARKER = '.canonical-spec-trace';

/**
 * Write the pages into `out`, which then holds this run's pages and nothing
 * else, so a public run never leaves a private run's page behind: a directory
 * a run wrote (it carries the marker) is emptied first, and any other
 * non-empty one is refused. Returns the refusal, or null.
 */
export function writePages(out, pages, isPrivate = false) {
  if (existsSync(out) && readdirSync(out).length) {
    if (!existsSync(join(out, MARKER))) return `${out} is not empty and was not written by this tool; give an empty or new directory`;
    for (const f of readdirSync(out)) rmSync(join(out, f), { recursive: true, force: true });
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, MARKER), `${isPrivate ? 'private' : 'public'}\n`);
  for (const [name, text] of Object.entries(pages)) writeFileSync(join(out, name), text);
  return null;
}

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

export function main(argv = process.argv.slice(2), { root = REPO } = {}) {
  let out = null;
  const results = new Map();
  let verdicts = new Map();
  let isPrivate = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) out = argv[++i];
    else if (a === '--results' && argv[i + 1]) readResults(readFileSync(argv[++i], 'utf8'), results);
    else if (a === '--private') isPrivate = true;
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
  const statements = parsed.flatMap((p) => p.statements);
  const pages = tracePages({ statements, obligations: index.obligations, tags, results, verdicts, private: isPrivate });
  const refused = writePages(out, pages, isPrivate);
  if (refused) {
    console.error(`canonical-spec trace: ${refused}`);
    return 2;
  }
  console.log(`canonical-spec trace: ${Object.keys(pages).length} page(s) in ${out}`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
