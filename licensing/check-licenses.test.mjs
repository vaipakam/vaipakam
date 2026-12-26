// SPDX-License-Identifier: BUSL-1.1
/**
 * Tests for check-licenses.mjs and apply-headers.mjs (#4447). Each case builds
 * a small copy of the repository's licensing files in a temporary directory,
 * breaks one thing, and reads the refusal.
 *
 *   node --test licensing/check-licenses.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { check, plusFourYears, solidityImports } from './check-licenses.mjs';
import { applyHeaders, setLicenseField } from './apply-headers.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAP = JSON.parse(readFileSync(join(REPO, 'licensing.json'), 'utf8'));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

/** A clean tree: the licensing files, the outside copies, and one file per group. */
function fixture({ withGit = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'licenses-'));
  dirs.push(root);
  const copy = (p) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    cpSync(join(REPO, p), join(root, p));
  };
  copy('licensing.json');
  copy('LICENSING.md');
  copy(MAP.grants.file);
  if (MAP.grants.servedBy) copy(MAP.grants.servedBy);
  for (const g of Object.values(MAP.groups)) {
    [...g.licenseFiles, ...g.noticeFiles].forEach(copy);
    if (g.changeLicenseTerm) copy(g.changeLicenseTerm);
  }
  MAP.thirdParty.forEach((t) => {
    copy(t.path);
    if (t.noticeFile) copy(t.noticeFile);
  });
  for (const g of Object.values(MAP.groups)) (g.except ?? []).forEach((e) => write(root, e.path, '// SPDX-License-Identifier: BUSL-1.1\npragma solidity 0.8.29;\n'));
  (MAP.holderMirrors ?? []).forEach((m) => copy(m.path));
  write(root, 'contracts/src/Own.sol', '// SPDX-License-Identifier: BUSL-1.1\npragma solidity 0.8.29;\n');
  write(root, 'contracts/src/interfaces/IOwn.sol', '// SPDX-License-Identifier: Apache-2.0\npragma solidity 0.8.29;\n');
  write(root, 'package.json', '{\n  "name": "root",\n  "version": "0.0.0",\n  "license": "BUSL-1.1"\n}\n');
  write(root, 'packages/contracts/package.json', '{\n  "name": "@x/contracts",\n  "version": "0.0.1",\n  "license": "Apache-2.0"\n}\n');
  if (withGit) {
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  }
  return root;
}

function write(root, p, text) {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
}

const run = (root, opts = {}) => check({ root, base: null, releaseDay: null, ...opts });
const has = (errors, needle) => assert.ok(errors.some((e) => e.includes(needle)), `expected a refusal naming "${needle}", got:\n${errors.join('\n')}`);

test('a clean tree passes', () => {
  assert.deepEqual(run(fixture()), []);
});

test('the repository itself passes', () => {
  assert.deepEqual(check({ root: REPO, base: null, releaseDay: null }), []);
});

test('a wrong Solidity header is refused', () => {
  const root = fixture();
  write(root, 'contracts/src/Own.sol', '// SPDX-License-Identifier: MIT\npragma solidity 0.8.29;\n');
  has(run(root), 'contracts/src/Own.sol: header says MIT, the map says BUSL-1.1');
});

test('an interface under the BUSL header is refused', () => {
  const root = fixture();
  write(root, 'contracts/src/interfaces/IOwn.sol', '// SPDX-License-Identifier: BUSL-1.1\n');
  has(run(root), 'contracts/src/interfaces/IOwn.sol: header says BUSL-1.1, the map says Apache-2.0');
});

test('a Solidity file without a header is refused', () => {
  const root = fixture();
  write(root, 'contracts/src/Bare.sol', 'pragma solidity 0.8.29;\n');
  has(run(root), 'contracts/src/Bare.sol: no SPDX header');
});

