/**
 * #4890 — ONE classifier for every step of a protection change.
 *
 * A protected account's changes are recorded as events, some by the account's
 * own vault (`VaultProtection` / `VaultRecovery`) and some by the Diamond (a
 * payout, a co-sign switch-off, a Ready top-up, an exit-instruction change, a
 * gather, the asset access level, an illiquid pair consent). Two readers turn
 * them into alerts: the keeper's protected-account pass (chat and push) and the
 * indexer's in-app rows. Each used to keep its own list, and each missed steps
 * the other saw. Both now read this module, so a step is named the same way on
 * every channel.
 *
 * Each event maps to one {@link ProtectionStep}:
 *
 *   - `kind`        what changes (a signer added, the recovery address, ...);
 *   - `phase`       where the change is:
 *       `requested`  asked for, and waiting (or, with no `effectiveAt`,
 *                    waiting for something other than time, such as a
 *                    replacement's approvals);
 *       `replaced`   asked for again while an earlier request was waiting,
 *                    which the new one takes the place of;
 *       `cancelled`  a waiting change cancelled by a key that may cancel it;
 *       `removed`    a waiting change that ended with nobody cancelling it: not
 *                    applied in time, or dropped by another step (a lock, a
 *                    replacement, a clawback, protected mode switched off);
 *       `completed`  the step took effect;
 *   - `subject`     the address the step is about, where the event names one;
 *   - `value`       its figure (a delay in seconds, a level, a borrowing id,
 *                   a payout id), as a decimal string;
 *   - `ref`         a second figure, for the one kind that carries two (a
 *                   gather: the loan id);
 *   - `effectiveAt` the event's own time the change takes effect (its
 *                   `readyAt`, `at`, `runnableAt`, `usableFrom`, `liveAt` or
 *                   `effectiveAt`); absent for a step that takes effect at once;
 *   - `by`          the key that acted, where the event names one;
 *   - `tx`          the transaction, where the reader has it.
 *
 * WHAT THIS MODULE NEVER SAYS. "In force" is never inferred from time alone
 * (VLT-602): a cancel, a lock, a completed replacement, protected mode switched
 * off, a clawback or a clear can end a waiting change before its time. So a
 * `requested` step states when the change applies NO EARLIER than, and an
 * alert sent at that time must read the vault's state first.
 *
 * `ProtectionRoleChanged` restates a fact the specific event beside it
 * already carries (the recovery address, signer, nominee and owner steps all
 * emit both). {@link withoutDuplicateRoleChanges} drops it wherever a specific
 * step of the same account is in the same transaction; on its own it is
 * classified neutrally, as `role` (#3912 lists the duplicate for the
 * refactor's one-fact-one-event rule).
 *
 * Plain JavaScript, typed by the `.d.mts` beside it, like
 * `termsAlertNotifications.mjs`, so a stock `node` script can import it too.
 */

/** The phases, in the order a change moves through them. */
export const PROTECTION_PHASES = Object.freeze(['requested', 'replaced', 'cancelled', 'removed', 'completed']);

/** Every kind of step. The agent's change alert renders each of these. */
export const PROTECTION_STEP_KINDS = Object.freeze([
  'signerAdd',
  'signerRemove',
  'signerChange',
  'allowlistAdd',
  'allowlistRemove',
  'delayLower',
  'delaySet',
  'protectionOff',
  'protectionOn',
  'unlock',
  'positionUnlock',
  'ownLimit',
  'trustedAdd',
  'trustedRemove',
  'lock',
  'cosignOff',
  'recoveryAddress',
  'recoveryClear',
  'claimSetting',
  'claimSettingOff',
  'recoveryClaim',
  'clawback',
  'positionMove',
  'replacement',
  'replacementDelay',
  'readyTopUp',
  'readyIdle',
  'readyIdleSet',
  'exitLoosen',
  'payout',
  'payoutPart',
  'gather',
  'riskTier',
  'pairConsent',
  'pairConsentOff',
  'role',
]);

/**
 * The kinds whose `value` is a span in seconds. Every reader that states a
 * step's figure reads this one list, so a span is never shown as a count.
 */
export const PROTECTION_SPAN_KINDS = Object.freeze([
  'delayLower',
  'delaySet',
  'protectionOn',
  'claimSetting',
  'replacementDelay',
  'readyIdle',
  'readyIdleSet',
]);

const SPAN_KIND_SET = new Set(PROTECTION_SPAN_KINDS);
const READY_IDLE_KINDS = new Set(['readyIdle', 'readyIdleSet']);
const DECIMAL = /^(0|[1-9][0-9]*)$/;

/** `ProtectionRoleChanged.role` (VaultProtectionBase `ROLE_*`), by code. Role 2
 *  (`ROLE_RECOVERY_NOMINEE`) is the nominee of an owner replacement, a proposed
 *  new owner; the recovery address (the clawback destination) is role 3. */
