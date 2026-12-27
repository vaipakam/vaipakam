// Tests for contracts/script/rehearsal-inputs.mjs (#3891, deploy rehearsal design §18, §20 test 10 in part).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACTS_DIR } from '../../../contracts/script/check-signer-seam.mjs';
import { checkReads, envFileNames, envReadsIn, envPrefixLiteralsIn, checkShellReads, inputDigest, readInputs, secretsFileProblems, settingsFileProblems, shellSources } from '../../../contracts/script/rehearsal-inputs.mjs';

const spec = readInputs();
const lit = (value) => ({ nodeType: 'Literal', kind: 'string', value });
const read = (arg, m = 'envOr') => ({ nodeType: 'FunctionCall', expression: { nodeType: 'MemberAccess', memberName: m }, arguments: [arg] });

const realEnv = {
  ADMIN_ADDRESS: '0xa', TREASURY_ADDRESS: '0xt', CCIP_LANE_CHAIN_IDS: '421614',
  ADMIN_PRIVATE_KEY: '0xsecret', DEPLOYER_PRIVATE_KEY: '0xsecret2', BASE_SEPOLIA_RPC_URL: 'https://p/v2/k',
};
const rehearsalEnv = {
  ADMIN_ADDRESS: '0xa', TREASURY_ADDRESS: '0xt', CCIP_LANE_CHAIN_IDS: '421614',
  ADMIN_PRIVATE_KEY: '0', DEPLOYER_PRIVATE_KEY: '0', BASE_SEPOLIA_RPC_URL: 'https://p/v2/k',
  VAIPAKAM_REHEARSAL: '1', VAIPAKAM_REHEARSAL_ROOT: 'deployments/.forge-test/rehearsal/r1',
  VAIPAKAM_REHEARSAL_RPC_URL: 'http://127.0.0.1:18545', FOUNDRY_BROADCAST: '/x', FOUNDRY_CACHE_PATH: '/y',
};
const fileNames = ['ADMIN_ADDRESS', 'TREASURY_ADDRESS', 'ADMIN_PRIVATE_KEY', 'DEPLOYER_PRIVATE_KEY', 'BASE_SEPOLIA_RPC_URL', 'CCIP_LANE_CHAIN_IDS'];

test('test 10: a rehearsal and a real run with the same inputs have one input digest', () => {
  assert.equal(inputDigest(rehearsalEnv, fileNames, spec).digest, inputDigest(realEnv, fileNames, spec).digest);
});

test('a changed input changes the digest; so does setting an unset one', () => {
  const base = inputDigest(realEnv, fileNames, spec).digest;
  assert.notEqual(inputDigest({ ...realEnv, CCIP_LANE_CHAIN_IDS: '421614,97' }, fileNames, spec).digest, base);
  assert.notEqual(inputDigest({ ...realEnv, PAUSER_ADDRESS: '0xp' }, fileNames, spec).digest, base);
});

test('a name only the .env file carries is in the set', () => {
  const a = inputDigest({ ...realEnv, MY_NEW_SETTING: '1' }, [...fileNames, 'MY_NEW_SETTING'], spec);
  const b = inputDigest({ ...realEnv, MY_NEW_SETTING: '2' }, [...fileNames, 'MY_NEW_SETTING'], spec);
  assert.ok(a.names.includes('MY_NEW_SETTING'));
  assert.notEqual(a.digest, b.digest);
});

test('no key, RPC value or declared difference is in the set', () => {
  const { names } = inputDigest(rehearsalEnv, fileNames, spec);
  for (const n of names) assert.doesNotMatch(n, /PRIVATE_KEY$|_RPC_URL$|^VAIPAKAM_REHEARSAL|^FOUNDRY_(BROADCAST|CACHE_PATH)$/);
  // Another output folder is another build, so it must match.
  assert.ok(names.includes('FOUNDRY_OUT'));
});

test('test 10: a variable read outside the input set and the left-out list fails the check', () => {
  const asts = new Map([['script/X.s.sol', { nodeType: 'SourceUnit', nodes: [read(lit('A_BRAND_NEW_SETTING'))] }]]);
  const p = checkReads(asts, { ...spec, dynamicSites: [] });
  assert.equal(p.length, 1);
  assert.match(p[0], /A_BRAND_NEW_SETTING/);
});

test('a name built at run time fails unless its file is listed', () => {
  const ast = { nodeType: 'SourceUnit', nodes: [read({ nodeType: 'FunctionCall' })] };
  assert.equal(envReadsIn(ast).dynamic, 1);
  assert.equal(checkReads(new Map([['script/Y.s.sol', ast]]), { ...spec, dynamicSites: [] }).length, 1);
  const listed = { ...spec, dynamicSites: [{ path: 'script/Y.s.sol', patterns: ['*'], reason: 'r' }] };
  assert.equal(checkReads(new Map([['script/Y.s.sol', ast]]), listed).length, 0);
});

