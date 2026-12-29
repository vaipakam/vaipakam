#!/usr/bin/env node
/**
 * check-oracle-outside-reads.mjs — every outside read in the oracle code goes
 * through the one safe read (`src/oracle/LibSafeRead.sol`).
 *
 * Why: Solidity's `try ... returns (...)` catches a revert of the call, but
 * not a failure to DECODE a successful call's reply, which reverts in the
 * caller. A price source that answers in another shape (a Tellor oracle with
 * three return values where two were declared) then fails the guard's whole
 * read, and with it every price. A plain high-level call (`IFoo(a).bar()`)
 * has the same decode, and a raw `.staticcall` copies the whole reply. The
 * safe read hands each call a fixed gas bound, copies at most the length it
 * expects and checks every word, so any other outcome is a failed read.
 *
 * The rule, over the parser's AST of every `.sol` file under src/oracle/:
 *   1. no `try` whose call is not on `this` (a self-call decodes our own
 *      reply);
 *   2. no high-level call on a converted address (`X(a).f(...)`, with or
 *      without `{gas: ...}`), unless listed in {ALLOWED} with its reason;
 *   3. no raw `.call` / `.staticcall` / `.delegatecall` outside
 *      {HOME}, unless listed in {ALLOWED} with its reason.
 * Comments are not in the AST, so prose naming a call is never a finding.
 *
 * The AST is the parser's (`settings.stopAfter: "parsing"`): the rule is about
 * the calls written in the source, so no type checking is needed.
 *
 * CLI: node contracts/script/check-oracle-outside-reads.mjs [--solc <path>]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, findSolc, parse } from './check-signer-seam.mjs';

export const ORACLE_DIR = join(CONTRACTS_DIR, 'src', 'oracle');

/** The one safe read. */
export const HOME = 'src/oracle/LibSafeRead.sol';

/**
 * Calls the rule allows, each with why: `path`, the called member, and (for a
 * converted address) the type converted to. Keep this short.
 */
export const ALLOWED = [
  {
    path: 'src/oracle/SequencerOutageRecord.sol',
    member: 'READER',
    type: 'ISequencerRecordGuard',
    reason: "The outage record's one-time bind, by its deployer, reading the guard deployed with it: the platform's own code. A wrong shape reverts the bind, never a reading.",
  },
  {
    path: 'src/oracle/SequencerOutageRecord.sol',
    member: 'CLOCK',
    type: 'ISequencerRecordReader',
    reason: "The outage record's one-time bind reading the reader deployed with the guard: the platform's own code. A wrong shape reverts the bind.",
  },
  {
    path: 'src/oracle/SequencerOutageRecord.sol',
    member: 'RECORD',
    type: 'ISequencerRecordClock',
    reason: "The outage record's one-time bind reading the clock deployed with the reader: the platform's own code. A wrong shape reverts the bind.",
  },
  {
    path: 'src/oracle/PriceGuard.sol',
    member: 'staticcall',
    reason: 'The guard calling itself (readThroughReader, readThroughRules) inside a static frame; the reply is the reader\'s or the rules\' own, bubbled as is.',
  },
  {
    path: 'src/oracle/PriceGuard.sol',
    member: 'delegatecall',
    reason: 'The guard running its own reader\'s or rules\' code over its own storage; the reply is bubbled as is.',
  },
  {
    path: 'src/oracle/PriceGuard.sol',
    member: 'identity',
    type: 'PriceGuardPart',
    reason: 'The constructor reading the identity of the reader and the rules deployed with it: the platform\'s own code, once.',
  },
  {
    path: 'src/oracle/PriceGuardRules.sol',
    member: 'sequencerHealthy',
    type: 'IPriceGuard',
    reason: 'The guard asking itself, inside a static frame: whether the network is up. The reply is the platform\'s own code, never an outside source\'s.',
  },
  {
    path: 'src/oracle/PriceGuardRules.sol',
    member: 'getAssetPriceStatus',
    type: 'IPriceGuard',
    reason: 'The guard asking itself, inside a static frame: whether a bound token\'s underlying has a price source. The reply is the platform\'s own code, never an outside source\'s.',
  },
  {
    path: 'src/oracle/PriceGuardRules.sol',
    member: 'sequencerOutageBetween',
    type: 'IPriceGuard',
    reason: 'The guard asking itself, inside a static frame: the outage time a silence leaves out. The reply is the platform\'s own code, never an outside source\'s.',
  },
  {
    path: 'src/oracle/PriceGuardRules.sol',
    member: 'staticcall',
    reason: 'The guard asking itself, inside a static frame: whether a price is vouched for at the version in force; its refusals are read by selector. The reply is the platform\'s own code, never an outside source\'s.',
  },
  {
    path: 'src/oracle/PriceGuard.sol',
    member: 'CLOCK',
    type: 'PriceGuardReader',
    reason: 'The constructor reading the clock of the reader deployed with it, to hold its outage record: the platform\'s own code, once.',
  },
  {
    path: 'src/oracle/PriceGuardRules.sol',
    member: 'rateEntry',
    type: 'IVersionedFeedRegistry',
    reason: 'A rate binding\'s setter reading the chain\'s own VaipakamFeedRegistry, the platform\'s own code; never on a price read.',
  },
  {
    path: 'src/oracle/PriceGuardRules.sol',
    member: 'entry',
    type: 'IVersionedFeedRegistry',
    reason: 'As rateEntry: the setter reading the platform\'s own registry.',
  },
];

