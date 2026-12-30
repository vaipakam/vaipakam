/**
 * #4203 — the passkey account checked against the published contracts on a
 * chain (Security's tests for conditions C1–C12). Each check takes the chain
 * it runs on, so the CI-Anvil spec and a local run share one body.
 *
 * Every operation here is sent by an ordinary key wallet calling the
 * EntryPoint's `handleOps` (the any-wallet way), so no relay is involved.
 */
import {
  createWalletClient,
  encodeFunctionData,
  hashTypedData,
  http,
  keccak256,
  pad,
  parseEther,
  toHex,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
} from 'viem';
import { foundry } from 'viem/chains';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { checkAccount } from '../../src/chain/passkey/accountCheck';
import { handleOpsRequest, userOperationHash } from '../../src/chain/passkey/bundler';
import { createPasskeyProvider } from '../../src/chain/passkey/provider';
import { setConfirmer } from '../../src/chain/passkey/confirm';
import { prepareOperation, signOperation, type OperationDraft } from '../../src/chain/passkey/operation';
import { ENTRY_POINT_ABI, MODULE_4337_ABI, MODULE_SETUP_ABI, PINNED, PROXY_FACTORY_ABI, SAFE_ABI, SHARED_SIGNER_ABI, VERIFIERS } from '../../src/chain/passkey/published';
import { encodeWebAuthnSignature, operationCallData, ownerChangeCallData, operationSignature, packSafeSignatures, packUserOperation, safeOpHash, safeOpTypedData, type AccountCall, type UserOperation } from '../../src/chain/passkey/safeOp';
import { accountAddress, encodeUserHandle, type AccountPlan } from '../../src/chain/passkey/safeSetup';
import { recordOf, withAdded } from '../../src/chain/passkey/store';
import { operationStatus } from '../../src/chain/passkey/tracker';
import { deployDraft, findAccount, passkeyControls, recoveryCandidateRefusal } from '../../src/shared/passkey/setup';
import { ownerChangeDraft, ownerRefusal, readAddedOwner, runOwnerChange } from '../../src/shared/passkey/ownerChange';
import { installPublishedContracts, removeCode, SoftPasskey } from './passkeyChain';

type Address = `0x${string}`;
type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

/** What every check runs against. */
export interface PasskeyChain {
  url: string;
  chainId: number;
  client: PublicClient;
  rpc: Rpc;
}

const DEAD = '0x000000000000000000000000000000000000dEaD' as Address;
const FALLBACK_HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';

function fail(message: string): never {
  throw new Error(message);
}
/** JSON that carries bigints, for failure messages. */
const show = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));

function check(ok: boolean, message: string): void {
  if (!ok) fail(message);
}

/** A funded ordinary key wallet that sends operations. */
async function sender(c: PasskeyChain): Promise<PrivateKeyAccount> {
  const a = privateKeyToAccount(generatePrivateKey());
  await c.rpc('anvil_setBalance', [a.address, toHex(parseEther('10'))]);
  return a;
}

/** Sends `op` through `handleOps` from `from`; returns the receipt's gas. */
async function handle(c: PasskeyChain, from: PrivateKeyAccount, op: UserOperation): Promise<bigint> {
  const w = createWalletClient({ account: from, transport: http(c.url), chain: { ...foundry, id: c.chainId } });
  const req = handleOpsRequest(op, from.address);
  const hash = await w.sendTransaction({ to: req.to, data: req.data, gas: 5_000_000n });
  const rc = await c.client.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') {
    const why = await c.client.call({ account: from.address, to: req.to, data: req.data, gas: 5_000_000n, blockNumber: rc.blockNumber - 1n }).then(() => 'no revert on replay', (e: Error) => e.message.slice(0, 400));
    fail(`handleOps reverted: ${why}`);
  }
  return rc.gasUsed;
}

/** The revert reason `handleOps` gives for `op`, from a call (nothing sent). */
async function refusal(c: PasskeyChain, from: Address, op: UserOperation): Promise<string> {
  try {
    await c.client.simulateContract({ account: from, address: PINNED.entryPoint.address, abi: ENTRY_POINT_ABI, functionName: 'handleOps', args: [[packUserOperation(op)], from] });
  } catch (e) {
    return (e as Error).message;
  }
  return '';
}

