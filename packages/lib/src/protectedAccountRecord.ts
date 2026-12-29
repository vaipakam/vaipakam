/**
 * The read half of a protected account's record (#3379 Stage B2): the shapes
 * the vault's views answer, the views themselves, and the record consumers
 * index, rebuilt from them.
 *
 * It is its own module so that code that only reads the record loads none of
 * the ABIs a protected-mode write is built with (`protectedAccountView`).
 */

import type { Abi, Address } from 'viem';
import { VaultProtectionReadsABI } from '@vaipakam/contracts/abis';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;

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
