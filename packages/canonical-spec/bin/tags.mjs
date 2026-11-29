#!/usr/bin/env node
/**
 * The specification tags and the gap report (#3948, CanonicalSpecDesign §10.4).
 *
 *   node packages/canonical-spec/bin/tags.mjs                    # refuse a tag that names nothing
 *   … --report <file>    also write the gap report (Markdown; CI keeps it, it is not committed)
 *   … --json <file>      also write every tag read, as JSON
 *
 * It reads the tracked Solidity under contracts/src and contracts/test (from
 * a parse-only syntax tree, so it needs solc 0.8.29: $SOLC or forge's
 * own copy), and every tracked script that holds a tag's opening, whatever its runner calls it.
 *
 * Exit 0 when every tag names an obligation of the catalogue (or, in code, a
 * statement), 1 when one does not, 2 on a usage error.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordEntries } from '../src/parse.mjs';
import { catalogue } from '../src/catalogue.mjs';
import { checkTags, gapReport, isSolidityTest, readScripts, readSolidity, resolveRuns } from '../src/tags.mjs';
import { readFolder } from './catalogue.mjs';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
// A script test is found by what it holds, not by its name: the workspace's
// runners discover *.test, *.spec, *.scenario, *.live, *.rehearsal and more,
// each from its own config, so a list of suffixes would always be one short.
// Every tracked script that holds the opening of a tag is read, and the reader
// takes a tag only where it opens a test's title and refuses it anywhere else.
export const SCRIPT = /\.[cm]?[jt]sx?$/;
const TAG_OPENING = /\[(?:[A-Z]{3}-\d{3}|model:)/;

/** The tracked files the tags may sit in. */
export function trackedFiles(root = REPO) {
  const all = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
  const solidity = all.filter((f) => /^contracts\/(src|test)\/.*\.sol$/.test(f));
  // The tool's own sources and tests hold sample tags as data, not as tags.
  const scripts = all.filter(
    (f) =>
      SCRIPT.test(f) &&
      !f.startsWith('contracts/lib/') &&
      !f.startsWith('packages/canonical-spec/') &&
      !f.includes('node_modules/') &&
      existsSync(join(root, f)) &&
      TAG_OPENING.test(readFileSync(join(root, f), 'utf8')),
  );
  return { solidity, scripts };
}

/** Everything the tags are checked against: the catalogue, the ids, the retired ids. */
export function specIndex(parsed) {
  const obligations = [];
  for (const d of catalogue(parsed).values()) for (const x of [...d.statements, ...d.models]) obligations.push(...x.obligations);
  const known = new Set(parsed.flatMap((p) => p.statements).map((s) => s.id));
  const retired = new Set(parsed.flatMap((p) => recordEntries(p).retired).map((r) => r.id));
  return { obligations, known, retired };
}

/** Every tag in the tree, and every tag a reader could not place. */
export function readTags(root = REPO) {
  const { solidity, scripts } = trackedFiles(root);
  // Only files that mention the tag go to the parser: an untagged file holds no tag.
  const tagged = solidity.filter((f) => readFileSync(join(root, f), 'utf8').includes('@custom:spec'));
  const sol = readSolidity(root, tagged);
  // A tagged base's test runs in contracts that may carry no tag, so every
  // test file is read for its contracts (a parse-only tree: no imports).
  const rest = solidity.filter((f) => isSolidityTest(f) && !tagged.includes(f));
  resolveRuns(sol.tags, [...sol.contracts, ...readSolidity(root, rest).contracts]);
  const js = readScripts(root, scripts);
  return { tags: [...sol.tags, ...js.tags], errors: [...sol.errors, ...js.errors] };
}

export function main(argv = process.argv.slice(2), { root = REPO } = {}) {
  let report = null;
  let json = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--report' && argv[i + 1]) report = argv[++i];
    else if (argv[i] === '--json' && argv[i + 1]) json = argv[++i];
    else {
      console.error(`canonical-spec tags: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  const index = specIndex(readFolder(join(root, 'docs/CanonicalSpec')));
  const { tags, errors } = readTags(root);
  const findings = [...errors, ...checkTags(tags, index)];
  if (report) writeFileSync(report, gapReport(index.obligations, tags));
  if (json) writeFileSync(json, `${JSON.stringify(tags, null, 1)}\n`);
  for (const f of findings) console.error(`${f.file}:${f.line}: ${f.message}`);
  if (findings.length) {
    console.error(`canonical-spec tags: REFUSED, ${findings.length} tag(s) of ${tags.length} name nothing the specification owes`);
    return 1;
  }
  console.log(`canonical-spec tags: ${tags.length} tag(s), all naming an obligation or a statement`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