/** A fresh account plan: a software passkey, a random salt, an optional second signer. */
function planFor(pk: SoftPasskey, second: Address | null = null, salt = BigInt(keccak256(toHex(Math.random().toString())))): AccountPlan {
  return { key: pk.key, salt, second };
}

/** Deploys the account with its first operation (one empty call to itself). */
export async function deploy(c: PasskeyChain, pk: SoftPasskey, plan: AccountPlan, second: PrivateKeyAccount | null = null): Promise<{ account: Address; gas: bigint }> {
  const account = accountAddress(plan);
  await c.rpc('anvil_setBalance', [account, toHex(parseEther('1'))]);
  const draft = await deployDraft(c.client, c.chainId, plan, []);
  const signed = await signOperation(draft, {
    passkey: async (h) => pk.sign(h),
    second: second === null ? null : { address: second.address, signTypedData: (td) => second.signTypedData(td as never) },
  });
  const gas = await handle(c, await sender(c), signed);
  return { account, gas };
}

async function draftFor(c: PasskeyChain, plan: AccountPlan, calls: AccountCall[]): Promise<OperationDraft> {
  return prepareOperation(c.client, { chainId: c.chainId, account: accountAddress(plan), plan, calls, deploy: false, routes: [] });
}

export async function setUp(c: PasskeyChain): Promise<void> {
  await installPublishedContracts(c.rpc);
}

/** Deploy, the C3 check from the chain, the configuration the app built, the
 *  module's hash parity, and (C2) the fallback verifier with no precompile. */
export async function checkDeployAndParity(c: PasskeyChain): Promise<{ deployGas: bigint; precompile: boolean }> {
  const precompile = (await c.client.call({ to: '0x0000000000000000000000000000000000000100', data: `0x${'00'.repeat(160)}` }).catch(() => ({ data: undefined }))).data !== undefined;
  const pk = new SoftPasskey();
  const plan = planFor(pk);
  const { account, gas } = await deploy(c, pk, plan);
  const res = await checkAccount(c.client, account, plan);
  check(res.ok, `the deployed account failed its check: ${JSON.stringify(res)}`);
  const cfg = (await c.client.readContract({ address: PINNED.sharedSigner.address, abi: SHARED_SIGNER_ABI, functionName: 'getConfiguration', args: [account] })) as { x: bigint; y: bigint; verifiers: bigint };
  check(cfg.x === pk.key.x && cfg.y === pk.key.y && cfg.verifiers === VERIFIERS, 'the configuration on chain differs from what the app built');
  // Parity: the app's operation hash equals the module's.
  const draft = await draftFor(c, plan, [{ to: DEAD, value: 1n, data: '0x' }]);
  const op = { ...draft.op, signature: operationSignature(draft.validity, '0x') };
  const onChain = await c.client.readContract({ address: account, abi: MODULE_4337_ABI, functionName: 'getOperationHash', args: [packUserOperation(op)] });
  check(onChain === safeOpHash(c.chainId, draft.op, draft.validity), 'the operation hash differs from the module’s');
  // And a plain transfer runs through handleOps, signed by the passkey alone.
  const signed = await signOperation(draft, { passkey: async (h) => pk.sign(h), second: null });
  await handle(c, await sender(c), signed);
  check((await c.client.getBalance({ address: DEAD })) >= 1n, 'the transfer did not land');
  return { deployGas: gas, precompile };
}

