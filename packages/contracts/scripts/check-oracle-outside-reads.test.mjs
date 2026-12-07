// Tests for contracts/script/check-oracle-outside-reads.mjs: every outside
// read in the oracle code goes through the one safe read.

import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import {
  ALLOWED,
  HOME,
  findingsIn,
  oracleSources,
} from '../../../contracts/script/check-oracle-outside-reads.mjs';
import { findSolc } from '../../../contracts/script/check-signer-seam.mjs';

const ident = (name) => ({ nodeType: 'Identifier', name });
const member = (expression, memberName) => ({ nodeType: 'MemberAccess', memberName, expression });
const call = (expression, args = []) => ({ nodeType: 'FunctionCall', expression, arguments: args, src: '0:1:0' });
const opts = (expression) => ({ nodeType: 'FunctionCallOptions', expression, names: ['gas'], options: [] });
const unit = (...statements) => ({ nodeType: 'SourceUnit', nodes: [{ nodeType: 'Block', statements }] });
const tryOf = (externalCall) => ({ nodeType: 'TryStatement', externalCall, clauses: [], src: '0:1:0' });

const P = 'src/oracle/X.sol';

test('a try on an outside interface is a finding', () => {
  const f = findingsIn(P, unit(tryOf(call(member(call(ident('ITellor'), [ident('o')]), 'getDataBefore')))));
  assert.equal(f.length, 2); // the try, and the call it makes
  assert.match(f[0].what, /try/);
});

test('a try on this is not a finding', () => {
  assert.deepEqual(findingsIn(P, unit(tryOf(call(member(ident('this'), 'getAssetPrice'))))), []);
});

test('a high-level call on a converted address is a finding, with or without a gas option', () => {
  assert.equal(findingsIn(P, unit(call(member(call(ident('IFoo'), [ident('a')]), 'bar')))).length, 1);
  assert.equal(findingsIn(P, unit(call(opts(member(call(ident('IFoo'), [ident('a')]), 'bar'))))).length, 1);
});

test('a raw staticcall outside the safe read is a finding, inside it is not', () => {
  const raw = unit(call(opts(member(ident('feed'), 'staticcall')), [ident('d')]));
  assert.equal(findingsIn(P, raw).length, 1);
  assert.deepEqual(findingsIn(HOME, raw), []);
});

test('abi.encodeCall on an interface member is not a call', () => {
  const enc = unit(call(member(ident('abi'), 'encodeCall'), [member(ident('ITellor'), 'getDataBefore')]));
  assert.deepEqual(findingsIn(P, enc), []);
});

test('every allowance names its reason', () => {
  for (const a of ALLOWED) assert.ok(a.reason && a.reason.length > 20, `${a.path} ${a.member}`);
});

test('the oracle tree is clean, and a try on an outside source in it would be caught', () => {
  const solc = findSolc();
  if (!solc) return; // no solc in this environment: the gate run covers it
  const out = execFileSync(process.execPath, ['contracts/script/check-oracle-outside-reads.mjs'], {
    cwd: join(import.meta.dirname, '../../..'),
    encoding: 'utf8',
  });
  assert.match(out, /every outside read/);
  assert.ok(oracleSources().length > 5);
  // A parsed source with the old shape of the bug is a finding.
  const dir = mkdtempSync(join(tmpdir(), 'oracle-check-'));
  const src = 'pragma solidity ^0.8.29; interface T { function g() external view returns (bytes memory, uint256); }\n'
    + 'contract C { function r(address o) external view returns (uint256 t) { try T(o).g() returns (bytes memory, uint256 x) { t = x; } catch {} } }';
  writeFileSync(join(dir, 'C.sol'), src);
  const { asts } = parseAbs(solc, join(dir, 'C.sol'), src);
  const f = findingsIn(P, asts, src);
  assert.ok(f.some((x) => /try/.test(x.what)));
});

function parseAbs(solc, path, content) {
  const input = { language: 'Solidity', sources: { [path]: { content } }, settings: { stopAfter: 'parsing', outputSelection: { '*': { '': ['ast'] } } } };
  const out = JSON.parse(execFileSync(solc, ['--standard-json'], { input: JSON.stringify(input), encoding: 'utf8' }));
  return { asts: out.sources[path].ast };
}
