/**
 * ACC-36 / ACC-37 / ACC-43 — the Vault page's safety card: the account's
 * protected mode as the protocol stores it, and the four safety actions the
 * card offers in Basic mode. #3379 B2: the record lives in the account's
 * vault (`VaultProtection`, run through the vault's `protect(bytes)` with the
 * wallet's direct authorization); each vault change that moves the posture
 * applies the Diamond's side in the same transaction (Codex #3489 r16). Each
 * action is one or more transactions, sent in
 * order ({@link safetySteps}):
 *
 * - `enable`: the Diamond's `getOrCreateUserVault` when the wallet has no
 *   vault yet, the vault's `enable(delay)`, the Diamond's
 *   `lockPositionNfts(account)` when NFT protection is chosen. The delay must
 *   sit inside the protocol's
 *   bounds.
 * - `lock`: the vault's `lock`, with protected mode on or off, which applies the platform side in the same
 *   transaction: it cancels every queued payout (their assets stay in the
 *   vault), stops new payouts and new positions, and drops every pending
 *   change.
 * - `unlock`: the vault's `requestUnlock`, also with protected mode off.
 *   Refused during a new primary's cool-down, open while the protocol is
 *   paused. The account unlocks only after its wait (`unlockWait`), when the
 *   owner applies it (`apply`).
 * - `apply`: the owner puts ONE change that has waited in force, no later
 *   than its last date: the vault's `applyChange(kind, who)` for a lowered
 *   delay, the unlock or the switch-off (refused while a payout is queued),
 *   which applies the platform side of an unlock or a switch-off in the same
 *   transaction, or the Diamond's `finalizeSettingChanges(account)` for a
 *   co-sign switch-off. A change not applied by its last date lapses and
 *   changes nothing. The vault takes one change per call, and one applied
 *   can end another, so each has its own review.
 *
 * - `unlockNfts`: ask to unlock the position tokens, which carry a lock of
 *   their own. While protected mode is on, the vault takes the request
 *   (`requestPositionUnlock`), it waits the account's delay and the owner
 *   applies it (`apply`, `nftUnlock`). While it is off, the token contract
 *   takes it (`requestUnlock`), it waits that lock's own delay and
 *   `executeUnlock` applies it.
 *
 * - `platform`: the Diamond's `applyProtection(account)`: the platform's own
 *   side of what the vault already holds (its delays, the queued payouts a
 *   lock cancels). It runs with the vault's change; this is for the case
 *   where it did not. Anyone may send it, also during a pause.
 *
 * The pending setting times and the lock time are the vault's
 * `protectionPending()`, 0 for a change that lapsed; each can be applied
 * from its time until one delay later. An unlock, which an account without
 * protected mode asks for too, carries its own last date (`changeDates`).
 *
 * What a review stands on is read through the wallet's connection at one
 * block, then the protocol's own dry run of the very call is asked.
 */
import { parseEventLogs, zeroAddress, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, OutflowLimitViewFacetABI, ProtectedAccountFacetABI, VaultFactoryFacetABI, VaultPayoutFacetABI } from '@vaipakam/contracts/abis';
import { directAuth, protectionCall, replacementCall, VAULT_CHANGE, VAULT_PROTECT_EVENTS_ABI } from '@vaipakam/lib/protectedAccountView';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { answerOrNull, isContractAnswer } from '../reads/answer';
import { frozenState, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatSpan, formatUtc } from '../ui/format';
import { positionNftForDiamond } from '../positions/positionNft';
import { pendingState, type PendingState } from './destinations';
import { readProtectedRecord, VAULT, VAULT_READS } from './payout';
import { POSITION_HOLD_ABI, readPositionHold, TOKEN_UNLOCK_WINDOW, type PositionHold } from './positionHold';
import { answerFits, hasRecovery, readRecovery, recoveryCall, recoveryCancelCall, type RecoveryProof, type RecoveryState } from './recovery';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const PROTECTED = ProtectedAccountFacetABI as Abi;
const PAYOUT = VaultPayoutFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const LIMITS = OutflowLimitViewFacetABI as Abi;
const FACTORY = VaultFactoryFacetABI as Abi;

export type SafetyAction = 'enable' | 'lock' | 'unlock' | 'apply' | 'recovery' | 'recoveryCancel' | 'lockNfts' | 'unlockNfts' | 'platform';

/** The `VaultProtection` function (or, for a due co-sign switch-off only,
 *  the Diamond's) each action's main step calls. */
export const SAFETY_FUNCTION = {
  enable: 'enable',
  lock: 'lock',
  unlock: 'requestUnlock',
  apply: 'applyChange',
  recovery: 'requestRecoveryAddress',
  recoveryCancel: 'cancelRecoveryAddress',
  lockNfts: 'lockPositionNfts',
  unlockNfts: 'requestPositionUnlock',
  platform: 'applyProtection',
} as const satisfies Record<SafetyAction, string>;

/** `ProtectedAccountFacet.CHANGE_*` (3, NFT protection off, retired with
 *  #3205: NFT protection is the PositionNFT holder lock). */
export const CHANGE_KIND = { disable: 1, lowerDelay: 2, cosignOff: 4, unlock: 5 } as const;
/** A change that waits: the settings above, and the unlock of the position
 *  tokens, which the Diamond has no kind for. */
export type PendingChange = keyof typeof CHANGE_KIND | 'nftUnlock';

/** The vault's own number for each change it holds; the co-sign switch-off
 *  is the Diamond's. */
const VAULT_SETTING_OF = { lowerDelay: VAULT_CHANGE.delay, disable: VAULT_CHANGE.disable, unlock: VAULT_CHANGE.unlock, nftUnlock: VAULT_CHANGE.positionUnlock } as const;

/** The account's protected mode as `getProtectedAccount` returns it (times
 *  in unix seconds, zero for none), with its position NFT protection. */