const ROLE_NAMES = Object.freeze(['owner', 'signer', 'ownerNominee', 'recoveryAddress']);

/**
 * What a step's `value` (and `ref`) states, by its kind: the ONE reading every
 * channel (the in-app bell, the chat and Push) uses, so no reader keeps its
 * own rule for what a figure means and no figure the classifier carries is
 * left unread.
 *
 * - A span kind reads its value as seconds, labelled as what it is: an idle
 *   period (Ready), the recovery claim's wait, or a delay.
 * - Two span kinds give 0 a meaning of its own, and neither is a span of
 *   nothing: a Ready idle period of 0 never expires (`setReadyIdlePeriod(0)`),
 *   and a replacement delay of 0 is unset, so the account's payout delay
 *   applies (`setReplacementDelay(0)`). The figure states that meaning and
 *   names no duration the event does not carry.
 * - A Ready top-up's value is an amount of the token its `subject` names.
 * - An exit instruction loosening names the borrowing; a payout its queue id;
 *   a gather the borrowing and the loan joining it (`ref`).
 * - A raise of the asset access level states the new level; a role change
 *   the role, by name where the code is known.
 *
 * Null where the step carries no figure, or its value is not a decimal.
 *
 * @param {{ kind: string, value?: string | null, subject?: string | null, ref?: string | null }} step
 */
export function protectionStepFigure(step) {
  const { kind, value, subject, ref } = step;
  if (typeof value !== 'string' || !DECIMAL.test(value)) return null;
  if (SPAN_KIND_SET.has(kind)) {
    const seconds = Number(value);
    if (!Number.isSafeInteger(seconds)) return null;
    if (seconds === 0 && READY_IDLE_KINDS.has(kind)) return { kind: 'noExpiry' };
    if (seconds === 0 && kind === 'replacementDelay') return { kind: 'payoutDelayApplies' };
    const label = READY_IDLE_KINDS.has(kind) ? 'idle' : kind === 'claimSetting' ? 'claimWait' : 'delay';
    return { kind: 'span', label, seconds };
  }
  if (kind === 'readyTopUp') return typeof subject === 'string' && subject !== '' ? { kind: 'amount', raw: value, asset: subject } : null;
  if (kind === 'exitLoosen') return { kind: 'borrowing', id: value };
  if (kind === 'payout' || kind === 'payoutPart') return { kind: 'payout', id: value };
  if (kind === 'gather') return { kind: 'gather', borrowing: value, loan: typeof ref === 'string' && DECIMAL.test(ref) ? ref : null };
  if (kind === 'riskTier' || kind === 'role') {
    const n = Number(value);
    if (!Number.isSafeInteger(n)) return null;
    if (kind === 'riskTier') return { kind: 'riskLevel', level: n };
    return { kind: 'role', role: ROLE_NAMES[n] ?? null, code: n };
  }
  return null;
}

/** A 1e18 health factor as a plain decimal (at most 4 places); null if unreadable. */
function hfText(v) {
  if (typeof v !== 'string' || !DECIMAL.test(v)) return null;
  const n = BigInt(v);
  const whole = n / 10n ** 18n;
  const frac = ((n % 10n ** 18n) / 10n ** 14n).toString().padStart(4, '0').replace(/0+$/, '');
  return frac === '' ? whole.toString() : `${whole}.${frac}`;
}

/**
 * An exit instruction's settings as the readers state them (#4890): the ONE
 * reading the bell and the chat share. `form` is 'close' (sell the least that
 * repays the borrowing), 'reduce' (sell the least that restores `targetHf`)
 * or null for a code this reader does not know (`formCode`). Health factors
 * are plain decimals, the tolerance a percent; a figure not carried is null.
 *
 * @param {{ form?: number | null, levelHf?: string | null, targetHf?: string | null, toleranceBps?: number | null, actInFastMarket?: boolean | null } | null | undefined} exit
 */
export function protectionExitTerms(exit) {
  if (exit === null || exit === undefined || typeof exit !== 'object') return null;
  const code = typeof exit.form === 'number' && Number.isSafeInteger(exit.form) ? exit.form : null;
  const form = code === 1 ? 'close' : code === 2 ? 'reduce' : null;
  const bps = typeof exit.toleranceBps === 'number' && Number.isSafeInteger(exit.toleranceBps) && exit.toleranceBps >= 0 ? exit.toleranceBps : null;
  return {
    form,
    formCode: code,
    levelHf: hfText(exit.levelHf ?? null),
    // A close restores no level (the event records 0 there).
    targetHf: form === 'close' ? null : hfText(exit.targetHf ?? null),
    tolerancePercent: bps === null ? null : String(bps / 100),
    fastMarket: typeof exit.actInFastMarket === 'boolean' ? exit.actInFastMarket : null,
  };
}

