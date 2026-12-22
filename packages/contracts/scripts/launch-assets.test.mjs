// The launch assets the services read are the ones the desired-state files
// name: one source, one generated copy, and no way for the two to differ.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OUT, desiredFiles, render } from './build-launch-assets.mjs';

const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'B2'.repeat(20)}`;
const file = (launchAssets, name = 'x.desired.json') => ({ file: name, d: { keeper: { launchAssets } } });

test('launchAssets.json is what the desired-state files name', () => {
  assert.ok(desiredFiles().length > 0);
  assert.equal(readFileSync(OUT, 'utf8'), render(desiredFiles()), 'run node packages/contracts/scripts/build-launch-assets.mjs');
});

test('each chain keeps its own list, keyed by chain id', () => {
  const { chains } = JSON.parse(render([file({ 'base-sepolia': [A, B] }), file({ 'arb-sepolia': [B] }, 'y.desired.json'), { file: 'z', d: {} }]));
  assert.deepEqual(chains, { 84532: [A, B], 421614: [B] });
});

test('a list that cannot be placed is refused', () => {
  assert.throws(() => render([file({ mars: [A] })]), /mars, a chain the deploy scripts do not know/);
  assert.throws(() => render([file({ 'base-sepolia': [A] }), file({ 'base-sepolia': [A] })]), /already names/);
  for (const bad of [[], ['0x12'], 'x']) assert.throws(() => render([file({ 'base-sepolia': bad })]), /must be a list/);
});
