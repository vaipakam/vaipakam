/**
 * #4203 — one operation of a passkey account: what it calls, the hash the
 * signers sign, and the signature as the account checks it.
 *
 * The account runs only `executeUserOp` / `executeUserOpWithErrorString` of
 * the 4337 module. A single call is an ordinary call. A batch is one
 * delegatecall to the pinned MultiSendCallOnly, which can itself make only
 * calls. Nothing else is ever built or signed as a delegatecall (Security
 * condition C4): one signed delegatecall to any other contract would hand
 * that contract the account. `assertOperationCall` is the check every
 * signature passes through.
 *
 * The hash is the 4337 module's EIP-712 `SafeOp`, bound to the network, the
 * module, the EntryPoint, the account's nonce and a short validity window
 * (C7: a signed operation that was never sent cannot be sent much later, by
 * a relay or by anyone). The signature is `validAfter ‖ validUntil ‖ the
 * Safe's owner signatures`, the owners sorted by address; the passkey's is a
 * contract signature verified through the shared signer.
 */
import {
  concat,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  hashTypedData,
  pad,
  size,
  toFunctionSelector,
  toHex,
  type Hex,
} from 'viem';
import { MODULE_4337_ABI, MULTI_SEND_ABI, PINNED, SAFE_ABI } from './published';
import { packMultiSend, type AddedOwner, type MultiSendStep } from './safeSetup';

type Address = `0x${string}`;

/** A call the account makes. */
export interface AccountCall {
  to: Address;
  value: bigint;
  data: Hex;
}

/** An ERC-4337 v0.7 user operation, unpacked. */
export interface UserOperation {
  sender: Address;
  nonce: bigint;
  factory: Address | null;
  factoryData: Hex | null;
  callData: Hex;
  callGasLimit: bigint;
  verificationGasLimit: bigint;
  preVerificationGas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  signature: Hex;
}

/** The window an operation's signatures hold for: from `validAfter` to
 *  `validUntil`, in seconds. */
export interface Validity {
  validAfter: number;
  validUntil: number;
}

/** How long a signature holds (C7): long enough to send, short enough that
 *  an unsent one is soon worthless. */
export const VALIDITY_SECONDS = 10 * 60;

export function validityFrom(nowSeconds: number): Validity {
  return { validAfter: 0, validUntil: nowSeconds + VALIDITY_SECONDS };
}

/** The module call for one call or a batch. */
export function operationCallData(calls: readonly AccountCall[]): Hex {
  if (calls.length === 0) throw new Error('an operation needs at least one call');
  if (calls.length === 1) {
    const c = calls[0]!;
    return encodeFunctionData({ abi: MODULE_4337_ABI, functionName: 'executeUserOpWithErrorString', args: [c.to, c.value, c.data, 0] });
  }
  const steps: MultiSendStep[] = calls.map((c) => ({ operation: 0, to: c.to, value: c.value, data: c.data }));
  const batch = encodeFunctionData({ abi: MULTI_SEND_ABI, functionName: 'multiSend', args: [packMultiSend(steps)] });
  return encodeFunctionData({
    abi: MODULE_4337_ABI,
    functionName: 'executeUserOpWithErrorString',
    args: [PINNED.multiSendCallOnly.address, 0n, batch, 1],
  });
}

/** Thrown when an operation would delegatecall anything but the pinned
 *  MultiSendCallOnly, or call anything but the module's two entry points. */
export class RefusedOperation extends Error {
  constructor(why: string) {
    super(`refused operation: ${why}`);
    this.name = 'RefusedOperation';
  }
}

/** The calls an operation of `account` makes, after checking it is one this
 *  app may sign (C4). Throws `RefusedOperation` otherwise. */
