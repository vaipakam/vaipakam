/**
 * #4203 — what a passkey account is, derived by this app from the passkey's
 * public key alone (Security condition C9: the app never shows an address it
 * did not derive itself).
 *
 * The account is a Safe 1.4.1 proxy whose owners are the passkey module's
 * shared WebAuthn signer (the passkey) and, for setup choice 3, a second
 * signer; the threshold is 1, or 2 with a second signer (C10: then neither
 * signer alone can move anything). Its setup, run once inside the deploy,
 * delegatecalls the pinned MultiSend with exactly two steps: enable the 4337
 * module (through the pinned module-setup contract) and write the passkey's
 * key and verifiers into the account's own storage (the shared signer's
 * `configure`). Its fallback handler is the 4337 module. No guard.
 *
 * The address is CREATE2 over the pinned factory, the pinned proxy code, the
 * initializer above and a salt. So whatever deploys the address, it can only
 * be this account: the initializer binds the owners, the key and the modules.
 *
 * The passkey's user handle carries the salt and, with choice 3, the second
 * signer's address. With the key (recovered from an assertion and then read
 * back from the chain, C8), that is everything needed to find the account
 * on a new device. Nothing is kept on Vaipakam's servers.
 */
import { concat, encodeFunctionData, encodePacked, getContractAddress, keccak256, pad, size, slice, toHex, type Hex } from 'viem';
import { MODULE_SETUP_ABI, MULTI_SEND_ABI, PINNED, PROXY_FACTORY_ABI, SAFE_ABI, SAFE_PROXY_CREATION_CODE, SHARED_SIGNER_ABI, VERIFIERS } from './published';

type Address = `0x${string}`;

/** A passkey's public key, as the P-256 point the signer checks against. */
export interface PasskeyKey {
  x: bigint;
  y: bigint;
}

/** Everything that fixes an account. */
export interface AccountPlan {
  key: PasskeyKey;
  /** The CREATE2 salt nonce, random per account. */
  salt: bigint;
  /** Choice 3's second signer, or null. */
  second: Address | null;
}

/** One step in a MultiSend batch. `operation` 1 is a delegatecall. */
export interface MultiSendStep {
  operation: 0 | 1;
  to: Address;
  value: bigint;
  data: Hex;
}

/** The MultiSend packed form: operation, to, value, data length, data. */
export function packMultiSend(steps: readonly MultiSendStep[]): Hex {
  return concat(
    steps.map((s) =>
      encodePacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [s.operation, s.to, s.value, BigInt(size(s.data)), s.data]),
    ),
  );
}

/**
 * #4217 — an ordinary wallet added as an owner after creation, on one
 * network (owners are per network). Only an account created without a second
 * signer can take one, and only one. At threshold 1 the wallet alone can
 * move the account's funds; at threshold 2 every step needs both the passkey
 * and the wallet, as with choice 3.
 */
export interface AddedOwner {
  owner: Address;
  threshold: 1n | 2n;
}

/** The owners the chain should show: the plan's, plus an added owner. */
export function expectedOwners(plan: AccountPlan, added: AddedOwner | null): Address[] {
  return added === null ? planOwners(plan) : [...planOwners(plan), added.owner];
}

export function expectedThreshold(plan: AccountPlan, added: AddedOwner | null): bigint {
  return added === null ? planThreshold(plan) : added.threshold;
}

/** Who signs each step with the passkey: choice 3's second signer, or an
 *  added owner at threshold 2; null when the passkey signs alone. */
export function cosigner(plan: AccountPlan, added: AddedOwner | null): Address | null {
  if (plan.second !== null) return plan.second;
  return added !== null && added.threshold === 2n ? added.owner : null;
}

/** The account's owners, in the order the setup lists them. */
export function planOwners(plan: AccountPlan): Address[] {
  return plan.second === null ? [PINNED.sharedSigner.address] : [PINNED.sharedSigner.address, plan.second];
}

export function planThreshold(plan: AccountPlan): bigint {
  return plan.second === null ? 1n : 2n;
}

/** The two setup steps, both delegatecalls, to pinned contracts only. */
export function setupSteps(plan: AccountPlan): MultiSendStep[] {
  return [
    {
      operation: 1,
      to: PINNED.moduleSetup.address,
      value: 0n,
      data: encodeFunctionData({ abi: MODULE_SETUP_ABI, functionName: 'enableModules', args: [[PINNED.module4337.address]] }),
    },
    {
      operation: 1,
      to: PINNED.sharedSigner.address,
      value: 0n,
      data: encodeFunctionData({ abi: SHARED_SIGNER_ABI, functionName: 'configure', args: [{ x: plan.key.x, y: plan.key.y, verifiers: VERIFIERS }] }),
    },
  ];
}

/** The Safe `setup` call the proxy runs once at its creation. */
export function initializer(plan: AccountPlan): Hex {
  const data = encodeFunctionData({ abi: MULTI_SEND_ABI, functionName: 'multiSend', args: [packMultiSend(setupSteps(plan))] });
  const zero = '0x0000000000000000000000000000000000000000' as const;
  return encodeFunctionData({
    abi: SAFE_ABI,
    functionName: 'setup',
    args: [planOwners(plan), planThreshold(plan), PINNED.multiSend.address, data, PINNED.module4337.address, zero, 0n, zero],
  });
}

/** The account's address, derived here from the plan (C9). */
export function accountAddress(plan: AccountPlan): Address {
  const salt = keccak256(encodePacked(['bytes32', 'uint256'], [keccak256(initializer(plan)), plan.salt]));
  const bytecode = concat([SAFE_PROXY_CREATION_CODE, pad(PINNED.safeSingleton.address)]);
  return getContractAddress({ opcode: 'CREATE2', from: PINNED.proxyFactory.address, salt, bytecode });
}

/** The ERC-4337 `factory` and `factoryData` that deploy the account in its
 *  first operation. */
export function deployCall(plan: AccountPlan): { factory: Address; factoryData: Hex } {
  return {
    factory: PINNED.proxyFactory.address,
    factoryData: encodeFunctionData({
      abi: PROXY_FACTORY_ABI,
      functionName: 'createProxyWithNonce',
      args: [PINNED.safeSingleton.address, initializer(plan), plan.salt],
    }),
  };
}

const HANDLE_VERSION = '0x01';

/** The passkey's user handle: a version byte, the salt and, for choice 3,
 *  the second signer. At most 53 bytes, inside WebAuthn's 64. */
export function encodeUserHandle(salt: bigint, second: Address | null): Hex {
  return concat([HANDLE_VERSION, toHex(salt, { size: 32 }), ...(second === null ? [] : [second])]);
}

/** The salt and second signer a user handle carries; null for a handle this
 *  app did not write. A handle never names the account: the account is
 *  derived from it and the passkey's own key, then checked on the chain. */
export function decodeUserHandle(handle: Hex): { salt: bigint; second: Address | null } | null {
  const n = size(handle);
  if ((n !== 33 && n !== 53) || slice(handle, 0, 1) !== HANDLE_VERSION) return null;
  const salt = BigInt(slice(handle, 1, 33));
  return { salt, second: n === 53 ? (slice(handle, 33, 53) as Address) : null };
}
