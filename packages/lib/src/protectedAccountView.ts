/**
 * Protected mode's record as consumers index it, rebuilt from the account's
 * vault and the Diamond's platform side (#3379 Stage B2).
 */

import { encodeFunctionData, type Abi, type Address, type Hex } from 'viem';
import {
  VaultOwnLimitsABI,
  VaultProtectionABI,
  VaultProtectionReadsABI,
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


const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;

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

/** `vault.protectionRecovery()`, positional as viem decodes it: the address
 *  in force (zero = none), a pending one and when it comes into force (0 =
 *  none), and whether the account was clawed back. */
export type VaultProtectionRecovery = readonly [
  inForce: Address,
  pending: Address,
  pendingAt: bigint,
  recovered: boolean,
  recoveredAt: bigint,
];

/** `vault.protectionState()`, positional as viem decodes it. */
export type VaultProtectionState = readonly [
  enabled: boolean,
  locked: boolean,
  delay: number,
  cooldownUntil: bigint,
  lockedBy: Address,
  signers: readonly Address[],
  allowlist: readonly Address[],
];

/**
 * The vault's protected-mode reads (#3379 B2): what waits and until when, the
 * signers and payout addresses one by one, and the replacement. They are asked
 * at the vault's own address, like its other views.
 */
export const VAULT_PROTECTION_VIEWS_ABI: Abi = (VaultProtectionReadsABI as Abi).filter((i) => i.type === 'function');

/** The replacement contract's own reads, asked at the vault like the others. */
export const VAULT_REPLACEMENT_READS_ABI: Abi = (VaultReplacementABI as Abi).filter(
  (i) => i.type === 'function' && i.stateMutability === 'view',
);

/** `vault.changeDates(kind, who)`, positional: from when a waiting change may
 *  be applied, and the last moment it may be. 0 and 0 when none waits. */
export type VaultChangeDates = readonly [readyAt: bigint, lapsesAt: bigint];

/** `vault.protectionPending()`, positional (0 = none). */
export type VaultProtectionPending = readonly [
  pendingDelay: number,
  pendingDelayAt: bigint,
  pendingUnlockAt: bigint,
  pendingDisableAt: bigint,
  lockedAt: bigint,
];

/** `vault.replacementTally()`, positional. */
export type VaultReplacementTally = readonly [approvals: bigint, threshold: bigint];

/** `ProtectedAccountFacet.getProtection(account)`, positional. */
export type DiamondProtection = readonly [vault: Address, requireCosign: boolean, pendingCosignOffAt: bigint];

/** The record consumers indexed from the retired `getProtectedAccount`,
 *  rebuilt from the vault and the Diamond. */
export interface ProtectedAccountRecordFromVault {
  enabled: boolean;
  locked: boolean;
  requireCosign: boolean;
  retired: boolean;
  delaySeconds: number;
  pendingDelay: number;
  pendingDelayAt: bigint;
  pendingDisableAt: bigint;
  pendingUnlockAt: bigint;
  pendingCosignOffAt: bigint;
  cooldownUntil: bigint;
  lockedAt: bigint;
  lockedBy: Address;
  controller: Address;
  retiredPendingUnpinAt: bigint;
}

/**
 * The account's protected record in the retired view's shape.
 *
 * `state` and `owner` are null when the account has no vault (protected mode
 * then reads as off). `retired` is the vault's owner record having moved to
 * another wallet (a completed replacement); `controller` is that wallet.
 *
 * The pending setting changes (a lowered delay, a switch-off, an unlock)
 * and the lock time come from `pending` (`vault.protectionPending()`; 0 =
 * none).
 */
export function protectedAccountFromVault(
  account: Address,
  protection: DiamondProtection | null,
  state: VaultProtectionState | null,
  owner: Address | null,
  pending: VaultProtectionPending | null,
): ProtectedAccountRecordFromVault {
  const [, requireCosign, pendingCosignOffAt] = protection ?? [ZERO_ADDRESS, false, 0n];
  const [enabled, locked, delay, cooldownUntil, lockedBy] = state ?? [false, false, 0, 0n, ZERO_ADDRESS, [], []];
  const [pendingDelay, pendingDelayAt, pendingUnlockAt, pendingDisableAt, lockedAt] = pending ?? [0, 0n, 0n, 0n, 0n];
  const retired = owner !== null && owner.toLowerCase() !== account.toLowerCase();
  return {
    enabled,
    locked,
    requireCosign,
    retired,
    delaySeconds: Number(delay),
    pendingDelay: Number(pendingDelay),
    pendingDelayAt: BigInt(pendingDelayAt),
    pendingDisableAt: BigInt(pendingDisableAt),
    pendingUnlockAt: BigInt(pendingUnlockAt),
    pendingCosignOffAt: BigInt(pendingCosignOffAt),
    cooldownUntil: BigInt(cooldownUntil),
    lockedAt: BigInt(lockedAt),
    lockedBy,
    controller: retired ? (owner as Address) : ZERO_ADDRESS,
    retiredPendingUnpinAt: 0n,
  };
}