export function assertOperationCall(callData: Hex, account: Address): AccountCall[] {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: MODULE_4337_ABI, data: callData });
  } catch {
    throw new RefusedOperation('not a module entry point');
  }
  if (decoded.functionName !== 'executeUserOp' && decoded.functionName !== 'executeUserOpWithErrorString')
    throw new RefusedOperation(`calls ${decoded.functionName}`);
  const [to, value, data, operation] = decoded.args as readonly [Address, bigint, Hex, number];
  const plain = (c: AccountCall) => assertPlainCall(c, account);
  if (operation === 0) return [plain({ to, value, data })];
  if (operation !== 1 || to.toLowerCase() !== PINNED.multiSendCallOnly.address.toLowerCase() || value !== 0n)
    throw new RefusedOperation('a delegatecall to anything but MultiSendCallOnly');
  return unpackMultiSend(data).map(plain);
}

/**
 * #4217 — the one change to the account's own controls this app builds:
 * `addOwnerWithThreshold` on the account itself, as one plain call with no
 * value, never batched and never a delegatecall (Security W1). It is built
 * and checked only by the add-an-owner flow; the ordinary step path keeps
 * refusing every call to the account (C4).
 */
export function ownerChangeCallData(account: Address, change: AddedOwner): Hex {
  const data = encodeFunctionData({ abi: SAFE_ABI, functionName: 'addOwnerWithThreshold', args: [change.owner, change.threshold] });
  return encodeFunctionData({ abi: MODULE_4337_ABI, functionName: 'executeUserOpWithErrorString', args: [account, 0n, data, 0] });
}

/** Refuses anything but exactly the shape `ownerChangeCallData` builds;
 *  returns the change it makes. */
export function assertOwnerChangeCall(callData: Hex, account: Address): AddedOwner {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: MODULE_4337_ABI, data: callData });
  } catch {
    throw new RefusedOperation('not a module entry point');
  }
  if (decoded.functionName !== 'executeUserOp' && decoded.functionName !== 'executeUserOpWithErrorString')
    throw new RefusedOperation(`calls ${decoded.functionName}`);
  const [to, value, data, operation] = decoded.args as readonly [Address, bigint, Hex, number];
  if (operation !== 0) throw new RefusedOperation('an owner change that is not a plain call');
  if (to.toLowerCase() !== account.toLowerCase()) throw new RefusedOperation('an owner change to another contract');
  if (value !== 0n) throw new RefusedOperation('an owner change that carries value');
  let inner;
  try {
    inner = decodeFunctionData({ abi: SAFE_ABI, data });
  } catch {
    throw new RefusedOperation('an account call that is not addOwnerWithThreshold');
  }
  if (inner.functionName !== 'addOwnerWithThreshold') throw new RefusedOperation(`an account call to ${inner.functionName}`);
  const [owner, threshold] = inner.args as readonly [Address, bigint];
  if (threshold !== 1n && threshold !== 2n) throw new RefusedOperation('a threshold other than 1 or 2');
  if (ownerChangeCallData(account, { owner, threshold }).toLowerCase() !== callData.toLowerCase())
    throw new RefusedOperation('an owner change in an unexpected encoding');
  return { owner, threshold };
}

/** `depositTo(address)` on the EntryPoint: the one EntryPoint call an
 *  ordinary step may make, topping up the account's own fee deposit. */
const ENTRY_POINT_DEPOSIT_TO = toFunctionSelector('function depositTo(address)');

/**
 * The target rule (C4): an ordinary step never calls the account's own
 * machinery. Refused: any call to the account itself (every control it has:
 * owners, threshold, modules, guard, handler), to the 4337 module, to the
 * passkey signer contract (its configuration is set once, at setup), and to
 * the EntryPoint except a plain deposit to this account (an empty call, or
 * `depositTo(account)`). A change to the account's controls is made only by
 * its own reviewed flow.
 */
