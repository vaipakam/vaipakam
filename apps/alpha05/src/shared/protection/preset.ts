/**
 * #3345 — the protected-mode presets (owner decision 2026-11-08): Basic,
 * Strong and Maximum, each a TARGET over the on-chain settings, never a
 * stored label and never one button. Which preset an account meets is
 * derived from the chain each time it is read, and choosing a target lists
 * the steps still missing, in the order they can be taken:
 *
 * - Basic: protected mode on; the Ready balance (#3344) has no idle expiry
 *   (idle period 0).
 * - Strong: Basic's mode, a recovery address in force and at least one
 *   active signer; the Ready balance expires after an idle period of 1 to 30
 *   days (7 by default).
 * - Maximum: a recovery address, at least two active signers and co-sign on
 *   releases; a nil Ready balance. Moving Ready back is one of its steps,
 *   never done for the reader; an account that holds Ready once the rest
 *   holds reads "Maximum, with a Ready balance" (the owner's words let the
 *   user turn it on).
 *
 * Design ruling 2026-12-06 (designs/notes/2026-12-06-3345-presets-ruling.md):
 * a signer counts only once a recovery address is in force, so Strong and
 * Maximum list the recovery address first; the preset met reads settings in
 * force only, and anything unread makes it unknown.
 *
 * Three facts of the protocol shape the steps (scouted before this was
 * written):
 * - A signer is added only when the nominee accepts from its own wallet, so
 *   that step is an invite, never a transaction the owner sends alone.
 * - A weaker setting waits the account's delay (a co-sign switch-off; a
 *   Ready idle period lengthened or turned off), so a step toward a weaker
 *   preset says it waits.
 * - The Ready balance is an amount per asset plus one idle period; there is
 *   no Ready switch.
 *
 * Pure, so the rule is tested once.
 */

export type Preset = 'basic' | 'strong' | 'maximum';

/** The presets from weakest to strongest. */
export const PRESETS: readonly Preset[] = ['basic', 'strong', 'maximum'];

/** Strong's idle period when the reader has not chosen one: 7 days. */
export const STRONG_DEFAULT_IDLE_SECONDS = 7 * 86_400;

/** The facts a preset is judged on. Each is null when it could not be
 *  read; a preset that needs an unread fact is never claimed as met. */
export interface PostureFacts {
  /** Protected mode on. */
  enabled: boolean | null;
  /** This wallet was replaced: the account stays protected for good, but
   *  this wallet can no longer manage it (no preset applies to it). */
  retired: boolean | null;
  /** A recovery address in force; `recoveryPendingAt` when a request waits
   *  (0 = none). */
  recoveryInForce: boolean | null;
  recoveryPendingAt: number;
  /** The account was clawed back by its recovery address: its lock never
   *  lifts (VLT-630), so no loosening step can be taken. Null when unread. */
  recovered: boolean | null;
  locked: boolean | null;
  requireCosign: boolean | null;
  /** Active signers (accepted and past their wait). */
  signers: number | null;
  /** Signer nominations still waiting or waiting to be accepted. */
  pendingSigners: number | null;
  /** The Ready idle period in force, in seconds (0 = no expiry). */
  readyIdleSeconds: number | null;
  /** The protocol's idle bounds in seconds; null when unread. */
  readyIdleBounds: { min: number; max: number } | null;
  /** The assets holding a settled Ready balance (counted now); null when
   *  unread. `readyComplete` false when not every asset in the
   *  vault could be looked at. */
  readyHeld: readonly { asset: `0x${string}`; amount: bigint }[] | null;
  /** Top-ups still waiting, per asset; null when unread. A release cannot
   *  move one; only cancelling it does. */
  readyPending: readonly { asset: `0x${string}`; amount: bigint }[] | null;
  readyComplete: boolean;
}

/** Active signers each preset needs. */
export const SIGNERS_NEEDED: Record<Preset, number> = { basic: 0, strong: 1, maximum: 2 };

/** What the account meets now. `custom` is protected mode on but no
 *  preset's rules met; `unknown` is a fact unread that decides it. */
export type PresetMet = { kind: 'off' } | { kind: 'retired' } | { kind: 'unknown' } | { kind: 'custom' } | { kind: 'preset'; preset: Preset };

