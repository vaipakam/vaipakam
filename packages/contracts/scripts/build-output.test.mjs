// Tests for contracts/script/build-output.mjs and the pre-deploy check's own
// folders (#5225 part 2; deploy rehearsal design §8, §9 and §18).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDigest, buildFiles, listText, main, normalizedIndex, openBuild, otherLocation, packBuild } from '../../../contracts/script/build-output.mjs';

const SCRIPT_DIR = fileURLToPath(new URL('../../../contracts/script/', import.meta.url));
const index = (time, hash = 'aa') => JSON.stringify({ paths: { artifacts: 'out' }, files: { 'src/A.sol': { lastModificationDate: time, contentHash: hash } } });

function scene(run) {
  const dir = mkdtempSync(join(tmpdir(), 'build-output-'));
  try {
    for (const d of ['out/A.sol', 'out/build-info', 'out-storage-layout/A.sol', 'cache', 'cache-storage-layout']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, 'out/A.sol/A.json'), '{"bytecode":"0x01"}');
    writeFileSync(join(dir, 'out/build-info/1.json'), '{}');
    writeFileSync(join(dir, 'out-storage-layout/A.sol/A.json'), '{"storage":[]}');
    writeFileSync(join(dir, 'cache/solidity-files-cache.json'), index(1));
    writeFileSync(join(dir, 'cache-storage-layout/solidity-files-cache.json'), index(1));
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const digestOf = (dir) => buildDigest(buildFiles(dir));

test('the list names every output file and both compile indexes, sorted, and the digest is its hash', () => {
  scene((dir) => {
    assert.deepEqual(
      buildFiles(dir).map(([p]) => p),
      ['cache-storage-layout/solidity-files-cache.json', 'cache/solidity-files-cache.json', 'out-storage-layout/A.sol/A.json', 'out/A.sol/A.json', 'out/build-info/1.json'],
    );
    const list = join(dir, 'list.txt');
    const log = console.log;
    let printed = '';
    console.log = (l) => (printed = l);
    try {
      assert.equal(main(['list', list], dir), 0);
    } finally {
      console.log = log;
    }
    assert.equal(readFileSync(list, 'utf8'), listText(buildFiles(dir)));
    assert.deepEqual(JSON.parse(printed), { buildDigest: digestOf(dir), files: 5 });
  });
});

test('a changed, added or removed output file changes the digest', () => {
  scene((dir) => {
    const before = digestOf(dir);
    writeFileSync(join(dir, 'out/A.sol/A.json'), '{"bytecode":"0x02"}');
    assert.notEqual(digestOf(dir), before);
    writeFileSync(join(dir, 'out/A.sol/A.json'), '{"bytecode":"0x01"}');
    assert.equal(digestOf(dir), before);
    writeFileSync(join(dir, 'out/A.sol/B.json'), '{}');
    assert.notEqual(digestOf(dir), before);
    rmSync(join(dir, 'out/A.sol/B.json'));
    writeFileSync(join(dir, 'out-storage-layout/A.sol/A.json'), '{"storage":[1]}');
    assert.notEqual(digestOf(dir), before);
  });
});

test('a compile index counts by what it says, not by file times or key order', () => {
  scene((dir) => {
    const before = digestOf(dir);
    writeFileSync(join(dir, 'cache/solidity-files-cache.json'), index(2));
    assert.equal(digestOf(dir), before);
    writeFileSync(join(dir, 'cache/solidity-files-cache.json.abi'), 'a note forge inspect writes');
    assert.equal(digestOf(dir), before);
    writeFileSync(join(dir, 'cache/solidity-files-cache.json'), index(1, 'bb'));
    assert.notEqual(digestOf(dir), before);
  });
  assert.equal(normalizedIndex('{"b":[{"y":1,"x":2}],"a":null}'), normalizedIndex('{"a":null,"b":[{"x":2,"y":1}]}'));
});

test('a missing folder, an empty one, a missing index and a link are refused by name', () => {
  scene((dir) => {
    rmSync(join(dir, 'cache/solidity-files-cache.json'));
    assert.throws(() => buildFiles(dir), /cache\/solidity-files-cache\.json is missing/);
  });
  scene((dir) => {
    rmSync(join(dir, 'out-storage-layout'), { recursive: true });
    assert.throws(() => buildFiles(dir), /out-storage-layout\/ is missing/);
    mkdirSync(join(dir, 'out-storage-layout'));
    assert.throws(() => buildFiles(dir), /out-storage-layout\/ holds no files/);
  });
  scene((dir) => {
    symlinkSync(join(dir, 'out/A.sol/A.json'), join(dir, 'out/A.sol/L.json'));
    assert.throws(() => buildFiles(dir), /out\/A\.sol\/L\.json is a symbolic link/);
  });
});

test("a run that points forge at other folders is refused, because the digest would describe another build", () => {
  const at = (env) => otherLocation('/c', env);
  for (const env of [{}, { FOUNDRY_OUT: 'out' }, { FOUNDRY_OUT: '/c/out', FOUNDRY_CACHE_PATH: './cache' }]) assert.equal(at(env), undefined);
  assert.match(at({ FOUNDRY_OUT: 'elsewhere' }), /^FOUNDRY_OUT points forge at elsewhere/);
  assert.match(at({ FOUNDRY_CACHE_PATH: '/tmp/cache' }), /^FOUNDRY_CACHE_PATH/);
  assert.match(at({ DAPP_OUT: 'elsewhere' }), /^DAPP_OUT/);
  scene((dir) => {
    const run = (env) => spawnSync(process.execPath, ['--input-type=module', '-e', `const { main } = await import(${JSON.stringify(join(SCRIPT_DIR, 'build-output.mjs'))}); process.exit(main(['digest'], ${JSON.stringify(dir)}));`], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
    assert.equal(run({}).status, 0);
    const r = run({ FOUNDRY_OUT: 'elsewhere' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FOUNDRY_OUT points forge at elsewhere/);
  });
});

test("an interface is read from the build only when the build's index says its source compiles to it", () => {
  scene((dir) => {
    const artifact = (name) => JSON.stringify({ abi: [{ type: 'error', name }], metadata: { settings: { compilationTarget: { 'src/A.sol': name } } } });
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/A.sol'), 'contract A {} contract Renamed {}');
    writeFileSync(join(dir, 'out/A.sol/A.json'), artifact('A'));
    const entry = (name) => ({ [name]: { '0.8.29': { default: { path: `${name}.sol/${name}.json` } } } });
    const names = (artifacts) => writeFileSync(join(dir, 'cache/solidity-files-cache.json'), JSON.stringify({ files: { 'src/A.sol': { artifacts } } }));
    const read = () =>
      execFileSync('bash', ['-c', `forge() { echo asked forge; }; source "${join(SCRIPT_DIR, 'lib/contract-abi.sh')}"; contract_abi A`], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH } });
    names(entry('A'));
    assert.deepEqual(JSON.parse(read()), [{ type: 'error', name: 'A' }]);
    // Renamed inside a file that stays: the old artifact is still on disk.
    names(entry('Renamed'));
    assert.equal(read(), 'asked forge\n');
    rmSync(join(dir, 'cache/solidity-files-cache.json'));
    assert.equal(read(), 'asked forge\n');
  });
});

// lib/predeploy-once.sh in a repository of its own, with a stand-in check that
// writes into the folders forge would write into.
test('the pre-deploy check runs in its own copy of the build and leaves the build as it was', () => {
  scene((dir) => {
    const lib = join(dir, 'script', 'lib');
    mkdirSync(lib, { recursive: true });
    copyFileSync(join(SCRIPT_DIR, 'lib/predeploy-once.sh'), join(lib, 'predeploy-once.sh'));
    writeFileSync(
      join(dir, 'check.sh'),
      [
        'cd "$(dirname "$0")"',
        'echo "out=$FOUNDRY_OUT cache=$FOUNDRY_CACHE_PATH args=$*"',
        'jq -r .paths.artifacts "$FOUNDRY_CACHE_PATH/solidity-files-cache.json"',
        'cat "$FOUNDRY_OUT/A.sol/A.json"; echo',
        'echo test > "$FOUNDRY_OUT/T.json"; echo "{}" > "$FOUNDRY_CACHE_PATH/solidity-files-cache.json"',
        'exit "${CHECK_EXIT:-0}"',
      ].join('\n'),
    );
    const before = digestOf(dir);
    const run = (env = {}) => {
      const { FOUNDRY_OUT, FOUNDRY_CACHE_PATH, STORAGE_LAYOUT_BASE, ...rest } = process.env;
      return spawnSync('bash', ['-c', 'source script/lib/predeploy-once.sh; predeploy_check_once_with "$PWD/check.sh" --full'], { cwd: dir, encoding: 'utf8', env: { ...rest, ...env } });
    };
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'out=out-check cache=cache-check args=--full\nout-check\n{"bytecode":"0x01"}\n');
    assert.equal(digestOf(dir), before);
    assert.equal(existsSync(join(dir, 'out-check')) || existsSync(join(dir, 'cache-check')), false);
    // A failed check keeps its status.
    assert.equal(run({ CHECK_EXIT: '3' }).status, 3);
    assert.equal(digestOf(dir), before);
  });
});