/** C3 — each way the account can differ from the plan is refused. */
export async function checkRefusals(c: PasskeyChain): Promise<string[]> {
  const pk = new SoftPasskey();
  const plan = planFor(pk);
  const { account } = await deploy(c, pk, plan);
  const seen: string[] = [];
  const word = (a: Address) => pad(a);
  const zero = pad('0x0');
  // An extra module: enabled by an operation the account itself signs.
  const extra = privateKeyToAccount(generatePrivateKey()).address;
  const enable = await draftFor(c, plan, [{ to: DEAD, value: 0n, data: '0x' }]);
  enable.op.callData = operationCallData([{ to: account, value: 0n, data: encodeFunctionData({ abi: [{ type: 'function', name: 'enableModule', inputs: [{ type: 'address', name: 'module' }], outputs: [], stateMutability: 'nonpayable' }], args: [extra] }) }]);
  // The app refuses to sign that change (C4), so it is signed by hand here.
  let asked = false;
  await signOperation(enable, { passkey: async (h) => ((asked = true), pk.sign(h)), second: null }).then(() => fail('the app signed a module change'), () => undefined);
  check(!asked, 'the passkey was asked for a module change');
  const byHand = { ...enable.op, signature: operationSignature(enable.validity, packSafeSignatures([{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(pk.sign(safeOpHash(c.chainId, enable.op, enable.validity))) }])) };
  await handle(c, await sender(c), byHand);
  const res = await checkAccount(c.client, account, plan);
  check(!res.ok && res.refusal.why === 'modules', `expected modules, got ${JSON.stringify(res)}`);
  seen.push('modules');
  // The next three are written straight into a second account's storage.
  const other = privateKeyToAccount(generatePrivateKey()).address;
  const pk2 = new SoftPasskey();
  const plan2 = planFor(pk2);
  const second = await deploy(c, pk2, plan2);
  const acc2 = second.account;
  const slot2 = (s: Hex, v: Hex) => c.rpc('anvil_setStorageAt', [acc2, s, v]);
  const expect2 = async (why: string, s: Hex, v: Hex, back: Hex) => {
    await slot2(s, v);
    const r = await checkAccount(c.client, acc2, plan2);
    check(!r.ok && r.refusal.why === why, `expected ${why}, got ${JSON.stringify(r)}`);
    seen.push(why);
    await slot2(s, back);
    check((await checkAccount(c.client, acc2, plan2)).ok, `did not pass again after ${why}`);
  };
  await expect2('guard', GUARD_SLOT, word(other), zero);
  await expect2('fallback-handler', FALLBACK_HANDLER_SLOT, word(other), word(PINNED.module4337.address));
  await expect2('singleton', zero, word(other), word(PINNED.safeSingleton.address));
  // A missing or redirected configure: an account set up without the
  // passkey's configure (or with another key) is not at the plan's address.
  const bare = encodeFunctionData({
    abi: SAFE_ABI,
    functionName: 'setup',
    args: [[PINNED.sharedSigner.address], 1n, PINNED.moduleSetup.address, encodeFunctionData({ abi: MODULE_SETUP_ABI, functionName: 'enableModules', args: [[PINNED.module4337.address]] }), PINNED.module4337.address, '0x0000000000000000000000000000000000000000', 0n, '0x0000000000000000000000000000000000000000'],
  });
  const from = await sender(c);
  const w = createWalletClient({ account: from, transport: http(c.url), chain: { ...foundry, id: c.chainId } });
  const { result: bareAccount, request } = await c.client.simulateContract({ account: from, address: PINNED.proxyFactory.address, abi: PROXY_FACTORY_ABI, functionName: 'createProxyWithNonce', args: [PINNED.safeSingleton.address, bare, plan2.salt] });
  await c.client.waitForTransactionReceipt({ hash: await w.writeContract(request) });
  const missing = await checkAccount(c.client, bareAccount, plan2);
  check(!missing.ok && missing.refusal.why === 'not-derived', `a setup without configure was not refused: ${JSON.stringify(missing)}`);
  const redirected = await checkAccount(c.client, acc2, { ...plan2, key: new SoftPasskey().key });
  check(!redirected.ok && redirected.refusal.why === 'not-derived', 'another key over the same account was not refused');
  seen.push('not-derived');
  // A pinned contract missing from the network.
  await removeCode(c.rpc, PINNED.module4337.address);
  const pinned = await checkAccount(c.client, acc2, plan2);
  check(!pinned.ok && pinned.refusal.why === 'pinned-code', 'a missing pinned contract was not refused');
  seen.push('pinned-code');
  await installPublishedContracts(c.rpc);
  return seen;
}

