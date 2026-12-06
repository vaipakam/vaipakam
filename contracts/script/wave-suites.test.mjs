// node --test contracts/script/wave-suites.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { declarations, importsOf, selectSuites, stripComments, main } from './wave-suites.mjs';

const SOURCES = new Map([
  ['src/libraries/LibA.sol', 'library LibA { function f() internal {} }'],
  ['src/libraries/LibB.sol', 'import {LibA} from "./LibA.sol";\nlibrary LibB { function g() internal { LibA.f(); } }'],
  ['src/facets/XFacet.sol', 'import {LibB} from "../libraries/LibB.sol";\ncontract XFacet { function x() external { LibB.g(); } }'],
  ['src/facets/YFacet.sol', 'import {XFacet} from "./XFacet.sol";\ncontract YFacet { function y() external {} }'],
  ['src/facets/ZFacet.sol', 'contract ZFacet {}'],
  ['src/BaseThing.sol', 'abstract contract BaseThing {}'],
  ['src/facets/WFacet.sol', 'import {BaseThing} from "../BaseThing.sol";\ncontract WFacet is BaseThing {}'],
]);
const SUITES = new Map([
  ['XTest', 'contract XTest { function t() public { XFacet(d).x(); } }'],
  ['YTest', 'contract YTest { function t() public { YFacet(d).y(); } }'],
  ['ZTest', 'contract ZTest { // XFacet in a comment only\n function t() public { ZFacet(d); } }'],
  ['WTest', 'contract WTest { function t() public { WFacet(d); } }'],
  ['LibTest', 'contract LibTest { function t() public { LibA.f(); } }'],
]);
const pick = (src, suites = []) => [...selectSuites(SOURCES, SUITES, src, suites).keys()];

test('declarations and imports are read past comments', () => {
  assert.deepEqual(declarations('// contract Fake {}\n/* library Nope */ abstract contract A {} library L {} interface I {}'), [
    { name: 'A', kind: 'abstract' },
    { name: 'L', kind: 'library' },
    { name: 'I', kind: 'interface' },
  ]);
  assert.deepEqual(importsOf('src/facets/X.sol', '// import "./Gone.sol";\nimport {A} from "../libraries/A.sol";\nimport "forge-std/Test.sol";'), ['src/libraries/A.sol']);
  assert.equal(stripComments('a // b\nc /* d\ne */ f').replace(/\s+/g, ' '), 'a c f');
});

test('a library change reaches the facets that inline it, through other libraries', () => {
  assert.deepEqual(pick(['src/libraries/LibA.sol']), ['LibTest', 'XTest']);
});

test('a facet change stops at the facet: its importers are not inlined', () => {
  assert.deepEqual(pick(['src/facets/XFacet.sol']), ['XTest']);
});

test('an abstract base reaches the contracts that inherit it', () => {
  assert.deepEqual(pick(['src/BaseThing.sol']), ['WTest']);
});

test('a name in a comment does not select a suite; a changed suite is always selected', () => {
  assert.deepEqual(pick(['src/facets/XFacet.sol'], ['ZTest']), ['XTest', 'ZTest']);
  assert.deepEqual(pick([], ['Gone']), []);
});

test('the CLI reads the change from git and refuses a head that is not checked out', () => {
  const root = mkdtempSync(join(tmpdir(), 'wave-suites-'));
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q');
  const c = join(root, 'contracts');
  mkdirSync(join(c, 'src/libraries'), { recursive: true });
  mkdirSync(join(c, 'src/facets'), { recursive: true });
  mkdirSync(join(c, 'test'), { recursive: true });
  for (const [p, t] of SOURCES) writeFileSync(join(c, p), t);
  for (const [s, t] of SUITES) writeFileSync(join(c, 'test', `${s}.t.sol`), t);
  git('add', '-A');
  git('commit', '-qm', 'base');
  writeFileSync(join(c, 'src/libraries/LibB.sol'), `${SOURCES.get('src/libraries/LibB.sol')}\n// changed`);
  git('commit', '-qam', 'change');
  const lines = [];
  const errs = [];
  assert.equal(main(['--base', 'HEAD~1', '--why'], { contracts: c, log: (l) => lines.push(l), err: (l) => errs.push(l) }), 0);
  assert.deepEqual(lines, ['XTest\tnames XFacet (src/facets/XFacet.sol)']);
  assert.match(errs.at(-1), /1 source file\(s\) and 0 top-level suite\(s\) changed; 1 of 5 suites selected/);
  assert.equal(main(['--base', 'HEAD~1', '--head', 'HEAD~1'], { contracts: c, log: () => {}, err: () => {} }), 2);
  assert.equal(main(['--head', 'HEAD'], { contracts: c, log: () => {}, err: () => {} }), 2);
});
