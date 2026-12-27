// The one token per network the price guard may price as ETH: the reviewed
// `wrappedEth` of contracts/deployments/network-gas.json. The export refuses a
// list that disagrees with itself or with a deployment, and the committed
// testnet settings must name the listed token.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const GAS = 'contracts/deployments/network-gas.json';
const committed = JSON.parse(readFileSync(join(ROOT, GAS), 'utf8'));
const OTHER = '0x00000000000000000000000000000000000000Aa';

/** Runs the real export over a scratch copy of its inputs, with the list and Base Sepolia's record as given. */
function exportWith(edit) {
  const dir = mkdtempSync(join(tmpdir(), 'wrapped-eth-'));
  try {
    for (const f of ['contracts/script/exportFrontendDeployments.sh', 'contracts/script/launch/launch-list.json']) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      cpSync(join(ROOT, f), join(dir, f));
    }
    mkdirSync(join(dir, 'packages/contracts/src'), { recursive: true });
    const gas = structuredClone(committed);
    const record = { chainId: 84532, chainSlug: 'base-sepolia', weth: gas.networks['84532'].wrappedEth };
    edit(gas.networks, record);
    mkdirSync(join(dir, 'contracts/deployments/base-sepolia'), { recursive: true });
    writeFileSync(join(dir, GAS), JSON.stringify(gas));
    writeFileSync(join(dir, 'contracts/deployments/base-sepolia/addresses.json'), JSON.stringify(record));
    const r = spawnSync('bash', [join(dir, 'contracts/script/exportFrontendDeployments.sh')], { encoding: 'utf8' });
    return { code: r.status, text: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the committed list exports', () => {
  const r = exportWith(() => {});
  assert.equal(r.code, 0, r.text);
});

test('a network whose gas coin is ETH and whose two tokens differ is refused', () => {
  const r = exportWith((n) => { n['8453'].wrappedEth = OTHER; });
  assert.notEqual(r.code, 0);
  assert.match(r.text, /entry '8453' is malformed/);
});

test('a network whose gas coin is not ETH and that names the coin as ETH is refused', () => {
  const r = exportWith((n) => { n['137'].wrappedEth = n['137'].wrappedNativeToken; });
  assert.notEqual(r.code, 0);
  assert.match(r.text, /entry '137' is malformed/);
});

test('a row without the token is refused', () => {
  const r = exportWith((n) => { delete n['10'].wrappedEth; });
  assert.notEqual(r.code, 0);
  assert.match(r.text, /entry '10' is malformed/);
});

test('a deployment whose weth is not the listed token is refused, with both addresses', () => {
  const r = exportWith((n, record) => { record.weth = OTHER; });
  assert.notEqual(r.code, 0);
  assert.match(r.text, new RegExp(`wrappedEth ${committed.networks['84532'].wrappedEth} differs from the deployment's weth ${OTHER}`));
});

test('the committed testnet settings name the listed token', () => {
  const env = readFileSync(join(ROOT, 'contracts/deployments/testnets.settings.env'), 'utf8');
  for (const [id, key] of [['84532', 'BASE_SEPOLIA'], ['421614', 'ARB_SEPOLIA'], ['97', 'BNB_TESTNET']]) {
    const m = env.match(new RegExp(`^${key}_WETH_ADDRESS=(\\S+)$`, 'm'));
    assert.equal(m?.[1].toLowerCase(), committed.networks[id].wrappedEth.toLowerCase(), key);
  }
});
