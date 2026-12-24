#!/usr/bin/env node
/**
 * The restore guide (`docs/ops/OffChainRestore.md`) names every switch an
 * operator has to record before a move and turn off before a restored service
 * starts. This check holds the guide to the code, so a switch cannot be added
 * without its row:
 *
 *  1. the keeper's capture table and its turn-off list each name exactly
 *     `PASS_ARMING_FLAGS` (`src/keeper.ts`), once per switch, beside the
 *     master switch and the one list setting that also arms something;
 *  2. the agent's capture table names exactly the `*_ENABLED` settings of the
 *     agent's `Env`, and the agent's README and wrangler comment name each.
 *
 * It runs in the keeper's `typecheck`, which CI runs when only the guide
 * changes too.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const GUIDE = 'docs/ops/OffChainRestore.md';
const KEEPER_FLAGS = 'apps/keeper/src/keeper.ts';
const AGENT_ENV = 'apps/agent/src/env.ts';
const AGENT_DOCS = ['apps/agent/README.md', 'apps/agent/wrangler.jsonc'];
export const FILES = [GUIDE, KEEPER_FLAGS, AGENT_ENV, ...AGENT_DOCS];

const MASTER = 'KEEPER_ENABLED';
/** Arms the liquidator's flash-loan branch by chain; not an on/off switch. */
const CHAIN_LIST = 'DISCOUNT_PATH_CHAIN_IDS';

function find(file, text, pick) {
  const out = [];
  const visit = (n) => {
    const hit = pick(n);
    if (hit) out.push(...hit);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return out;
}

/** The entries of `PASS_ARMING_FLAGS`. */
export function keeperSwitches(text) {
  return find(KEEPER_FLAGS, text, (n) => {
    if (!ts.isVariableDeclaration(n) || n.name.getText() !== 'PASS_ARMING_FLAGS') return null;
    const list = ts.isAsExpression(n.initializer) ? n.initializer.expression : n.initializer;
    if (!ts.isArrayLiteralExpression(list) || !list.elements.every(ts.isStringLiteral)) {
      throw new Error(`${KEEPER_FLAGS}: PASS_ARMING_FLAGS is no longer a plain list of names`);
    }
    return list.elements.map((e) => e.text);
  });
}

/** Every `*_ENABLED` setting the agent's `Env` declares. */
export function agentSwitches(text) {
  return [
    ...new Set(
      find(AGENT_ENV, text, (n) =>
        ts.isPropertySignature(n) && /_ENABLED$/.test(n.name.getText()) ? [n.name.getText()] : null,
      ),
    ),
  ];
}

/** The first-column names of the one table whose header starts `| <title> | While unset |`. */
function tableNames(guide, title) {
  const lines = guide.split('\n').map((l) => l.trim());
  const heads = lines.flatMap((l, i) => (l.startsWith(`| ${title} | While unset |`) ? [i] : []));
  if (heads.length !== 1) return null;
  const names = [];
  for (let i = heads[0] + 2; lines[i]?.startsWith('|'); i++) {
    // A row that is not exactly one name is returned as written, and fails the comparison.
    const cell = lines[i].split('|')[1].trim();
    names.push(/^`(\w+)`$/.exec(cell)?.[1] ?? cell);
  }
  return names;
}

/** The names in "every per-pass flag (…) empty" of the turn-off step. */
function turnOffNames(guide) {
  const lists = [...guide.matchAll(/every per-pass flag \(([^)]*)\)\s+empty/g)];
  return lists.length === 1 ? [...lists[0][1].matchAll(/`([^`]+)`/g)].map((m) => m[1]) : null;
}

function compare(where, got, want) {
  if (got === null) return [`${where}: not found, or found more than once`];
  const seen = new Set(got);
  return [
    ...want.filter((n) => !seen.has(n)).map((n) => `${where}: ${n} is missing`),
    ...[...seen].filter((n) => !want.includes(n)).map((n) => `${where}: ${n} is not a switch in the code`),
    ...[...seen].filter((n) => got.indexOf(n) !== got.lastIndexOf(n)).map((n) => `${where}: ${n} is listed twice`),
  ];
}

/** Every difference, as lines. `files` maps each path in {@link FILES} to its text. */
export function problems(files) {
  const guide = files[GUIDE];
  const keeper = keeperSwitches(files[KEEPER_FLAGS]);
  const agent = agentSwitches(files[AGENT_ENV]);
  if (keeper.length === 0) return [`${KEEPER_FLAGS}: PASS_ARMING_FLAGS was not found`];
  if (agent.length === 0) return [`${AGENT_ENV}: no *_ENABLED setting was found`];
  return [
    ...compare(`${GUIDE}, the keeper's table of switches to record`, tableNames(guide, 'Flag'), [MASTER, ...keeper]),
    ...compare(`${GUIDE}, the keeper's list of switches to turn off`, turnOffNames(guide), [...keeper, CHAIN_LIST]),
    ...compare(`${GUIDE}, the agent's table of switches to record`, tableNames(guide, 'Switch'), agent),
    ...AGENT_DOCS.flatMap((doc) =>
      agent.filter((n) => !new RegExp(`\\b${n}\\b`).test(files[doc])).map((n) => `${doc}: ${n} is not named`),
    ),
  ];
}

export function readFiles() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  return Object.fromEntries(FILES.map((f) => [f, readFileSync(join(root, f), 'utf8')]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = problems(readFiles());
  if (found.length > 0) {
    console.error(`check-restore-switches: ${found.length} problem(s)\n  ${found.join('\n  ')}`);
    process.exit(1);
  }
  console.log('check-restore-switches: the restore guide names every keeper and agent switch');
}