test("git ignores the check's own folders, so they never enter the tree digest", () => {
  const contracts = join(SCRIPT_DIR, '..');
  const ignored = execFileSync('git', ['-C', contracts, 'check-ignore', 'out-check/x', 'cache-check/x'], { encoding: 'utf8' });
  assert.equal(ignored, 'out-check/x\ncache-check/x\n');
});

test('a packed build opens only in a clean checkout, only with its digest, and holds nothing else', () => {
  scene((made) => {
    const file = join(made, 'build.tar.gz');
    packBuild(file, made);
    const digest = digestOf(made);
    const clean = () => mkdtempSync(join(made, 'clean-'));

    const good = clean();
    openBuild(file, digest, good);
    assert.equal(digestOf(good), digest);
    assert.throws(() => openBuild(file, digest, good), /already exists/);
    assert.throws(() => openBuild(file, 'a'.repeat(64), clean()), /expected digest/);

    writeFileSync(join(made, 'foundry.toml'), 'ffi = true');
    execFileSync('tar', ['-czf', file, '-C', made, 'out', 'out-storage-layout', 'cache/solidity-files-cache.json', 'cache-storage-layout/solidity-files-cache.json', 'foundry.toml']);
    const other = clean();
    assert.throws(() => openBuild(file, digest, other), /foundry\.toml.*does not belong in it/);
    assert.equal(existsSync(join(other, 'out')), false, 'nothing is unpacked');
  });
});