function assertPlainCall(call: AccountCall, account: Address): AccountCall {
  const to = call.to.toLowerCase();
  if (to === account.toLowerCase()) throw new RefusedOperation('a call to the account itself');
  if (to === PINNED.module4337.address.toLowerCase()) throw new RefusedOperation('a call to the account’s module');
  if (to === PINNED.sharedSigner.address.toLowerCase()) throw new RefusedOperation('a call to the passkey signer');
  if (to === PINNED.entryPoint.address.toLowerCase()) {
    const deposit =
      call.data === '0x' ||
      (call.data.length === 10 + 64 && call.data.slice(0, 10).toLowerCase() === ENTRY_POINT_DEPOSIT_TO && call.data.slice(-40).toLowerCase() === account.slice(2).toLowerCase());
    if (!deposit) throw new RefusedOperation('an EntryPoint call that is not a deposit to this account');
  }
  return call;
}

/** The calls in a MultiSendCallOnly batch; refuses any step that is not a
 *  plain call. */
function unpackMultiSend(data: Hex): AccountCall[] {
  let packed: Hex;
  try {
    const d = decodeFunctionData({ abi: MULTI_SEND_ABI, data });
    packed = d.args[0] as Hex;
  } catch {
    throw new RefusedOperation('a batch that is not multiSend');
  }
  const bytes = packed.slice(2);
  const out: AccountCall[] = [];
  let i = 0;
  while (i < bytes.length) {
    if (bytes.length - i < 2 * 85) throw new RefusedOperation('a truncated batch');
    const op = parseInt(bytes.slice(i, i + 2), 16);
    const to = `0x${bytes.slice(i + 2, i + 42)}` as Address;
    const value = BigInt(`0x${bytes.slice(i + 42, i + 106)}`);
    const len = Number(BigInt(`0x${bytes.slice(i + 106, i + 170)}`));
    const start = i + 170;
    if (start + 2 * len > bytes.length) throw new RefusedOperation('a truncated batch');
    if (op !== 0) throw new RefusedOperation('a batch step that is not a call');
    out.push({ to, value, data: `0x${bytes.slice(start, start + 2 * len)}` as Hex });
    i = start + 2 * len;
  }
  if (out.length === 0) throw new RefusedOperation('an empty batch');
  return out;
}

const SAFE_OP_TYPES = {
  SafeOp: [
    { name: 'safe', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'initCode', type: 'bytes' },
    { name: 'callData', type: 'bytes' },
    { name: 'verificationGasLimit', type: 'uint128' },
    { name: 'callGasLimit', type: 'uint128' },
    { name: 'preVerificationGas', type: 'uint256' },
    { name: 'maxPriorityFeePerGas', type: 'uint128' },
    { name: 'maxFeePerGas', type: 'uint128' },
    { name: 'paymasterAndData', type: 'bytes' },
    { name: 'validAfter', type: 'uint48' },
    { name: 'validUntil', type: 'uint48' },
    { name: 'entryPoint', type: 'address' },
  ],
} as const;

export function initCodeOf(op: Pick<UserOperation, 'factory' | 'factoryData'>): Hex {
  return op.factory === null ? '0x' : concat([op.factory, op.factoryData ?? '0x']);
}

/** The typed data the account's owners sign for an operation. */
export function safeOpTypedData(chainId: number, op: UserOperation, validity: Validity) {
  return {
    domain: { chainId, verifyingContract: PINNED.module4337.address },
    types: SAFE_OP_TYPES,
    primaryType: 'SafeOp' as const,
    message: {
      safe: op.sender,
      nonce: op.nonce,
      initCode: initCodeOf(op),
      callData: op.callData,
      verificationGasLimit: op.verificationGasLimit,
      callGasLimit: op.callGasLimit,
      preVerificationGas: op.preVerificationGas,
      maxPriorityFeePerGas: op.maxPriorityFeePerGas,
      maxFeePerGas: op.maxFeePerGas,
      paymasterAndData: '0x' as Hex,
      validAfter: validity.validAfter,
      validUntil: validity.validUntil,
      entryPoint: PINNED.entryPoint.address,
    },
  };
}

/** The hash the owners sign: the WebAuthn challenge for the passkey. */
export function safeOpHash(chainId: number, op: UserOperation, validity: Validity): Hex {
  return hashTypedData(safeOpTypedData(chainId, op, validity));
}