/** C8 — a handle naming another account finds nothing; the right one finds it. */
export async function checkDiscovery(c: PasskeyChain): Promise<void> {
  const a = new SoftPasskey();
  const b = new SoftPasskey();
  const planA = planFor(a);
  const planB = planFor(b);
  const { account: accA } = await deploy(c, a, planA);
  await deploy(c, b, planB);
  const challenge = keccak256(toHex('find'));
  const own = await findAccount(c.client, { credentialId: 'a', signature: a.sign(challenge), userHandle: encodeUserHandle(planA.salt, null) });
  check(own.kind === 'match' && own.account === accA, 'the passkey did not find its own account');
  const foreign = await findAccount(c.client, { credentialId: 'a', signature: a.sign(challenge), userHandle: encodeUserHandle(planB.salt, null) });
  check(foreign.kind !== 'match', 'a handle naming another account was taken');
}

/** C10 — choice 3: one signature alone cannot execute; both can. Also the
 *  account's message signature (ERC-1271) with both signers. */
export async function checkThreshold(c: PasskeyChain): Promise<void> {
  const pk = new SoftPasskey();
  const second = privateKeyToAccount(generatePrivateKey());
  const plan = planFor(pk, second.address);
  const { account } = await deploy(c, pk, plan, second);
  const threshold = await c.client.readContract({ address: account, abi: SAFE_ABI, functionName: 'getThreshold' });
  check(threshold === 2n, `threshold is ${threshold}, not 2`);
  const draft = await draftFor(c, plan, [{ to: DEAD, value: 1n, data: '0x' }]);
  const hash = safeOpHash(c.chainId, draft.op, draft.validity);
  const passkeyOnly = { ...draft.op, signature: operationSignature(draft.validity, packSafeSignatures([{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(pk.sign(hash)) }])) };
  const from = await sender(c);
  check((await refusal(c, from.address, passkeyOnly)).includes('AA24'), 'the passkey alone was not refused');
  const secondOnly = { ...draft.op, signature: operationSignature(draft.validity, packSafeSignatures([{ owner: second.address, kind: 'ecdsa', data: await second.signTypedData(safeOpTypedData(c.chainId, draft.op, draft.validity) as never) }])) };
  check((await refusal(c, from.address, secondOnly)).includes('AA24'), 'the second signer alone was not refused');
  const both = await signOperation(draft, { passkey: async (h) => pk.sign(h), second: { address: second.address, signTypedData: (td) => second.signTypedData(td as never) } });
  await handle(c, from, both);
  // A message the account signs with both owners passes ERC-1271.
  const message = keccak256(toHex('vaipakam message'));
  const provider = createPasskeyProvider({
    record: recordOf(account, 'cred', plan),
    chainId: () => c.chainId,
    setChainId: () => {},
    supported: () => true,
    client: () => c.client,
    routes: () => [],
    passkey: async (h) => pk.sign(h),
    second: async () => ({ address: second.address, signTypedData: (td) => second.signTypedData(td as never) }),
  });
  const off = setConfirmer({ operation: async () => true, message: async () => true, selfSend: async () => {} });
  try {
    const sig = (await provider.request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify({ domain: { name: 'Test', chainId: c.chainId }, types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }], Note: [{ name: 'hash', type: 'bytes32' }] }, primaryType: 'Note', message: { hash: message } })] })) as Hex;
    const digest = hashTypedData({ domain: { name: 'Test', chainId: c.chainId }, types: { Note: [{ name: 'hash', type: 'bytes32' }] }, primaryType: 'Note', message: { hash: message } });
    const magic = await c.client.readContract({ address: account, abi: [{ type: 'function', name: 'isValidSignature', stateMutability: 'view', inputs: [{ type: 'bytes32', name: 'h' }, { type: 'bytes', name: 's' }], outputs: [{ type: 'bytes4', name: '' }] }], functionName: 'isValidSignature', args: [digest, sig] });
    check(magic === '0x1626ba7e', `the account's message signature was not accepted (${magic})`);
  } finally {
    off();
  }
}

/** C11 — an address this passkey controls is refused as a second signer or
 *  recovery address; an ordinary key wallet is not. */