test('a name handed to a reading library is a read by the caller', () => {
  const via = (lib, member, arg) => ({ nodeType: 'FunctionCall', expression: { nodeType: 'MemberAccess', memberName: member, expression: { nodeType: 'Identifier', name: lib } }, arguments: [arg] });
  for (const [lib, member] of [['EnvNumbers', 'u32'], ['EnvNumbers', 'u64Or'], ['EnvFlag', 'isOn']]) {
    assert.deepEqual([...envReadsIn(via(lib, member, lit('SOME_NEW_KNOB'))).literals], ['SOME_NEW_KNOB'], `${lib}.${member}`);
  }
  assert.equal(envReadsIn(via('Other', 'isOn', lit('SOME_NEW_KNOB'))).literals.size, 0);
});

test('env file names are read without values', () => {
  assert.deepEqual(envFileNames('# c\nA=1\nexport B=2\n  C = 3\nnot a line\n'), ['A', 'B', 'C']);
});

test('every left-out pattern has a reason', () => {
  for (const e of spec.leftOut) assert.ok(e.reason.length > 20, e.pattern);
});

test('a name a script builds at run time is in the set when only exported', () => {
  const base = inputDigest(realEnv, fileNames, spec).digest;
  assert.notEqual(inputDigest({ ...realEnv, DEPLOYER_ADDRESS: '0xd' }, fileNames, spec).digest, base);
  assert.notEqual(inputDigest({ ...realEnv, BASE_SEPOLIA_ETH_USD_FEED: '0xf' }, fileNames, spec).digest, base);
  assert.notEqual(inputDigest({ ...realEnv, ARB_SEPOLIA_ZEROX_PROXY: '0xz' }, fileNames, spec).digest, base);
});

test('a key literal in a file that builds names must be covered', () => {
  const ast = { nodeType: 'SourceUnit', nodes: [read({ nodeType: 'FunctionCall' }), lit('SOME_NEW_KEY'), lit('KEEPER_ROLE')] };
  const listed = { ...spec, dynamicSites: [{ path: 'script/Y.s.sol', patterns: ['*_*'], reason: 'chain-prefixed keys' }] };
  const p = checkReads(new Map([['script/Y.s.sol', ast]]), listed);
  assert.equal(p.length, 1);
  assert.match(p[0], /SOME_NEW_KEY/);
});

test('chainPrefixes must be the prefixes envPrefix returns', () => {
  const dep = { nodeType: 'FunctionDefinition', name: 'envPrefix', body: [lit('BASE_SEPOLIA_'), lit('NEW_CHAIN_')] };
  assert.deepEqual([...envPrefixLiteralsIn(dep)].sort(), ['BASE_SEPOLIA_', 'NEW_CHAIN_']);
  const p = checkReads(new Map([['script/lib/Deployments.sol', { nodeType: 'SourceUnit', nodes: [dep] }]]), { ...spec, dynamicSites: [] });
  assert.ok(p.some((x) => /chainPrefixes/.test(x)), p.join('\n'));
});

test('the shell-consumed gas pins are in the digest and covered by the check', () => {
  const spec = readInputs();
  const base = inputDigest({}, [], spec).digest;
  assert.notEqual(inputDigest({ ETH_GAS_PRICE: '1' }, [], spec).digest, base);
  assert.notEqual(inputDigest({ ETH_PRIORITY_GAS_PRICE: '1' }, [], spec).digest, base);
  assert.notEqual(inputDigest({ BNB_TESTNET_GAS_PRICE_WEI: '1' }, [], spec).digest, base);
  assert.deepEqual(checkShellReads(shellSources(), spec), []);
  const text = 'x="${CCIP_SLUG}_FEE_PRICE_WEI"; export ETH_NEW_KNOB=1';
  const p = checkShellReads(new Map([['script/deploy-x.sh', text]]), spec);
  assert.equal(p.length, 2);
});

test('every setting a wrapper takes from its caller is in the digest or named as left out', () => {
  const spec = readInputs();
  const base = inputDigest({}, [], spec).digest;
  assert.notEqual(inputDigest({ FORGE_GAS_MULTIPLIER: '100' }, [], spec).digest, inputDigest({ FORGE_GAS_MULTIPLIER: '200' }, [], spec).digest);
  assert.notEqual(inputDigest({ POST_HANDOVER: '1' }, [], spec).digest, base);
  // A defaulted expansion of a name the file does not set is a read; one it
  // sets itself is not; a self-default (X="${X:-1}") still is.
  const text = [
    'forge script --gas-estimate-multiplier "${NEW_MULTIPLIER:-130}"',
    'LOCAL_ONE=$(date); echo "${LOCAL_ONE:-0}"',
    'SELF_DEFAULT="${SELF_DEFAULT:-12}"',
    'env_assert_bool NEW_FLAG || exit 1',
  ].join('\n');
  const p = checkShellReads(new Map([['script/deploy-x.sh', text]]), spec);
  assert.deepEqual(p.map((x) => x.split(' ')[2]).sort(), ['NEW_FLAG', 'NEW_MULTIPLIER', 'SELF_DEFAULT']);
});