/**
 * The addresses a step names, each with what it is: the ONE reading of
 * `subject` and `other`. A pair consent names its lending and collateral
 * assets; a role change the new and previous holder; a Ready top-up's subject
 * is its token, stated with the amount (see `protectionStepFigure`), so it is
 * not listed here. Every other step's `subject` is the address it is about.
 *
 * @param {{ kind: string, subject?: string | null, other?: string | null }} step
 * @returns {{ role: 'address' | 'lendAsset' | 'collateralAsset' | 'newHolder' | 'previousHolder', address: string }[]}
 */
export function protectionStepAddresses(step) {
  const { kind } = step;
  const subject = typeof step.subject === 'string' && step.subject !== '' ? step.subject : null;
  const other = typeof step.other === 'string' && step.other !== '' ? step.other : null;
  /** @type {{ role: 'address' | 'lendAsset' | 'collateralAsset' | 'newHolder' | 'previousHolder', address: string }[]} */
  const out = [];
  const push = (role, address) => {
    if (address !== null) out.push({ role, address });
  };
  if (kind === 'readyTopUp') return out;
  if (kind === 'pairConsent' || kind === 'pairConsentOff') {
    push('lendAsset', subject);
    push('collateralAsset', other);
  } else if (kind === 'role') {
    push('newHolder', subject);
    push('previousHolder', other);
  } else {
    push('address', subject);
  }
  return out;
}

/** `ProtectionSettingRequested.action` and its companions (VaultProtectionBase `SETTINGS_*`). */
const SETTINGS_DELAY = 2;
const SETTINGS_DISABLE = 3;
const SETTINGS_UNLOCK = 4;
const SETTINGS_POSITION_UNLOCK = 10;
/** The kinds a request and its cancel name by `action`. */
const SETTING_KINDS = Object.freeze({
  [SETTINGS_DELAY]: 'delayLower',
  [SETTINGS_DISABLE]: 'protectionOff',
  [SETTINGS_UNLOCK]: 'unlock',
  [SETTINGS_POSITION_UNLOCK]: 'positionUnlock',
});
/** `SettingChange*.kind` for the co-sign switch-off (ProtectedAccountFacet `CHANGE_COSIGN_OFF`). */
const CHANGE_COSIGN_OFF = 4;
/** `RecoveryClaimEnded.reason` (VaultProtectionBase `CLAIM_END_*`): the ones a
 *  key chose (a cancel, the owner's direct call, the claim switched off). Every
 *  other reason is a drop by another step (a lock, a replacement, a clawback,
 *  protected mode off, the recovery address changed). */
const CLAIM_END_CHOSEN = new Set([0, 1, 2]);
/** `ProtectionRoleChanged.role` for the recovery nominee (a proposed replacement). */
const ROLE_RECOVERY_NOMINEE = 2;
/** `AccountRecovered.role` when the recovery address ran its matured claim
 *  (VaultRecovery `TRIGGER_RECOVERY_CLAIM`). The owner (0) and a signer (1)
 *  claw the account back directly, with no claim. */
const TRIGGER_RECOVERY_CLAIM = 3;

/**
 * The events this classifier reads, each with how it is read. Kept as one
 * list so the test can walk it and the readers can subscribe to it.
 */
export const PROTECTION_STEP_EVENTS = Object.freeze([
  // The vault's own events (VaultProtection, VaultOwnLimits, VaultReplacement, VaultRecovery).
  'SignerAddRequested',
  'SignerRemoveRequested',
  'SignerChangeCancelled',
  'SignerAdded',
  'SignerRemoved',
  'AllowlistAddRequested',
  'AllowlistAddCancelled',
  'AllowlistAdded',
  'AllowlistRemoved',
  'ProtectionSettingRequested',
  'ProtectionSettingCancelled',
  'ProtectionSettingApplied',
  'ProtectionDisabled',
  'ProtectionEnabled',
  'VaultLocked',
  'OwnLimitTightened',
  'OwnLimitLoosening',
  'OwnLimitCancelled',
  'TrustedAddressNamed',
  'TrustedAddressRemoved',
  'RecoveryAddressRequested',
  'RecoveryAddressCancelled',
  'RecoveryAddressCleared',
  'RecoveryAddressDropped',
  'RecoveryAddressSet',
  'RecoveryClaimSettingRequested',
  'RecoveryClaimSettingCancelled',
  'RecoveryClaimSettingChanged',
  'RecoveryClaimRequested',
  'RecoveryClaimEnded',
  'AccountRecovered',
  'PositionMoveRequested',
  'PositionMoveCancelled',
  'PositionMoveDropped',
  'ReplacementProposed',
  'ReplacementScheduled',
  'ReplacementCancelled',
  'PrimaryReplaced',
  'ReplacementDelayRequested',
  'ReplacementDelayLoweringDropped',
  'ReplacementDelaySet',
  'ProtectionRoleChanged',
  // The Diamond's events about a protected account.
  'SettingChangeRequested',
  'SettingChangeCancelled',
  'SettingChangeApplied',
  'ReadyTopUpRequested',
  'ReadyTopUpCancelled',
  'ReadyMoved',
  'ReadyIdlePeriodChangeRequested',
  'ReadyIdlePeriodChangeCancelled',
  'ReadyIdlePeriodSet',
  'ExitInstructionChangeQueued',
  'ExitInstructionChangeCancelled',
  'ExitInstructionChangeApplied',
  'PayoutQueued',
  'PayoutCancelled',
  'PayoutReleased',
  'PayoutPartlyReleased',
  'BorrowingGatherQueued',
  'BorrowingGatherCancelled',
  'VaultRiskTierSet',
  'IlliquidPairConsentSet',
]);