/** The pieces of a WebAuthn assertion the shared signer verifies. */
export interface WebAuthnSignature {
  authenticatorData: Hex;
  clientDataJSON: string;
  r: bigint;
  s: bigint;
}

const CLIENT_DATA_PREFIX = '{"type":"webauthn.get","challenge":"';

/** The client data fields the signer appends after the type and challenge:
 *  everything between `"challenge":"<challenge>",` and the closing brace.
 *  Refuses client data in any other shape, which the signer could not
 *  rebuild and would reject anyway. */
export function clientDataFields(clientDataJSON: string): string {
  if (!clientDataJSON.startsWith(CLIENT_DATA_PREFIX) || !clientDataJSON.endsWith('}'))
    throw new RefusedOperation('client data the signer cannot read');
  const afterChallenge = clientDataJSON.indexOf('",', CLIENT_DATA_PREFIX.length);
  if (afterChallenge < 0) throw new RefusedOperation('client data with no fields after the challenge');
  return clientDataJSON.slice(afterChallenge + 2, -1);
}

/** The passkey's signature as the shared signer decodes it. */
export function encodeWebAuthnSignature(sig: WebAuthnSignature): Hex {
  return encodeAbiParameters(
    [{ type: 'bytes' }, { type: 'string' }, { type: 'uint256' }, { type: 'uint256' }],
    [sig.authenticatorData, clientDataFields(sig.clientDataJSON), sig.r, sig.s],
  );
}

/** One owner's signature: a contract signer's bytes, or an ordinary key's
 *  65-byte r ‖ s ‖ v over the hash. */
export type OwnerSignature = { owner: Address; kind: 'contract'; data: Hex } | { owner: Address; kind: 'ecdsa'; data: Hex };

/** The Safe's signature blob: owners sorted ascending, 65 bytes each; a
 *  contract signature's 65 bytes are its owner, the offset of its data in
 *  the blob and v = 0, with the length-prefixed data after all the static
 *  parts. */
export function packSafeSignatures(sigs: readonly OwnerSignature[]): Hex {
  const sorted = [...sigs].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1));
  const staticParts: Hex[] = [];
  const dynamicParts: Hex[] = [];
  let offset = 65 * sorted.length;
  for (const s of sorted) {
    if (s.kind === 'ecdsa') {
      if (size(s.data) !== 65) throw new RefusedOperation('an ordinary signature that is not 65 bytes');
      staticParts.push(s.data);
      continue;
    }
    staticParts.push(concat([pad(s.owner), toHex(BigInt(offset), { size: 32 }), '0x00']));
    const part = concat([toHex(BigInt(size(s.data)), { size: 32 }), s.data]);
    dynamicParts.push(part);
    offset += size(part);
  }
  return concat([...staticParts, ...dynamicParts]);
}

/** The operation's signature field: the window, then the owners' blob. */
export function operationSignature(validity: Validity, owners: Hex): Hex {
  return concat([toHex(validity.validAfter, { size: 6 }), toHex(validity.validUntil, { size: 6 }), owners]);
}

/** The v0.7 packed form, as the EntryPoint and the module read it. */
export function packUserOperation(op: UserOperation) {
  return {
    sender: op.sender,
    nonce: op.nonce,
    initCode: initCodeOf(op),
    callData: op.callData,
    accountGasLimits: concat([toHex(op.verificationGasLimit, { size: 16 }), toHex(op.callGasLimit, { size: 16 })]),
    preVerificationGas: op.preVerificationGas,
    gasFees: concat([toHex(op.maxPriorityFeePerGas, { size: 16 }), toHex(op.maxFeePerGas, { size: 16 })]),
    paymasterAndData: '0x' as Hex,
    signature: op.signature,
  };
}

/** The most the operation can cost, in the network's coin: every gas limit
 *  at the signed fee cap. The submitter cannot raise it (C7). */
export function maxOperationCost(op: UserOperation): bigint {
  return (op.callGasLimit + op.verificationGasLimit + op.preVerificationGas) * op.maxFeePerGas;
}