test('a wrong header on another kind of file is refused', () => {
  const root = fixture();
  write(root, 'apps/x/index.ts', '// SPDX-License-Identifier: MIT\nexport {};\n');
  has(run(root), 'apps/x/index.ts: header says MIT');
});

test('a missing or wrong package.json license field is refused', () => {
  const root = fixture();
  write(root, 'package.json', '{\n  "name": "root"\n}\n');
  write(root, 'packages/contracts/package.json', '{\n  "name": "@x/contracts",\n  "license": "BUSL-1.1"\n}\n');
  const errors = run(root);
  has(errors, 'package.json: license field is null, the map says "BUSL-1.1"');
  has(errors, 'packages/contracts/package.json: license field is "BUSL-1.1", the map says "Apache-2.0"');
});

test('an unlisted outside copy is refused with the instruction', () => {
  const root = fixture();
  write(root, 'contracts/src/Copied.sol', '// SPDX-License-Identifier: GPL-2.0-or-later\n');
  has(run(root), 'list it under thirdParty');
});

test('a listed outside copy keeps its own license, and one relicensed is refused', () => {
  const root = fixture();
  assert.deepEqual(run(root), []);
  const t = MAP.thirdParty[0];
  write(root, t.path, '// SPDX-License-Identifier: BUSL-1.1\n');
  has(run(root), `${t.path}: header says BUSL-1.1, but the map lists it as an outside copy under ${t.license}`);
});

test('an MIT outside copy keeps its upstream notice', () => {
  const t = MAP.thirdParty.find((x) => x.license === 'MIT');
  const missing = fixture();
  rmSync(join(missing, t.noticeFile));
  has(run(missing), `${t.noticeFile}: the notice of ${t.path} is missing`);

  const emptied = fixture();
  write(emptied, t.noticeFile, 'The MIT License\n');
  has(run(emptied), `${t.noticeFile}: does not carry the upstream copyright line`);

  const unnamed = fixture();
  const map = structuredClone(MAP);
  delete map.thirdParty.find((x) => x.path === t.path).noticeFile;
  write(unnamed, 'licensing.json', JSON.stringify(map, null, 2));
  has(run(unnamed), `${t.path}: an MIT outside copy with no noticeFile`);
});

test('a missing group LICENSE is refused', () => {
  const root = fixture();
  rmSync(join(root, 'packages/lend-kit/LICENSE'));
  has(run(root), 'packages/lend-kit/LICENSE: the apache group');
});

test('a LICENSE without the copyright line is refused', () => {
  const root = fixture();
  const p = join(root, 'NOTICE');
  writeFileSync(p, readFileSync(p, 'utf8').replace(MAP.copyright, 'Copyright (c) someone else'));
  has(run(root), 'NOTICE: does not carry the copyright line');
});

test('a LICENSE with a vague Change Date is refused', () => {
  const root = fixture();
  const p = join(root, 'LICENSE');
  writeFileSync(p, readFileSync(p, 'utf8').replace(/^Change Date:.*$/m, 'Change Date: 5 years after production deployment'));
  has(run(root), 'is not a concrete YYYY-MM-DD date');
});

test('a release day that does not match the Change Date is refused, and the matching one passes', () => {
  const root = fixture();
  const date = /^Change Date:\s*(\S+)/m.exec(readFileSync(join(root, 'LICENSE'), 'utf8'))[1];
  const day = `${Number(date.slice(0, 4)) - 4}${date.slice(4)}`;
  assert.deepEqual(run(root, { releaseDay: day }), []);
  has(run(root, { releaseDay: '2020-01-01' }), 'is not the release day 2020-01-01 plus four years');
});

test('plusFourYears', () => {
  assert.equal(plusFourYears('2026-12-13'), '2030-12-13');
  assert.equal(plusFourYears('2028-02-29'), '2032-02-29');
});