/**
 * The protection events that are deliberately NOT a step, each with why, so
 * the test can prove every vault event is either read or named here.
 */
export const PROTECTION_EVENTS_NOT_STEPS = Object.freeze({
  SignerAccepted: 'the nominee accepting its own nomination; the addition it is part of has its own request and completion',
  ReplacementApproved: 'one approval toward a replacement; the replacement is scheduled (a step) once the approvals are in',
  LockPlatformSideWaiting: 'part of a lock, which is its own step (VaultLocked); it says the platform still has to end the waiting payouts and changes it holds, which anyone may send',
  DestinationVerified: 'a check that a destination can receive; it changes no protection',
  NonceBurned: "a key retiring one of its own signature nonces; it changes no protection",
});

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_RE = /^0x[0-9a-fA-F]{64}$/;
/** Latest time a step may state, like the agent's own bound. */
const MAX_TIME = 2 ** 40;

function addr(v) {
  if (typeof v !== 'string' || !ADDR_RE.test(v)) return null;
  const a = v.toLowerCase();
  return a === ZERO_ADDR ? null : a;
}

function big(v) {
  if (typeof v === 'bigint') return v >= 0n ? v : null;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^[0-9]+$/.test(v)) return BigInt(v);
  return null;
}

function dec(v) {
  const b = big(v);
  return b === null ? null : b.toString();
}

function small(v) {
  const b = big(v);
  return b === null || b > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(b);
}

/** A time the change takes effect: a positive number of seconds; null otherwise. */
function time(v) {
  const b = big(v);
  return b === null || b < 1n || b > BigInt(MAX_TIME) ? null : Number(b);
}

/**
 * What a payout event moves (#4890). `amount` is the amount the event
 * records: the whole row when queued, the part paid now when released.
 * `delivered` is what the recipient measurably received, which can be less
 * than `amount` for an ERC-20; `remaining` is what stays queued after a
 * partial release. A figure the event does not carry is null.
 */
function payoutOf(a, extra) {
  return {
    asset: addr(a.asset),
    assetKind: extra.assetKind ?? null,
    tokenId: extra.tokenId ?? null,
    amount: dec(a.amount),
    delivered: extra.delivered ?? null,
    remaining: extra.remaining ?? null,
  };
}

/** `ReadyBalanceFacet.Direction.ProtectedToReady`: a matured top-up folded in. */
const READY_PROTECTED_TO_READY = 1;

/**
 * An exit instruction's settings, as `ExitInstructionChange*` records them
 * (`LibVaipakam.ExitSettings`): the form (1 close, 2 reduce), the health
 * factor below which it runs and the one a reduction restores (1e18, as
 * decimal strings), the price tolerance in bps and the fast-market switch.
 * A field the event does not carry readably is null.
 */
function exitOf(v) {
  if (v === null || typeof v !== 'object') return null;
  return {
    form: small(v.form),
    levelHf: dec(v.levelHf),
    targetHf: dec(v.targetHf),
    toleranceBps: small(v.toleranceBps),
    actInFastMarket: typeof v.actInFastMarket === 'boolean' ? v.actInFastMarket : null,
  };
}

/**
 * The later times a step names besides the one it applies from (#4890), each
 * with what it is: a recovery claim's lapse (void if not run by then), the
 * earliest a new claim may be asked after one ended, and the end of a new
 * owner's withdrawal cooldown. The readers state them by this label.
 */
export const PROTECTION_UNTIL_LABELS = Object.freeze(['claimLapses', 'newClaimFrom', 'cooldownEnds']);

/** A later time with its label, or null when the event does not carry one. */
function untilOf(label, v) {
  const at = time(v);
  return at === null ? null : { label, at };
}

/**
 * The ONE reading of a step's later time (#4890): a known label and a time,
 * or null. The bell and the chat both read a row or payload through it.
 *
 * @param {unknown} v
 * @returns {{ label: 'claimLapses' | 'newClaimFrom' | 'cooldownEnds', at: number } | null}
 */
export function protectionStepUntil(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const { label, at } = /** @type {Record<string, unknown>} */ (v);
  if (typeof label !== 'string' || !PROTECTION_UNTIL_LABELS.includes(label)) return null;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 1 || at > MAX_TIME) return null;
  return { label: /** @type {'claimLapses' | 'newClaimFrom' | 'cooldownEnds'} */ (label), at };
}