function idleInRange(f: PostureFacts): boolean | null {
  if (f.readyIdleSeconds === null || f.readyIdleBounds === null) return null;
  return f.readyIdleSeconds >= f.readyIdleBounds.min && f.readyIdleSeconds <= f.readyIdleBounds.max;
}

/** Whether the account meets `p` now; null when an unread fact decides it. */
export function meets(p: Preset, f: PostureFacts): boolean | null {
  if (f.enabled === null) return null;
  if (!f.enabled) return false;
  if (p === 'basic') return f.readyIdleSeconds === null ? null : f.readyIdleSeconds === 0;
  if (f.recoveryInForce === null || f.signers === null) return null;
  if (!f.recoveryInForce || f.signers < SIGNERS_NEEDED[p]) return false;
  if (p === 'strong') return idleInRange(f);
  return f.requireCosign;
}

/** The strongest preset the account meets now. */
export function presetMet(f: PostureFacts): PresetMet {
  if (f.retired === true) return { kind: 'retired' };
  if (f.enabled === false) return { kind: 'off' };
  if (f.enabled === null) return { kind: 'unknown' };
  let undecided = false;
  for (const p of [...PRESETS].reverse()) {
    const m = meets(p, f);
    if (m === true) return undecided ? { kind: 'unknown' } : { kind: 'preset', preset: p };
    if (m === null) undecided = true;
  }
  return undecided ? { kind: 'unknown' } : { kind: 'custom' };
}

/** One step toward a target, in the order it can be taken.
 * - `enable`: switch protected mode on (the Vault page's safety card).
 * - `unlockFirst`: the account is locked and a step below needs it
 *   unlocked; listed first, beside the steps a lock does not refuse.
 * - `lockedForGood`: the account was recovered, so its lock never lifts;
 *   listed in place of the steps that loosen a setting, which can never
 *   be taken.
 * - `recovery`: set a recovery address; `pendingAt` when a request already
 *   waits (a first one waits twice the delay).
 * - `inviteSigner`: ask `more` other wallets to accept as signers; each waits
 *   the account's delay once accepted. `waiting` counts nominations already
 *   open.
 * - `cosignOn` / `cosignOff`: co-sign on releases; switching it off waits
 *   the delay.
 * - `releaseReady`: move the Ready balance back to Protected (instant; the
 *   owner or a signer).
 * - `cancelTopUp`: cancel a top-up still waiting (a release cannot move
 *   it; the owner or a signer).
 * - `readyIdle`: set the Ready idle period to `seconds` (0 = no expiry);
 *   `waits` when the change is a lengthening or a switch-off.
 * - `retired`: this wallet was replaced and manages nothing; the steps
 *   are the new wallet's to take.
 * - `unread`: a fact the step depends on could not be read. */
export type PresetStep =
  | { kind: 'enable' }
  | { kind: 'unlockFirst' }
  | { kind: 'lockedForGood' }
  | { kind: 'recovery'; pendingAt: number }
  | { kind: 'inviteSigner'; more: number; waiting: number }
  | { kind: 'cosignOn' }
  | { kind: 'cosignOff' }
  | { kind: 'readyIdle'; seconds: number; waits: boolean }
  | { kind: 'releaseReady' }
  | { kind: 'cancelTopUp' }
  | { kind: 'retired' }
  | { kind: 'unread' };

/** Whether moving the idle period from `from` to `to` waits the delay
 *  (`ReadyBalanceFacet.setReadyIdlePeriod`): turning it on or shortening it
 *  applies at once; lengthening it or turning it off waits. */
export function idleChangeWaits(from: number, to: number): boolean {
  if (to !== 0 && (from === 0 || to <= from)) return false;
  return true;
}

/** The steps still missing for `target`, in order. Empty when the account
 *  already meets it. A target below what the account meets lists only what
 *  the target forbids (Basic's idle period, co-sign for Basic and Strong);
 *  extra signers never block a lower preset. */
