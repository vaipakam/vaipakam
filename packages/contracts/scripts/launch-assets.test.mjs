// The launch assets the services read are the ones the desired-state files
// name: one source, one generated copy, and no way for the two to differ.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launchAssetProblems } from '../../../contracts/script/deploy-plan.mjs';
import { OUT, desiredFiles, render } from './build-launch-assets.mjs';

const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'B2'.repeat(20)}`;
const file = (launchAssets, name = 'x.desired.json') => ({
  file: name,
  d: { network: 'testnet', chains: { 'base-sepolia': {}, 'arb-sepolia': {} }, keeper: { launchAssets } },
});

test('launchAssets.json is what the desired-state files name', () => {
  assert.ok(desiredFiles().length > 0);
  assert.equal(readFileSync(OUT, 'utf8'), render(desiredFiles()), 'run node packages/contracts/scripts/build-launch-assets.mjs');
});

test('each chain keeps its own list, keyed by chain id', () => {
  const { chains } = JSON.parse(render([file({ 'base-sepolia': [A, B] }), file({ 'arb-sepolia': [B] }, 'y.desired.json'), { file: 'z', d: {} }]));
  assert.deepEqual(chains, { 84532: [A, B], 421614: [B] });
});

test('a list the deploy plan refuses is never published, and a chain is named once', () => {
  const bad = [
    { mars: [A] },
    { 'op-sepolia': [A] }, // a known chain, but not one of this file's
    { 'base-sepolia': [] },
    { 'base-sepolia': ['0x12'] },
    { 'base-sepolia': [`0x${'0'.repeat(40)}`] },
    { 'base-sepolia': [A, A.toUpperCase().replace('0X', '0x')] },
  ].map((l) => file(l));
  const unnamed = file({});
  unnamed.d.network = 'mainnet';
  unnamed.d.keeper.armed = { 'base-sepolia': ['CONFIDENCE_READING_ENABLED'] };
  for (const f of [...bad, unnamed]) {
    const [problem] = launchAssetProblems(f.d);
    assert.ok(problem);
    assert.throws(() => render([f]), (e) => e.message.includes(problem));
  }
  assert.throws(() => render([file({ 'base-sepolia': [A] }), file({ 'base-sepolia': [A] })]), /already names/);
});