/** The end of a waiting change: `by` cancelled it, or nobody did (the zero
 *  address) and it ended by itself: not applied in time, or ended by a lock,
 *  a switch-off or a new wallet. */
function ended(kind, a, rest) {
  const by = addr(a.by);
  return { kind, phase: by === null ? 'removed' : 'cancelled', by, ...rest };
}

/** The step for a waiting-change event whose time is `at`. */
function waiting(kind, at, rest) {
  return { kind, phase: 'requested', effectiveAt: time(at), ...rest };
}

/**
 * The step one event records, or null when the event is not a protection step
 * (or carries a setting this classifier does not report, such as a raised
 * delay request, which no event emits, or a setting kind other than the
 * co-sign switch-off). `account` is the wallet the step belongs to: the
 * event's own `account`, an exit instruction's `owner`, the asset access and
 * pair consent's `vault` (the owner WALLET, RiskAccessFacet). A gather names
 * no account (its reader resolves the borrowing's owner), so it is null there.
 */
function stepOf(eventName, a) {
  const account = addr(a.account);
  switch (eventName) {
    // ── Signers ────────────────────────────────────────────────────────
    case 'SignerAddRequested':
      return waiting('signerAdd', a.readyAt, { account, subject: addr(a.signer), by: addr(a.by) });
    case 'SignerRemoveRequested':
      return waiting('signerRemove', a.readyAt, { account, subject: addr(a.signer), by: addr(a.by) });
    case 'SignerChangeCancelled':
      // The cancel names the signer but not which way the change went.
      return ended('signerChange', a, { account, subject: addr(a.signer) });
    case 'SignerAdded':
      return { kind: 'signerAdd', phase: 'completed', account, subject: addr(a.signer) };
    case 'SignerRemoved':
      return { kind: 'signerRemove', phase: 'completed', account, subject: addr(a.signer) };
    // ── Approved payout destinations ───────────────────────────────────
    case 'AllowlistAddRequested':
      return waiting('allowlistAdd', a.readyAt, { account, subject: addr(a.destination), by: addr(a.by) });
    case 'AllowlistAddCancelled':
      return ended('allowlistAdd', a, { account, subject: addr(a.destination) });
    case 'AllowlistAdded':
      return { kind: 'allowlistAdd', phase: 'completed', account, subject: addr(a.destination) };
    case 'AllowlistRemoved':
      return { kind: 'allowlistRemove', phase: 'completed', account, subject: addr(a.destination), by: addr(a.by) };
    // ── Delay, switch-off, unlock, lock ───────────────────────────────
    case 'ProtectionSettingRequested': {
      const action = small(a.action);
      const kind = SETTING_KINDS[action] ?? null;
      if (kind === null) return null;
      return waiting(kind, a.at, { account, ...(kind === 'delayLower' ? { value: dec(a.value) } : {}), by: addr(a.by) });
    }
    case 'ProtectionSettingCancelled': {
      const kind = SETTING_KINDS[small(a.action)] ?? null;
      return kind === null ? null : ended(kind, a, { account });
    }
    case 'ProtectionSettingApplied': {
      const action = small(a.action);
      // A raise applies at once and a lowering after its wait, and both
      // record this same event, so it states the delay set, not a lowering.
      if (action === SETTINGS_DELAY) return { kind: 'delaySet', phase: 'completed', account, value: dec(a.value) };
      if (action === SETTINGS_UNLOCK) return { kind: 'unlock', phase: 'completed', account };
      if (action === SETTINGS_POSITION_UNLOCK) return { kind: 'positionUnlock', phase: 'completed', account };
      return null;
    }
    case 'ProtectionDisabled':
      return { kind: 'protectionOff', phase: 'completed', account };
    case 'ProtectionEnabled':
      return { kind: 'protectionOn', phase: 'completed', account, value: dec(a.delay), by: addr(a.by) };
    case 'VaultLocked':
      return { kind: 'lock', phase: 'completed', account, by: addr(a.by) };
    // ── The owner's own withdrawal limit and trusted addresses ────────
    case 'OwnLimitTightened':
      return { kind: 'ownLimit', phase: 'completed', account, by: addr(a.by) };
    case 'OwnLimitLoosening':
      return waiting('ownLimit', a.from, { account, by: addr(a.by) });
    case 'OwnLimitCancelled':
      return ended('ownLimit', a, { account });
    case 'TrustedAddressNamed':
      return waiting('trustedAdd', a.from, { account, subject: addr(a.who), by: addr(a.by) });
    case 'TrustedAddressRemoved':
      return { kind: 'trustedRemove', phase: 'completed', account, subject: addr(a.who), by: addr(a.by) };
    // ── The recovery address ──────────────────────────────────────────
    case 'RecoveryAddressRequested':
      return waiting('recoveryAddress', a.at, { account, subject: addr(a.recovery), by: addr(a.by) });
    case 'RecoveryAddressCancelled':
      return { kind: 'recoveryAddress', phase: 'cancelled', account, subject: addr(a.recovery), by: addr(a.by) };
    case 'RecoveryAddressDropped':
      return { kind: 'recoveryAddress', phase: 'removed', account, subject: addr(a.recovery) };
    case 'RecoveryAddressSet':
      return { kind: 'recoveryAddress', phase: 'completed', account, subject: addr(a.recovery) };
    case 'RecoveryAddressCleared':
      return { kind: 'recoveryClear', phase: 'completed', account, subject: addr(a.recovery), by: addr(a.by) };
    // ── The recovery claim and its setting ────────────────────────────
    case 'RecoveryClaimSettingRequested':
      return waiting('claimSetting', a.at, { account, value: dec(a.wait), by: addr(a.by) });
    case 'RecoveryClaimSettingCancelled':
      return ended('claimSetting', a, { account });
    case 'RecoveryClaimSettingChanged':
      return a.allowed === true
        ? { kind: 'claimSetting', phase: 'completed', account, value: dec(a.wait) }
        : a.allowed === false
          ? { kind: 'claimSettingOff', phase: 'completed', account }
          : null;
    case 'RecoveryClaimRequested':
      // The claim is the recovery address's own request; it may run from `runnableAt`.
      // It lapses at `lapsesAt` (#4890): a claim not run by then is void, so
      // the step carries that end as well as the time it opens.
      return waiting('recoveryClaim', a.runnableAt, {
        account,
        subject: addr(a.recovery),
        by: addr(a.recovery),
        until: untilOf('claimLapses', a.lapsesAt),
      });
    case 'RecoveryClaimEnded': {
      const reason = small(a.reason);
      if (reason === null) return null;
      return {
        kind: 'recoveryClaim',
        phase: CLAIM_END_CHOSEN.has(reason) ? 'cancelled' : 'removed',
        account,
        by: addr(a.by),
        reason,
        // No new claim is accepted before `newRequestAt` (#4890).
        until: untilOf('newClaimFrom', a.newRequestAt),
      };
    }
    case 'AccountRecovered': {
      // One clawback, three triggers: the recovery address's matured claim
      // completes that claim; the owner's or a signer's direct clawback is
      // its own step, with no claim behind it.
      const role = small(a.role);
      if (role === null) return null;
      return {
        kind: role === TRIGGER_RECOVERY_CLAIM ? 'recoveryClaim' : 'clawback',
        phase: 'completed',
        account,
        subject: addr(a.recovery),
        by: addr(a.by),
      };
    }
    // ── Moving the account's positions ─────────────────────────────────
    case 'PositionMoveRequested':
      return waiting('positionMove', a.readyAt, { account, subject: addr(a.to), by: addr(a.by) });
    case 'PositionMoveCancelled':
      return { kind: 'positionMove', phase: 'cancelled', account, by: addr(a.by) };
    case 'PositionMoveDropped':
      return { kind: 'positionMove', phase: 'removed', account };
    // ── Replacing the primary wallet ──────────────────────────────────
    case 'ReplacementProposed':
      // Waits for the signers' approvals, not for a time: no `effectiveAt`.
      return { kind: 'replacement', phase: 'requested', account, subject: addr(a.nominee), by: addr(a.by) };
    case 'ReplacementScheduled':
      return waiting('replacement', a.readyAt, { account, subject: addr(a.nominee) });
    case 'ReplacementCancelled':
      return { kind: 'replacement', phase: 'cancelled', account, subject: addr(a.nominee), by: addr(a.by) };
    case 'PrimaryReplaced':
      // The new owner's withdrawals wait until `cooldownUntil` (#4890).
      return { kind: 'replacement', phase: 'completed', account, subject: addr(a.newOwner), until: untilOf('cooldownEnds', a.cooldownUntil) };
    case 'ReplacementDelayRequested':
      return waiting('replacementDelay', a.at, { account, value: dec(a.delay) });
    case 'ReplacementDelayLoweringDropped':
      return { kind: 'replacementDelay', phase: 'removed', account, value: dec(a.delay) };
    case 'ReplacementDelaySet':
      return { kind: 'replacementDelay', phase: 'completed', account, value: dec(a.delay) };
    // ── A role, where no specific event says which step it was ─────────
    case 'ProtectionRoleChanged':
      return { kind: 'role', phase: 'completed', account, subject: addr(a.newAddr), other: addr(a.oldAddr), value: dec(a.role) };
    // ── The Diamond's protected-account steps ─────────────────────────
    case 'SettingChangeRequested':
      return small(a.kind) === CHANGE_COSIGN_OFF ? waiting('cosignOff', a.effectiveAt, { account }) : null;
    case 'SettingChangeCancelled':
      return small(a.kind) === CHANGE_COSIGN_OFF ? ended('cosignOff', a, { account }) : null;
    case 'SettingChangeApplied':
      return small(a.kind) === CHANGE_COSIGN_OFF ? { kind: 'cosignOff', phase: 'completed', account } : null;
    case 'ReadyTopUpRequested':
      return waiting('readyTopUp', a.liveAt, { account, subject: addr(a.asset), value: dec(a.amount), by: account });
    case 'ReadyTopUpCancelled':
      return ended('readyTopUp', a, { account, subject: addr(a.asset), value: dec(a.amount) });
    case 'ReadyMoved':
      // A matured top-up folded into Ready completes the top-up (#4890). The
      // other directions are the owner's own moves and spends, not a step.
      return small(a.direction) === READY_PROTECTED_TO_READY
        ? { kind: 'readyTopUp', phase: 'completed', account, subject: addr(a.asset), value: dec(a.amount) }
        : null;
    case 'ReadyIdlePeriodChangeRequested':
      return waiting('readyIdle', a.liveAt, { account, value: dec(a.idle), by: account });
    case 'ReadyIdlePeriodChangeCancelled':
      return ended('readyIdle', a, { account, value: dec(a.idle) });
    case 'ReadyIdlePeriodSet':
      // A shortening applies at once and a lengthening after its wait, both
      // recorded by this event, so it states the period set.
      return { kind: 'readyIdleSet', phase: 'completed', account, value: dec(a.idle) };
    case 'ExitInstructionChangeQueued':
      // The settings the loosening sets (#4890): which sale it allows is the
      // point of the step, so it is carried, never reduced to the id.
      return waiting('exitLoosen', a.effectiveAt, { account: addr(a.owner), value: dec(a.borrowingId), by: addr(a.setBy), exit: exitOf(a.settings) });
    case 'ExitInstructionChangeCancelled':
      return { kind: 'exitLoosen', phase: 'cancelled', account: addr(a.owner), value: dec(a.borrowingId), by: addr(a.by) };
    case 'ExitInstructionChangeApplied':
      return { kind: 'exitLoosen', phase: 'completed', account: addr(a.owner), value: dec(a.borrowingId), exit: exitOf(a.settings) };
    // A payout states what it moves (#4890): the asset, the amount and, where
    // the event carries them, the asset kind, the token id, what the
    // recipient measurably received and what stays queued. A cancel names
    // none of them (the row's asset stays in the vault), so it has no payout.
    case 'PayoutQueued':
      return waiting('payout', a.releaseAt, {
        account,
        subject: addr(a.recipient),
        value: dec(a.id),
        payout: payoutOf(a, { assetKind: small(a.kind), tokenId: dec(a.tokenId) }),
      });
    case 'PayoutCancelled':
      return { kind: 'payout', phase: 'cancelled', account, value: dec(a.id), by: addr(a.by) };
    case 'PayoutReleased':
      return {
        kind: 'payout',
        phase: 'completed',
        account,
        subject: addr(a.recipient),
        value: dec(a.id),
        payout: payoutOf(a, { delivered: dec(a.delivered) }),
      };
    case 'PayoutPartlyReleased':
      // Part of a queued payout was paid; the rest stays in the queue.
      return {
        kind: 'payoutPart',
        phase: 'completed',
        account,
        subject: addr(a.recipient),
        value: dec(a.id),
        payout: payoutOf(a, { delivered: dec(a.delivered), remaining: dec(a.remaining) }),
      };
    case 'BorrowingGatherQueued':
      return waiting('gather', a.effectiveAt, { account: null, value: dec(a.borrowingId), ref: dec(a.loanId), by: addr(a.setBy) });
    case 'BorrowingGatherCancelled':
      return { kind: 'gather', phase: 'cancelled', account: null, value: dec(a.borrowingId), ref: dec(a.loanId), by: addr(a.by) };
    case 'VaultRiskTierSet': {
      // Only a raise of the asset access level lowers protection; a lowering
      // of the level is the owner tightening their own vault.
      const level = small(a.level);
      const previous = small(a.previousLevel);
      if (level === null || previous === null || level <= previous) return null;
      return { kind: 'riskTier', phase: 'requested', account: addr(a.vault), value: String(level), effectiveAt: time(a.usableFrom) };
    }
    case 'IlliquidPairConsentSet':
      return a.consent === true
        ? { kind: 'pairConsent', phase: 'requested', account: addr(a.vault), subject: addr(a.lendAsset), other: addr(a.collAsset), effectiveAt: time(a.usableFrom) }
        : a.consent === false
          ? { kind: 'pairConsentOff', phase: 'completed', account: addr(a.vault), subject: addr(a.lendAsset), other: addr(a.collAsset) }
          : null;
    default:
      return null;
  }
}

