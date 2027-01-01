/**
 * Protected mode's record as consumers index it, rebuilt from the account's
 * vault and the Diamond's platform side (#3379 Stage B2).
 */

import { decodeFunctionResult, encodeFunctionData, type Abi, type Hex } from 'viem';
import {
  VaultOwnLimitsABI,
  VaultProtectionABI,
  VaultRecoveryABI,
  VaultReplacementABI,
} from '@vaipakam/contracts/abis';

// ─── #3379 Stage B2 — protected mode lives in the account's vault ──────────
//
// The Diamond's `getProtectedAccount` and its protected-mode writes are gone:
// the record is the vault's (`VaultProtection`, run by the vault's
// `protect(bytes)`), and the Diamond keeps only the platform side
// (`getProtection(account)` → vault, co-sign requirement, pending co-sign
// switch-off). These helpers are the one place every consumer builds a vault
// write and reads the record back in the shape it already indexes.

// The read half (the record and its views) needs none of the ABIs below, so it
// has its own module; existing importers keep this one.
export * from './protectedAccountRecord';

// The ABI-free half (the `Auth` shape and the action codes) lives in
// `vaultProtectionAuth`, so a native-ESM loader (Playwright) can import it
// without reaching the ABI barrel's attribute-less JSON imports.
export {
  directAuth,
  VAULT_CHANGE,
  VAULT_SETTING,
  VAULT_SIGNER,
  VAULT_REPLACE,
  replacementArgs,
  type VaultProtectionAuth,
} from './vaultProtectionAuth';

/**
 * Every step the vault's one entry, `protect(bytes)`, carries, whichever of
 * the vault's own contracts holds it: protection, the owner's limits and
 * payout addresses, the replacement, the recovery address. The entry finds
 * the holder by the step's selector, so a caller needs the step's name only.
 */
export const VAULT_PROTECT_STEPS_ABI: Abi = [
  VaultProtectionABI as Abi,
  VaultOwnLimitsABI as Abi,
  VaultReplacementABI as Abi,
  VaultRecoveryABI as Abi,
].flatMap((abi) => abi.filter((i) => i.type === 'function' && i.stateMutability === 'nonpayable'));

/** The entries of `kind` those contracts declare, each once. */
function declared(kind: 'error' | 'event'): Abi {
  const seen = new Map<string, Abi[number]>();
  for (const abi of [VaultProtectionABI as Abi, VaultOwnLimitsABI as Abi, VaultReplacementABI as Abi, VaultRecoveryABI as Abi]) {
    for (const i of abi) {
      if (i.type !== kind || !('inputs' in i)) continue;
      seen.set(`${i.name}(${i.inputs.map((x) => x.type).join()})`, i);
    }
  }
  return [...seen.values()];
}

/** Every error those contracts raise, for the ABI a `protect(bytes)` write is
 *  sent with, so that a refusal is named. */
export const VAULT_PROTECT_ERRORS_ABI: Abi = declared('error');

/** Every event an account's vault emits for a step it was asked, applied or
 *  ended: the one list its readers decode with. */
export const VAULT_PROTECT_EVENTS_ABI: Abi = declared('event');

/** The `data` argument of the vault's `protect(bytes)`: the ABI-encoded call
 *  to one step. */
export function protectionCall(functionName: string, args: readonly unknown[] = []): Hex {
  return encodeFunctionData({ abi: VAULT_PROTECT_STEPS_ABI, functionName, args } as never);
}

/** {@link protectionCall} for the steps of the recovery address and of the
 *  claim it may make. */
export function recoveryCall(
  functionName:
    | 'requestRecoveryAddress'
    | 'cancelRecoveryAddress'
    | 'clearRecoveryAddress'
    | 'settleRecoveryAddress'
    | 'cancelRecoveryClaimSetting',
  args: readonly unknown[] = [],
): Hex {
  return protectionCall(functionName, args);
}

/** The `data` argument of the vault's `protect(bytes)` for one replacement
 *  call: `VaultProtection` hands these selectors to `VaultReplacement`, so
 *  they are encoded from that contract's ABI. `requestPositionUnlock` asks to
 *  unlock the account's position tokens; applying it is `applyChange` with
 *  `VAULT_CHANGE.positionUnlock`. */
export function replacementCall(functionName: 'completeReplacement' | 'requestPositionUnlock', args: readonly unknown[]): Hex {
  return encodeFunctionData({ abi: VaultReplacementABI as Abi, functionName, args } as never);
}

/** The vault's `protect(bytes)` as a read. The vault answers the replacement
 *  delay only through that entry: asked for it by name, its fallback hands the
 *  call to code that does not carry it, and refuses. */
const VAULT_PROTECT_READ_ABI: Abi = [
  {
    type: 'function',
    name: 'protect',
    stateMutability: 'view',
    inputs: [{ name: 'data', type: 'bytes' }],
    outputs: [{ name: '', type: 'bytes' }],
  },
];

/** The read of the replacement delay, asked of the vault. Its answer goes to
 *  {@link replacementDelayOf}. */
export const REPLACEMENT_DELAY_READ = {
  abi: VAULT_PROTECT_READ_ABI,
  functionName: 'protect',
  args: [encodeFunctionData({ abi: VaultReplacementABI as Abi, functionName: 'replacementDelayState' })],
} as const;

/** `VaultReplacement.replacementDelayState`. */
export interface ReplacementDelayState {
  /** The delay the owner set for a replacement; 0 = none of its own. */
  inForce: number;
  /** The wait a replacement the signers name takes now, in seconds. */
  wait: bigint;
  /** A lowering that waits, and when it can apply; 0 = none. */
  pending: number;
  pendingAt: bigint;
}

export function replacementDelayOf(answer: unknown): ReplacementDelayState {
  const [inForce, wait, pending, pendingAt] = decodeFunctionResult({
    abi: VaultReplacementABI as Abi,
    functionName: 'replacementDelayState',
    data: answer as Hex,
  }) as readonly [number, bigint, number, bigint];
  return { inForce, wait, pending, pendingAt };
}
