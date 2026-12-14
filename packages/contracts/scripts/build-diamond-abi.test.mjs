/**
 * UX3-008 — the combined Diamond ABI is a derived artifact. These checks are
 * what keep it honest: it must be current, it must be built from EVERY facet,
 * and it must lose nothing but exact duplicates.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  UNION_PATH,
  buildDiamondAbi,
  buildFromManifest,
  canonical,
  classificationProblems,
  listAbiFiles,
  readFacetAbi,
  proxyEntries,
  readComposedAbi,
  facetModuleProblems,
  facetModuleText,
  readManifest,
  readSharedAbi,
  serialize,
  facetFileProblems,
  ownEntries,
  splitFacetAbis,
} from './build-diamond-abi.mjs';
import { decodeErrorResult, encodeErrorResult, toEventSelector } from 'viem';

const manifest = readManifest();

test('the committed union is current with the facet ABIs', () => {
  assert.equal(
    readFileSync(UNION_PATH, 'utf8'),
    serialize(buildFromManifest(manifest)),
    'src/diamondAbi.json is stale — run node packages/contracts/scripts/build-diamond-abi.mjs',
  );
});

test('every ABI in src/abis is named exactly once, as a facet, the proxy or standalone', () => {
  assert.deepEqual(classificationProblems(manifest, listAbiFiles()), []);
});

test('the classification rule names each kind of drift (#2392 r1)', () => {
  const m = { facets: ['A', 'B'], standalone: ['S'] };
  assert.deepEqual(classificationProblems(m, ['A', 'B', 'S']), []);
  // A facet exported but left out of the manifest — the case the export
  // must now refuse rather than silently omit from the union.
  assert.match(classificationProblems(m, ['A', 'B', 'S', 'New']).join('\n'), /not classified.*New/);
  assert.match(classificationProblems(m, ['A', 'S']).join('\n'), /do not exist.*B/);
  assert.match(
    classificationProblems({ facets: ['A', 'A'], standalone: [] }, ['A']).join('\n'),
    /named twice.*A/,
  );
  // The proxy class counts as a classification (#2399), and cannot double up.
  const withProxy = { ...m, proxy: ['P'] };
  assert.deepEqual(classificationProblems(withProxy, ['A', 'B', 'S', 'P']), []);
  assert.match(classificationProblems(m, ['A', 'B', 'S', 'P']).join('\n'), /not classified.*P/);
  assert.match(
    classificationProblems({ facets: ['P'], proxy: ['P'], standalone: [] }, ['P']).join('\n'),
    /named twice.*P/,
  );
});

test('the union drops only exact duplicates — every facet entry is still in it', () => {
  const union = new Set(JSON.parse(readFileSync(UNION_PATH, 'utf8')).map(canonical));
  for (const name of manifest.facets) {
    for (const entry of readFacetAbi(name)) {
      assert.ok(union.has(canonical(entry)), `${name}: ${entry.type} ${entry.name ?? ''} is missing from the union`);
    }
  }
});

test("the union carries every error and event the proxy declares (#2399)", () => {
  // The Diamond's own fallback reverts FunctionDoesNotExist() for an unrouted
  // selector — the revert a stale ABI produces. If the proxy drops out of the
  // manifest, or the union stops taking its errors, this is what fails.
  assert.deepEqual(manifest.proxy, ['VaipakamDiamond']);
  const union = new Set(JSON.parse(readFileSync(UNION_PATH, 'utf8')).map(canonical));
  const declared = proxyEntries(readFacetAbi('VaipakamDiamond'));
  assert.ok(
    declared.some((e) => e.type === 'error' && e.name === 'FunctionDoesNotExist'),
    'VaipakamDiamond.json no longer declares FunctionDoesNotExist — re-export it',
  );
  for (const entry of declared) {
    assert.ok(union.has(canonical(entry)), `VaipakamDiamond: ${entry.type} ${entry.name} is missing from the union`);
  }
});

test("the union takes no proxy constructor, fallback or receive", () => {
  const union = JSON.parse(readFileSync(UNION_PATH, 'utf8'));
  for (const type of ['constructor', 'fallback', 'receive']) {
    assert.equal(union.filter((e) => e.type === type).length, 0, `the union carries a ${type}`);
  }
  // And the filter itself: of a proxy ABI, only errors and events survive.
  const abi = [
    { type: 'constructor', inputs: [] },
    { type: 'fallback' },
    { type: 'receive' },
    { type: 'error', name: 'E', inputs: [] },
    { type: 'event', name: 'V', inputs: [], anonymous: false },
  ];
  assert.deepEqual(
    buildDiamondAbi([], () => abi, ['P']).map((e) => e.type),
    ['error', 'event'],
  );
});

test('the union holds nothing that no facet file, the shared list or the proxy carries', () => {
  const sources = new Set([
    ...manifest.facets.flatMap((n) => readFacetAbi(n).map(canonical)),
    ...readSharedAbi().map(canonical),
    ...(manifest.proxy ?? []).flatMap((n) => proxyEntries(readFacetAbi(n)).map(canonical)),
  ]);
  for (const entry of JSON.parse(readFileSync(UNION_PATH, 'utf8'))) {
    assert.ok(sources.has(canonical(entry)), `${entry.type} ${entry.name ?? ''} is not from any facet or the proxy`);
  }
});

test('canonical form ignores key order and nothing else', () => {
  assert.equal(canonical({ b: 1, a: [{ d: 2, c: 3 }] }), canonical({ a: [{ c: 3, d: 2 }], b: 1 }));
  assert.notEqual(canonical({ a: 1 }), canonical({ a: 2 }));
  assert.notEqual(canonical({ inputs: [{ name: 'x' }] }), canonical({ inputs: [{ name: 'y' }] }));
});

test('first occurrence wins, so order follows the manifest', () => {
  const abis = {
    A: [{ type: 'error', name: 'E', inputs: [] }, { type: 'function', name: 'a', inputs: [] }],
    B: [{ inputs: [], name: 'E', type: 'error' }, { type: 'function', name: 'b', inputs: [] }],
  };
  const out = buildDiamondAbi(['A', 'B'], (n) => abis[n]);
  assert.deepEqual(out.map((e) => e.name), ['E', 'a', 'b']);
});

// #4443 — each facet file holds its own entries; the shared errors and events
// are written once.

test('no facet file carries an error or event: the shared list holds them once', () => {
  assert.deepEqual(facetFileProblems(manifest), []);
});

test('the check refuses a facet file that carries a shared entry', () => {
  const files = {
    A: [{ type: 'function', name: 'a', inputs: [], outputs: [], stateMutability: 'view' }],
    B: [{ type: 'function', name: 'b', inputs: [] }, { type: 'error', name: 'E', inputs: [] }],
  };
  const problems = facetFileProblems({ facets: ['A', 'B'] }, (n) => files[n]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /B\.json carries 1 shared entry \(error E\)/);
});

test('the shared list is errors and events only, each once, the proxy\'s included', () => {
  const shared = readSharedAbi();
  assert.ok(shared.length > 0);
  for (const e of shared) assert.ok(['error', 'event'].includes(e.type), `${e.type} ${e.name} in the shared list`);
  assert.equal(new Set(shared.map(canonical)).size, shared.length, 'the shared list repeats an entry');
  const keys = new Set(shared.map(canonical));
  for (const entry of proxyEntries(readFacetAbi('VaipakamDiamond'))) {
    assert.ok(keys.has(canonical(entry)), `VaipakamDiamond: ${entry.type} ${entry.name} is missing from the shared list`);
  }
  // Every shared entry is in the union, so the Diamond ABI decodes it too.
  const union = new Set(JSON.parse(readFileSync(UNION_PATH, 'utf8')).map(canonical));
  for (const e of shared) assert.ok(union.has(canonical(e)), `${e.type} ${e.name} is missing from the union`);
});

test('splitting moves every error and event to the shared list once, proxies after facets', () => {
  const err = (name) => ({ type: 'error', name, inputs: [] });
  const fn = (name) => ({ type: 'function', name, inputs: [], outputs: [], stateMutability: 'view' });
  const whole = {
    A: [fn('a'), err('E'), err('F')],
    B: [err('E'), fn('b'), { type: 'event', name: 'V', inputs: [], anonymous: false }],
    P: [{ type: 'fallback' }, err('FunctionDoesNotExist'), err('E')],
  };
  const { own, shared } = splitFacetAbis({ facets: ['A', 'B'], proxy: ['P'] }, (n) => whole[n]);
  assert.deepEqual([...own.keys()], ['A', 'B']);
  assert.deepEqual(own.get('A').map((e) => e.name), ['a']);
  assert.deepEqual(own.get('B').map((e) => e.name), ['b']);
  assert.deepEqual(shared.map((e) => e.name), ['E', 'F', 'V', 'FunctionDoesNotExist']);
  assert.deepEqual(ownEntries(whole.P).map((e) => e.type), ['fallback']);
});

test('a composed facet ABI decodes an error another facet raises', () => {
  // ForcedSaleQuoteOutOfRange is raised by ForcedSaleFacet; LoanFacet's own
  // file never declared it. The composed ABI carries the shared list, so a
  // revert passed through a self-call decodes whichever facet raised it.
  const loan = readComposedAbi('LoanFacet');
  assert.ok(!readFacetAbi('LoanFacet').some((e) => e.type === 'error'));
  const raiser = JSON.parse(readFileSync(UNION_PATH, 'utf8')).find((e) => e.type === 'error' && e.name === 'FunctionDoesNotExist');
  const data = encodeErrorResult({ abi: [raiser], errorName: 'FunctionDoesNotExist' });
  assert.equal(decodeErrorResult({ abi: loan, data }).errorName, 'FunctionDoesNotExist');
  const forced = loan.find((e) => e.type === 'error' && e.name === 'ForcedSaleQuoteOutOfRange');
  assert.ok(forced, 'ForcedSaleQuoteOutOfRange is not in the shared list');
  const args = forced.inputs.map((i) => (i.type === 'address' ? '0x0000000000000000000000000000000000000001' : i.type === 'bool' ? true : 1n));
  const quote = encodeErrorResult({ abi: [forced], errorName: forced.name, args });
  assert.equal(decodeErrorResult({ abi: loan, data: quote }).errorName, 'ForcedSaleQuoteOutOfRange');
  // Events too: one topic hash, whichever facet emits it.
  const event = loan.find((e) => e.type === 'event');
  assert.ok(toEventSelector(event));
});

test('a standalone or proxy file stays whole and is not composed', () => {
  const vault = readFacetAbi('VaipakamVaultImplementation');
  assert.deepEqual(readComposedAbi('VaipakamVaultImplementation'), vault);
  assert.ok(readComposedAbi('VaipakamDiamond').some((e) => e.type === 'fallback' || e.type === 'error'));
});

test('every facet has its composed module, and nothing else is in the folder', () => {
  // A facet added to the manifest without its module would export no ABI;
  // `--facet-modules` writes it. A module left for a removed facet is refused.
  assert.deepEqual(facetModuleProblems(readManifest()), []);
});

test('a composed module puts the facet file before the shared list', () => {
  const text = facetModuleText('LoanFacet');
  assert.match(text, /import own from '\.\.\/LoanFacet\.json';/);
  assert.match(text, /withShared\(own\)/);
});