/**
 * The step one log records, or null. `blockTime` (seconds), when given, is
 * the time of the block the log is in: a `requested` step whose own time is
 * already reached by then took effect in that block (an asset access raise or
 * a pair consent with no wait), so it reads as `completed` with no
 * `effectiveAt`. A `requested` step with no time and no reason to wait for one
 * (a field out of shape) is still returned, with `effectiveAt` absent, so the
 * reader decides; only {@link PROTECTION_STEP_KINDS}' kinds are produced.
 */
export function classifyProtectionStep(log, blockTime) {
  const step = stepOf(log.eventName, log.args ?? {});
  if (step === null) return null;
  const out = {
    kind: step.kind,
    phase: step.phase,
    account: step.account ?? null,
    subject: step.subject ?? null,
    other: step.other ?? null,
    value: step.value ?? null,
    ref: step.ref ?? null,
    effectiveAt: step.effectiveAt ?? null,
    by: step.by ?? null,
    tx: typeof log.transactionHash === 'string' && TX_RE.test(log.transactionHash) ? log.transactionHash.toLowerCase() : null,
    eventName: log.eventName,
  };
  if (step.reason !== undefined) out.reason = step.reason;
  if (step.payout !== undefined) out.payout = step.payout;
  if (step.exit !== undefined && step.exit !== null) out.exit = step.exit;
  if (step.until !== undefined && step.until !== null) out.until = step.until;
  if (out.phase !== 'requested') out.effectiveAt = null;
  else if (out.effectiveAt !== null && typeof blockTime === 'number' && out.effectiveAt <= blockTime) {
    out.phase = 'completed';
    out.effectiveAt = null;
  }
  return out;
}