export async function checkControlRefusals(c: PasskeyChain): Promise<void> {
  const pk = new SoftPasskey();
  const plan = planFor(pk);
  const { account } = await deploy(c, pk, plan);
  const sibling = await deploy(c, pk, planFor(pk));
  check((await passkeyControls(c.client, account, account, pk.key)) === 'is-account', 'the account itself was not refused');
  check((await passkeyControls(c.client, PINNED.sharedSigner.address, account, pk.key)) === 'is-signer-contract', 'the signer contract was not refused');
  check((await passkeyControls(c.client, sibling.account, account, pk.key)) === 'same-passkey', 'another account of the same passkey was not refused');
  check((await passkeyControls(c.client, privateKeyToAccount(generatePrivateKey()).address, account, pk.key)) === null, 'an ordinary key wallet was refused');
}

/** C7 and the negatives: an expired window, another network, another
 *  EntryPoint, another window, changed calldata are each refused. */
export async function checkNegatives(c: PasskeyChain): Promise<void> {
  const pk = new SoftPasskey();
  const plan = planFor(pk);
  await deploy(c, pk, plan);
  const from = await sender(c);
  const draft = await draftFor(c, plan, [{ to: DEAD, value: 1n, data: '0x' }]);
  const packed = (hash: Hex, validity = draft.validity) => ({ ...draft.op, signature: operationSignature(validity, packSafeSignatures([{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(pk.sign(hash)) }])) });
  const good = safeOpHash(c.chainId, draft.op, draft.validity);
  check((await refusal(c, from.address, packed(safeOpHash(c.chainId + 1, draft.op, draft.validity)))).includes('AA24'), 'another network’s signature was not refused');
  const td = safeOpTypedData(c.chainId, draft.op, draft.validity);
  const otherEntry = hashTypedData({ ...td, message: { ...td.message, entryPoint: DEAD } } as never);
  check((await refusal(c, from.address, packed(otherEntry))).includes('AA24'), 'another EntryPoint’s signature was not refused');
  check((await refusal(c, from.address, packed(good, { validAfter: 0, validUntil: draft.validity.validUntil + 1 }))).includes('AA24'), 'a different window was not refused');
  const changed = { ...packed(good), callData: encodeFunctionData({ abi: MODULE_4337_ABI, functionName: 'executeUserOpWithErrorString', args: [DEAD, 2n, '0x', 0] }) };
  check((await refusal(c, from.address, changed)).includes('AA24'), 'changed calldata was not refused');
  check((await refusal(c, from.address, packed(good))) === '', 'the untouched operation was refused');
  // Expired: the chain's time moves past the window before it is sent.
  await c.rpc('evm_increaseTime', [draft.validity.validUntil - Number((await c.client.getBlock()).timestamp) + 60]);
  await c.rpc('evm_mine', []);
  check((await refusal(c, from.address, packed(good))).includes('AA22'), 'an expired operation was not refused');
  const status = await operationStatus(c.client, userOperationHash(c.chainId, packed(good)), { chainId: c.chainId, account: draft.op.sender, validUntil: draft.validity.validUntil, fromBlock: 0n });
  check(status.kind === 'expired', 'the tracker did not read the operation as expired');
}

/** The connector's own send: confirmation, signature, the any-wallet send, and
 *  the tracker reading the step's outcome from the EntryPoint's log. */
