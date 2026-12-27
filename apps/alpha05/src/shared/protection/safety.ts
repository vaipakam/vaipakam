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
 * - `lock`: the vault's `lock`, which applies the platform side in the same
 *   transaction: it cancels every queued payout (their assets stay in the
 *   vault), stops new payouts and new positions, and drops every pending
 *   change.
 * - `unlock`: the vault's `requestUnlock`. Refused during a new primary's
 *   cool-down. The unlock takes effect only after the account's delay,
 *   through `finalize`.
 * - `finalize`: the vault's `finalizeSettings()` for a due vault setting
 *   (a lowered delay, the unlock, the switch-off, which waits until no
 *   payout is queued), which applies the platform side of an unlock or a
 *   switch-off in the same transaction, and the Diamond's
 *   `finalizeSettingChanges(account)` for a due co-sign switch-off.
 *
 * The pending setting times and the lock time are the vault's
 * `protectionPending()`.
 *
 * What a review stands on is read through the wallet's connection at one
 * block, then the protocol's own dry run of the very call is asked.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, PositionNFTABI, ProtectedAccountFacetABI, VaultFactoryFacetABI, VaultPayoutFacetABI, VaultProtectionABI, VaultRecoveryABI } from '@vaipakam/contracts/abis';
import { directAuth, protectionCall } from '@vaipakam/lib/protectedAccountView';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { answerOrNull, isContractAnswer } from '../reads/answer';
import { frozenState, readSanctionsPosture, type FrozenState } from '../sanctions/posture';
import type { LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatSpan, formatUtc } from '../ui/format';
import { positionNftForDiamond } from '../positions/positionNft';
import { readProtectedRecord, VAULT } from './payout';
import { answerFits, hasRecovery, readRecovery, recoveryCall, recoveryCancelCall, type RecoveryProof, type RecoveryState } from './recovery';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const PROTECTED = ProtectedAccountFacetABI as Abi;
const PAYOUT = VaultPayoutFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const POSITION_NFT = PositionNFTABI as Abi;
const FACTORY = VaultFactoryFacetABI as Abi;
const VAULT_PROTECTION = [...(VaultProtectionABI as Abi), ...(VaultRecoveryABI as Abi)] as Abi;

export type SafetyAction = 'enable' | 'lock' | 'unlock' | 'finalize' | 'recovery' | 'recoveryCancel' | 'lockNfts';

/** The `VaultProtection` function (or, for a due co-sign switch-off only,
 *  the Diamond's) each action's main step calls. */
export const SAFETY_FUNCTION = {
  enable: 'enable',
  lock: 'lock',
  unlock: 'requestUnlock',
  finalize: 'finalizeSettings',
  recovery: 'requestRecoveryAddress',
  recoveryCancel: 'cancelRecoveryAddress',
  lockNfts: 'lockPositionNfts',
} as const satisfies Record<SafetyAction, string>;

/** `ProtectedAccountFacet.CHANGE_*` (3, NFT protection off, retired with
 *  #3205: NFT protection is the PositionNFT holder lock). */
export const CHANGE_KIND = { disable: 1, lowerDelay: 2, cosignOff: 4, unlock: 5 } as const;
export type PendingChange = keyof typeof CHANGE_KIND;

/** The account's protected mode as `getProtectedAccount` returns it (times
 *  in unix seconds, zero for none), with its position NFT protection. */
export interface SafetyMode {
  enabled: boolean;
  locked: boolean;
  /** Whether the account's position NFTs are protected: the PositionNFT
   *  holder lock (#3205), read at the token contract. Null when the token
   *  contract gave no answer. */
  nftLock: boolean | null;
  /** When a requested holder unlock at the PositionNFT can be applied (0 =
   *  none). Applied at the token contract after the lock's delay, never by
   *  `finalizeSettingChanges`. */
  nftUnlockAt: number;
  requireCosign: boolean;
  retired: boolean;
  delaySeconds: number;
  pendingDelay: number;
  pendingDelayAt: number;
  pendingDisableAt: number;
  pendingUnlockAt: number;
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
} as const;

const ZERO_ADDRESS = /^0x0{40}$/i;

/** The vault's waiting operations, all at one block; a failed read throws,
 *  so the whole answer reads as unread. */
