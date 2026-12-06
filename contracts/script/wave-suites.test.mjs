// node --test contracts/script/wave-suites.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { declarations, importsOf, parseRemappings, selectSuites, stripComments, main } from './wave-suites.mjs';

const SOURCES = new Map([
  ['src/libraries/LibA.sol', 'library LibA { function f() internal {} }'],
  ['src/libraries/LibB.sol', 'import {LibA} from "./LibA.sol";\nlibrary LibB { function g() internal { LibA.f(); } }'],
  ['src/facets/XFacet.sol', 'import {LibB} from "../libraries/LibB.sol";\ncontract XFacet { function x() external { LibB.g(); } }'],
  ['src/facets/YFacet.sol', 'import {XFacet} from "./XFacet.sol";\ncontract YFacet { function y() external {} }'],
  ['src/facets/ZFacet.sol', 'contract ZFacet {}'],
  ['src/BaseThing.sol', 'abstract contract BaseThing {}'],
  ['src/facets/WFacet.sol', 'import {BaseThing} from "../BaseThing.sol";\ncontract WFacet is BaseThing {}'],
  ['src/vendor/IFeed.sol', 'interface IFeed {}'],
  ['src/Holder.sol', 'contract Holder {}'],
  ['src/facets/MakerFacet.sol', 'import {Holder} from "../Holder.sol";\ncontract MakerFacet { function m() external { new Holder(); } }'],
  ['src/facets/CallerFacet.sol', 'import {Holder} from "../Holder.sol";\ncontract CallerFacet { function c(Holder h) external {} }'],
  ['src/facets/VFacet.sol', 'import {IFeed} from "@vendor/IFeed.sol";\ncontract VFacet {}'],
]);
const REMAP = parseRemappings('@vendor/=src/vendor/\n@oz/=lib/oz/\n');
const SUITE_TEXT = new Map([
  ['XTest', 'contract XTest { function t() public { XFacet(d).x(); } }'],
  ['YTest', 'contract YTest { function t() public { YFacet(d).y(); } }'],
  ['ZTest', 'contract ZTest { // XFacet in a comment only\n function t() public { ZFacet(d); } }'],
  ['WTest', 'contract WTest { function t() public { WFacet(d); } }'],
  ['LibTest', 'contract LibTest { function t() public { LibA.f(); } }'],
  ['VTest', 'contract VTest { function t() public { VFacet(d); } }'],
  ['MakerTest', 'contract MakerTest { function t() public { MakerFacet(d); } }'],
  ['CallerTest', 'contract CallerTest { function t() public { CallerFacet(d); } }'],
  ['SetupLike', 'import "./helpers/Fixture.sol";\ncontract SetupLike {}'],
  ['UsesSetup', 'import {SetupLike} from "./SetupLike.t.sol";\ncontract UsesSetup is SetupLike {}'],
]);
const SUITES = SUITE_TEXT; // stems, for the CLI fixture
const TESTS = new Map([
  ...[...SUITE_TEXT].map(([s, text]) => [`test/${s}.t.sol`, text]),
  ['test/helpers/Fixture.sol', 'contract Fixture {}'],
  ['test/scenarios/Deep.t.sol', 'import "../helpers/Fixture.sol";\ncontract Deep {}'],
]);
const pick = (changed) => [...selectSuites(SOURCES, TESTS, changed, REMAP).keys()].sort();

test('declarations and imports are read past comments', () => {
  assert.deepEqual(declarations('// contract Fake {}\n/* library Nope */ abstract contract A {} library L {} interface I {}'), [
    { name: 'A', kind: 'abstract' },
    { name: 'L', kind: 'library' },
    { name: 'I', kind: 'interface' },
  ]);
  assert.deepEqual(
    importsOf('src/facets/X.sol', '// import "./Gone.sol";\nimport {A} from "../libraries/A.sol";\nimport "forge-std/Test.sol";\nimport {F} from "@vendor/F.sol";', REMAP),
    ['src/libraries/A.sol', 'forge-std/Test.sol', 'src/vendor/F.sol'],
  );
  assert.equal(stripComments('a // b\nc /* d\ne */ f').replace(/\s+/g, ' '), 'a c f');
});

