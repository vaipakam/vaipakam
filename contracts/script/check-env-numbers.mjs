#!/usr/bin/env node
/**
 * check-env-numbers.mjs — a script narrows an environment number only through
 * script/lib/EnvNumbers.sol.
 *
 * `uint32(vm.envUint("X"))` keeps the low 32 bits of whatever X holds and says
 * nothing, so a chain id or a wait with one digit too many becomes another
 * valid looking figure. EnvNumbers refuses such a value and names the
 * variable. A plain cast, or a SafeCast that names no variable, whose argument
 * reads the environment is refused here.
 *
 * It reads the parser's AST of every file under script/, like the signer seam
 * guard whose parser it uses. Not covered: a value first stored in a uint256
 * variable and narrowed later.
 *
 * Usage: node script/check-env-numbers.mjs [--solc <path>]
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, findSolc, parse, scriptSources } from './check-signer-seam.mjs';

/** The library that reads them. */
export const HOME = 'script/lib/EnvNumbers.sol';

const NARROW_TYPE = /^u?int(\d+)$/;
const SAFE_CAST = /^toU?int\d+$/;

/** The type a call narrows its argument to, or null. */
function narrows(call) {
  const e = call.expression;
  if (e?.nodeType === 'ElementaryTypeNameExpression') {
    const name = e.typeName?.name ?? e.typeName;
    const m = NARROW_TYPE.exec(name);
    return m && Number(m[1]) < 256 ? name : null;
  }
  return e?.nodeType === 'MemberAccess' && SAFE_CAST.test(e.memberName) ? e.memberName : null;
}

/** Whether anything under `node` reads the environment as a number. */
function readsEnvNumber(node) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(readsEnvNumber);
  if (node.nodeType === 'FunctionCall' && node.expression?.nodeType === 'MemberAccess' && /^env(Uint|Int|Or)$/.test(node.expression.memberName)) return true;
  return Object.values(node).some((v) => v && typeof v === 'object' && readsEnvNumber(v));
}

/** Findings in one AST. Pure. `text` is the file's source, for line numbers. */
export function findingsIn(path, ast, text = '') {
  const findings = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.nodeType === 'FunctionCall') {
      const to = narrows(node);
      if (to && readsEnvNumber(node.arguments)) {
        const at = Number(String(node.src || '0').split(':')[0]);
        findings.push({ path, line: Buffer.from(text).subarray(0, at).toString().split('\n').length, to });
        return;
      }
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') visit(v);
  };
  visit(ast);
  return findings;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.length && !(argv.length === 2 && argv[0] === '--solc')) {
    console.error(`check-env-numbers: unknown arguments ${argv.join(' ')}`);
    return 2;
  }
  const solc = argv[1] || findSolc();
  if (!solc) {
    console.error('  ✗ no solc found for this tree — run `forge build --skip test` once, or pass --solc');
    return 1;
  }
  const files = scriptSources();
  let parsed;
  try {
    parsed = parse(files, solc);
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    return 1;
  }
  const errors = [...parsed.errors, ...files.filter((f) => !parsed.asts.has(f)).map((f) => `no AST for ${f}`)];
  const findings = files.filter((f) => f !== HOME && parsed.asts.has(f)).flatMap((f) => findingsIn(f, parsed.asts.get(f), readFileSync(join(CONTRACTS_DIR, f), 'utf8')));
  for (const e of errors) console.error(`  ✗ ${e}`);
  for (const f of findings) console.error(`  ✗ ${f.path}:${f.line} narrows an environment number with ${f.to} — read it through ${HOME}`);
  if (errors.length || findings.length) return 1;
  console.log(`  ✓ ${files.length} script files: every narrowed environment number is read through ${HOME}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