async function readVaultPending(c: PublicClient, vault: Hex, blockNumber: bigint): Promise<VaultPending> {
  const read = <T>(functionName: string) => c.readContract({ address: vault, abi: VAULT, functionName, blockNumber }) as Promise<T>;
  const [rep, claim, move] = await Promise.all([
    read<readonly [Hex, Hex, bigint, number]>('replacementProposal'),
    read<readonly [boolean, number, number, bigint, Hex, bigint, bigint, bigint, bigint]>('protectionRecoveryClaim'),
    read<readonly [boolean, bigint]>('positionMoveState'),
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

/** The PositionNFT holder lock's answer, or null when unread. */
type NftLockRead = { locked: boolean; unlockAt: number } | null;

export function toMode(r: RawMode, lock: NftLockRead): SafetyMode {
  const n = (v: unknown) => Number(v as number | bigint);
  return {
    enabled: r.enabled === true,
    locked: r.locked === true,
    nftLock: lock === null ? null : lock.locked,
    nftUnlockAt: lock === null ? 0 : lock.unlockAt,
    requireCosign: r.requireCosign === true,
    retired: r.retired === true,
    delaySeconds: n(r.delaySeconds),
    pendingDelay: n(r.pendingDelay),
    pendingDelayAt: n(r.pendingDelayAt),
    pendingDisableAt: n(r.pendingDisableAt),
    pendingUnlockAt: n(r.pendingUnlockAt),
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
    const [rec, lock] = await Promise.all([readProtectedRecord(c, diamond, account, blockNumber), readNftLock(c, diamond, account, blockNumber)]);
    return { mode: toMode(rec.record as unknown as RawMode, lock), vault: rec.vault };
  } catch (e) {
    if (!isContractAnswer(e)) throw e;
    return { mode: refusalFromError(e).code === 'FunctionDoesNotExist' ? 'absent' : null, vault: null };
  }
}

/** The account's position NFT protection: the PositionNFT's holder lock
 *  (#3205). */
async function readNftLock(c: PublicClient, diamond: Hex, account: Hex, blockNumber: bigint): Promise<NftLockRead> {
  const surface = positionNftForDiamond(diamond);
  const l = await answerOrNull(
    c.readContract({ address: surface.nft, abi: POSITION_NFT, functionName: 'lockOf', args: [account], blockNumber }) as Promise<
      readonly [boolean, bigint, bigint, bigint, bigint]
    >,
  );
  return l === null ? null : { locked: l[0], unlockAt: Number(l[2]) };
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
  const [recovery, vaultPending] =
    vault === null
      ? mode === null
        ? [null, null]
        : [NO_RECOVERY, NO_VAULT_PENDING]
      : await Promise.all([answerOrNull(readRecovery(c, vault, block.number)), answerOrNull(readVaultPending(c, vault, block.number))]);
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
    readAt: Date.now(),
  };
}

/** The chain's clock now: the block time at the read plus what has passed. */
export function safetyClock(f: Pick<SafetyFacts, 'chainNow' | 'readAt'>, nowMs: number): number | null {
  return f.chainNow === null ? null : f.chainNow + Math.max(0, Math.floor((nowMs - f.readAt) / 1000));
}

/** Every change waiting on the account, soonest first. */
export function pendingChanges(m: SafetyMode): { change: PendingChange; at: number }[] {
  const all: { change: PendingChange; at: number }[] = [
    { change: 'lowerDelay', at: m.pendingDelayAt },
    { change: 'cosignOff', at: m.pendingCosignOffAt },
    { change: 'unlock', at: m.pendingUnlockAt },
    { change: 'disable', at: m.pendingDisableAt },
  ];
  return all.filter((p) => p.at !== 0).sort((a, b) => a.at - b.at);
}

/** The changes `finalizeSettingChanges` would apply at `now`. */
export function dueChanges(m: SafetyMode, now: number): PendingChange[] {
  return pendingChanges(m)
    .filter((p) => now >= p.at)
    .map((p) => p.change);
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
  /** The changes due when read (`finalize` only). */
  due: PendingChange[];
  /** The protocol's dry run: null when it passes, its refusal, or 'unread'.
   *  Asked only when nothing the app reads already stops it. */
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

/** One transaction of an action: its target, the Diamond or the account's
 *  vault (`'vault'`, resolved when it is sent: a vault the action's first
 *  step creates has no address before it). */
export interface SafetyStep {
  to: 'diamond' | 'vault';
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

const vaultStep = (fn: string, args: readonly unknown[]): SafetyStep => ({ to: 'vault', abi: VAULT, functionName: 'protect', args: [protectionCall(fn, args)] });
const diamondStep = (abi: Abi, functionName: string, args: readonly unknown[]): SafetyStep => ({ to: 'diamond', abi, functionName, args });

/** The transactions an action stands for, in the order they are sent
 *  (#3379 B2). `account` is the connected wallet, which authorizes each
 *  vault write directly; `vault` is its vault (null: none yet); `due` the
 *  changes a `finalize` applies. */
export function safetySteps(
  action: SafetyAction,
  account: Hex,
  vault: Hex | null,
  draft: SafetyDraft | null,
  due: readonly PendingChange[] = [],
  proof: RecoveryProof | null = null,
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
  // A lock, an unlock and a switch-off apply their own platform side in the
  // vault's transaction (#3489 r9, r12).
  if (action === 'lock') return [vaultStep(SAFETY_FUNCTION.lock, [auth])];
  if (action === 'unlock') return [vaultStep(SAFETY_FUNCTION.unlock, [auth])];
  const vaultDue = due.some((d) => d === 'lowerDelay' || d === 'unlock' || d === 'disable');
  return [
    ...(vaultDue ? [vaultStep(SAFETY_FUNCTION.finalize, [])] : []),
    ...(due.includes('cosignOff') ? [diamondStep(PROTECTED, 'finalizeSettingChanges', [account])] : []),
  ];
}

/** A step's call, its target resolved. */
export function stepCall(step: SafetyStep, diamond: Hex, vault: Hex) {
  return { address: step.to === 'vault' ? vault : diamond, abi: step.abi, functionName: step.functionName, args: step.args };
}

export async function readSafetyReview(
  own: OwnStateClient,
  diamond: Hex,
  action: SafetyAction,
  draft: SafetyDraft | null,
  proof: RecoveryProof | null,
  identity: string,
  copy: Copy,
): Promise<SafetyReview> {
  const account = own.account;
  const facts = await own.read((c: PublicClient) => readSafetyFacts(c, diamond, account)).then((x) => x.value);
  const now = safetyClock(facts, Date.now());
  const due = action === 'finalize' && facts.mode !== null && facts.mode !== 'absent' && now !== null ? dueChanges(facts.mode, now) : [];
  const base: SafetyReview = { identity, action, draft, proof, facts, due, dryRun: null, readAt: Date.now() };
  if (safetyBlockers(base, copy).length > 0) return base;
  // Only the first step can be asked on the current state: each later one
  // depends on the one before it having landed.
  const first = safetySteps(action, account, facts.vault, draft, due, proof)[0];
  if (first === undefined || (first.to === 'vault' && facts.vault === null)) return base;
  const call = stepCall(first, diamond, facts.vault ?? diamond);
  const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account }));
  return { ...base, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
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
  const pauseCloses = r.action !== 'lock' && r.action !== 'recovery' && r.action !== 'recoveryCancel';
  if (pauseCloses && f.paused === true) return [text('safety.paused')];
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
  } else if (r.action === 'enable') {
    if (f.frozen === 'flagged') return [text('safety.flagged')];
    if (m !== null && m.enabled) return [text('safety.alreadyOn')];
    if (f.recovery !== null && !hasRecovery(f.recovery)) return [text('recovery.first')];
    const d = r.draft?.delaySeconds ?? 0;
    if (f.bounds !== null && (d < f.bounds.min || d > f.bounds.max)) return [format('safety.delayOutOfBounds', { min: formatSpan(f.bounds.min), max: formatSpan(f.bounds.max) })];
  } else if (m !== null) {
    if (!m.enabled) return [text('safety.notOn')];
    const now = safetyClock(f, Date.now());
    if (r.action === 'lock' && m.locked) return [text('safety.alreadyLocked')];
    if (r.action === 'lockNfts' && m.nftLock === true && m.nftUnlockAt === 0) return [text('safety.nftsAlreadyLocked')];
    if (r.action === 'unlock') {
      if (!m.locked) return [text('safety.notLocked')];
      if (m.pendingUnlockAt !== 0) return [format('safety.unlockPending', { at: formatUtc(m.pendingUnlockAt) })];
      if (now !== null && now < m.cooldownUntil) return [format('safety.cooldown', { at: formatUtc(m.cooldownUntil) })];
    }
    if (r.action === 'finalize') {
      if (r.due.length === 0) return [text('safety.nothingDue')];
      if (r.due.length === 1 && r.due[0] === 'disable' && f.openRows !== null && f.openRows > 0) return [text('safety.rowsOpen')];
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
  if (a.action === 'lock' || a.action === 'lockNfts') return null;
  if (modeKey(a.facts.mode) !== modeKey(b.facts.mode)) return text('safety.changedMode');
  if (recoveryKey(a.facts.recovery) !== recoveryKey(b.facts.recovery)) return text('recovery.changed');
  if (a.due.join() !== b.due.join()) return text('safety.changedDue');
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
} as const satisfies Record<PendingChange, string>;

/** A pending change in words; a shorter delay names the delay it sets, so
 *  the reader never confirms a reduction without seeing what it becomes. */
export function changeText(change: PendingChange, m: SafetyMode | null, copy: Copy): string {
  if (change === 'lowerDelay' && m !== null && m.pendingDelay > 0) return copy.format('safety.changeLowerDelayTo', { delay: formatSpan(m.pendingDelay) });
  return copy.text(CHANGE_WORDS[change]);
}

/** The vault's `VaultProtection` setting actions (`SETTINGS_*`). */
const VAULT_SETTING_OF: Partial<Record<PendingChange, number>> = { lowerDelay: 2, disable: 3, unlock: 4 };

/** True when the logs carry the Diamond's `ProtectNftsSet(account, true)`. */
function nftsLocked(find: (name: string) => { args: Args }[]): boolean {
  return find('ProtectNftsSet').some((e) => Object.values(e.args).includes(true));
}

/** The leg for position tokens that were chosen to be locked and are not. */
export const NFTS_NOT_LOCKED = (copy: Copy): LegOutcome => ({ status: 'not-done', label: copy.text('safety.legNftsLocked'), reason: copy.text('safety.nftsNotLocked') });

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
      : (parseEventLogs({ abi: VAULT_PROTECTION, logs: logs.filter((l) => l.address.toLowerCase() === vault), strict: false }) as unknown as { eventName: string; args: Args }[]);
  const find = (name: string) => events.filter((e) => e.eventName === name);
  const findVault = (name: string) => vaultEvents.filter((e) => e.eventName === name);
  const applied = find('ProtectionApplied');
  // The vault's own change and the platform's application are measured apart
  // (Codex #3489 r2): when the vault step landed and the apply did not, the
  // protection is in force in the vault, and the card says the platform side
  // is still to be applied rather than reporting the whole action as undone.
  const platformPending: LegOutcome = { status: 'not-done', label: text('safety.legPlatform'), reason: text('safety.platformPending') };
  if (r.action === 'recovery') {
    const asked = findVault('RecoveryAddressRequested').find((e) => r.proof !== null && String(e.args.recovery ?? '').toLowerCase() === r.proof.recovery.toLowerCase());
    if (!asked) return [{ status: 'not-done', label: text('recovery.title'), reason: text('recovery.notRecorded') }];
    return [{ status: 'done', label: format('recovery.legAsked', { address: String(asked.args.recovery), at: formatUtc(BigInt(asked.args.at as bigint)) }) }];
  }
  if (r.action === 'recoveryCancel') {
    const cancelled = findVault('RecoveryAddressCancelled')[0];
    if (!cancelled) return [{ status: 'not-done', label: text('recovery.cancelTitle'), reason: text('recovery.cancelNotRecorded') }];
    return [{ status: 'done', label: format('recovery.legCancelled', { address: String(cancelled.args.recovery) }) }];
  }
  if (r.action === 'enable') {
    const on = applied.find((e) => e.args.enabled === true);
    const inVault = findVault('ProtectionEnabled')[0];
    const delayOf = on ? Number(on.args.delaySeconds as number | bigint) : inVault ? Number(inVault.args.delay as number | bigint) : null;
    if (delayOf === null) return [{ status: 'not-done', label: text('safety.titleEnable'), reason: text('safety.notEnabled') }];
    const label = format('safety.legEnabled', { delay: formatSpan(delayOf) });
    const leg: LegOutcome = r.draft !== null && delayOf !== r.draft.delaySeconds ? { status: 'unknown', label, reason: text('safety.enabledOther') } : { status: 'done', label };
    const legs: LegOutcome[] = on ? [leg] : [leg, platformPending];
    // #3721 — the position tokens' lock is its own wallet prompt: when it did
    // not land, protected mode is on and the tokens are not locked, said so.
    if (r.draft?.protectNfts) legs.push(nftsLocked(find) ? { status: 'done', label: text('safety.legNftsLocked') } : NFTS_NOT_LOCKED(copy));
    return legs;
  }
  if (r.action === 'lockNfts') return [nftsLocked(find) ? { status: 'done', label: text('safety.legNftsLocked') } : NFTS_NOT_LOCKED(copy)];
  if (r.action === 'lock') {
    const platform = applied.some((e) => e.args.locked === true);
    const inVault = findVault('VaultLocked').length > 0;
    if (!platform && !inVault) return [{ status: 'not-done', label: text('safety.titleLock'), reason: text('safety.lockNotRecorded') }];
    const cancelled = find('PayoutCancelled').length;
    const legs: LegOutcome[] = [{ status: 'done', label: text('safety.legLocked') }];
    if (cancelled > 0) legs.push({ status: 'done', label: format('safety.legCancelled', { count: String(cancelled) }) });
    if (!platform) legs.push(platformPending);
    return legs;
  }
  if (r.action === 'unlock') {
    const asked = findVault('ProtectionSettingRequested').find((e) => Number(e.args.action as number | bigint) === VAULT_SETTING_OF.unlock);
    if (!asked) return [{ status: 'not-done', label: text('safety.titleUnlock'), reason: text('safety.notRequested') }];
    return [{ status: 'done', label: format('safety.legUnlockRequested', { at: formatUtc(BigInt(asked.args.at as bigint)) }) }];
  }
  const diamondApplied = new Set(find('SettingChangeApplied').map((e) => Number(e.args.kind as number | bigint)));
  const vaultApplied = new Set(findVault('ProtectionSettingApplied').map((e) => Number(e.args.action as number | bigint)));
  const disabled = findVault('ProtectionDisabled').length > 0 || applied.some((e) => e.args.enabled === false);
  const unlocked = applied.some((e) => e.args.enabled === true && e.args.locked === false);
  const mode = r.facts.mode === null || r.facts.mode === 'absent' ? null : r.facts.mode;
  const legs: LegOutcome[] = r.due.map((change) => {
    const label = changeText(change, mode, copy);
    const v = VAULT_SETTING_OF[change];
    const done =
      change === 'disable'
        ? disabled
        : change === 'unlock'
          ? unlocked || vaultApplied.has(v!)
          : v !== undefined
            ? vaultApplied.has(v)
            : diamondApplied.has(CHANGE_KIND[change]);
    return done ? { status: 'done', label } : { status: 'not-done', label, reason: text(change === 'disable' ? 'safety.rowsOpen' : 'safety.notApplied') };
  });
  // The vault's finalizer applies an unlock's or a switch-off's platform
  // side in the same transaction, best effort (Codex #3489 r12): when the
  // vault's change landed without it, the card says it is still to apply.
  const postureInVault = vaultApplied.has(VAULT_SETTING_OF.unlock!) || findVault('ProtectionDisabled').length > 0;
  if (postureInVault && applied.length === 0) legs.push(platformPending);
  return legs.length > 0 ? legs : [{ status: 'not-done', label: text('safety.titleFinalize'), reason: text('safety.nothingDue') }];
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
 * that took effect, not over the last receipt alone (an action that finalizes
 * a delay lowering in the vault and a co-sign switch-off in the Diamond emits
 * its events in two receipts).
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
    stopped: { status: 'not-done', label: label(i), reason },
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
      return { hash, landed, stopped: i < total - 1 ? { status: 'not-done', label: label(i + 1), reason: unreadReason } : null };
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