export interface SafetyMode {
  enabled: boolean;
  locked: boolean;
  /** Whether the account's position NFTs are protected: the PositionNFT
   *  holder lock (#3205), read at the token contract. Null when the token
   *  contract gave no answer. The tokens' own lock only: `nftVault` says
   *  what the account's vault does. */
  nftLock: boolean | null;
  /** Whether the account's vault holds the tokens whatever their own lock
   *  says (`positionHold.ts`). Null when unread. */
  nftVault: PositionHold['vault'] | null;
  /** The wait of the tokens' own lock, for an unlock asked at the token
   *  contract (`nftUnlockRoute`); 0 when unread. */
  nftLockDelay: number;
  /** When a requested unlock of the tokens can be applied (0 = none), from
   *  the contract that takes it (`nftUnlockRoute`). */
  nftUnlockAt: number;
  /** When that request lapses if it is not applied (0 = none). */
  nftUnlockLapsesAt: number;
  requireCosign: boolean;
  retired: boolean;
  /** The account's own delay; 0 while protected mode is off. */
  delaySeconds: number;
  /** How long an unlock asked now waits, by the vault's own rule: the
   *  account's delay, or the withdrawal delay while protected mode is off
   *  (`unlockWaitOf`). It can then be applied for as long again. */
  unlockWait: number;
  pendingDelay: number;
  pendingDelayAt: number;
  pendingDisableAt: number;
  pendingUnlockAt: number;
  /** The last moment that unlock can be applied (0 = none). */
  pendingUnlockLapsesAt: number;
  pendingCosignOffAt: number;
  cooldownUntil: number;
  lockedAt: number;
  lockedBy: Hex;
  controller: Hex;
}

/** Everything the card and a review read, at one block. */
export interface SafetyFacts {
  account: Hex;
  /** The account's vault, which holds its protected record; null when it
   *  has none (or the mode was unread). */
  vault: Hex | null;
  /** The mode; 'absent' when this Diamond has no protected-account feature;
   *  null when unread. */
  mode: SafetyMode | 'absent' | null;
  /** The protocol's delay bounds in seconds; null when unread. */
  bounds: { min: number; max: number } | null;
  paused: boolean | null;
  frozen: FrozenState;
  /** How many payouts wait in the account's queue; null when unread. */
  openRows: number | null;
  /** The block's time in unix seconds; null when unread. */
  chainNow: number | null;
  /** #3246 part 2 — the account's recovery address; none without a vault;
   *  null when unread. */
  recovery: RecoveryState | null;
  /** The vault's own waiting operations beside the recovery address
   *  (`readVaultPending`); none without a vault; null when unread. */
  vaultPending: VaultPending | null;
  /** Whether the platform still has its own side of the vault's protection to
   *  apply, by the step's own dry run; null when unread. */
  platformWaits: boolean | null;
  readAt: number;
}

/** Every operation the vault holds waiting on a date, apart from the
 *  protected record's own changes (`protectionPending`, read with the mode),
 *  the recovery address (`protectionRecovery`) and the signer and
 *  destination additions (`pendingAdditions`, read with the signers and the
 *  destinations). `VAULT_PENDING_VIEWS` names every vault view these
 *  sources cover, and a test holds that list to the vault's ABI, so a new
 *  waiting operation cannot go unlisted. Each date is 0 when none waits. */
export interface VaultPending {
  /** A scheduled replacement of the wallet (`replacementProposal`): when
   *  it can be finalized. */
  replacementAt: number;
  /** A recovery-claim switch-on or shortening still waiting
   *  (`protectionRecoveryClaim`). */
  claimSettingAt: number;
  /** An open recovery claim: the earliest time it can run. */
  claimRunnableAt: number;
  /** A move of a replaced account's position tokens to the new wallet
   *  (`positionMoveState`). */
  positionMoveAt: number;
}

/** No waiting operation: the state of an account without a vault. */
export const NO_VAULT_PENDING: VaultPending = { replacementAt: 0, claimSettingAt: 0, claimRunnableAt: 0, positionMoveAt: 0 };

/** The vault views that report a waiting operation, and where each is read. */
export const VAULT_PENDING_VIEWS = {
  protectionPending: 'mode',
  protectionRecovery: 'recovery',
  pendingAdditions: 'signers and destinations',
  replacementProposal: 'vaultPending',
  protectionRecoveryClaim: 'vaultPending',
  positionMoveState: 'vaultPending',
  /** One change's own two dates, by kind: the unlock of the position tokens,
   *  which the views above do not list, and the unlock's last date, both read
   *  with the mode. */
  changeDates: 'mode',
} as const;

const ZERO_ADDRESS = /^0x0{40}$/i;

/** The vault's waiting operations, all at one block; a failed read throws,
 *  so the whole answer reads as unread. */
async function readVaultPending(c: PublicClient, vault: Hex, blockNumber: bigint): Promise<VaultPending> {
  const read = <T>(functionName: string, abi: Abi = VAULT_READS) => c.readContract({ address: vault, abi, functionName, blockNumber }) as Promise<T>;
  const [rep, claim, move] = await Promise.all([
    read<readonly [Hex, Hex, bigint, number, bigint]>('replacementProposal'),
    read<readonly [boolean, number, number, bigint, Hex, bigint, bigint, bigint, bigint]>('protectionRecoveryClaim'),
    read<readonly [boolean, bigint]>('positionMoveState', VAULT),
  ]);
  return {
    replacementAt: ZERO_ADDRESS.test(rep[0]) ? 0 : Number(rep[2]),
    claimSettingAt: claim[2] === 0 ? 0 : Number(claim[3]),
    claimRunnableAt: claim[5] === 0n ? 0 : Number(claim[6]),
    positionMoveAt: Number(move[1]),
  };
}

/** No recovery address: the state of an account without a vault. */
export const NO_RECOVERY: RecoveryState = { inForce: null, pending: null, pendingAt: 0, recovered: false };

/** The account's protected record (`protectedAccountFromVault`). */
type RawMode = Record<string, boolean | number | bigint | string>;

/** Which contract takes an unlock of the position tokens: the vault while
 *  protected mode is on, else the token contract, which refuses it for a
 *  holder whose vault decides. */