test("a login session's own address is not a deploy input; a role's address still is", () => {
  const spec = readInputs();
  const base = inputDigest({}, [], spec).digest;
  assert.equal(inputDigest({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, [], spec).digest, base);
  assert.notEqual(inputDigest({ NEW_ROLE_ADDRESS: '0x1' }, [], spec).digest, base);
});

test('the committed testnet settings file holds only settings a deploy reads', () => {
  const text = readFileSync(join(CONTRACTS_DIR, 'deployments/testnets.settings.env'), 'utf8');
  assert.deepEqual(settingsFileProblems(text, spec), []);
  const names = envFileNames(text);
  // What the preflight asks for, the keys and RPC addresses aside.
  for (const n of ['DEPLOYER_ADDRESS', 'ADMIN_ADDRESS', 'TREASURY_ADDRESS', 'VPFI_OWNER', 'VPFI_TREASURY', 'VPFI_INITIAL_MINTER', 'TIMELOCK_PROPOSER', 'PAUSER_ADDRESS', 'BASE_CHAIN_ID']) {
    assert.ok(names.includes(n), n);
  }
});

test('a settings file refuses a secret by name, by look and in a comment', () => {
  const hex = `0x${'ab'.repeat(32)}`;
  const one = (text) => settingsFileProblems(text, spec);
  for (const n of ['ADMIN_PRIVATE_KEY', 'BASE_SEPOLIA_RPC_URL', 'LAUNCH_CHECK_RPC_URLS', 'ETHERSCAN_API_KEY', 'CLOUDFLARE_API_TOKEN', 'ALCHEMY_WEBHOOK_AUTH_TOKEN', 'TG_OPS_BOT_TOKEN']) {
    assert.match(one(`${n}=x`).join(), /is a secret/, n);
  }
  assert.match(one(`ADMIN_ADDRESS=${hex}`).join(), /32-byte hex/);
  assert.match(one(`# the old one was ${hex.slice(2)}`).join(), /32-byte hex/);
  assert.match(one('TREASURY_ADDRESS=https://p.example/v2/k').join(), /address of a server/);
  assert.deepEqual(one('ADMIN_ADDRESS=0x4444444444444444444444444444444444444444'), []);
  assert.deepEqual(one(`NFT_CONTRACT_IMAGE=ipfs://Qm\nVAULT_LISTING_CONDUIT_KEY=${hex}`), []);
});

test('no refusal of a settings file prints a value', () => {
  const p = settingsFileProblems(`ADMIN_PRIVATE_KEY=0x${'cd'.repeat(32)}\nTREASURY_ADDRESS=https://p.example/v2/k`, spec).join();
  assert.doesNotMatch(p, /cdcd|p\.example/);
});

test('a settings file refuses a name no deploy reads and a name set twice', () => {
  const one = (text) => settingsFileProblems(text, spec);
  assert.match(one('ADMIN_ADRESS=0x1').join(), /ADMIN_ADRESS is not a setting/);
  assert.match(one('VK_CHAIN=base').join(), /VK_CHAIN is not a setting/);
  assert.match(one('CCIP_ROUTER_NOWHERE=0x1').join(), /is not a setting/);
  assert.match(one('PAUSER_ADDRESS=0x1\n\nexport PAUSER_ADDRESS=0x2').join(), /line 3: PAUSER_ADDRESS is already set on line 1/);
  // For one chain, by prefix or by suffix.
  assert.deepEqual(one('CCIP_ROUTER_BASE_SEPOLIA=0x1\nBNB_TESTNET_UNISWAP_V3_ROUTER=0x1\nUSDC_FEED=0x1'), []);
});

test('the .env takes secrets only, and a refusal names nothing from it', () => {
  const p = secretsFileProblems('# keys\nADMIN_PRIVATE_KEY=0xs\nBASE_SEPOLIA_RPC_URL=https://k\nTREASURY_ADDRESS=0x5\nMY_PASTE=0xs', spec);
  assert.deepEqual(p.map((x) => x.slice(0, 7)), ['line 4:', 'line 5:']);
  assert.doesNotMatch(p.join(), /TREASURY|MY_PASTE|0x/);
});

test('no name is both a secret and an input, and every secret and public value has a reason', () => {
  const text = spec.inputs.filter((n) => !/^NFT_|^VAULT_LISTING/.test(n)).map((n) => `${n}=1`).join('\n');
  assert.deepEqual(settingsFileProblems(text, spec), []);
  for (const e of [...spec.secrets, ...spec.publicValues]) assert.ok(e.reason.length > 20, e.pattern);
});