/**
 * The logs with every `ProtectionRoleChanged` dropped that restates a
 * specific step: one whose transaction also holds a classified step of the
 * same account (other than another role change). A role change whose
 * transaction is unknown is kept, since nothing shows it is a duplicate.
 *
 * It also marks the one case the specific events alone cannot tell: a
 * replacement proposed while an earlier proposal was waiting. The vault then
 * records the nominee role moving from the earlier nominee to the new one,
 * and the proposal is `replaced` rather than `requested`. Returned as a set
 * of the replaced proposals' positions (`${tx}:${logIndex}`).
 *
 * The same rule drops the Diamond's `ProtectionApplied(enabled: false)` where
 * the vault's own `ProtectionDisabled` for the same account is in the same
 * transaction: one switch-off, said once. Alone it is kept.
 */
export function withoutDuplicateRoleChanges(logs) {
  const specific = new Set();
  const nomineeMoves = new Map();
  const switchOffs = new Set();
  for (const log of logs) {
    const tx = typeof log.transactionHash === 'string' ? log.transactionHash.toLowerCase() : null;
    if (tx === null || !PROTECTION_STEP_EVENTS.includes(log.eventName)) continue;
    if (log.eventName === 'ProtectionDisabled') switchOffs.add(`${tx}:${addr((log.args ?? {}).account)}`);
    if (log.eventName === 'ProtectionRoleChanged') {
      const a = log.args ?? {};
      if (small(a.role) === ROLE_RECOVERY_NOMINEE && addr(a.oldAddr) !== null && addr(a.newAddr) !== null) {
        nomineeMoves.set(`${tx}:${addr(a.account)}`, addr(a.newAddr));
      }
      continue;
    }
    const step = stepOf(log.eventName, log.args ?? {});
    if (step === null || step.account === null) continue;
    specific.add(`${tx}:${step.account}`);
  }
  const kept = [];
  const replaced = new Set();
  for (const log of logs) {
    const tx = typeof log.transactionHash === 'string' ? log.transactionHash.toLowerCase() : null;
    if (log.eventName === 'ProtectionRoleChanged' && tx !== null && specific.has(`${tx}:${addr((log.args ?? {}).account)}`)) {
      continue;
    }
    // The Diamond's record of a switch-off restates the vault's in the same
    // transaction; alone (no vault event in it) it stands.
    if (
      log.eventName === 'ProtectionApplied' &&
      tx !== null &&
      (log.args ?? {}).enabled === false &&
      switchOffs.has(`${tx}:${addr((log.args ?? {}).account)}`)
    ) {
      continue;
    }
    if (log.eventName === 'ReplacementProposed' && tx !== null) {
      const a = log.args ?? {};
      const moved = nomineeMoves.get(`${tx}:${addr(a.account)}`);
      if (moved !== undefined && moved === addr(a.nominee)) replaced.add(`${tx}:${log.logIndex}`);
    }
    kept.push(log);
  }
  return { logs: kept, replaced };
}

/**
 * Every step in `logs`, in their order: the duplicate role changes dropped,
 * a replaced proposal marked `replaced`. `blockTimes` maps a block number to
 * its time, where the reader has it.
 */
export function classifyProtectionSteps(logs, blockTimes) {
  const { logs: kept, replaced } = withoutDuplicateRoleChanges(logs);
  const out = [];
  for (const log of kept) {
    const bt = blockTimes ? blockTimes.get(log.blockNumber) : undefined;
    const step = classifyProtectionStep(log, bt);
    if (step === null) continue;
    if (step.tx !== null && replaced.has(`${step.tx}:${log.logIndex}`)) step.phase = 'replaced';
    out.push({ log, step });
  }
  return out;
}