export async function checkProviderSend(c: PasskeyChain): Promise<void> {
  const pk = new SoftPasskey();
  const plan = planFor(pk);
  const { account } = await deploy(c, pk, plan);
  const from = await sender(c);
  const w = createWalletClient({ account: from, transport: http(c.url), chain: { ...foundry, id: c.chainId } });
  let shown = 0;
  const off = setConfirmer({
    operation: async (req) => {
      shown = req.draft.calls.length;
      return true;
    },
    message: async () => true,
    selfSend: async (req) => {
      await c.client.waitForTransactionReceipt({ hash: await w.sendTransaction({ to: req.to, data: req.data, gas: 5_000_000n }) });
    },
  });
  try {
    const provider = createPasskeyProvider({
      record: recordOf(account, 'cred', plan),
      chainId: () => c.chainId,
      setChainId: () => {},
      supported: () => true,
      client: () => c.client,
      routes: () => [],
      passkey: async (h) => pk.sign(h),
      second: async () => fail('no second signer'),
    });
    const hash = (await provider.request({ method: 'eth_sendTransaction', params: [{ from: account, to: DEAD, value: '0x5', data: '0x' }] })) as Hex;
    check(shown === 1, 'the step was not shown before signing');
    const s = await operationStatus(c.client, hash, { chainId: c.chainId, account, validUntil: Number.MAX_SAFE_INTEGER, fromBlock: 0n });
    check(s.kind === 'included' && s.success, `the sent step was not read as run: ${JSON.stringify(s)}`);
    // A delegatecall is never signed (C4): the provider only makes plain calls,
    // and a draft carrying one is refused before any signer is asked.
    const draft = await draftFor(c, plan, [{ to: DEAD, value: 0n, data: '0x' }]);
    draft.op.callData = encodeFunctionData({ abi: MODULE_4337_ABI, functionName: 'executeUserOpWithErrorString', args: [PINNED.sharedSigner.address, 0n, encodeFunctionData({ abi: SHARED_SIGNER_ABI, functionName: 'configure', args: [{ x: 1n, y: 1n, verifiers: 0n }] }), 1] });
    let asked = false;
    await signOperation(draft, { passkey: async (h) => ((asked = true), pk.sign(h)), second: null }).then(
      () => fail('a delegatecall was signed'),
      () => undefined,
    );
    check(!asked, 'the passkey was asked for a delegatecall');
  } finally {
    off();
  }
}

/** Adds `owner` at `threshold` to `plan`'s account through the app's own
 *  owner-change steps, sent from an ordinary wallet; returns the outcome. */
async function addOwner(c: PasskeyChain, pk: SoftPasskey, plan: AccountPlan, owner: Address, threshold: 1n | 2n) {
  const change = { owner, threshold };
  const draft = await ownerChangeDraft(c.client, { chainId: c.chainId, plan, change, routes: [] });
  check(draft.kind === 'owner-change' && draft.calls.length === 1 && draft.calls[0].to.toLowerCase() === accountAddress(plan).toLowerCase() && draft.calls[0].value === 0n, 'the change was not shown as one call to the account itself');
  const from = await sender(c);
  const w = createWalletClient({ account: from, transport: http(c.url), chain: { ...foundry, id: c.chainId } });
  return runOwnerChange({
    client: c.client,
    chainId: c.chainId,
    plan,
    change,
    draft,
    routes: [],
    signers: { passkey: async (h) => pk.sign(h), second: null },
    selfSend: async (req) => {
      await c.client.waitForTransactionReceipt({ hash: await w.sendTransaction({ to: req.to, data: req.data, gas: 5_000_000n }) });
    },
    pause: async () => {},
  });
}

/** #4217 W1, W3, W5, W7 — adding an ordinary wallet as an owner. At
 *  threshold 1 the wallet alone moves funds and the full check passes with
 *  the new owner; at threshold 2 the passkey alone is refused and both
 *  signatures (through the connector) run. A contract owner, a batched or
 *  delegatecall change, and the change sent as an ordinary step are refused. */