export function nftUnlockRoute(m: Pick<SafetyMode, 'enabled'>): 'vault' | 'token' {
  return m.enabled ? 'vault' : 'token';
}

/** The shortest and the longest wait the vault gives an unlock asked while
 *  protected mode is off (`VaultProtectionBase.MIN_WITHDRAWAL_DELAY` and
 *  `MAX_WITHDRAWAL_DELAY`). */
export const UNLOCK_WAIT_OFF = { min: 12 * 3600, max: 72 * 3600 } as const;

/** How long an unlock asked now waits, as the vault decides it
 *  (`VaultProtection.requestUnlock`): the account's own delay, or without
 *  protected mode the withdrawal delay in force, held between the vault's own
 *  bounds; one the vault cannot read (null) counts as the longest. */
export function unlockWaitOf(m: Pick<SafetyMode, 'enabled' | 'delaySeconds'>, withdrawalDelay: number | null): number {
  if (m.enabled) return m.delaySeconds;
  if (withdrawalDelay === null) return UNLOCK_WAIT_OFF.max;
  return Math.min(Math.max(withdrawalDelay, UNLOCK_WAIT_OFF.min), UNLOCK_WAIT_OFF.max);
}

/** `unlock`: the wait an unlock asked now would have, and the last date of
 *  one that waits (0 = none).
 *
 *  `atVault`: the two dates of an unlock of the tokens waiting at the vault
 *  (0 = none). A request the token contract still lists from before the
 *  mode was turned on is not one that can be applied, so it is not shown. */
export function toMode(r: RawMode, hold: PositionHold | null, atVault: { at: number; lapsesAt: number }, account: { withdrawalDelay: number | null; unlockLapsesAt: number }): SafetyMode {
  const n = (v: unknown) => Number(v as number | bigint);
  const unlock = nftUnlockRoute({ enabled: r.enabled === true }) === 'vault' ? atVault : { at: hold?.unlockAt ?? 0, lapsesAt: hold?.unlockLapsesAt ?? 0 };
  const enabled = r.enabled === true;
  return {
    enabled,
    locked: r.locked === true,
    nftLock: hold === null ? null : hold.ownLock,
    nftVault: hold === null ? null : hold.vault,
    nftLockDelay: hold === null ? 0 : hold.delay,
    nftUnlockAt: unlock.at,
    nftUnlockLapsesAt: unlock.lapsesAt,
    requireCosign: r.requireCosign === true,
    retired: r.retired === true,
    delaySeconds: n(r.delaySeconds),
    unlockWait: unlockWaitOf({ enabled, delaySeconds: n(r.delaySeconds) }, account.withdrawalDelay),
    pendingDelay: n(r.pendingDelay),
    pendingDelayAt: n(r.pendingDelayAt),
    pendingDisableAt: n(r.pendingDisableAt),
    pendingUnlockAt: n(r.pendingUnlockAt),
    pendingUnlockLapsesAt: account.unlockLapsesAt,
    pendingCosignOffAt: n(r.pendingCosignOffAt),
    cooldownUntil: n(r.cooldownUntil),
    lockedAt: n(r.lockedAt),
    lockedBy: r.lockedBy as Hex,
    controller: r.controller as Hex,
  };
}

/** The mode, 'absent' when the Diamond routes no such function (it reverts
 *  `FunctionDoesNotExist`), null for any other revert. A failed source is
 *  thrown, so the own rail tries the next one. */
async function readMode(c: PublicClient, diamond: Hex, account: Hex, blockNumber: bigint): Promise<{ mode: SafetyMode | 'absent' | null; vault: Hex | null }> {
  try {
    const [rec, hold, limits] = await Promise.all([
      readProtectedRecord(c, diamond, account, blockNumber),
      readPositionHold(c, positionNftForDiamond(diamond).nft, account, blockNumber),
      answerOrNull(c.readContract({ address: diamond, abi: LIMITS, functionName: 'outflowLimits', blockNumber }) as Promise<readonly [Hex, { delay: bigint }]>),
    ]);
    const vault = rec.vault;
    const dates = async (kind: number): Promise<readonly [bigint, bigint]> =>
      vault === null ? [0n, 0n] : ((await c.readContract({ address: vault, abi: VAULT_READS, functionName: 'changeDates', args: [kind, zeroAddress], blockNumber })) as readonly [bigint, bigint]);
    const [tokens, unlock] = await Promise.all([dates(VAULT_CHANGE.positionUnlock), dates(VAULT_CHANGE.unlock)]);
    const mode = toMode(
      rec.record as unknown as RawMode,
      hold,
      { at: Number(tokens[0]), lapsesAt: Number(tokens[1]) },
      { withdrawalDelay: limits === null ? null : Number(limits[1].delay), unlockLapsesAt: Number(unlock[1]) },
    );
    return { mode, vault };
  } catch (e) {
    if (!isContractAnswer(e)) throw e;
    return { mode: refusalFromError(e).code === 'FunctionDoesNotExist' ? 'absent' : null, vault: null };
  }
}

/** Whether the platform's side still waits: its step passes a dry run only
 *  while there is something to apply (`ChangeNotRequested` otherwise). */
async function readPlatformWaits(c: PublicClient, diamond: Hex, account: Hex, blockNumber: bigint): Promise<boolean | null> {
  try {
    await c.simulateContract({ address: diamond, abi: PROTECTED, functionName: 'applyProtection', args: [account], account, blockNumber });
    return true;
  } catch (e) {
    if (!isContractAnswer(e)) throw e;
    return refusalFromError(e).code === 'ChangeNotRequested' ? false : null;
  }
}