test('a library change reaches the facets that inline it, through other libraries', () => {
  assert.deepEqual(pick(['src/libraries/LibA.sol']), ['LibTest', 'XTest']);
  assert.deepEqual(pick([]), []);
});

test('a facet change stops at the facet: its importers are not inlined', () => {
  assert.deepEqual(pick(['src/facets/XFacet.sol']), ['XTest']);
});

test('an abstract base reaches the contracts that inherit it', () => {
  assert.deepEqual(pick(['src/BaseThing.sol']), ['WTest']);
});

test('a concrete contract reaches the importer that creates it, not one that only calls it', () => {
  assert.deepEqual(pick(['src/Holder.sol']), ['MakerTest']);
});

test('a remapped import carries an interface change to its importers', () => {
  assert.deepEqual(pick(['src/vendor/IFeed.sol']), ['VTest']);
});

test('a name in a comment does not select a suite; a changed suite is always selected', () => {
  assert.deepEqual(pick(['src/facets/XFacet.sol', 'test/ZTest.t.sol']), ['XTest', 'ZTest']);
  assert.deepEqual(pick(['test/Gone.t.sol']), []);
});

test('a changed test helper or shared base selects every suite that imports it', () => {
  assert.deepEqual(pick(['test/helpers/Fixture.sol']), ['SetupLike', 'UsesSetup']);
  assert.deepEqual(pick(['test/SetupLike.t.sol']), ['SetupLike', 'UsesSetup']);
  const why = selectSuites(SOURCES, TESTS, ['test/helpers/Fixture.sol'], REMAP);
  assert.equal(why.get('UsesSetup'), 'imports test/helpers/Fixture.sol, which changed');
});

test('the CLI reads the change from git and refuses a head that is not checked out', () => {
  const root = mkdtempSync(join(tmpdir(), 'wave-suites-'));
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q');
  const c = join(root, 'contracts');
  mkdirSync(join(c, 'src/libraries'), { recursive: true });
  mkdirSync(join(c, 'src/facets'), { recursive: true });
  mkdirSync(join(c, 'src/vendor'), { recursive: true });
  mkdirSync(join(c, 'test'), { recursive: true });
  for (const [p, t] of SOURCES) writeFileSync(join(c, p), t);
  mkdirSync(join(c, 'test/helpers'), { recursive: true });
  mkdirSync(join(c, 'test/scenarios'), { recursive: true });
  for (const [p, t] of TESTS) writeFileSync(join(c, p), t);
  writeFileSync(join(c, 'remappings.txt'), '@vendor/=src/vendor/\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  writeFileSync(join(c, 'src/libraries/LibB.sol'), `${SOURCES.get('src/libraries/LibB.sol')}\n// changed`);
  git('commit', '-qam', 'change');
  const lines = [];
  const errs = [];
  assert.equal(main(['--base', 'HEAD~1', '--why'], { contracts: c, log: (l) => lines.push(l), err: (l) => errs.push(l) }), 0);
  assert.deepEqual(lines, ['XTest\tnames XFacet (src/facets/XFacet.sol)']);
  assert.match(errs.at(-1), /1 source file\(s\) and 0 test file\(s\) changed; 1 of 10 suites selected/);
  assert.equal(main(['--base', 'HEAD~1', '--head', 'HEAD~1'], { contracts: c, log: () => {}, err: () => {} }), 2);
  assert.equal(main(['--head', 'HEAD'], { contracts: c, log: () => {}, err: () => {} }), 2);
  // A deleted source is read from the fork point, so suites naming it are selected.
  git('rm', '-q', 'contracts/src/facets/ZFacet.sol');
  git('commit', '-qm', 'delete');
  const del = [];
  assert.equal(main(['--base', 'HEAD~1', '--why'], { contracts: c, log: (l) => del.push(l), err: () => {} }), 0);
  assert.deepEqual(del, ['ZTest\tnames ZFacet (src/facets/ZFacet.sol)']);
  assert.throws(() => main(['--base', 'no-such-ref'], { contracts: c, log: () => {}, err: () => {} }), /bad revision/);
});