const RAW = new Set(['call', 'staticcall', 'delegatecall']);

/** Every `.sol` file under src/oracle/, as a contracts-relative POSIX path. */
export function oracleSources(dir = ORACLE_DIR) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.sol')) out.push(relative(CONTRACTS_DIR, p).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

function lineOf(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** The called expression with any `{gas: ...}` options taken off. */
function callee(expr) {
  return expr && expr.nodeType === 'FunctionCallOptions' ? expr.expression : expr;
}

/** `X(a)` where X names a type (a contract or interface): the type's name. */
function convertedType(expr) {
  if (!expr || expr.nodeType !== 'FunctionCall' || (expr.arguments || []).length !== 1) return null;
  const e = expr.expression;
  if (e && e.nodeType === 'Identifier' && /^[A-Z]/.test(e.name)) return e.name;
  return null;
}

function isAllowed(path, member, type) {
  return ALLOWED.some((a) => a.path === path && a.member === member && (a.type || null) === (type || null));
}

/** Findings in one AST. Pure. `text` is the file's source, for line numbers. */
export function findingsIn(path, ast, text = '') {
  const findings = [];
  const at = (node) => lineOf(text, Number(String(node.src || '0').split(':')[0]));
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.nodeType === 'TryStatement') {
      const call = node.externalCall;
      const target = call && callee(call.expression);
      const onThis = target && target.nodeType === 'MemberAccess' && target.expression
        && target.expression.nodeType === 'Identifier' && target.expression.name === 'this';
      if (!onThis) findings.push({ path, line: at(node), what: 'a try on an outside call (a reply in another shape reverts the caller)' });
    }
    if (node.nodeType === 'FunctionCall') {
      const target = callee(node.expression);
      if (target && target.nodeType === 'MemberAccess') {
        const member = target.memberName;
        if (RAW.has(member) && path !== HOME && !isAllowed(path, member, null)) {
          findings.push({ path, line: at(node), what: `a raw .${member} outside ${HOME} (copies the whole reply, unchecked)` });
        }
        const type = convertedType(target.expression);
        if (type && !RAW.has(member) && !isAllowed(path, member, type)) {
          findings.push({ path, line: at(node), what: `a high-level call ${type}(..).${member} (its reply is decoded without a shape check)` });
        }
      }
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') visit(v);
  };
  visit(ast);
  return findings;
}

/** Every finding over `asts`. Pure. */
export function verdict(asts, sourceText = () => '') {
  const findings = [];
  for (const [path, ast] of asts) findings.push(...findingsIn(path, ast, sourceText(path)));
  return findings;
}

/** Allowances that match no call, so a stale entry cannot linger. */
export function staleAllowances(asts) {
  const used = new Set();
  for (const [path, ast] of asts) {
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(visit);
      if (node.nodeType === 'FunctionCall') {
        const target = callee(node.expression);
        if (target && target.nodeType === 'MemberAccess') {
          const type = RAW.has(target.memberName) ? null : convertedType(target.expression);
          ALLOWED.forEach((a, i) => {
            if (a.path === path && a.member === target.memberName && (a.type || null) === type) used.add(i);
          });
        }
      }
      for (const v of Object.values(node)) if (v && typeof v === 'object') visit(v);
    };
    visit(ast);
  }
  return ALLOWED.filter((_, i) => !used.has(i));
}

export function main(argv = process.argv.slice(2)) {
  let solc;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--solc' && argv[i + 1]) solc = argv[++i];
    else {
      console.error(`check-oracle-outside-reads: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  solc ||= findSolc();
  if (!solc) {
    console.error('  ✗ no solc found for this tree — run `forge build --skip test` once, or pass --solc');
    return 1;
  }
  const files = oracleSources();
  let parsed;
  try {
    parsed = parse(files, solc);
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    return 1;
  }
  if (parsed.errors.length) {
    for (const e of parsed.errors) console.error(`  ✗ ${e}`);
    return 1;
  }
  const missing = files.filter((f) => !parsed.asts.has(f));
  if (missing.length) {
    for (const f of missing) console.error(`  ✗ no AST for ${f}`);
    return 1;
  }
  let fail = 0;
  for (const a of staleAllowances(parsed.asts)) {
    console.error(`  ✗ allowance matches no call: ${a.path} ${a.type ? a.type + '(..).' : '.'}${a.member} — remove it`);
    fail = 1;
  }
  const findings = verdict(parsed.asts, (p) => readFileSync(join(CONTRACTS_DIR, p), 'utf8'));
  for (const f of findings) {
    console.error(`  ✗ ${f.path}:${f.line} ${f.what} — read through ${HOME}, or allow the call with its reason`);
    fail = 1;
  }
  if (!fail) console.log(`  ✓ ${files.length} oracle files: every outside read goes through ${HOME}`);
  return fail;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
