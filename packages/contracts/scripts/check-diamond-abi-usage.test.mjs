import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findViolations, generatedAbiNonFunctions, generatedAbis, importedAliases, namesUsed } from './check-diamond-abi-usage.mjs';

test('the tree sends only functions the generated Diamond ABI carries', () => {
  const bad = findViolations();
  assert.deepEqual(
    bad.map((b) => `${b.file}:${b.line} ${b.name}`),
    [],
    'a consumer names a function the Diamond no longer has (#3318 r2)',
  );
});

test('an abi object with a literal functionName is read', () => {
  const src = `client.readContract({\n  address: d,\n  abi: DIAMOND_ABI_VIEM,\n  functionName: "ownerOf",\n  args: [1n],\n})`;
  assert.deepEqual(namesUsed(src).map((u) => u.name), ['ownerOf']);
});

test("useDiamondWrite's write is read unless it targets another contract", () => {
  const src = `const { write } = useDiamondWrite();\nawait write('repayLoan', [id]);\nawait write('lock', [], { target: core });`;
  assert.deepEqual(namesUsed(src).map((u) => u.name), ['repayLoan']);
});

test("a driver helper bound to the Diamond ABI is followed to its calls", () => {
  const src = `const read = (functionName, args = []) => pub.readContract({ address: DIAMOND, abi: DIAMOND_ABI, functionName, args });\nconst h = await read('ownerOf', [1n]);\nconst l = await read('getLoanDetails', [1n]);`;
  assert.deepEqual(namesUsed(src).map((u) => u.name), ['ownerOf', 'getLoanDetails']);
});

test('a per-facet ABI alias passed to a read helper is checked against that facet', () => {
  const src = `const NFT = VaipakamNFTFacetABI as Abi;\nconst a = read<Hex>(NFT, 'ownerOf', [id]);\nconst b = read<Hex>(NFT, 'positionRoute', [id]);`;
  assert.deepEqual(namesUsed(src).map((u) => [u.name, u.abi]), [['ownerOf', 'VaipakamNFTFacetABI'], ['positionRoute', 'VaipakamNFTFacetABI']]);
});

test('the anvil harness Diamond write is checked', () => {
  const src = `const sc = scenario();\nawait sc.diamondWrite('lender', 'transferFrom', [a, b, 1n]);`;
  assert.deepEqual(namesUsed(src).map((u) => u.name), ['transferFrom']);
});

test('the guard knows the names the PR removed and kept', () => {
  const abis = generatedAbis();
  assert.equal(abis.get('DIAMOND_ABI_VIEM').has('ownerOf'), false);
  assert.equal(abis.get('VaipakamNFTFacetABI').has('positionLock'), false);
  assert.equal(abis.get('VaipakamNFTFacetABI').has('positionRoute'), true);
});

test('an event name passed after its ABI is not a function use', () => {
  const others = generatedAbiNonFunctions();
  assert.equal(others.get('VaultPayoutFacetABI').has('PayoutQueued'), true);
  assert.equal(generatedAbis().get('VaultPayoutFacetABI').has('PayoutQueued'), false);
  // `findViolations` over the tree already covers main's claimAll.test.ts log
  // builder; this pins that the shape is still read (so a function name
  // passed the same way is still checked).
  const src = `const PAYOUT = VaultPayoutFacetABI as Abi;\nlog(D, PAYOUT, 'PayoutQueued', {});`;
  assert.deepEqual(namesUsed(src).map((u) => [u.name, u.shape]), [['PayoutQueued', 'abi argument']]);
});

test("an alias another file exports is checked against the facet it names", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abi-usage-'));
  try {
    fs.writeFileSync(path.join(dir, 'reads.ts'), `export const METRICS = MetricsFacetABI as Abi;\nexport const LIMIT = 5;\n`);
    fs.writeFileSync(path.join(dir, 'door.ts'), `export { METRICS as M } from './reads';\n`);
    const src = `import { METRICS, LIMIT } from './reads';\nimport { M as SAME } from './door';\nc.readContract({ abi: METRICS, functionName: 'ownerOf' });\nread(SAME, 'balanceOf', []);`;
    const abis = generatedAbis();
    const imported = importedAliases(src, path.join(dir, 'page.ts'), abis);
    assert.deepEqual([...imported], [['METRICS', 'MetricsFacetABI'], ['SAME', 'MetricsFacetABI']]);
    assert.deepEqual(namesUsed(src, abis, imported).map((u) => [u.name, u.abi]), [['ownerOf', 'MetricsFacetABI'], ['balanceOf', 'MetricsFacetABI']]);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('a choice between two literal names checks both, never its condition', () => {
  const src = `write({ abi: DIAMOND_ABI, functionName: side === 'lender' ? 'claimAsLender' : ('claimAsBorrower' as const), args: [id] });`;
  assert.deepEqual(namesUsed(src).map((u) => u.name), ['claimAsLender', 'claimAsBorrower']);
});