export async function readSafetyFacts(c: PublicClient, diamond: Hex, account: Hex): Promise<SafetyFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const [{ mode, vault }, bounds, paused, posture, ids] = await Promise.all([
    readMode(c, diamond, account, block.number),
    read<readonly [bigint, bigint]>(PROTECTED, 'getProtectedDelayBounds'),
    read<boolean>(ADMIN, 'paused'),
    readSanctionsPosture(c, diamond, account, block.number),
    read<readonly bigint[]>(PAYOUT, 'getPendingPayoutIds', [account]),
  ]);
  const [recovery, vaultPending, platformWaits] =
    vault === null
      ? mode === null
        ? [null, null, null]
        : [NO_RECOVERY, NO_VAULT_PENDING, false]
      : await Promise.all([answerOrNull(readRecovery(c, vault, block.number)), answerOrNull(readVaultPending(c, vault, block.number)), readPlatformWaits(c, diamond, account, block.number)]);
  return {
    account,
    vault,
    mode,
    bounds: bounds === null ? null : { min: Number(bounds[0]), max: Number(bounds[1]) },
    paused,
    frozen: frozenState(posture),
    openRows: ids === null ? null : ids.length,
    chainNow: Number(block.timestamp),
    recovery,
    vaultPending,
    platformWaits,
    readAt: Date.now(),
  };
}

/** The chain's clock now: the block time at the read plus what has passed. */
export function safetyClock(f: Pick<SafetyFacts, 'chainNow' | 'readAt'>, nowMs: number): number | null {
  return f.chainNow === null ? null : f.chainNow + Math.max(0, Math.floor((nowMs - f.readAt) / 1000));
}

/** A change waiting on the account: when it can be applied, and the last
 *  moment it can. */
export interface WaitingChange {
  change: PendingChange;
  at: number;
  lapsesAt: number;
}

/** Every change waiting on the account, soonest first. A change can be
 *  applied for one delay, by the delay in force, after its wait ends; the
 *  two unlocks carry their own last date. */
export function pendingChanges(m: SafetyMode): WaitingChange[] {
  const all: { change: PendingChange; at: number; lapsesAt?: number }[] = [
    { change: 'lowerDelay', at: m.pendingDelayAt },
    { change: 'cosignOff', at: m.pendingCosignOffAt },
    { change: 'unlock', at: m.pendingUnlockAt, lapsesAt: m.pendingUnlockLapsesAt },
    { change: 'disable', at: m.pendingDisableAt },
    { change: 'nftUnlock', at: m.nftLock === true ? m.nftUnlockAt : 0, lapsesAt: m.nftUnlockLapsesAt },
  ];
  return all
    .filter((p) => p.at !== 0)
    .sort((a, b) => a.at - b.at)
    .map((p) => ({ change: p.change, at: p.at, lapsesAt: p.lapsesAt ?? p.at + m.delaySeconds }));
}

/** Where a waiting change stands at `now`. */
export function changeState(p: Pick<WaitingChange, 'at' | 'lapsesAt'>, now: number): PendingState {
  return pendingState({ maturesAt: p.at, lapsesAt: p.lapsesAt }, now);
}

/** What the reader chose for `enable`. */
export interface SafetyDraft {
  delaySeconds: number;
  protectNfts: boolean;
}

export interface SafetyReview {
  identity: string;
  action: SafetyAction;
  /** `enable` only. */
  draft: SafetyDraft | null;
  /** `recovery` only: the recovery wallet's signed answer. */
  proof: RecoveryProof | null;
  facts: SafetyFacts;
  /** `apply` only: the one change being put in force. */
  change: PendingChange | null;
  /** The protocol's dry run: null when it passes, its refusal, or 'unread'.
   *  Asked only when nothing the app reads already stops it. */
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

/** One transaction of an action: its target, the Diamond, the position
 *  tokens' own contract or the account's vault (`'vault'`, resolved when it is sent: a vault the action's first
 *  step creates has no address before it). */
export interface SafetyStep {
  to: 'diamond' | 'vault' | 'positionNft';
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

const vaultStep = (fn: string, args: readonly unknown[]): SafetyStep => ({ to: 'vault', abi: VAULT, functionName: 'protect', args: [protectionCall(fn, args)] });
const tokenStep = (functionName: string, args: readonly unknown[]): SafetyStep => ({ to: 'positionNft', abi: POSITION_HOLD_ABI as Abi, functionName, args });
const diamondStep = (abi: Abi, functionName: string, args: readonly unknown[]): SafetyStep => ({ to: 'diamond', abi, functionName, args });

/** The transactions an action stands for, in the order they are sent
 *  (#3379 B2). `account` is the connected wallet, which authorizes each
 *  vault write directly; `vault` is its vault (null: none yet); `change` the
 *  one an `apply` puts in force; `nftRoute` the contract that takes an unlock
 *  of the position tokens. */
export function safetySteps(
  action: SafetyAction,
  account: Hex,
  vault: Hex | null,
  draft: SafetyDraft | null,
  change: PendingChange | null = null,
  proof: RecoveryProof | null = null,
  nftRoute: 'vault' | 'token' = 'vault',
): SafetyStep[] {
  const auth = directAuth(account);
  if (action === 'recovery') return proof === null ? [] : [{ to: 'vault', abi: VAULT, functionName: 'protect', args: [recoveryCall(proof, account)] }];
  if (action === 'recoveryCancel') return [{ to: 'vault', abi: VAULT, functionName: 'protect', args: [recoveryCancelCall(account)] }];
  if (action === 'enable') {
    return [
      ...(vault === null ? [diamondStep(FACTORY, 'getOrCreateUserVault', [account])] : []),
      vaultStep(SAFETY_FUNCTION.enable, [draft?.delaySeconds ?? 0, auth]),
      ...(draft?.protectNfts ? [diamondStep(PROTECTED, 'lockPositionNfts', [account])] : []),
    ];
  }
  // #3721 — the position tokens' lock on its own, for an account whose
  // protected mode is on and whose tokens are not locked.
  if (action === 'lockNfts') return [diamondStep(PROTECTED, 'lockPositionNfts', [account])];
  if (action === 'unlockNfts')
    return [nftRoute === 'token' ? tokenStep('requestUnlock', []) : { to: 'vault', abi: VAULT, functionName: 'protect', args: [replacementCall('requestPositionUnlock', [auth])] }];
  if (action === 'platform') return [diamondStep(PROTECTED, SAFETY_FUNCTION.platform, [account])];
  // A lock, an unlock and a switch-off apply their own platform side in the
  // vault's transaction (#3489 r9, r12).
  if (action === 'lock') return [vaultStep(SAFETY_FUNCTION.lock, [auth])];
  if (action === 'unlock') return [vaultStep(SAFETY_FUNCTION.unlock, [auth])];
  if (change === null) return [];
  if (change === 'cosignOff') return [diamondStep(PROTECTED, 'finalizeSettingChanges', [account])];
  if (change === 'nftUnlock' && nftRoute === 'token') return [tokenStep('executeUnlock', [account])];
  return [vaultStep(SAFETY_FUNCTION.apply, [VAULT_SETTING_OF[change], zeroAddress, auth])];
}

/** A step's call, its target resolved. */
export function stepCall(step: SafetyStep, diamond: Hex, vault: Hex) {
  const address = step.to === 'vault' ? vault : step.to === 'positionNft' ? positionNftForDiamond(diamond).nft : diamond;
  return { address, abi: step.abi, functionName: step.functionName, args: step.args };
}

/** The transactions a review stands for. */
export function reviewSteps(r: Pick<SafetyReview, 'action' | 'facts' | 'draft' | 'change' | 'proof'>): SafetyStep[] {
  const m = r.facts.mode;
  return safetySteps(r.action, r.facts.account, r.facts.vault, r.draft, r.change, r.proof, m === null || m === 'absent' ? 'vault' : nftUnlockRoute(m));
}

/** Whether the action asks for, or applies, an unlock of the position tokens. */
export function unlocksNfts(r: Pick<SafetyReview, 'action' | 'change'>): boolean {
  return r.action === 'unlockNfts' || (r.action === 'apply' && r.change === 'nftUnlock');
}

/** How long an asked unlock of the position tokens waits, and how long it can
 *  then be applied. */
export function nftUnlockTimes(m: SafetyMode): { wait: number; window: number } {
  return nftUnlockRoute(m) === 'vault' ? { wait: m.delaySeconds, window: m.delaySeconds } : { wait: m.nftLockDelay, window: TOKEN_UNLOCK_WINDOW };
}

export async function readSafetyReview(
  own: OwnStateClient,
  diamond: Hex,
  action: SafetyAction,
  draft: SafetyDraft | null,
  proof: RecoveryProof | null,
  change: PendingChange | null,
  identity: string,
  copy: Copy,
): Promise<SafetyReview> {
  const account = own.account;
  const facts = await own.read((c: PublicClient) => readSafetyFacts(c, diamond, account)).then((x) => x.value);
  const base: SafetyReview = { identity, action, draft, proof, facts, change, dryRun: null, readAt: Date.now() };
  if (safetyBlockers(base, copy).length > 0) return base;
  // Only the first step can be asked on the current state: each later one
  // depends on the one before it having landed.
  const first = reviewSteps(base)[0];
  if (first === undefined || (first.to === 'vault' && facts.vault === null)) return base;
  const call = stepCall(first, diamond, facts.vault ?? diamond);
  const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account }));
  return { ...base, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
}