test('the grants list may widen but never narrow', () => {
  const root = fixture();
  const file = join(root, MAP.grants.file);
  writeFileSync(file, `${readFileSync(file, 'utf8').trimEnd()}\n\n## 2027-01-05: Example grant\n\nAn example widening.\n`);
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');

  // Adding an entry passes.
  writeFileSync(file, `${readFileSync(file, 'utf8').trimEnd()}\n\n## 2027-02-01: Another grant\n\nMore.\n`);
  assert.deepEqual(run(root, { base: 'HEAD' }), []);

  // Changing an existing entry is refused.
  writeFileSync(file, readFileSync(file, 'utf8').replace('An example widening.', 'A narrower grant.'));
  has(run(root, { base: 'HEAD' }), 'the entry "## 2027-01-05: Example grant" was removed or changed');

  // Removing it is refused.
  writeFileSync(file, readFileSync(file, 'utf8').replace(/## 2027-01-05[\s\S]*?(?=## 2027-02-01)/, ''));
  has(run(root, { base: 'HEAD' }), 'was removed or changed');
});

test('a renamed grants file is still compared with the base', () => {
  const root = fixture({ withGit: true });
  const old = join(root, MAP.grants.file);
  writeFileSync(old, `${readFileSync(old, 'utf8').trimEnd()}\n\n## 2027-01-05: Example grant\n\nAn example widening.\n`);
  git(root, 'add', '-A');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'grant');

  // The same list under a new name, named there by licensing.json.
  const renamed = 'licensing/grants-renamed.md';
  const map = JSON.parse(readFileSync(join(root, 'licensing.json'), 'utf8'));
  map.grants.file = renamed;
  writeFileSync(join(root, 'licensing.json'), JSON.stringify(map, null, 2));
  const text = readFileSync(old, 'utf8');
  write(root, renamed, text);
  rmSync(old);
  const grantsErrors = (errors) => errors.filter((e) => e.includes('was removed or changed') || e.includes('was not compared'));
  assert.deepEqual(grantsErrors(run(root, { base: 'HEAD' })), []);

  write(root, renamed, text.replace(/## 2027-01-05[\s\S]*$/, ''));
  has(run(root, { base: 'HEAD' }), 'the entry "## 2027-01-05: Example grant" was removed or changed');
});

test('a base that names a grants file it does not hold is refused', () => {
  const root = fixture({ withGit: true });
  git(root, 'rm', '-q', '--cached', MAP.grants.file);
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'drop');
  has(run(root, { base: 'HEAD' }), 'was not compared');
});

test('every import form names its path', () => {
  const root = fixture();
  const forms = ['import "./A.sol";', 'import "./B.sol" as B;', 'import {C} from "./C.sol";', 'import * as D from "./D.sol";'];
  assert.deepEqual(solidityImports(root, 'contracts/src/X.sol', forms.join('\n')), ['A', 'B', 'C', 'D'].map((n) => `contracts/src/${n}.sol`));
});

test('a malformed grants heading is refused', () => {
  const root = fixture();
  const file = join(root, MAP.grants.file);
  writeFileSync(file, `${readFileSync(file, 'utf8').trimEnd()}\n\n## someday: vague\n`);
  has(run(root), 'is not "## YYYY-MM-DD: <title>"');
});

test('a base that cannot be read is refused', () => {
  const root = fixture({ withGit: true });
  has(run(root, { base: 'no-such-ref' }), 'base no-such-ref cannot be read');
});

test('an app copyright line naming another holder is refused', () => {
  const root = fixture();
  const m = MAP.holderMirrors[0];
  const p = join(root, m.path);
  writeFileSync(p, readFileSync(p, 'utf8').replace('Rajasekar S P (proprietor of Vaipakam)', 'Someone Else'));
  has(run(root), `${m.path}: does not name the copyright holder`);
});

test('LICENSING.md out of step with the map is refused', () => {
  const root = fixture();
  writeFileSync(join(root, 'LICENSING.md'), 'edited by hand\n');
  has(run(root), 'LICENSING.md is out of step');
});

test('apply-headers brings a broken tree back, touching only the license lines', () => {
  const root = fixture();
  write(root, 'contracts/src/Own.sol', '// SPDX-License-Identifier: MIT\npragma solidity 0.8.29;\n');
  write(root, 'contracts/src/interfaces/IOwn.sol', '/* SPDX-License-Identifier: BUSL-1.1 */\npragma solidity 0.8.29;\n');
  write(root, 'package.json', '{\n  "name": "root",\n  "version": "0.0.0",\n  "description": "a \\u2014 b"\n}\n');
  const t = MAP.thirdParty[0];
  const outside = readFileSync(join(root, t.path), 'utf8');
  const changes = applyHeaders({ root });
  assert.equal(changes.length, 3);
  assert.deepEqual(run(root), []);
  assert.equal(readFileSync(join(root, 'contracts/src/interfaces/IOwn.sol'), 'utf8'), '/* SPDX-License-Identifier: Apache-2.0 */\npragma solidity 0.8.29;\n');
  assert.equal(readFileSync(join(root, 'package.json'), 'utf8'), '{\n  "name": "root",\n  "version": "0.0.0",\n  "license": "BUSL-1.1",\n  "description": "a \\u2014 b"\n}\n');
  assert.equal(readFileSync(join(root, t.path), 'utf8'), outside);
});

test('setLicenseField replaces an existing field in place', () => {
  assert.equal(setLicenseField('{\n  "name": "x",\n  "license": "MIT"\n}\n', 'BUSL-1.1'), '{\n  "name": "x",\n  "license": "BUSL-1.1"\n}\n');
});

test('an Apache file importing a BUSL file is refused', () => {
  const root = fixture();
  write(root, 'contracts/src/interfaces/IOwn.sol', '// SPDX-License-Identifier: Apache-2.0\npragma solidity 0.8.29;\nimport {Own} from "../Own.sol";\n');
  has(run(root), 'contracts/src/interfaces/IOwn.sol: is Apache-2.0 but imports contracts/src/Own.sol, which is BUSL-1.1');
});

test('an Apache file importing Apache files, remapped dependencies or outside copies passes', () => {
  const root = fixture();
  write(root, 'contracts/remappings.txt', '@openzeppelin/contracts/=lib/oz/contracts/\n');
  write(root, 'contracts/src/interfaces/IOther.sol', '// SPDX-License-Identifier: Apache-2.0\npragma solidity 0.8.29;\n');
  write(
    root,
    'contracts/src/interfaces/IOwn.sol',
    '// SPDX-License-Identifier: Apache-2.0\npragma solidity 0.8.29;\n// import {Own} from "../Own.sol";\nimport {IOther} from "./IOther.sol";\nimport {IERC20} from\n  "@openzeppelin/contracts/token/ERC20/IERC20.sol";\nimport "./IERC4907.sol";\n',
  );
  assert.deepEqual(run(root), []);
});

test('a file the Apache group excepts takes the default license', () => {
  const root = fixture();
  const e = MAP.groups.apache.except[0].path;
  write(root, e, '// SPDX-License-Identifier: Apache-2.0\npragma solidity 0.8.29;\n');
  has(run(root), `${e}: header says Apache-2.0, the map says BUSL-1.1`);
});

test('an exception the map lists must exist', () => {
  const root = fixture();
  const e = MAP.groups.apache.except[0].path;
  rmSync(join(root, e));
  has(run(root), `${e}: listed as an exception to the apache group but missing`);
});

test('a grants address that serves nothing is refused', () => {
  const root = fixture();
  const f = MAP.grants.servedBy;
  write(root, f, readFileSync(join(root, f), 'utf8').replace(/^\/license\/grants .*$/m, ''));
  has(run(root), `${f}: does not send /license/grants to ${MAP.grants.source}`);
});