export async function checkOwnerChange(c: PasskeyChain): Promise<string[]> {
  const seen: string[] = [];
  const from = await sender(c);

  // Threshold 1: the change runs, reads back, and the wallet alone executes.
  const pk1 = new SoftPasskey();
  const plan1 = planFor(pk1);
  const { account: acc1 } = await deploy(c, pk1, plan1);
  const wallet1 = privateKeyToAccount(generatePrivateKey());
  const out1 = await addOwner(c, pk1, plan1, wallet1.address, 1n);
  check(out1.kind === 'done', `the threshold-1 change did not read back: ${show(out1)}`);
  check((await checkAccount(c.client, acc1, plan1, { owner: wallet1.address, threshold: 1n })).ok, 'the full check failed after the change');
  check(!(await checkAccount(c.client, acc1, plan1)).ok, 'the old record still passed after the owners changed');
  check((await c.client.readContract({ address: acc1, abi: SAFE_ABI, functionName: 'getThreshold' })) === 1n, 'the threshold is not 1');
  const d1 = await draftFor(c, plan1, [{ to: DEAD, value: 1n, data: '0x' }]);
  const walletOnly = { ...d1.op, signature: operationSignature(d1.validity, packSafeSignatures([{ owner: wallet1.address, kind: 'ecdsa', data: await wallet1.signTypedData(safeOpTypedData(c.chainId, d1.op, d1.validity) as never) }])) };
  check((await refusal(c, from.address, walletOnly)) === '', 'at threshold 1 the added wallet alone could not execute');
  // Found again from the chain alone (another device, or a lost read-back).
  const DIAMOND = '0x00000000000000000000000000000000000d1a30' as Address;
  await c.rpc('anvil_setCode', [DIAMOND, '0x60206000f3']); // answers every read with a zero word: no vault
  const found1 = await readAddedOwner(c.client, { account: acc1, plan: plan1, diamond: DIAMOND });
  check(found1.kind === 'found' && found1.added.owner.toLowerCase() === wallet1.address.toLowerCase() && found1.added.threshold === 1n, `the added owner was not read from the chain: ${show(found1)}`);
  seen.push('threshold-1');
  // #4223: the added owner can no longer be named the recovery address, read
  // from the chain with no record of the change; an unrelated wallet can.
  check((await recoveryCandidateRefusal(c.client, wallet1.address, acc1, plan1)) === 'is-owner', 'the added owner was not refused as the recovery address');
  check((await recoveryCandidateRefusal(c.client, privateKeyToAccount(generatePrivateKey()).address, acc1, plan1)) === null, 'an unrelated wallet was refused as the recovery address');
  seen.push('recovery-refuses-owner');

  // Threshold 2: one signature fails, both run through the connector.
  const pk2 = new SoftPasskey();
  const plan2 = planFor(pk2);
  const { account: acc2 } = await deploy(c, pk2, plan2);
  const wallet2 = privateKeyToAccount(generatePrivateKey());
  const out2 = await addOwner(c, pk2, plan2, wallet2.address, 2n);
  check(out2.kind === 'done', `the threshold-2 change did not read back: ${show(out2)}`);
  check((await c.client.readContract({ address: acc2, abi: SAFE_ABI, functionName: 'getThreshold' })) === 2n, 'the threshold is not 2');
  const d2 = await draftFor(c, plan2, [{ to: DEAD, value: 1n, data: '0x' }]);
  const passkeyOnly = { ...d2.op, signature: operationSignature(d2.validity, packSafeSignatures([{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(pk2.sign(safeOpHash(c.chainId, d2.op, d2.validity))) }])) };
  check((await refusal(c, from.address, passkeyOnly)).includes('AA24'), 'at threshold 2 the passkey alone was not refused');
  const ownerOnly = { ...d2.op, signature: operationSignature(d2.validity, packSafeSignatures([{ owner: wallet2.address, kind: 'ecdsa', data: await wallet2.signTypedData(safeOpTypedData(c.chainId, d2.op, d2.validity) as never) }])) };
  check((await refusal(c, from.address, ownerOnly)).includes('AA24'), 'at threshold 2 the added wallet alone was not refused');
  const w = createWalletClient({ account: from, transport: http(c.url), chain: { ...foundry, id: c.chainId } });
  let askedFor: Address | null = null;
  const off = setConfirmer({
    operation: async () => true,
    message: async () => true,
    selfSend: async (req) => {
      await c.client.waitForTransactionReceipt({ hash: await w.sendTransaction({ to: req.to, data: req.data, gas: 5_000_000n }) });
    },
  });
  try {
    const provider = createPasskeyProvider({
      record: withAdded(recordOf(acc2, 'cred', plan2), c.chainId, { owner: wallet2.address, threshold: 2n }),
      chainId: () => c.chainId,
      setChainId: () => {},
      supported: () => true,
      client: () => c.client,
      routes: () => [],
      passkey: async (h) => pk2.sign(h),
      second: async (address) => {
        askedFor = address;
        return { address: wallet2.address, signTypedData: (td) => wallet2.signTypedData(td as never) };
      },
    });
    const hash = (await provider.request({ method: 'eth_sendTransaction', params: [{ from: acc2, to: DEAD, value: '0x7', data: '0x' }] })) as Hex;
    check(askedFor !== null && (askedFor as Address).toLowerCase() === wallet2.address.toLowerCase(), 'the connector did not ask the added owner to co-sign');
    const s = await operationStatus(c.client, hash, { chainId: c.chainId, account: acc2, validUntil: Number.MAX_SAFE_INTEGER, fromBlock: 0n });
    check(s.kind === 'included' && s.success, `the co-signed step did not run: ${show(s)}`);
    // The change sent as an ordinary step is refused (C4 stays in force).
    const asStep = await provider
      .request({ method: 'eth_sendTransaction', params: [{ from: acc2, to: acc2, value: '0x0', data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'addOwnerWithThreshold', args: [DEAD, 1n] }) }] })
      .then(() => 'sent', () => 'refused');
    check(asStep === 'refused', 'an owner change was sent as an ordinary step');
  } finally {
    off();
  }
  const found2 = await readAddedOwner(c.client, { account: acc2, plan: plan2, diamond: DIAMOND });
  check(found2.kind === 'found' && found2.added.threshold === 2n, `the threshold-2 owner was not read from the chain: ${show(found2)}`);
  seen.push('threshold-2');

  // A second extra owner (the threshold-1 wallet adds one on its own) is
  // not the shape the app makes, so the account is no longer taken.
  const third = privateKeyToAccount(generatePrivateKey()).address;
  const d3 = await draftFor(c, plan1, [{ to: DEAD, value: 0n, data: '0x' }]);
  d3.op.callData = ownerChangeCallData(acc1, { owner: third, threshold: 1n });
  const byWallet = { ...d3.op, signature: operationSignature(d3.validity, packSafeSignatures([{ owner: wallet1.address, kind: 'ecdsa', data: await wallet1.signTypedData(safeOpTypedData(c.chainId, d3.op, d3.validity) as never) }])) };
  const why3 = await refusal(c, from.address, byWallet);
  if (why3 !== '') fail(`the wallet's own owner change was refused: ${why3.slice(0, 300)}`);
  await handle(c, from, byWallet);
  const two = await readAddedOwner(c.client, { account: acc1, plan: plan1, diamond: DIAMOND });
  check(two.kind === 'refused' && two.why === 'owners', `two added owners were not refused: ${show(two)}`);
  seen.push('two-owners');

  // A contract owner is refused (W3), before anything is built.
  check((await ownerRefusal(c.client, { candidate: PINNED.multiSend.address, account: acc1, plan: plan1, diamond: DEAD })) === 'contract', 'a contract owner was not refused');
  seen.push('contract');

  // A delegatecall or a batched change is refused before the passkey is asked (W1).
  const pk3 = new SoftPasskey();
  const plan3 = planFor(pk3);
  const { account: acc3 } = await deploy(c, pk3, plan3);
  const base = await ownerChangeDraft(c.client, { chainId: c.chainId, plan: plan3, change: { owner: DEAD, threshold: 1n }, routes: [] });
  const inner = encodeFunctionData({ abi: SAFE_ABI, functionName: 'addOwnerWithThreshold', args: [DEAD, 1n] });
  const bad: Hex[] = [
    encodeFunctionData({ abi: MODULE_4337_ABI, functionName: 'executeUserOpWithErrorString', args: [acc3, 0n, inner, 1] }),
    operationCallData([
      { to: acc3, value: 0n, data: inner },
      { to: DEAD, value: 0n, data: '0x' },
    ]),
  ];
  for (const callData of bad) {
    let asked = false;
    await signOperation({ ...base, op: { ...base.op, callData } }, { passkey: async (h) => ((asked = true), pk3.sign(h)), second: null }).then(
      () => fail('a delegatecall or batched owner change was signed'),
      () => undefined,
    );
    check(!asked, 'the passkey was asked for a delegatecall or batched owner change');
  }
  check(base.op.callData === ownerChangeCallData(acc3, { owner: DEAD, threshold: 1n }), 'the change is not the one plain call');
  seen.push('delegatecall-and-batch');
  return seen;
}