/** Whether a pause of the protocol closes this action. It closes only what
 *  loosens the protection; what tightens it (switching it on, a lock of the
 *  account or of its position tokens) stays open, and so do both steps of an
 *  unlock and everything about the recovery address. The token contract has
 *  no pause, so an unlock asked there stays open too. */
export function closedByPause(r: Pick<SafetyReview, 'action' | 'change' | 'facts'>): boolean {
  const m = r.facts.mode;
  if (unlocksNfts(r) && m !== null && m !== 'absent' && nftUnlockRoute(m) === 'token') return false;
  return r.action === 'unlockNfts' || (r.action === 'apply' && r.change !== 'unlock');
}

/** What stops the action, in words (empty when nothing does), most
 *  fundamental first. An unread fact stops nothing on its own: the
 *  protocol's dry run decides, and the receipt says what was unread. */
export function safetyBlockers(r: SafetyReview, copy: Copy): string[] {
  const { text, format } = copy;
  const f = r.facts;
  const m = f.mode;
  if (m === 'absent') return [text('safety.unavailable')];
  if (m !== null && m.retired) return [text('safety.retired')];
  if (closedByPause(r) && f.paused === true) return [text('safety.paused')];
  if (r.action === 'recovery') {
    const p = r.proof;
    if (p === null || !answerFits(p, p.chainId, p.diamond, f.account, f.vault)) return [text('recovery.proofOther')];
    const now = safetyClock(f, Date.now());
    if (now !== null && now > Number(p.expiry)) return [format('recovery.proofLapsed', { at: formatUtc(Number(p.expiry)) })];
    if (f.recovery !== null && f.recovery.inForce !== null && f.recovery.inForce.toLowerCase() === p.recovery.toLowerCase())
      return [text('recovery.alreadyInForce')];
  } else if (r.action === 'recoveryCancel') {
    // The vault takes a cancel whatever the mode, locked or not; only a
    // pending address is needed. Unread is not none: the dry run decides.
    if (f.vault === null || (f.recovery !== null && f.recovery.pending === null)) return [text('recovery.nothingPending')];
  } else if (r.action === 'platform') {
    if (f.platformWaits === false) return [text('safety.platformNothing')];
  } else if (r.action === 'enable') {
    if (f.frozen === 'flagged') return [text('safety.flagged')];
    if (m !== null && m.enabled) return [text('safety.alreadyOn')];
    if (f.recovery !== null && !hasRecovery(f.recovery)) return [text('recovery.first')];
    const d = r.draft?.delaySeconds ?? 0;
    if (f.bounds !== null && (d < f.bounds.min || d > f.bounds.max)) return [format('safety.delayOutOfBounds', { min: formatSpan(f.bounds.min), max: formatSpan(f.bounds.max) })];
  } else if (m !== null) {
    const now = safetyClock(f, Date.now());
    if (unlocksNfts(r)) {
      if (m.nftLock === false) return [text('safety.nftsNoOwnLock')];
      // Locked, replaced or recovered: the account's own state decides.
      if (m.nftVault === 'holds') return [text('safety.nftsHeldByAccount')];
    } else if (r.action === 'lock' || r.action === 'unlock' || r.change === 'unlock') {
      // A vault is locked and unlocked with protected mode on or off.
      if (f.vault === null) return [text('safety.noVault')];
    } else if (!m.enabled) return [text('safety.notOn')];
    if (r.action === 'unlockNfts') {
      const asked = pendingChanges(m).find((x) => x.change === 'nftUnlock');
      if (asked !== undefined && (now === null || changeState(asked, now) !== 'expired')) return [format('safety.nftsUnlockPending', { at: formatUtc(asked.at) })];
      if (m.enabled && now !== null && now < m.cooldownUntil) return [format('safety.cooldown', { at: formatUtc(m.cooldownUntil) })];
    }
    if (r.action === 'lock' && m.locked) return [text('safety.alreadyLocked')];
    if (r.action === 'lockNfts' && m.nftLock === true && m.nftUnlockAt === 0) return [text('safety.nftsAlreadyLocked')];
    if (r.action === 'unlock') {
      if (!m.locked) return [text('safety.notLocked')];
      const asked = pendingChanges(m).find((x) => x.change === 'unlock');
      if (asked !== undefined && (now === null || changeState(asked, now) !== 'expired')) return [format('safety.unlockPending', { at: formatUtc(asked.at) })];
      if (now !== null && now < m.cooldownUntil) return [format('safety.cooldown', { at: formatUtc(m.cooldownUntil) })];
    }
    if (r.action === 'apply') {
      const p = pendingChanges(m).find((x) => x.change === r.change);
      const state = p === undefined ? 'expired' : now === null ? null : changeState(p, now);
      if (p === undefined || state === 'expired') return [text('safety.notWaiting')];
      if (state === 'waiting') return [format('safety.notYet', { at: formatUtc(p.at) })];
      if (r.change === 'disable' && f.openRows !== null && f.openRows > 0) return [text('safety.rowsOpen')];
    }
  }
  if (r.dryRun !== null && r.dryRun !== 'unread') return [format('safety.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

const modeKey = (m: SafetyFacts['mode']) => (m === null || m === 'absent' ? String(m) : JSON.stringify(m));
const recoveryKey = (r: RecoveryState | null) => JSON.stringify(r);

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. A lock sends no address and no amount, and is wanted most
 *  while someone else is acting on the account: whatever they queue or change
 *  meanwhile is restated and never holds the lock back. What refuses a lock
 *  is a blocker (`safetyBlockers`). */
export function safetyChanged(a: SafetyReview, b: SafetyReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (a.action === 'lock' || a.action === 'lockNfts' || a.action === 'platform') return null;
  if (modeKey(a.facts.mode) !== modeKey(b.facts.mode)) return text('safety.changedMode');
  if (recoveryKey(a.facts.recovery) !== recoveryKey(b.facts.recovery)) return text('recovery.changed');
  if (a.facts.bounds?.min !== b.facts.bounds?.min || a.facts.bounds?.max !== b.facts.bounds?.max) return text('safety.changedBounds');
  if (a.facts.paused !== b.facts.paused || a.facts.frozen !== b.facts.frozen) return text('repay.changedVerdict');
  if ((a.dryRun === null) !== (b.dryRun === null) || (a.dryRun === 'unread') !== (b.dryRun === 'unread')) return text('repay.changedVerdict');
  return null;
}

type Args = Record<string, unknown>;

/** The words for each change, as the card and the finish card name it. */
export const CHANGE_WORDS = {
  lowerDelay: 'safety.changeLowerDelay',
  cosignOff: 'safety.changeCosignOff',
  unlock: 'safety.changeUnlock',
  disable: 'safety.changeDisable',
  nftUnlock: 'safety.changeNftUnlock',
} as const satisfies Record<PendingChange, string>;

/** A pending change in words; a shorter delay names the delay it sets, so
 *  the reader never confirms a reduction without seeing what it becomes. */
export function changeText(change: PendingChange, m: SafetyMode | null, copy: Copy): string {
  if (change === 'lowerDelay' && m !== null && m.pendingDelay > 0) return copy.format('safety.changeLowerDelayTo', { delay: formatSpan(m.pendingDelay) });
  return copy.text(CHANGE_WORDS[change]);
}

/** True when the logs carry the Diamond's `ProtectNftsSet(account, true)`. */
function nftsLocked(find: (name: string) => { args: Args }[]): boolean {
  return find('ProtectNftsSet').some((e) => Object.values(e.args).includes(true));
}

/** The leg for position tokens that were chosen to be locked and are not. */
export const NFTS_NOT_LOCKED = (copy: Copy): LegOutcome => missing(copy.text('safety.legNftsLocked'), copy.text('safety.nftsLockUnseen'));

/** The action's outcome, from the last transaction's own logs: the
 *  Diamond's for this account, and the account's vault's (#3379 B2: the
 *  vault records its own settings; the Diamond's `ProtectionApplied` states
 *  the posture it applied). */
export function measureSafety(r: SafetyReview, logs: readonly Log[], diamond: Hex, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const account = r.facts.account.toLowerCase();
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  // The account's vault: the one the review read, or, when the action
  // created it, the one the Diamond's own creation event names for this
  // account in these logs (Codex #3489 r13), so a switch-on whose later
  // steps did not land is still measured from the vault it enabled.
  const created = (parseEventLogs({ abi: FACTORY, logs: [...own], eventName: 'UserVaultCreated', strict: false }) as unknown as { args: Args }[]).find(
    (e) => String(e.args.user ?? '').toLowerCase() === account,
  );
  const vault = r.facts.vault?.toLowerCase() ?? (created ? String(created.args.proxy).toLowerCase() : null);
  const events = (parseEventLogs({ abi: [...PROTECTED, ...PAYOUT] as Abi, logs: [...own], strict: false }) as unknown as { eventName: string; args: Args }[]).filter(
    (e) => String(e.args.account ?? '').toLowerCase() === account,
  );
  const vaultEvents =
    vault === null
      ? []
      : (parseEventLogs({ abi: VAULT_PROTECT_EVENTS_ABI, logs: logs.filter((l) => l.address.toLowerCase() === vault), strict: false }) as unknown as { eventName: string; args: Args }[]);
  // The position tokens' own contract, for an unlock of the tokens.
  const tokens = unlocksNfts(r) ? positionNftForDiamond(diamond).nft.toLowerCase() : null;
  const tokenEvents = (
    parseEventLogs({ abi: POSITION_HOLD_ABI as Abi, logs: logs.filter((l) => tokens !== null && l.address.toLowerCase() === tokens), strict: false }) as unknown as { eventName: string; args: Args }[]
  ).filter((e) => String(e.args.holder ?? '').toLowerCase() === account);
  const tokensFree = tokenEvents.some((e) => e.eventName === 'HolderUnlocked');
  const find = (name: string) => events.filter((e) => e.eventName === name);
  const findVault = (name: string) => vaultEvents.filter((e) => e.eventName === name);
  const applied = find('ProtectionApplied');
  // The vault's own change and the platform's application are measured apart
  // (Codex #3489 r2): when the vault step landed and the apply did not, the
  // protection is in force in the vault, and the card says the platform side
  // is still to be applied rather than reporting the whole action as undone.
  const platformPending: LegOutcome = missing(text('safety.legPlatform'), text('safety.platformPending'));
  if (r.action === 'recovery') {
    const asked = findVault('RecoveryAddressRequested').find((e) => r.proof !== null && String(e.args.recovery ?? '').toLowerCase() === r.proof.recovery.toLowerCase());
    if (!asked) return [missing(text('recovery.title'), text('recovery.notRecorded'))];
    return [{ status: 'done', label: format('recovery.legAsked', { address: String(asked.args.recovery), at: formatUtc(BigInt(asked.args.at as bigint)) }) }];
  }
  if (r.action === 'recoveryCancel') {
    const cancelled = findVault('RecoveryAddressCancelled')[0];
    if (!cancelled) return [missing(text('recovery.cancelTitle'), text('recovery.cancelNotRecorded'))];
    return [{ status: 'done', label: format('recovery.legCancelled', { address: String(cancelled.args.recovery) }) }];
  }
  if (r.action === 'enable') {
    const on = applied.find((e) => e.args.enabled === true);
    const inVault = findVault('ProtectionEnabled')[0];
    const delayOf = on ? Number(on.args.delaySeconds as number | bigint) : inVault ? Number(inVault.args.delay as number | bigint) : null;
    if (delayOf === null) return [missing(text('safety.titleEnable'), text('safety.notEnabled'))];
    const label = format('safety.legEnabled', { delay: formatSpan(delayOf) });
    const leg: LegOutcome = r.draft !== null && delayOf !== r.draft.delaySeconds ? { status: 'unknown', label, reason: text('safety.enabledOther') } : { status: 'done', label };
    const legs: LegOutcome[] = on ? [leg] : [leg, platformPending];
    // #3721 — the position tokens' lock is its own wallet prompt: when it did
    // not land, protected mode is on and the tokens are not locked, said so.
    if (r.draft?.protectNfts) legs.push(nftsLocked(find) ? { status: 'done', label: text('safety.legNftsLocked') } : NFTS_NOT_LOCKED(copy));
    return legs;
  }
  if (r.action === 'lockNfts') return [nftsLocked(find) ? { status: 'done', label: text('safety.legNftsLocked') } : NFTS_NOT_LOCKED(copy)];
  if (r.action === 'platform') {
    if (applied.length === 0) return [platformPending];
    const cancelled = find('PayoutCancelled').length;
    return [{ status: 'done', label: text('safety.legPlatform') }, ...(cancelled > 0 ? [{ status: 'done' as const, label: format('safety.legCancelled', { count: String(cancelled) }) }] : [])];
  }
  if (r.action === 'lock') {
    const platform = applied.some((e) => e.args.locked === true);
    const inVault = findVault('VaultLocked').length > 0;
    if (!platform && !inVault) return [missing(text('safety.titleLock'), text('safety.lockNotRecorded'))];
    const cancelled = find('PayoutCancelled').length;
    const legs: LegOutcome[] = [{ status: 'done', label: text('safety.legLocked') }];
    if (cancelled > 0) legs.push({ status: 'done', label: format('safety.legCancelled', { count: String(cancelled) }) });
    if (!platform) legs.push(platformPending);
    return legs;
  }
  if (r.action === 'unlock') {
    const asked = findVault('ProtectionSettingRequested').find((e) => Number(e.args.action as number | bigint) === VAULT_SETTING_OF.unlock);
    if (!asked) return [missing(text('safety.titleUnlock'), text('safety.notRequested'))];
    return [{ status: 'done', label: format('safety.legUnlockRequested', { at: formatUtc(BigInt(asked.args.at as bigint)) }) }];
  }
  if (r.action === 'unlockNfts') {
    // A lock with no wait of its own opens at once.
    if (tokensFree) return [{ status: 'done', label: text('safety.legNftsFree') }];
    const atVault = findVault('ProtectionSettingRequested').find((e) => Number(e.args.action as number | bigint) === VAULT_SETTING_OF.nftUnlock);
    const at = atVault?.args.at ?? tokenEvents.find((e) => e.eventName === 'HolderUnlockRequested')?.args.executableAt;
    if (at === undefined) return [missing(text('safety.titleUnlockNfts'), text('safety.nftsUnlockNotRecorded'))];
    return [{ status: 'done', label: format('safety.legNftsUnlockRequested', { at: formatUtc(BigInt(at as bigint)) }) }];
  }
  const diamondApplied = new Set(find('SettingChangeApplied').map((e) => Number(e.args.kind as number | bigint)));
  const vaultApplied = new Set(findVault('ProtectionSettingApplied').map((e) => Number(e.args.action as number | bigint)));
  const disabled = findVault('ProtectionDisabled').length > 0 || applied.some((e) => e.args.enabled === false);
  const unlocked = applied.some((e) => e.args.locked === false);
  const mode = r.facts.mode === null || r.facts.mode === 'absent' ? null : r.facts.mode;
  if (r.change === null) return [missing(text('safety.titleApply'), text('safety.notApplied'))];
  const landed =
    r.change === 'disable'
      ? disabled
      : r.change === 'unlock'
        ? unlocked || vaultApplied.has(VAULT_SETTING_OF.unlock)
        : r.change === 'cosignOff'
          ? diamondApplied.has(CHANGE_KIND.cosignOff)
          : r.change === 'nftUnlock'
            ? tokensFree
            : vaultApplied.has(VAULT_SETTING_OF.lowerDelay);
  const label = r.change === 'nftUnlock' && landed ? text('safety.legNftsFree') : changeText(r.change, mode, copy);
  const legs: LegOutcome[] = [landed ? { status: 'done', label } : missing(label, text('safety.notApplied'))];
  // The vault applies an unlock's or a switch-off's platform
  // side in the same transaction, best effort (Codex #3489 r12): when the
  // vault's change landed without it, the card says it is still to apply.
  const postureInVault = vaultApplied.has(VAULT_SETTING_OF.unlock) || findVault('ProtectionDisabled').length > 0;
  if (postureInVault && applied.length === 0) legs.push(platformPending);
  return legs;
}

// ─── Sending an action's steps in order (Codex #3489 r1) ───────────────────

/** A step that landed before the action's last one: its hash and its logs. */
export interface LandedStep {
  hash: Hex;
  logs: readonly Log[];
}

/** What `sendSafetySteps` hands the tracker: the hash it follows, the steps
 *  that landed before it, and, when a later step could not be sent, the leg
 *  that says so. */
export interface SafetySend {
  hash: Hex;
  landed: readonly LandedStep[];
  stopped: LegOutcome | null;
}

/**
 * Send an action's steps in order. Each but the last is awaited; a step that
 * landed is kept with its logs, so the outcome is measured over EVERY step
 * that took effect, not over the last receipt alone (a switch-on that also
 * locks the position tokens emits its events in two receipts).
 *
 * A failure before anything landed is thrown, as before: nothing changed. A
 * failure AFTER a step landed (a send refused, or a step that reverted, the
 * last one included) is not thrown, because that would report an action
 * that partly took effect as one that failed outright. The tracker then
 * follows the last step that landed, and `stopped` names the step that did
 * not. A step whose receipt cannot be read is followed by the tracker
 * itself, and no later step is sent.
 */
export async function sendSafetySteps(
  total: number,
  send: (i: number) => Promise<Hex>,
  wait: (hash: Hex) => Promise<{ ok: boolean; logs: readonly Log[] }>,
  label: (i: number) => string,
  revertedReason: string,
  unreadReason: string,
): Promise<SafetySend> {
  const landed: LandedStep[] = [];
  const halt = (i: number, reason: string): SafetySend => ({
    hash: landed[landed.length - 1].hash,
    landed,
    stopped: { status: 'not-done', label: label(i), reason, proof: 'reverted' },
  });
  for (let i = 0; i < total; i++) {
    let hash: Hex;
    try {
      hash = await send(i);
    } catch (e) {
      if (landed.length === 0) throw e;
      return halt(i, refusalFromError(e).reason);
    }
    // The last step of a one-step action, or of one whose earlier steps all
    // failed, is followed by the tracker as the whole action. After a step
    // landed, the last one is awaited here too (Codex #3489 r17): if it
    // reverts, the action is partial, measured over what landed, with the
    // reverted step stated, never reported as an action that changed nothing.
    if (i === total - 1 && landed.length === 0) return { hash, landed, stopped: null };
    // A receipt that cannot be read (a timeout, an RPC error) is not a
    // failure (Codex #3489 r18): the step may still land. No later step is
    // sent; the tracker follows this step's own hash, which it can resume,
    // and measures it with every step that landed before it.
    let result: { ok: boolean; logs: readonly Log[] };
    try {
      result = await wait(hash);
    } catch {
      return { hash, landed, stopped: i < total - 1 ? { status: 'not-done', label: label(i + 1), reason: unreadReason, proof: 'reverted' } : null };
    }
    if (!result.ok) {
      if (landed.length === 0) throw new StatedRefusal({ code: 'SafetyStopped', reason: revertedReason, reopensAt: null, remedy: null });
      return halt(i, revertedReason);
    }
    if (i === total - 1) return { hash, landed, stopped: null };
    landed.push({ hash, logs: result.logs });
  }
  throw new Error('no safety step to send');
}

/** The logs an action's outcome is measured over: every step that landed
 *  before the receipt the tracker followed, then that receipt's own (a
 *  step is never counted twice when the tracker follows one that landed). */
export function safetyLogs(landed: readonly LandedStep[], receipt: { transactionHash: Hex; logs: readonly Log[] }): Log[] {
  const followed = receipt.transactionHash.toLowerCase();
  return [...landed.filter((s) => s.hash.toLowerCase() !== followed).flatMap((s) => s.logs), ...receipt.logs];
}

/** The outcome of an action's steps that landed BEFORE the receipt the
 *  tracker followed (Codex #3489 r19), for when that receipt reverted: the
 *  reverted step changed nothing, but these did. Empty when no earlier step
 *  landed. */
export function landedBeforeOutcome(r: SafetyReview, sent: SafetySend | null, diamond: Hex, copy: Copy): LegOutcome[] {
  if (sent === null) return [];
  const followed = sent.hash.toLowerCase();
  const earlier = sent.landed.filter((s) => s.hash.toLowerCase() !== followed);
  if (earlier.length === 0) return [];
  const legs = measureSafety(r, earlier.flatMap((s) => s.logs), diamond, copy);
  return sent.stopped ? [...legs, sent.stopped] : legs;
}
