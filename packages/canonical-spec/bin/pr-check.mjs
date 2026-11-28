#!/usr/bin/env node
/**
 * The pull-request check on tagged code (#3948, owner decision 2026-11-23).
 *
 * A pull request that changes a function or an error carrying
 * `@custom:spec <id>` must name that id in its description's "## Statements"
 * section, and CI then runs that statement's tests.
 *
 *   node packages/canonical-spec/bin/pr-check.mjs --base <sha> --body <file> [--selection <file>]
 *
 * The change is `git diff <base>` over contracts/src (the working tree, which is
 * HEAD in CI). A tagged function
 * or error is changed when a changed line falls inside it, on the new side or
 * on the old (a removed function counts). --selection writes the tests the
 * reached statements' tags name, as JSON: { ids, forgeMatchPath,
 * forgeMatchTest, scriptTests }.
 *
 * Exit 0 when every reached id is named (or none is reached), 1 when one is
 * not, 2 on a usage error.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../../../.github/scripts/statement-ids.mjs';
import { readFolder } from './catalogue.mjs';
import { readTags, specIndex } from './tags.mjs';
import { readSolidity } from '../src/tags.mjs';
import { diffRanges, reachedStatements } from '../src/trace.mjs';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

/** The tests whose tags name one of `ids`, split by runner. */
export function selection(tags, ids) {
  const sol = tags.filter((t) => t.on !== 'test' && /(^|\/)test\//.test(t.file) && ids.has(t.words.id));
  const scripts = tags.filter((t) => t.on === 'test' && ids.has(t.words.id));
  // A base's test runs in the files of the contracts that inherit it.
  const files = [...new Set(sol.flatMap((t) => (t.runs ? t.runs.map((r) => r.file) : [t.file])).map((f) => f.replace(/^contracts\//, '')))].sort();
  const names = [...new Set(sol.map((t) => t.name))].sort();
  return {
    ids: [...ids].sort(),
    forgeMatchPath: files.length ? (files.length === 1 ? files[0] : `{${files.join(',')}}`) : '',
    // forge matches --match-test against the whole signature, "test_f(uint256)".
    forgeMatchTest: names.length ? `^(${names.join('|')})\\(` : '',
    scriptTests: [...new Set(scripts.map((t) => `${t.file}:${t.line}`))].sort(),
  };
}

export function main(argv = process.argv.slice(2), { root = REPO } = {}) {
  const arg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const base = arg('--base');
  const bodyPath = arg('--body');
  if (!base || !bodyPath) {
    console.error('usage: pr-check.mjs --base <sha> --body <file> [--selection <file>]');
    return 2;
  }
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const ranges = diffRanges(git('diff', '-U0', '--no-renames', base, '--', 'contracts/src'));
  const files = Object.keys(ranges).filter((f) => f.endsWith('.sol'));
  const headFiles = files.filter((f) => {
    try {
      return readFileSync(join(root, f), 'utf8').includes('@custom:spec');
    } catch {
      return false; // removed on the new side
    }
  });
  // The old side of each changed file, so a removed or rewritten tagged function counts.
  const old = mkdtempSync(join(tmpdir(), 'pr-check-base-'));
  const baseFiles = [];
  for (const f of files) {
    let text;
    try {
      text = git('show', `${base}:${f}`);
    } catch {
      continue; // added by the change
    }
    if (!text.includes('@custom:spec')) continue;
    mkdirSync(join(old, dirname(f)), { recursive: true });
    writeFileSync(join(old, f), text);
    baseFiles.push(f);
  }
  const head = readSolidity(root, headFiles);
  const was = readSolidity(old, baseFiles);
  for (const e of [...head.errors, ...was.errors]) console.error(`${e.file}:${e.line}: ${e.message}`);
  const reached = reachedStatements(ranges, head.tags, was.tags);
  const index = specIndex(readFolder(join(root, 'docs/CanonicalSpec')));
  const named = new Set(evaluate(readFileSync(bodyPath, 'utf8'), index.known).ids);
  const missing = [...reached.keys()].filter((id) => !named.has(id)).sort();
  const sel = selection(readTags(root).tags, new Set(reached.keys()));
  if (arg('--selection')) writeFileSync(arg('--selection'), `${JSON.stringify(sel)}\n`);
  for (const [id, where] of [...reached.entries()].sort()) console.log(`  ${id}: ${where.join('; ')}`);
  if (missing.length) {
    console.error(`canonical-spec pr-check: this change reaches code that implements ${missing.join(', ')}; name ${missing.length === 1 ? 'it' : 'them'} in the description's "## Statements" section`);
    return 1;
  }
  console.log(reached.size ? `canonical-spec pr-check: every statement the change reaches is named (${reached.size}); ${sel.forgeMatchTest ? 'their contract tests run next' : 'no contract test carries them yet'}` : 'canonical-spec pr-check: the change reaches no tagged code');
  return head.errors.length || was.errors.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