export function stepsToward(target: Preset, f: PostureFacts, strongIdleSeconds: number = STRONG_DEFAULT_IDLE_SECONDS): PresetStep[] {
  if (f.retired === true) return [{ kind: 'retired' }];
  if (f.enabled === null || f.locked === null) return [{ kind: 'unread' }];
  const steps: PresetStep[] = [];
  // Protected mode switches on only once a recovery address is asked for
  // (`VaultProtection.enable` refuses `RecoveryRequired`); a waiting one is
  // enough to switch on, while a signer needs one in force.
  if (!f.enabled) {
    if (f.recoveryInForce === null) steps.push({ kind: 'unread' });
    else if (!f.recoveryInForce && f.recoveryPendingAt === 0) steps.push({ kind: 'recovery', pendingAt: 0 });
    steps.push({ kind: 'enable' });
  }
  if (target !== 'basic') {
    if (f.recoveryInForce === null) steps.push({ kind: 'unread' });
    else if (!f.recoveryInForce && !steps.some((s) => s.kind === 'recovery')) steps.push({ kind: 'recovery', pendingAt: f.recoveryPendingAt });
    const need = SIGNERS_NEEDED[target];
    if (f.signers === null || f.pendingSigners === null) steps.push({ kind: 'unread' });
    else if (f.signers < need) steps.push({ kind: 'inviteSigner', more: need - f.signers, waiting: f.pendingSigners });
  }
  if (f.requireCosign === null) steps.push({ kind: 'unread' });
  else if (target === 'maximum' && !f.requireCosign) steps.push({ kind: 'cosignOn' });
  else if (target !== 'maximum' && f.requireCosign) steps.push({ kind: 'cosignOff' });
  if (target === 'maximum') {
    if (f.readyHeld === null || f.readyPending === null) steps.push({ kind: 'unread' });
    else {
      if (f.readyHeld.length > 0) steps.push({ kind: 'releaseReady' });
      if (f.readyPending.length > 0) steps.push({ kind: 'cancelTopUp' });
      // An asset the vault list could not reach may still hold Ready.
      if (!f.readyComplete) steps.push({ kind: 'unread' });
    }
  } else if (f.readyIdleSeconds === null) {
    steps.push({ kind: 'unread' });
  } else if (target === 'basic' && f.readyIdleSeconds !== 0) {
    steps.push({ kind: 'readyIdle', seconds: 0, waits: idleChangeWaits(f.readyIdleSeconds, 0) });
  } else if (target === 'strong' && idleInRange(f) !== true) {
    if (f.readyIdleBounds === null) steps.push({ kind: 'unread' });
    else steps.push({ kind: 'readyIdle', seconds: strongIdleSeconds, waits: idleChangeWaits(f.readyIdleSeconds, strongIdleSeconds) });
  }
  // One `unread` says enough.
  const out = steps.filter((s, i) => s.kind !== 'unread' || steps.findIndex((t) => t.kind === 'unread') === i);
  // A lock refuses only a loosening (a new recovery address, a signer
  // invite, co-sign off, a Ready idle change); co-sign on, a release and a
  // cancel go ahead while locked. Unlock comes first only when needed. A
  // recovered account's lock never lifts (`requestUnlock` refuses
  // `RecoveredAccount`), so its loosening steps give way to that fact; an
  // unread recovery state says unread rather than offer an unlock.
  if (!f.locked || !out.some(needsUnlock)) return out;
  if (f.recovered === true) return [{ kind: 'lockedForGood' }, ...out.filter((s) => !needsUnlock(s))];
  if (f.recovered === null) return out.some((s) => s.kind === 'unread') ? out : [...out, { kind: 'unread' }];
  return [{ kind: 'unlockFirst' }, ...out];
}

/** Whether a step is refused while the account is locked
 *  (`VaultProtectionBase._loosenable`, `ProtectedAccountFacet._requireLoosenable`,
 *  `ReadyBalanceFacet._requireOwnerOpen`). A recovery request already
 *  waiting needs nothing more. */
export function needsUnlock(s: PresetStep): boolean {
  switch (s.kind) {
    case 'recovery':
      return s.pendingAt === 0;
    case 'inviteSigner':
    case 'cosignOff':
    case 'readyIdle':
    case 'enable':
      return true;
    default:
      return false;
  }
}
