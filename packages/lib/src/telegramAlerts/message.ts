/**
 * #1722 — the Telegram messages the keeper asks the agent to send, as data.
 *
 * The agent is the only Worker that talks to Telegram: it holds the bot token
 * and the wallet-to-chat links. The keeper decides WHAT to say (a health
 * factor crossed a band, a LOCK came to an outcome, a protected payout was
 * queued) and posts it to the agent's keeper-only route as one of the
 * {@link TelegramAlert} shapes below. The agent validates it, renders it in
 * the owner's language from the shared catalogues here, and sends it to the
 * chat linked to the wallet.
 *
 * WHY DATA AND NOT TEXT. Whoever holds the keeper's route token could
 * otherwise send any text to every linked chat, a phishing channel into the
 * one place an owner trusts for alerts. As data, the route can only ever send
 * the protocol's own fixed wording, and every value filled into it is checked
 * here: addresses are addresses, numbers are numbers, and the few free fields
 * (an asset description, a refusal name) are limited to a plain character set
 * that cannot form a link (no `/`, `:` or `@`, and a dot before a letter is
 * shown as a one-dot leader, so a bare domain is never linked). The app link in a message is the agent's own configured
 * origin, never a value from the request.
 */
import { formatAlert, pushTitle } from './hfCopy';
import { durationWords, protectedCopy, shortAddress } from './protectedCopy';
import { appLink, plainField } from './contentRules';
import { DOMAIN_DOT, PLAIN } from './plainText';
import { parseWatchEvent, WATCH_ALERT_TITLE, watchAlertText, type WatchEvent } from '../watchedLoans';
import { protectionStepCopy, stepSentence, type StepCopy } from './protectionStepCopy';
import {
  PROTECTION_PHASES,
  PROTECTION_STEP_KINDS,
  protectionExitTerms,
  protectionStepAddresses,
  protectionStepFigure,
  protectionStepUntil,
  type ProtectionExitSettings,
  type ProtectionUntil,
  type ProtectionPhase,
  type ProtectionStepKind,
} from '../protectionSteps.mjs';

export { plainField };

/** #5092 — the waiting protection changes that somebody has to apply once
 *  their wait is over, by the classifier's step kinds. A `replacement` is
 *  completed by the new owner's wallet, every other one by the owner. */
export const CHANGE_READY_STEPS = [
  'delayLower',
  'protectionOff',
  'unlock',
  'cosignOff',
  'replacementDelay',
  'claimSetting',
  'allowlistAdd',
  'signerAdd',
  'signerRemove',
  'replacement',
] as const satisfies readonly ProtectionStepKind[];
export type ChangeReadyStep = (typeof CHANGE_READY_STEPS)[number];
/** The ones about an address; the others are settings and name none. */
const CHANGE_READY_NAMED: ReadonlySet<ChangeReadyStep> = new Set(['allowlistAdd', 'signerAdd', 'signerRemove', 'replacement']);

/** The LOCK outcomes the keeper reports (`protectedTelegram.ts`). */
export const LOCK_OUTCOMES = ['locked', 'locked-again', 'already-locked', 'no-vault', 'not-allowed', 'expired', 'refused'] as const;
export type LockOutcomeKind = (typeof LOCK_OUTCOMES)[number];

/** Which position the holder of a loan left in the fallback state holds. */
export const FALLBACK_ROLES = ['lender', 'borrower'] as const;
export type FallbackRole = (typeof FALLBACK_ROLES)[number];
/** The three notices before a fallback loan's dated end (#3865): when the
 *  keeper first sees the date, a week before it and a day before it. */
export const FALLBACK_STAGES = ['entered', 'week', 'day'] as const;
export type FallbackStage = (typeof FALLBACK_STAGES)[number];

/** #4425 — the two moments the borrower-position holder hears that an
 *  automatic step on a loan has not run: when the repayment steps open and a
 *  continuation the borrower set is still waiting (`repaymentOpen`), and at
 *  the due date when no automatic step has run (`due`). The times are the
 *  contract's due window (`LoanClockFacet.getDueWindow`, #4424). */
export const DUE_NOTICE_STAGES = ['repaymentOpen', 'due'] as const;
export type DueNoticeStage = (typeof DUE_NOTICE_STAGES)[number];
/** The automatic steps a borrower can set on a loan: the in-place extension
 *  (auto-extension caps), auto-refinance (refinance caps) and the repayment
 *  at the due date from the borrowing's payment reserve. */
export const AUTO_STEPS = ['extend', 'refinance', 'repay'] as const;
export type AutoStep = (typeof AUTO_STEPS)[number];
/** Why an automatic step has not run, as the contract states it now (the
 *  same reads the keeper's passes act on). `waiting` means nothing the
 *  contract reports holds it back and the service that runs it is running;
 *  `notRunning` means the platform's automation service is not running that
 *  step on this network now; `noRequest`, `requestEnded` and `requestBlocked`
 *  are a refinance with no request posted, with one that is no longer open,
 *  and with one that cannot be accepted as things stand; `unread` means the reason could not be read. */
export const AUTO_STEP_REASONS = [
  'waiting',
  'unread',
  'notRunning',
  'switchOff',
  'lenderOff',
  'unfunded',
  'terms',
  'refused',
  'noMatch',
  'noRequest',
  'requestEnded',
  'requestBlocked',
  'tokenMoved',
  'reserveEmpty',
  'reserveShort',
  'busy',
  'priceUnread',
  'paused',
  'locked',
  'collateralNotMoved',
  'attemptRefused',
  'sanctioned',
  'notCalm',
  'checkpointMissing',
  'collateralShort',
] as const;
export type AutoStepReason = (typeof AUTO_STEP_REASONS)[number];
/** One step that has not run, and why. */
export interface PendingAutoStep {
  step: AutoStep;
  reason: AutoStepReason;
}

/**
 * #3797 / #4028 — every delayed change to a protected account that the owner
 * should hear of while there is still time to stop it. Each one waits the
 * account's delay (or its own wait), and a lock ends each one before it
 * applies: the vault's epoch drops a signer, allowlist, recovery, claim or
 * position-move change; a lock clears a lowered delay, a switch-off and an
 * unlock; and the Diamond cancels a waiting co-sign switch-off, exit
 * loosening, Ready top-up or idle change by the lock that follows it.
 *
 * What each carries beside the time and who asked:
 * `subject` (an address) for signerAdd, signerRemove, allowlistAdd,
 * recoveryAddress, recoveryClaim and positionMove; `value` for delayLower and
 * claimSetting (seconds, at least 1), readyIdle (seconds, 0 = no expiry) and
 * exitLoosen (the borrowing id); `what` (the asset and amount) for readyTopUp.
 * Every other field is null.
 */
export const CHANGE_KINDS = [
  'signerAdd',
  'signerRemove',
  'allowlistAdd',
  'delayLower',
  'protectionOff',
  'unlock',
  'cosignOff',
  'recoveryAddress',
  'claimSetting',
  'recoveryClaim',
  'positionMove',
  'readyTopUp',
  'readyIdle',
  'exitLoosen',
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
const SUBJECT_CHANGES: readonly ChangeKind[] = ['signerAdd', 'signerRemove', 'allowlistAdd', 'recoveryAddress', 'recoveryClaim', 'positionMove'];
const VALUE_CHANGES: readonly ChangeKind[] = ['delayLower', 'claimSetting', 'readyIdle', 'exitLoosen'];

/**
 * #3434 — the vault movement classes (`VaultOutflowTypes.OutflowClass`, by
 * ordinal; append-only on chain), and the plain group an owner alert names
 * for each: `wallet` (the owner's own withdrawal or a recovery, to a wallet),
 * `loanParty` (to the other side of a loan or offer, or to a position's
 * holder), `fee` (a fee or share), `sale` (a sale or liquidation) and
 * `platform` (a movement inside the platform). `OwnRelease` moves nothing
 * (it releases a lien in the owner's own vault), so it has no group and no
 * alert.
 */
export const OUTFLOW_CLASS_NAMES = [
  'Owner',
  'OwnerAllowlisted',
  'PositionHolder',
  'Counterparty',
  'MatchedCounterparty',
  'Treasury',
  'SwapAdapter',
  'ListingEscrow',
  'Incentive',
  'LiquidationBuyer',
  'SellerClaim',
  'Retired11',
  'DiamondTransient',
  'ClaimCustody',
  'PrincipalToBorrower',
  'Consolidation',
  'Recovery',
  'IntegratorShare',
  'ReferralShare',
  'OwnRelease',
  'OfferHolder',
  'AdvanceToHolder',
  'AdvanceRepayment',
] as const;
export const OUTFLOW_ROUTES = ['wallet', 'loanParty', 'fee', 'sale', 'platform'] as const;
export type OutflowRoute = (typeof OUTFLOW_ROUTES)[number];
const OUTFLOW_ROUTE_OF: Record<string, OutflowRoute | null> = {
  Owner: 'wallet',
  OwnerAllowlisted: 'wallet',
  Recovery: 'wallet',
  PositionHolder: 'loanParty',
  Counterparty: 'loanParty',
  MatchedCounterparty: 'loanParty',
  SellerClaim: 'loanParty',
  ClaimCustody: 'loanParty',
  PrincipalToBorrower: 'loanParty',
  OfferHolder: 'loanParty',
  AdvanceToHolder: 'loanParty',
  AdvanceRepayment: 'loanParty',
  Treasury: 'fee',
  Incentive: 'fee',
  IntegratorShare: 'fee',
  ReferralShare: 'fee',
  SwapAdapter: 'sale',
  ListingEscrow: 'sale',
  LiquidationBuyer: 'sale',
  Retired11: null,
  DiamondTransient: 'platform',
  Consolidation: 'platform',
  OwnRelease: null,
};

/** The class name and alert group of a movement's class ordinal. Null for a
 *  class that moves nothing (`OwnRelease`). An ordinal this build does not
 *  know (a class added on chain later) is still a movement out of the vault:
 *  it is named by its number and grouped as `platform`, never dropped. */
export function outflowClassOf(ordinal: number): { className: string; route: OutflowRoute } | null {
  const name = OUTFLOW_CLASS_NAMES[ordinal];
  if (name === undefined) return { className: `Class${ordinal}`, route: 'platform' };
  const route = OUTFLOW_ROUTE_OF[name];
  return route ? { className: name, route } : null;
}

/** One movement in a vault outflow alert. `what` is the asset and amount
 *  (a free field: `plainField`), `to` the address it went to, `ref` the loan
 *  or offer it belongs to (0 for none). For a movement taken through a
 *  one-transaction allowance (`byAllowance`), `to` is the SPENDER the
 *  allowance named (a swap adapter, an order protocol or a marketplace
 *  conduit), not where the asset ended: the chain's record of the allowance
 *  does not say where the spender sent it, and the alert says so. */
export interface OutflowItem {
  what: string;
  to: string;
  byAllowance?: boolean;
  route: OutflowRoute;
  className: string;
  ref: number;
}
/** One part of a borrowing in a pre-grace reminder: the loan and the whole
 *  hours left to its due date. */
export interface PreGracePart {
  loanId: number;
  hoursToEnd: number;
}
/** Most parts one borrowing reminder lists (a borrowing holds at most 16
 *  loans, `BORROWING_MAX_LOANS_MAX`). */
export const PRE_GRACE_PARTS_MAX = 16;
/** Longest wait a listed part may state, in hours: the longest loan term the
 *  contracts admit (`LibOfferCreate`, 4,385 days) with room to spare, so a
 *  later part never makes the reminder for a due-soon part refuse (Codex
 *  #4744 r1). */
export const PRE_GRACE_PART_HOURS_MAX = 24 * 4_400;
/** Most movements one outflow alert lists; the rest are counted. */
export const OUTFLOW_ITEMS_MAX = 10;

/** One message, as the keeper posts it. `wallet` names the vault the message
 *  is about; the agent sends to the chat linked to `wallet` on `chainId`
 *  unless `to` names the wallet whose chat receives it (a protected account's
 *  manager). */
export type TelegramAlert =
  /** `onePriceSource`: the figure rests on one price source, the second one
   *  having no recent reading. Absent when it does not, or was not read. */
  | { kind: 'hf'; band: 'warn' | 'alert' | 'critical'; loanId: number; hf: number; onePriceSource?: true }
  | { kind: 'preGrace'; loanId: number; hoursToEnd: number }
  /** One pre-grace reminder for a borrowing's parts (Raaj 2026-12-20): sent
   *  when its earliest part nears its due date, listing every part the keeper
   *  read (`parts`, earliest first), and counting apart the parts already
   *  past their due date (`pastDue`) and the others it did not list (`more`:
   *  not set to auto-refinance, or not read). */
  | { kind: 'preGraceBorrowing'; borrowingId: number; parts: PreGracePart[]; pastDue: number; more: number }
  | { kind: 'fallbackEnd'; loanId: number; role: FallbackRole; stage: FallbackStage; endAt: number }
  /** #4425 — an automatic step the borrower set on the loan has not run.
   *  `dueAt` and `graceEndAt` are the loan's effective due date and grace
   *  end (unix s) as the contract reported them; `steps` lists each step
   *  still waiting with its reason, at most one per step. */
  | { kind: 'automationNotRun'; loanId: number; stage: DueNoticeStage; dueAt: number; graceEndAt: number; steps: PendingAutoStep[] }
  | { kind: 'lock'; outcome: LockOutcomeKind; reason?: string }
  | { kind: 'locked'; by: string | null }
  | { kind: 'replacement'; nominee: string; by: string }
  /** A loan queued to join a borrowing of a protected account (a delayed
   *  change: it joins no earlier than `effectiveAt`, and from then that
   *  borrowing's exit instruction can sell its collateral). */
  | { kind: 'gather'; loanId: number; borrowingId: number; by: string; effectiveAt: number }
  /** `priceHeld`: the withdrawal limit held it for want of a vouched price, so
   *  it may wait past `releaseAt`; left out when it did not. */
  | { kind: 'payout'; what: string; recipient: string; releaseAt: number; code: string; lockHint: boolean; priceHeld?: true }
  /** A delayed change to a protected account ({@link CHANGE_KINDS}): it
   *  applies no earlier than `effectiveAt`, and a lock ends it. `by` is the
   *  key that asked, null where the event names none. */
  | {
      kind: 'change';
      change: ChangeKind;
      subject: string | null;
      value: number | null;
      what: string | null;
      by: string | null;
      effectiveAt: number;
      lockHint: boolean;
    }
  /** #4890 — one step of a change to a protected account, as the one
   *  classifier (`protectionSteps.mjs`) names it, in any phase: asked,
   *  asked again, cancelled, dropped by another step, or in force. A
   *  requested step carries the time it applies no earlier than (null when it
   *  waits on something other than time); every other phase carries none.
   *  `subject` is the address the step names, `by` the key that took it. */
  | {
      kind: 'protectionStep';
      step: ProtectionStepKind;
      phase: ProtectionPhase;
      subject: string | null;
      /** #4890 — the step's second address, as the classifier records it (a
       *  pair consent's collateral asset, a role's previous holder); null
       *  where it names none. Read with `subject` by `protectionStepAddresses`. */
      other: string | null;
      /** #4890 — the step's reference, as the classifier records it (the loan
       *  a gather adds); null where it carries none. */
      ref: string | null;
      by: string | null;
      effectiveAt: number | null;
      lockHint: boolean;
      /** #4890 — on a payout or part payout only: what it moves, each figure
       *  formatted by the sender (amount and token) and null where the event
       *  does not carry it. Null on every other step, and on a cancel. */
      payout: StepPayoutFigures | null;
      /** #4890 — the step's own figure as the classifier records it (a
       *  decimal string), read by the one rule `protectionStepFigure`: a
       *  span, a Ready top-up amount, a borrowing or a payout id. Null where
       *  the step carries none. */
      value: string | null;
      /** On a Ready top-up only: its amount formatted by the sender (amount
       *  and token). Null when the sender could not format it; the alert then
       *  says so and names the token. */
      amount: string | null;
      /** #4890 — on an exit loosening only (asked, asked again, dropped or
       *  in force): the instruction's settings as the classifier records
       *  them, read by the one rule `protectionExitTerms`. Null on every other
       *  step, on a cancel, and where the record carries none (the alert then
       *  says the settings are not stated). */
      exit: ProtectionExitSettings | null;
      /** #4890 — a later time the step names, with what it is (a recovery
       *  claim's lapse, the earliest new claim, the end of a new owner's
       *  cool-down), read by the one rule `protectionStepUntil`. Null where
       *  the step names none. */
      until: ProtectionUntil | null;
    }
  /** A queued payout that is due but would arrive below the least its owner
   *  named, so the chain refuses it and it stays queued: what has to arrive
   *  and what would, each formatted by the sender (amount and token). Only the
   *  owner can change that, by cancelling it. */
  | { kind: 'payoutShort'; least: string; arrives: string; recipient: string }
  /** #5092 — a waiting protection change that can be applied now, read from
   *  the account's own state when the alert is sent (never from the request's
   *  time alone), and when it lapses. The owner applies it; a `replacement` is
   *  completed by the new owner's wallet. `subject` is the address the change
   *  names, null where it names none. */
  | { kind: 'changeReady'; step: ChangeReadyStep; subject: string | null; lapsesAt: number; lockHint: boolean }
  /** #3734 — a new version of the Terms is announced, and the wallet holds
   *  commitments it would affect: which kinds, the version, and when it comes
   *  into force. Sent once per wallet per announcement. */
  | { kind: 'termsAnnounced'; version: number; effectiveAt: number; offers: boolean; autoLend: boolean; instructions: boolean; plans: boolean }
  /** #3434 — movements out of the owner's vault in one transaction, as the
   *  chain recorded them (`VaultOutflow`, or `VaultGrantSettled` for what a spender took
   *  through an allowance). `more` counts those not listed. */
  | { kind: 'outflow'; txHash: string; at: number; items: OutflowItem[]; more: number }
  /** #3434 — the wallet's EIP-7702 delegation changed: `delegate` is the
   *  contract it is delegated to now (null: none), `previous` the one seen
   *  before (null: none). */
  | { kind: 'delegation'; delegate: string | null; previous: string | null }
  /** #3422 — a change to the platform's vault code that reaches (or reached)
   *  this owner's vault. See {@link VaultCodeAlert}. */
  | VaultCodeAlert
  /** #3769 — something happened to a loan the wallet asked to watch and holds
   *  no position in. */
  | { kind: 'watchedLoan'; loanId: number; event: WatchEvent };

/** #3422 — which message about a vault code change:
 *  - `proposed`  a change was proposed and waits its delay;
 *  - `reminder`  about 48 hours before a new current version can take effect,
 *                to a protected account whose vault is not set to stay on a
 *                version and has no pin change waiting;
 *  - `withdrawn` a proposal the owner was told of no longer stands (cancelled,
 *                or ended by the guardian's immediate withdrawal);
 *  - `revoked`   the guardian withdrew a version at once (a security fix). */
export const VAULT_CODE_NOTICES = ['proposed', 'reminder', 'withdrawn', 'revoked'] as const;
export type VaultCodeNotice = (typeof VAULT_CODE_NOTICES)[number];
/** What the change is: a version becoming the current one, a version being
 *  withdrawn on the registry's delay, or the guardian's immediate withdrawal. */
export const VAULT_CODE_CHANGES = ['current', 'revoke', 'guardian'] as const;
export type VaultCodeChange = (typeof VAULT_CODE_CHANGES)[number];

/** #3422 — a vault code change, as the registry and the owner's vault state
 *  it. Every version number is the registry's id; 0 means unknown (a read
 *  that failed) where a field allows it.
 *  - `version`     the version the change is about;
 *  - `next`        for a proposed withdrawal, the version the vault runs after
 *                  it; for the guardian's, the version it runs now, as read (0:
 *                  unknown); for a new current version, `version` itself;
 *  - `runs`        the version the vault runs now (0: unknown);
 *  - `pinned`      the version the vault is set to stay on (0: none; null:
 *                  the read failed, so whether it stays on one is unknown);
 *  - `effectiveAt` when the change can take effect (a proposal) or took
 *                  effect (the guardian's withdrawal), unix seconds. */
export interface VaultCodeAlert {
  kind: 'vaultCode';
  notice: VaultCodeNotice;
  change: VaultCodeChange;
  version: number;
  next: number;
  runs: number;
  pinned: number | null;
  /** A change to its pin is waiting (null: unread). Its outcome is not
   *  predicted: the change may apply before or after this one. */
  pinPending: boolean | null;
  /** The vault's own pin delay in seconds (null: unread): a request to keep
   *  its version applies only that long after it is made. */
  pinDelay: number | null;
  effectiveAt: number;
}

/** A message with where it goes. */
export interface AddressedAlert {
  chainId: number;
  wallet: string;
  /** The wallet whose chat receives it; `wallet` when absent. */
  to?: string;
  /** Unix seconds of the event, set only when it could be read much later than
   *  it happened: the message then opens by saying so. */
  happenedAt?: number;
  alert: TelegramAlert;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NAME = /^[A-Za-z0-9_]{1,64}$/;

const CODE = /^[A-Z0-9-]{1,24}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Parse one posted message; null when any field is out of shape. */
export function parseAddressedAlert(raw: unknown): AddressedAlert | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isInt(r.chainId, 1, 2 ** 40)) return null;
  if (typeof r.wallet !== 'string' || !ADDRESS.test(r.wallet)) return null;
  if (r.to !== undefined && (typeof r.to !== 'string' || !ADDRESS.test(r.to))) return null;
  if (r.happenedAt !== undefined && !isInt(r.happenedAt, 1, 2 ** 40)) return null;
  const alert = parseAlert(r.alert);
  if (!alert) return null;
  return { chainId: r.chainId, wallet: r.wallet.toLowerCase(), ...(r.to ? { to: (r.to as string).toLowerCase() } : {}), ...(r.happenedAt ? { happenedAt: r.happenedAt } : {}), alert };
}

function parseAlert(raw: unknown): TelegramAlert | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const a = raw as Record<string, unknown>;
  switch (a.kind) {
    case 'hf':
      if (a.band !== 'warn' && a.band !== 'alert' && a.band !== 'critical') return null;
      if (!isInt(a.loanId, 0, Number.MAX_SAFE_INTEGER)) return null;
      if (typeof a.hf !== 'number' || !Number.isFinite(a.hf) || a.hf < 0 || a.hf > 1e6) return null;
      if (a.onePriceSource !== undefined && a.onePriceSource !== true) return null;
      return { kind: 'hf', band: a.band, loanId: a.loanId, hf: a.hf, ...(a.onePriceSource ? { onePriceSource: true } : {}) };
    case 'preGrace':
      if (!isInt(a.loanId, 0, Number.MAX_SAFE_INTEGER) || !isInt(a.hoursToEnd, 0, 24 * 365)) return null;
      return { kind: 'preGrace', loanId: a.loanId, hoursToEnd: a.hoursToEnd };
    case 'preGraceBorrowing': {
      if (!isInt(a.borrowingId, 1, Number.MAX_SAFE_INTEGER)) return null;
      if (!isInt(a.pastDue, 0, PRE_GRACE_PARTS_MAX) || !isInt(a.more, 0, PRE_GRACE_PARTS_MAX)) return null;
      if (!Array.isArray(a.parts) || a.parts.length === 0 || a.parts.length > PRE_GRACE_PARTS_MAX) return null;
      const parts: PreGracePart[] = [];
      const seen = new Set<number>();
      for (const raw of a.parts as unknown[]) {
        if (typeof raw !== 'object' || raw === null) return null;
        const p = raw as Record<string, unknown>;
        if (!isInt(p.loanId, 0, Number.MAX_SAFE_INTEGER) || !isInt(p.hoursToEnd, 0, PRE_GRACE_PART_HOURS_MAX)) return null;
        if (seen.has(p.loanId)) return null;
        seen.add(p.loanId);
        parts.push({ loanId: p.loanId, hoursToEnd: p.hoursToEnd });
      }
      if (parts.length + a.pastDue + a.more > PRE_GRACE_PARTS_MAX) return null;
      return { kind: 'preGraceBorrowing', borrowingId: a.borrowingId, parts, pastDue: a.pastDue, more: a.more };
    }
    case 'fallbackEnd':
      if (!isInt(a.loanId, 0, Number.MAX_SAFE_INTEGER) || !isInt(a.endAt, 1, 2 ** 40)) return null;
      if (!(FALLBACK_ROLES as readonly unknown[]).includes(a.role)) return null;
      if (!(FALLBACK_STAGES as readonly unknown[]).includes(a.stage)) return null;
      return { kind: 'fallbackEnd', loanId: a.loanId, role: a.role as FallbackRole, stage: a.stage as FallbackStage, endAt: a.endAt };
    case 'automationNotRun':
      return parseAutomationNotRun(a);
    case 'lock':
      if (!(LOCK_OUTCOMES as readonly unknown[]).includes(a.outcome)) return null;
      if (a.outcome === 'refused') {
        if (typeof a.reason !== 'string' || !NAME.test(a.reason)) return null;
        return { kind: 'lock', outcome: 'refused', reason: a.reason };
      }
      return { kind: 'lock', outcome: a.outcome as LockOutcomeKind };
    case 'locked':
      if (a.by !== null && (typeof a.by !== 'string' || !ADDRESS.test(a.by))) return null;
      return { kind: 'locked', by: a.by === null ? null : (a.by as string).toLowerCase() };
    case 'replacement':
      if (typeof a.nominee !== 'string' || !ADDRESS.test(a.nominee)) return null;
      if (typeof a.by !== 'string' || !ADDRESS.test(a.by)) return null;
      return { kind: 'replacement', nominee: a.nominee.toLowerCase(), by: a.by.toLowerCase() };
    case 'gather':
      if (!isInt(a.loanId, 0, Number.MAX_SAFE_INTEGER) || !isInt(a.borrowingId, 0, Number.MAX_SAFE_INTEGER)) return null;
      if (typeof a.by !== 'string' || !ADDRESS.test(a.by)) return null;
      if (!isInt(a.effectiveAt, 1, 2 ** 40)) return null;
      return { kind: 'gather', loanId: a.loanId, borrowingId: a.borrowingId, by: a.by.toLowerCase(), effectiveAt: a.effectiveAt };
    case 'payout':
      if (typeof a.what !== 'string' || !PLAIN.test(a.what)) return null;
      if (typeof a.recipient !== 'string' || !ADDRESS.test(a.recipient)) return null;
      if (!isInt(a.releaseAt, 0, 2 ** 40)) return null;
      if (typeof a.code !== 'string' || !CODE.test(a.code)) return null;
      if (typeof a.lockHint !== 'boolean') return null;
      if (a.priceHeld !== undefined && a.priceHeld !== true) return null;
      return {
        kind: 'payout', what: a.what.replace(DOMAIN_DOT, '\u2024'), recipient: a.recipient.toLowerCase(), releaseAt: a.releaseAt, code: a.code, lockHint: a.lockHint,
        ...(a.priceHeld === true ? { priceHeld: true as const } : {}),
      };
    case 'payoutShort':
      if (typeof a.least !== 'string' || !PLAIN.test(a.least) || typeof a.arrives !== 'string' || !PLAIN.test(a.arrives)) return null;
      if (typeof a.recipient !== 'string' || !ADDRESS.test(a.recipient)) return null;
      return { kind: 'payoutShort', least: a.least.replace(DOMAIN_DOT, '\u2024'), arrives: a.arrives.replace(DOMAIN_DOT, '\u2024'), recipient: a.recipient.toLowerCase() };
    case 'change':
      return parseChange(a);
    case 'protectionStep':
      return parseProtectionStep(a);
    case 'changeReady': {
      if (!(CHANGE_READY_STEPS as readonly unknown[]).includes(a.step)) return null;
      const step = a.step as ChangeReadyStep;
      // A change about an address names it; a setting names none.
      const named = CHANGE_READY_NAMED.has(step);
      if (named ? typeof a.subject !== 'string' || !ADDRESS.test(a.subject) : a.subject !== null) return null;
      if (!isInt(a.lapsesAt, 1, 2 ** 40) || typeof a.lockHint !== 'boolean') return null;
      return { kind: 'changeReady', step, subject: named ? (a.subject as string).toLowerCase() : null, lapsesAt: a.lapsesAt, lockHint: a.lockHint };
    }
    case 'termsAnnounced':
      if (!isInt(a.version, 1, 2 ** 32 - 1) || !isInt(a.effectiveAt, 1, 2 ** 40)) return null;
      if (typeof a.offers !== 'boolean' || typeof a.autoLend !== 'boolean' || typeof a.instructions !== 'boolean' || typeof a.plans !== 'boolean') return null;
      // An announcement with nothing it affects is not an alert.
      if (!a.offers && !a.autoLend && !a.instructions && !a.plans) return null;
      return { kind: 'termsAnnounced', version: a.version, effectiveAt: a.effectiveAt, offers: a.offers, autoLend: a.autoLend, instructions: a.instructions, plans: a.plans };
    case 'outflow':
      return parseOutflow(a);
    case 'delegation': {
      const addr = (v: unknown) => v === null || (typeof v === 'string' && ADDRESS.test(v));
      if (!addr(a.delegate) || !addr(a.previous)) return null;
      const delegate = a.delegate === null ? null : (a.delegate as string).toLowerCase();
      const previous = a.previous === null ? null : (a.previous as string).toLowerCase();
      // No change is not an alert.
      if (delegate === previous) return null;
      return { kind: 'delegation', delegate, previous };
    }
    case 'vaultCode':
      return parseVaultCode(a);
    case 'watchedLoan': {
      const event = parseWatchEvent(a.event);
      if (!isInt(a.loanId, 1, Number.MAX_SAFE_INTEGER) || !event) return null;
      return { kind: 'watchedLoan', loanId: a.loanId, event };
    }
    default:
      return null;
  }
}

/** A vault code alert. Every pairing it cannot state honestly is refused: a
 *  reminder is only about a new current version, and the guardian's
 *  withdrawal has only its own notice. */
function parseVaultCode(a: Record<string, unknown>): TelegramAlert | null {
  if (!(VAULT_CODE_NOTICES as readonly unknown[]).includes(a.notice)) return null;
  if (!(VAULT_CODE_CHANGES as readonly unknown[]).includes(a.change)) return null;
  const notice = a.notice as VaultCodeNotice;
  const change = a.change as VaultCodeChange;
  if ((change === 'guardian') !== (notice === 'revoked')) return null;
  if (notice === 'reminder' && change !== 'current') return null;
  const MAX = 2 ** 32 - 1;
  if (!isInt(a.version, 1, MAX) || !isInt(a.next, 0, MAX) || !isInt(a.runs, 0, MAX) || !(a.pinned === null || isInt(a.pinned, 0, MAX))) return null;
  if (!isInt(a.effectiveAt, 1, 2 ** 40)) return null;
  if (a.pinPending !== null && typeof a.pinPending !== 'boolean') return null;
  if (a.pinDelay !== null && !isInt(a.pinDelay, 0, 2 ** 40)) return null;
  // A new current version is what the vault runs next.
  if (change === 'current' && a.next !== a.version) return null;
  return { kind: 'vaultCode', notice, change, version: a.version, next: a.next, runs: a.runs, pinned: a.pinned as number | null, pinPending: a.pinPending as boolean | null, pinDelay: a.pinDelay as number | null, effectiveAt: a.effectiveAt };
}

/** A vault outflow alert: one to {@link OUTFLOW_ITEMS_MAX} movements. */
function parseOutflow(a: Record<string, unknown>): TelegramAlert | null {
  if (typeof a.txHash !== 'string' || !TX_HASH.test(a.txHash)) return null;
  if (!isInt(a.more, 0, 10_000)) return null;
  if (!isInt(a.at, 1, 253_402_300_799)) return null;
  if (!Array.isArray(a.items) || a.items.length === 0 || a.items.length > OUTFLOW_ITEMS_MAX) return null;
  const items: OutflowItem[] = [];
  for (const raw of a.items as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return null;
    const i = raw as Record<string, unknown>;
    if (typeof i.what !== 'string' || !PLAIN.test(i.what)) return null;
    if (typeof i.to !== 'string' || !ADDRESS.test(i.to)) return null;
    if (!(OUTFLOW_ROUTES as readonly unknown[]).includes(i.route)) return null;
    if (typeof i.className !== 'string' || !NAME.test(i.className)) return null;
    if (!isInt(i.ref, 0, Number.MAX_SAFE_INTEGER)) return null;
    if (i.byAllowance !== undefined && typeof i.byAllowance !== 'boolean') return null;
    items.push({
      what: i.what.replace(DOMAIN_DOT, '\u2024'),
      to: i.to.toLowerCase(),
      ...(i.byAllowance ? { byAllowance: true } : {}),
      route: i.route as OutflowRoute,
      className: i.className,
      ref: i.ref,
    });
  }
  return { kind: 'outflow', txHash: a.txHash.toLowerCase(), at: a.at, items, more: a.more };
}

/** What a payout moves, as the chat states it (#4890). */
export interface StepPayoutFigures {
  /** The amount the event records: the whole row queued, or the part paid now. */
  amount: string | null;
  /** What the recipient measurably received. */
  received: string | null;
  /** What stays queued after a part release. */
  remaining: string | null;
}

const PAYOUT_STEPS: readonly ProtectionStepKind[] = ['payout', 'payoutPart'];

/** An exit loosening's settings: absent (null) on every other step and on a
 *  cancel; each figure well formed or null; undefined when malformed. */
function parseStepExit(step: ProtectionStepKind, phase: ProtectionPhase, v: unknown): ProtectionExitSettings | null | undefined {
  if (v === null || v === undefined) return null;
  if (step !== 'exitLoosen' || phase === 'cancelled' || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const int = (x: unknown, max: number): number | null | undefined =>
    x === null || x === undefined ? null : isInt(x, 0, max) ? (x as number) : undefined;
  const dec = (x: unknown): string | null | undefined =>
    x === null || x === undefined ? null : typeof x === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(x) ? x : undefined;
  const form = int(o.form, 255);
  const toleranceBps = int(o.toleranceBps, 65535);
  const levelHf = dec(o.levelHf);
  const targetHf = dec(o.targetHf);
  const fast = o.actInFastMarket;
  const actInFastMarket = fast === null || fast === undefined ? null : typeof fast === 'boolean' ? fast : undefined;
  if (form === undefined || toleranceBps === undefined || levelHf === undefined || targetHf === undefined || actInFastMarket === undefined) {
    return undefined;
  }
  return { form, levelHf, targetHf, toleranceBps, actInFastMarket };
}

/** A step's payout figures: absent (null) on every step but a payout, and
 *  each figure a plain field or null; undefined when malformed. */
function parseStepPayout(step: ProtectionStepKind, v: unknown): StepPayoutFigures | null | undefined {
  if (v === null || v === undefined) return null;
  if (!PAYOUT_STEPS.includes(step) || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const fig = (x: unknown): string | null | undefined =>
    x === null || x === undefined ? null : typeof x === 'string' && PLAIN.test(x) ? x.replace(DOMAIN_DOT, '\u2024') : undefined;
  const amount = fig(o.amount);
  const received = fig(o.received);
  const remaining = fig(o.remaining);
  if (amount === undefined || received === undefined || remaining === undefined) return undefined;
  return { amount, received, remaining };
}

/** A protection step: a known kind and phase, addresses that are addresses,
 *  and a time only on a requested step. */
function parseProtectionStep(a: Record<string, unknown>): TelegramAlert | null {
  if (!(PROTECTION_STEP_KINDS as readonly unknown[]).includes(a.step)) return null;
  if (!(PROTECTION_PHASES as readonly unknown[]).includes(a.phase)) return null;
  if (typeof a.lockHint !== 'boolean') return null;
  const addr = (v: unknown): string | null | undefined =>
    v === null ? null : typeof v === 'string' && ADDRESS.test(v) ? v.toLowerCase() : undefined;
  const subject = addr(a.subject);
  const by = addr(a.by);
  // Absent reads as none, as `payout` does.
  const other = addr(a.other ?? null);
  if (subject === undefined || by === undefined || other === undefined) return null;
  const rawRef = a.ref ?? null;
  if (rawRef !== null && (typeof rawRef !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(rawRef))) return null;
  const ref = rawRef as string | null;
  const phase = a.phase as ProtectionPhase;
  if (a.effectiveAt !== null && !(phase === 'requested' && isInt(a.effectiveAt, 1, 2 ** 40))) return null;
  const payout = parseStepPayout(a.step as ProtectionStepKind, a.payout);
  if (payout === undefined) return null;
  const exit = parseStepExit(a.step as ProtectionStepKind, phase, a.exit);
  if (exit === undefined) return null;
  // A later time: absent reads as none; present, it must be one the rule reads.
  const until = a.until === null || a.until === undefined ? null : protectionStepUntil(a.until);
  if (until === null && a.until !== null && a.until !== undefined) return null;
  // The figure: a decimal the one rule can read for this kind, or none.
  const rawValue = a.value ?? null;
  const rawAmount = a.amount ?? null;
  if (rawValue !== null && (typeof rawValue !== 'string' || rawValue.length > 78)) return null;
  const value = rawValue as string | null;
  const figure = value === null ? null : protectionStepFigure({ kind: a.step as string, value, subject, ref });
  if (value !== null && figure === null) return null;
  // A formatted amount only beside a Ready top-up's amount figure.
  if (rawAmount !== null && (figure?.kind !== 'amount' || typeof rawAmount !== 'string' || !PLAIN.test(rawAmount))) return null;
  const amount = rawAmount === null ? null : (rawAmount as string).replace(DOMAIN_DOT, '\u2024');
  return {
    kind: 'protectionStep',
    payout,
    exit,
    until,
    value,
    amount,
    other,
    ref,
    step: a.step as ProtectionStepKind,
    phase,
    subject,
    by,
    effectiveAt: a.effectiveAt as number | null,
    lockHint: a.lockHint,
  };
}

/** A delayed change: each field present exactly where its change carries it. */
function parseChange(a: Record<string, unknown>): TelegramAlert | null {
  if (!(CHANGE_KINDS as readonly unknown[]).includes(a.change)) return null;
  const change = a.change as ChangeKind;
  if (!isInt(a.effectiveAt, 1, 2 ** 40) || typeof a.lockHint !== 'boolean') return null;
  if (a.by !== null && (typeof a.by !== 'string' || !ADDRESS.test(a.by))) return null;
  let subject: string | null = null;
  if (SUBJECT_CHANGES.includes(change)) {
    if (typeof a.subject !== 'string' || !ADDRESS.test(a.subject)) return null;
    subject = a.subject.toLowerCase();
  } else if (a.subject !== null) return null;
  let value: number | null = null;
  if (VALUE_CHANGES.includes(change)) {
    const min = change === 'delayLower' || change === 'claimSetting' ? 1 : 0;
    const max = change === 'exitLoosen' ? Number.MAX_SAFE_INTEGER : 2 ** 32 - 1;
    if (!isInt(a.value, min, max)) return null;
    value = a.value;
  } else if (a.value !== null) return null;
  let what: string | null = null;
  if (change === 'readyTopUp') {
    if (typeof a.what !== 'string' || !PLAIN.test(a.what)) return null;
    what = a.what.replace(DOMAIN_DOT, '\u2024');
  } else if (a.what !== null) return null;
  return {
    kind: 'change',
    change,
    subject,
    value,
    what,
    by: a.by === null ? null : (a.by as string).toLowerCase(),
    effectiveAt: a.effectiveAt,
    lockHint: a.lockHint,
  };
}

function parseAutomationNotRun(a: Record<string, unknown>): TelegramAlert | null {
  if (!isInt(a.loanId, 0, Number.MAX_SAFE_INTEGER)) return null;
  if (!(DUE_NOTICE_STAGES as readonly unknown[]).includes(a.stage)) return null;
  if (!isInt(a.dueAt, 1, 2 ** 40) || !isInt(a.graceEndAt, 1, 2 ** 40) || a.graceEndAt < a.dueAt) return null;
  if (!Array.isArray(a.steps) || a.steps.length === 0 || a.steps.length > AUTO_STEPS.length) return null;
  const steps: PendingAutoStep[] = [];
  for (const raw of a.steps as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return null;
    const k = raw as Record<string, unknown>;
    if (!(AUTO_STEPS as readonly unknown[]).includes(k.step)) return null;
    if (!(AUTO_STEP_REASONS as readonly unknown[]).includes(k.reason)) return null;
    if (steps.some((x) => x.step === k.step)) return null;
    steps.push({ step: k.step as AutoStep, reason: k.reason as AutoStepReason });
  }
  return { kind: 'automationNotRun', loanId: a.loanId, stage: a.stage as DueNoticeStage, dueAt: a.dueAt, graceEndAt: a.graceEndAt as number, steps };
}

/** What the agent fills in that the keeper does not choose. */
export interface RenderContext {
  locale: string | null | undefined;
  /** A chain's display name ("Base Sepolia"); the id when unknown. */
  chainName: string;
  /** The app's own origin, from the agent's configuration. */
  appOrigin: string;
}

/** A rendered message: its text (the chat message and the Push body), its
 *  Push title, and its one view link (#4889), which the text carries where it
 *  links at all and which a Push notification opens. */
export interface RenderedAlert {
  text: string;
  title: string;
  link: string;
}

/** The one page each alert kind links (#4889 rule 2): a page path the
 *  renderer chose, never event text. */
export function alertLinkPath(m: AddressedAlert): string {
  const a = m.alert;
  switch (a.kind) {
    case 'hf':
    case 'preGrace':
    case 'fallbackEnd':
    case 'automationNotRun':
    case 'watchedLoan':
      return `/loans/${a.loanId}`;
    case 'preGraceBorrowing':
      return `/loans/${earliestPart(a.parts).loanId}`;
    case 'termsAnnounced':
      return '/';
    case 'outflow':
      return '/vault';
    case 'vaultCode':
      return '/vault#vault-code';
    case 'delegation':
    case 'lock':
    case 'locked':
    case 'replacement':
    case 'gather':
    case 'payout':
    case 'payoutShort':
    case 'change':
    case 'protectionStep':
    case 'changeReady':
      return '/vault/protection';
  }
}

/** The text, the Push title and the one view link of a message. */
export function renderTelegramAlert(m: AddressedAlert, ctx: RenderContext): RenderedAlert {
  const body = renderBody(m, ctx);
  const late = m.happenedAt === undefined ? '' : `${protectedCopy(ctx.locale).late(utc(m.happenedAt).replace(' UTC', ''))}\n`;
  return { ...body, text: `${late}${body.text}`, link: appLink(ctx.appOrigin, alertLinkPath(m)) };
}

/** A Push notification: its title, its body and its one link. */
export interface RenderedPush {
  title: string;
  body: string;
  /** The view link on the app origin, or null when the configured origin
   *  cannot be linked ({@link appLink} then gives a bare path, which a Push
   *  button cannot open). */
  link: string | null;
}

/**
 * #4889 — the one way a Push notification is written, so every rail sends
 * the same rules as the chat. The body is the chat text, except for the
 * owner's vault alerts (outflow, vault code, delegation), whose full text
 * lists every movement or version: their Push body is a short pointer to the
 * page the link opens, written here once rather than by each sender.
 *
 * A Push notification cannot be answered, so it never offers a reply of LOCK:
 * an alert that carries that hint for the chat is rendered here without it,
 * and says to lock the vault in the app instead.
 */
export function renderPushAlert(alert: AddressedAlert, ctx: RenderContext): RenderedPush {
  const m = withoutReplyHint(alert);
  const r = renderTelegramAlert(m, ctx);
  const link = /^https?:\/\//.test(r.link) ? r.link : null;
  const network = ctx.chainName;
  switch (m.alert.kind) {
    case 'outflow':
      return { title: r.title, body: `Movements out of your vault on ${network}, in one transaction. Open your vault to see them.`, link };
    case 'vaultCode':
      return { title: r.title, body: `A change to the vault code on ${network} that concerns your vault. Open your vault to see its version and what changes.`, link };
    case 'delegation':
      return { title: r.title, body: `Your wallet's EIP-7702 delegation changed on ${network}. Open Vault protection to see what that means.`, link };
    default:
      return { title: r.title, body: r.text, link };
  }
}

/** `m` with no hint to answer the message itself. Keyed on the field, so an
 *  alert kind that gains the hint is covered without a change here. */
function withoutReplyHint(m: AddressedAlert): AddressedAlert {
  return 'lockHint' in m.alert ? { ...m, alert: { ...m.alert, lockHint: false } } : m;
}

function renderBody(m: AddressedAlert, ctx: RenderContext): { text: string; title: string } {
  const a = m.alert;
  const copy = protectedCopy(ctx.locale);
  const w = shortAddress(m.wallet);
  const c = m.chainId;
  switch (a.kind) {
    case 'hf':
      return {
        text: formatAlert(a.band, ctx.locale, { chainName: ctx.chainName, loanId: a.loanId, hf: a.hf, onePriceSource: a.onePriceSource, frontendOrigin: ctx.appOrigin }),
        title: pushTitle(a.band, ctx.locale),
      };
    case 'preGrace':
      return { text: formatPreGraceWarning(ctx.chainName, a.loanId, a.hoursToEnd, ctx.appOrigin), title: 'Auto-refinance: no match found yet' };
    case 'automationNotRun':
      return { text: formatAutomationNotRun(ctx.chainName, a, ctx.appOrigin), title: automationNotRunTitle(a.stage) };
    case 'preGraceBorrowing':
      return {
        text: formatPreGraceBorrowingWarning(ctx.chainName, a.borrowingId, a.parts, a.pastDue, a.more, ctx.appOrigin),
        title: PRE_GRACE_BORROWING_TITLE,
      };
    case 'watchedLoan':
      return {
        text: watchAlertText({ event: a.event, chainName: ctx.chainName, loanId: a.loanId, link: appLink(ctx.appOrigin, alertLinkPath(m)) }),
        title: WATCH_ALERT_TITLE,
      };
    case 'fallbackEnd':
      return {
        text: formatFallbackEndNotice(ctx.chainName, a.loanId, a.role, a.stage, a.endAt, ctx.appOrigin),
        title: fallbackEndTitle(a.stage),
      };
    case 'lock': {
      const text =
        a.outcome === 'locked'
          ? copy.lockDone(w, c)
          : a.outcome === 'locked-again'
            ? copy.lockAgain(w, c)
            : a.outcome === 'already-locked'
              ? copy.lockAlready(w, c)
              : a.outcome === 'no-vault'
                ? copy.lockNoVault(w, c)
                : a.outcome === 'not-allowed'
                  ? copy.lockNotAllowed(w, c)
                  : a.outcome === 'expired'
                    ? copy.lockExpired(w, c)
                    : copy.lockRefused(w, c, a.reason ?? 'unknown');
      return { text, title: copy.pushTitle };
    }
    case 'locked':
      return {
        text: a.by === null || a.by === m.wallet || a.by === m.to ? copy.alertLockedByOwner(w, c) : copy.alertLockedBy(w, c, a.by),
        title: copy.pushTitle,
      };
    case 'replacement':
      return { text: copy.alertReplacement(w, c, a.nominee, a.by), title: copy.pushTitle };
    case 'gather': {
      const when = new Date(a.effectiveAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
      return { text: copy.alertGather(w, c, a.loanId, a.borrowingId, a.by, when), title: copy.pushTitle };
    }
    case 'payout': {
      const when = new Date(a.releaseAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const held = a.priceHeld === true ? ` ${copy.payoutPriceHeld}` : '';
      return { text: copy.alertPayout(w, c, a.what, a.recipient, when, a.code, a.lockHint) + held, title: copy.pushTitle };
    }
    case 'payoutShort':
      return { text: copy.alertPayoutShort(w, c, a.least, a.arrives, a.recipient), title: copy.pushTitle };
    case 'change': {
      const when = new Date(a.effectiveAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const what = copy.change(a.change, { subject: a.subject, value: a.value, what: a.what });
      return { text: copy.alertChange(w, c, what, a.by, when, a.lockHint), title: copy.pushTitle };
    }
    case 'protectionStep': {
      const sc = protectionStepCopy(ctx.locale);
      const text =
        stepSentence(sc, w, c, a.step, a.phase, a.effectiveAt) +
        // The addresses the step names, each by what it is (one rule).
        protectionStepAddresses({ kind: a.step, subject: a.subject, other: a.other })
          .map(({ role, address }) => sc[role](address))
          .join('') +
        figureText(sc, ctx.locale, a) +
        exitText(sc, a) +
        (a.until === null ? '' : sc.until[a.until.label](new Date(a.until.at * 1000).toISOString().slice(0, 16).replace('T', ' '))) +
        payoutText(sc, a.step, a.phase, a.payout) +
        (a.by === null ? '' : sc.by(a.by)) +
        (a.lockHint ? sc.notYouLock : sc.notYou);
      return { text, title: copy.pushTitle };
    }
    case 'changeReady': {
      const sc = protectionStepCopy(ctx.locale);
      const until = new Date(a.lapsesAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const say = a.step === 'replacement' ? sc.readyNewOwner : sc.ready;
      const text =
        say(w, c, sc.what[a.step], until) +
        protectionStepAddresses({ kind: a.step, subject: a.subject, other: null })
          .map(({ role, address }) => sc[role](address))
          .join('') +
        (a.lockHint ? sc.notYouLock : sc.notYou);
      return { text, title: copy.pushTitle };
    }
    case 'termsAnnounced':
      return { text: formatTermsAnnounced(ctx.chainName, a, ctx.appOrigin), title: 'New Terms of use announced' };
    case 'outflow':
      return { text: formatVaultOutflow(ctx.chainName, m.wallet, a, ctx.appOrigin), title: 'Money left your vault' };
    case 'delegation':
      return { text: formatDelegationChange(ctx.chainName, m.wallet, a, ctx.appOrigin), title: 'Your wallet\u2019s delegation changed' };
    case 'vaultCode':
      return { text: formatVaultCode(ctx.chainName, m.wallet, a, ctx.appOrigin), title: vaultCodeTitle(a) };
  }
}

/**
 * The step's own figure (#4890), read by the classifier's one rule, so the
 * chat states it as the bell does: a duration in words with what it is, the
 * meaning of a 0 that is not a span (no expiry; the payout delay applies), a
 * Ready top-up's amount, or the borrowing or payout the step names.
 */
function figureText(
  sc: StepCopy,
  locale: string | null | undefined,
  a: Extract<TelegramAlert, { kind: 'protectionStep' }>,
): string {
  const f = a.value === null ? null : protectionStepFigure({ kind: a.step, value: a.value, subject: a.subject, ref: a.ref });
  if (f === null) return '';
  switch (f.kind) {
    case 'span': {
      const d = durationWords(locale, f.seconds);
      return f.label === 'idle' ? sc.idlePeriod(d) : f.label === 'claimWait' ? sc.claimWait(d) : sc.delay(d);
    }
    case 'noExpiry':
      return sc.idleNoExpiry;
    case 'payoutDelayApplies':
      return sc.payoutDelayApplies;
    case 'amount':
      return a.amount === null ? sc.amountNotStated(f.asset) : sc.amount(a.amount);
    case 'borrowing':
      return sc.borrowing(f.id);
    case 'payout':
      return sc.payoutRef(f.id);
    case 'gather':
      return sc.borrowing(f.borrowing) + (f.loan === null ? '' : sc.loan(f.loan));
    case 'riskLevel':
      return sc.riskLevel(String(f.level));
    case 'role':
      return f.role === null ? sc.roleUnknown(String(f.code)) : sc.roleName[f.role];
  }
}

/**
 * An exit loosening's settings (#4890), read by the classifier's one rule, as
 * the bell states them: the form (and the level a reduce restores), the level
 * it runs at, the price tolerance and the fast-market choice. A cancel names
 * none; a loosening without them says the record does not state them.
 */
function exitText(sc: StepCopy, a: Extract<TelegramAlert, { kind: 'protectionStep' }>): string {
  if (a.step !== 'exitLoosen' || a.phase === 'cancelled') return '';
  const e = protectionExitTerms(a.exit);
  if (e === null) return sc.exitNotStated;
  const parts =
    (e.form === 'close'
      ? sc.exitClose
      : e.form === 'reduce'
        ? e.targetHf === null
          ? sc.exitReduceNoTarget
          : sc.exitReduce(e.targetHf)
        : e.formCode === null
          ? ''
          : sc.exitFormUnknown(String(e.formCode))) +
    (e.levelHf === null ? '' : sc.exitLevel(e.levelHf)) +
    (e.tolerancePercent === null ? '' : sc.exitTolerance(e.tolerancePercent)) +
    (e.fastMarket === null ? '' : e.fastMarket ? sc.exitFastOn : sc.exitFastOff);
  return parts === '' ? sc.exitNotStated : parts;
}

/**
 * What a payout step says it moves (#4890). A cancel names no amount, and its
 * asset stays in the vault; a payout without a figure says the record does
 * not state one, rather than leaving the reader to assume it.
 */
function payoutText(sc: StepCopy, step: ProtectionStepKind, phase: ProtectionPhase, p: StepPayoutFigures | null): string {
  if (!PAYOUT_STEPS.includes(step)) return '';
  if (p === null) return phase === 'cancelled' ? sc.payoutCancelled : sc.payoutNotStated;
  const parts =
    (p.amount === null ? '' : sc.payoutAmount(p.amount)) +
    (p.received === null ? '' : sc.payoutReceived(p.received)) +
    (p.remaining === null ? '' : sc.payoutRemaining(p.remaining));
  return parts === '' ? sc.payoutNotStated : parts;
}

/** The Push title of a vault code alert. */
export function vaultCodeTitle(a: VaultCodeAlert): string {
  switch (a.notice) {
    case 'proposed':
      return a.change === 'current' ? 'New vault code proposed' : 'Your vault\u2019s code version may be withdrawn';
    case 'reminder':
      return 'Vault code change in about 48 hours';
    case 'withdrawn':
      return 'Vault code proposal withdrawn';
    case 'revoked':
      return 'Your vault\u2019s code version was withdrawn';
  }
}

/** How long, in words, for a pin delay. */
function span(seconds: number): string {
  if (seconds % 86_400 === 0) return seconds === 86_400 ? '1 day' : `${seconds / 86_400} days`;
  if (seconds % 3_600 === 0) return seconds === 3_600 ? '1 hour' : `${seconds / 3_600} hours`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/** The step that keeps the version a vault runs, and whether it can still
 *  land before the change: a request applies only after the vault's own pin
 *  delay, so it keeps the version only if made that long before the change
 *  can take effect. The message states the latest time, never that the step
 *  is enough. */
function keepStep(a: VaultCodeAlert, page: string): string {
  const how = `To stay on the version your vault runs now, open the vault code section of your vault page and choose to keep it (one signature). ${page}`;
  if (a.pinDelay === null) {
    return (
      `${how}\nThe request applies after your vault's own pin delay, which could not be read, so whether it applies before ${utc(a.effectiveAt)} is unknown. ` +
      `If it applies later, your vault may run ${ver(a.version)} until it does.`
    );
  }
  if (a.pinDelay === 0) return `${how}\nYour vault has no pin delay, so the request applies at once.`;
  return (
    `${how}\nYour vault's pin delay is ${span(a.pinDelay)}, so the request applies ${span(a.pinDelay)} after you make it. ` +
    `It keeps the version only if made by ${utc(a.effectiveAt - a.pinDelay)}; made later, your vault may run ${ver(a.version)} until the request applies.`
  );
}

const utc = (at: number) => `${new Date(at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const ver = (id: number) => `version ${id}`;

/**
 * #3422 — a change to the platform's vault code, and what it means for this
 * owner's vault. Every vault runs the platform's current version unless its
 * owner set it to stay on one (a pin); a change is proposed first, waits the
 * registry's delay and can be withdrawn before it applies; a vault set to stay
 * on a withdrawn version runs the current one. Facts only: what changes,
 * when, what the vault runs now, and where the owner can keep the version it
 * runs (a request that waits the vault's own pin delay). A figure the pass
 * could not read is said to be unknown, never guessed. English only for now,
 * like the other owner alerts.
 */
export function formatVaultCode(chainName: string, wallet: string, a: VaultCodeAlert, frontendOrigin: string): string {
  const page = appLink(frontendOrigin, '/vault#vault-code');
  const runsNow = a.runs > 0 ? `Your vault runs ${ver(a.runs)} now.` : `The version your vault runs now could not be read.`;
  const keep = keepStep(a, page);
  const lines: string[] = [];
  switch (a.notice) {
    case 'proposed':
      if (a.change === 'current') {
        lines.push(`\u{1F9E9} New vault code proposed on ${chainName}`, ``, `Vault of ${wallet}`, ``);
        lines.push(
          `${ver(a.version)} of the vault code is proposed to become the current version, which every vault not set to stay on a version runs. ` +
            `It can take effect from ${utc(a.effectiveAt)} and can still be withdrawn before then.`,
        );
        lines.push(``, runsNow);
        if (a.runs > 0 && a.runs === a.version) {
          lines.push(`That is the proposed version, so nothing changes for your vault.`);
        } else if (a.pinPending === true) {
          // A waiting pin change decides it, and may apply before or after.
          lines.push(
            `A change to the version your vault stays on is waiting, so which version it runs once this takes effect depends on that change. ` +
              `Your vault page shows it: ${page}`,
          );
        } else if (a.pinned === null || a.pinPending === null) {
          // Unread pin: the outcome is not asserted either way.
          lines.push(
            `Whether your vault is set to stay on a version, or has a change to that waiting, could not be read, so whether this change reaches it is unknown. ` +
              `If it is not set to stay on one, it runs ${ver(a.version)} once the change takes effect.`,
            ``,
            keep,
          );
        } else if (a.pinned > 0 && a.runs === a.pinned) {
          lines.push(`It is set to stay on ${ver(a.pinned)}, so this change does not reach it unless you choose to update. ${page}`);
        } else if (a.pinned > 0 && a.runs === 0) {
          // Pinned, but what it runs could not be read: a vault set to stay on
          // a withdrawn version runs the current one, so this is not asserted.
          lines.push(
            `It is set to stay on ${ver(a.pinned)}, so this change does not reach it while that version is not withdrawn. ` +
              `Your vault page shows which version it runs: ${page}`,
          );
        } else {
          lines.push(`If you do nothing, it runs ${ver(a.version)} once the change takes effect.`, ``, keep);
        }
      } else {
        lines.push(`\u26A0\uFE0F Vault code withdrawal proposed on ${chainName}`, ``, `Vault of ${wallet}`, ``);
        lines.push(
          `${ver(a.version)} of the vault code, which your vault runs now, is proposed to be withdrawn. ` +
            `It can take effect from ${utc(a.effectiveAt)} and can still be cancelled before then.`,
        );
        lines.push(
          ``,
          a.next > 0
            ? `Once it takes effect, your vault runs ${ver(a.next)}, the platform's current version.`
            : `Once it takes effect, your vault runs the platform's current version (which one could not be read).`,
          `Your vault page shows its version: ${page}`,
        );
      }
      break;
    case 'reminder':
      lines.push(`\u23F0 Vault code change in about 48 hours on ${chainName}`, ``, `Vault of ${wallet}`, ``);
      lines.push(
        `${ver(a.version)} of the vault code can become the current version from ${utc(a.effectiveAt)}. ` +
          `Your account is protected, and your vault is not set to stay on a version and has no pin change waiting, so it will run ${ver(a.version)}.`,
      );
      lines.push(``, runsNow, ``, keep);
      break;
    case 'withdrawn': {
      const ended = `no longer stands: it was cancelled, or ended by the guardian's emergency withdrawal of a version`;
      lines.push(`\u2705 Vault code proposal withdrawn on ${chainName}`, ``, `Vault of ${wallet}`, ``);
      lines.push(
        a.change === 'current'
          ? `The proposal to make ${ver(a.version)} the current vault code ${ended}. Nothing changes for your vault from it.`
          : `The proposal to withdraw ${ver(a.version)} of the vault code ${ended}. Nothing changes for your vault from it.`,
        `Your vault page: ${page}`,
      );
      break;
    }
    case 'revoked':
      lines.push(`\u26A0\uFE0F Vault code version withdrawn on ${chainName}`, ``, `Vault of ${wallet}`, ``);
      lines.push(
        `The guardian withdrew ${ver(a.version)} of the vault code at once, at ${utc(a.effectiveAt)}: an emergency step, taken only while the platform is paused.`,
        a.next > 0
          ? `Your vault ran that version. It now runs ${ver(a.next)}.`
          : `Your vault ran that version. Which version it runs now could not be read.`,
        ``,
        `Your vault page shows its version: ${page}`,
      );
      break;
  }
  return lines.join('\n');
}

/** Where a movement went, in words, by its group. */
const OUTFLOW_ROUTE_WORDS: Record<OutflowRoute, string> = {
  wallet: 'to a wallet',
  loanParty: 'to the other side of a loan or offer',
  fee: 'as a fee or share',
  sale: 'into a sale or liquidation',
  platform: 'within the platform',
};

/**
 * #3434 — the movements out of an owner's vault in one transaction, as the
 * chain recorded them: when, what, where to, of what kind and for which loan or
 * offer, and the transaction. Facts only: it says nothing about whether a
 * movement was expected, and where to look. English only for now, like the
 * pre-grace warning.
 */
export function formatVaultOutflow(
  chainName: string,
  wallet: string,
  a: { txHash: string; at: number; items: readonly OutflowItem[]; more: number },
  frontendOrigin: string,
): string {
  const link = appLink(frontendOrigin, '/vault');
  const lines = [`\u{1F4E4} Money left your vault on ${chainName}`, ``, `Vault of ${wallet}`, `Moved at ${utc(a.at)}`];
  for (const i of a.items) {
    const ref = i.ref > 0 ? `, for #${i.ref}` : '';
    lines.push(
      i.byAllowance
        ? `\u2022 ${i.what} taken through a one-transaction allowance by ${i.to}, for a sale; where it was sent is not recorded with the allowance (${i.className}${ref})`
        : `\u2022 ${i.what} ${OUTFLOW_ROUTE_WORDS[i.route]}, ${i.to} (${i.className}${ref})`,
    );
  }
  if (a.more > 0) lines.push(`\u2022 and ${a.more} more in the same transaction`);
  lines.push(
    ``,
    `Transaction ${a.txHash}`,
    ``,
    `Your vault and its activity: ${link}`,
    `If you did not expect this, the emergency lock is on the Vault protection page, reached from your vault page.`,
  );
  return lines.join('\n');
}

/**
 * #3434 — the wallet's EIP-7702 delegation changed. A delegated wallet runs
 * the delegated contract's code for every call to it, so that code can take
 * any step the wallet can, including every step on its vault. Facts only:
 * the contract it is delegated to, the one before, and what that means.
 * English only for now.
 */
export function formatDelegationChange(
  chainName: string,
  wallet: string,
  a: { delegate: string | null; previous: string | null },
  frontendOrigin: string,
): string {
  const link = appLink(frontendOrigin, '/vault/protection');
  const head =
    a.delegate === null
      ? `Your wallet ${wallet} on ${chainName} no longer has an EIP-7702 delegation. It was delegated to ${a.previous}.`
      : a.previous === null
        ? `Your wallet ${wallet} on ${chainName} is now delegated to the contract ${a.delegate} (an EIP-7702 delegation).`
        : `Your wallet ${wallet} on ${chainName} is now delegated to the contract ${a.delegate} (an EIP-7702 delegation). It was delegated to ${a.previous}.`;
  const lines = [`\u26A0\uFE0F Wallet delegation changed`, ``, head];
  if (a.delegate !== null) {
    lines.push(
      ``,
      `While it is delegated, that contract's code runs for your wallet: it can take any step your wallet can, including every step on your vault. Vaipakam never asks you to sign a delegation.`,
    );
  }
  lines.push(``, `If you did not sign this, the Vault protection page has the emergency lock: ${link}`);
  return lines.join('\n');
}

/**
 * #3734 — the Terms announcement (TermsAcceptanceEnforcementDesign §5.2). It
 * states what changes on the date and what does not: offers and Auto-lend
 * stop filling until the wallet accepts; a loan set to extend or roll does
 * not start a new term and runs to its agreed end; a standing instruction
 * keeps running as set, but setting or changing one waits for acceptance and
 * switching one off is always open; nothing else about open loans changes. English only for now, like the
 * pre-grace warning.
 */
export function formatTermsAnnounced(
  chainName: string,
  a: { version: number; effectiveAt: number; offers: boolean; autoLend: boolean; instructions: boolean; plans: boolean },
  frontendOrigin: string,
): string {
  const link = appLink(frontendOrigin, '/');
  const when = new Date(a.effectiveAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const stops: string[] = [];
  if (a.offers) stops.push('• your open offers stop filling');
  if (a.autoLend) stops.push('• your Auto-lend stops filling');
  const lines = [
    `📜 New Terms of use on ${chainName}`,
    ``,
    `Version ${a.version} comes into force on ${when} UTC.`,
    `To keep your commitments working after that, open ${link} and accept it. Accepting is one small transaction from your wallet; the platform charges nothing for it.`,
  ];
  lines.push(``, `Until you accept, from that date:`, ...stops);
  if (a.plans) lines.push(`• a loan of yours set to extend or roll does not start a new term; it runs to its agreed end`);
  if (a.instructions) {
    lines.push(`• your standing instructions keep running as set, but you cannot set or change one until you accept; switching one off is always open`);
  }
  lines.push(``, `Nothing else about your open loans changes.`);
  return lines.join('\n');
}

/** The pre-grace warning (moved from the keeper's pre-grace watcher). English
 *  only for now, as it was. */
export function formatPreGraceWarning(chainName: string, loanId: number, hoursToEnd: number, frontendOrigin: string): string {
  const link = appLink(frontendOrigin, `/loans/${loanId}`);
  return [
    `⚠️ Auto-refinance pre-grace warning`,
    ``,
    `Your loan #${loanId} on ${chainName} enters its grace period in ~${hoursToEnd}h.`,
    `Auto-refinance is best-effort — if no compatible lender offer is matched before grace expires, your loan will default.`,
    ``,
    `What to do now:`,
    `• Open ${link} to review terms`,
    `• Tighten your refinance caps if the market has moved`,
    `• Or repay manually before grace ends to avoid liquidation`,
  ].join('\n');
}

/** #4425 — the Push title of an automatic-step notice. */
export function automationNotRunTitle(stage: DueNoticeStage): string {
  return stage === 'repaymentOpen' ? 'An automatic step has not run yet' : 'Loan due: no automatic step has run';
}

const AUTO_STEP_WORDS: Readonly<Record<AutoStep, string>> = {
  extend: 'Automatic extension',
  refinance: 'Automatic refinance',
  repay: 'Repayment from your payment reserve',
};

const AUTO_REASON_WORDS: Readonly<Record<AutoStepReason, string>> = {
  waiting: 'nothing the platform reports is holding it back; it is tried again every minute',
  unread: 'the reason could not be read just now',
  notRunning: "the platform's automation service is not running this step on this network now, so it is not being tried; you can still act yourself from the loan page",
  switchOff: 'automatic extensions are switched off on this network',
  lenderOff: 'the lender has not agreed to automatic extensions',
  unfunded: 'your payment reserve and other free balance do not cover what an extension charges now',
  terms: 'a party has not accepted the current Terms of use',
  refused: 'the platform refuses the extension now; the loan page says why',
  noMatch: 'no lender offer has filled your refinance request yet',
  noRequest: 'you have set your limits but posted no refinance request, so no lender can take it',
  requestEnded: 'your refinance request is no longer open (it expired, was cancelled or its position moved), so no lender can take it',
  requestBlocked: 'your refinance request is open but cannot be accepted as things stand',
  tokenMoved: "the loan's borrower position moved",
  reserveEmpty: 'the payment reserve is empty',
  reserveShort: 'the payment reserve is short of the whole repayment',
  busy: 'a sale, offset, refinance or intent is live on the loan',
  priceUnread: 'a price the step needs could not be read',
  paused: 'the platform is paused',
  locked: 'your account is locked, was replaced or was recovered',
  collateralNotMoved: "the collateral has not yet moved to the holder's vault",
  attemptRefused: 'the last attempt was refused, so nothing moved',
  sanctioned: 'the owner is flagged by the sanctions screen',
  notCalm: 'the market is not calm',
  checkpointMissing: 'a price checkpoint the step needs is missing',
  collateralShort: 'even the whole collateral cannot cover it',
};

/** The reasons under which a step will not run until someone acts. */
const WILL_NOT_RUN: ReadonlySet<AutoStepReason> = new Set(['notRunning', 'noRequest', 'requestEnded']);

/** The words of an automatic-step notice (#4425): which steps have not run
 *  and why, what still can happen, and what the borrower can do by hand. No
 *  amount is named; the dates are the contract's and may still move. */
export function formatAutomationNotRun(
  chainName: string,
  a: { loanId: number; stage: DueNoticeStage; dueAt: number; graceEndAt: number; steps: readonly PendingAutoStep[] },
  frontendOrigin: string,
): string {
  const at = (t: number) => `${new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const lead =
    a.stage === 'repaymentOpen'
      ? `Loan #${a.loanId} on ${chainName} is due at ${at(a.dueAt)}, and an automatic step you set has not run yet.`
      : `Loan #${a.loanId} on ${chainName} reached its due date at ${at(a.dueAt)} and no automatic step has run, so it is in its grace period.`;
  // Every listed step off on this network: say none of them will run by itself,
  // never that it "may still run" (Codex #4449 r1), and claim nothing about
  // steps not listed: the standing repayment can still run in its window.
  // A refinance with no open request is the same: nothing can fill it.
  const noneTried = a.steps.every((x) => WILL_NOT_RUN.has(x.reason));
  const after = noneTried
    ? a.stage === 'repaymentOpen'
      ? `As things stand, none of these steps will run by itself. You can act yourself before the due date, or in the grace period with the late fee, until ${at(a.graceEndAt)}.`
      : `As things stand, none of these steps will run by itself. You can act yourself, with the late fee, until the grace period ends at ${at(a.graceEndAt)}. After that the loan can be defaulted.`
    : a.stage === 'repaymentOpen'
      ? `It may still run before the due date, or in the grace period with the late fee, until ${at(a.graceEndAt)}.`
      : `A step may still run, with the late fee, until the grace period ends at ${at(a.graceEndAt)}. After that the loan can be defaulted.`;
  return [
    `\u23F0 ${automationNotRunTitle(a.stage)}`,
    ``,
    lead,
    ``,
    ...a.steps.map((x) => `\u2022 ${AUTO_STEP_WORDS[x.step]}: ${AUTO_REASON_WORDS[x.reason]}.`),
    ``,
    after,
    `Paused time does not count, and a sequencer outage can move these dates later.`,
    `You can repay or act by hand at any time. View the loan: ${appLink(frontendOrigin, `/loans/${a.loanId}`)}`,
  ].join('\n');
}

/** A borrowing's parts, earliest first (the order the reminder lists them). */
function sortParts(parts: readonly PreGracePart[]): PreGracePart[] {
  return [...parts].sort((x, y) => x.hoursToEnd - y.hoursToEnd || x.loanId - y.loanId);
}

/** The part whose page a borrowing's reminder links: the earliest. */
function earliestPart(parts: readonly PreGracePart[]): PreGracePart {
  return sortParts(parts)[0];
}

/** The title of a borrowing's pre-grace reminder, also the Push title. */
export const PRE_GRACE_BORROWING_TITLE = 'Auto-refinance: no match found yet for your borrowing';

/** The pre-grace reminder for a borrowing (Raaj 2026-12-20): one message for
 *  the parts of one borrowing, sent when the earliest nears its due date. Each
 *  part keeps its own due date and its own grace period; the message says so
 *  and lists them earliest first. `pastDue` counts parts already past their
 *  due date, stated first as the more urgent; `more` counts the other parts it
 *  does not list. English only, as the single-loan warning is. */
export function formatPreGraceBorrowingWarning(
  chainName: string,
  borrowingId: number,
  parts: readonly PreGracePart[],
  pastDue: number,
  more: number,
  frontendOrigin: string,
): string {
  const sorted = sortParts(parts);
  // One view link (#4889 rule 2): the earliest part's page; the others are
  // listed by number.
  const link = appLink(frontendOrigin, sorted.length > 0 ? `/loans/${sorted[0].loanId}` : '/');
  const lines = [
    `⚠️ Auto-refinance pre-grace warning`,
    ``,
    `Borrowing #${borrowingId} on ${chainName}: ${sorted.length === 1 ? 'a part' : `${sorted.length} parts`} set to auto-refinance ${sorted.length === 1 ? 'has' : 'have'} no match yet.`,
    `Each part has its own due date and its own grace period:`,
    ...sorted.map((p) => `• Loan #${p.loanId}: enters its grace period in ~${p.hoursToEnd}h `),
  ];
  if (pastDue > 0) {
    lines.push(
      `${pastDue === 1 ? '1 other part of this borrowing is' : `${pastDue} other parts of this borrowing are`} already past ${pastDue === 1 ? 'its' : 'their'} due date: open your borrowings in the app to see ${pastDue === 1 ? 'it' : 'them'} and repay before the grace period ends.`,
    );
  }
  if (more > 0) {
    lines.push(`This borrowing has ${more} other ${more === 1 ? 'part' : 'parts'} not listed here (not set to auto-refinance, or not read this time).`);
  }
  lines.push(
    ``,
    `Auto-refinance is best-effort: a part with no compatible lender offer matched before its grace period ends will default.`,
    ``,
    `What to do now:`,
    `• Review each part's terms; the earliest: ${link}`,
    `• Tighten your refinance caps if the market has moved`,
    `• Or repay the parts by hand before their grace periods end`,
  );
  return lines.join('\n');
}

/** The title of a fallback-end notice (#3865), also the Push title. */
export function fallbackEndTitle(stage: FallbackStage): string {
  return stage === 'entered'
    ? 'Loan in fallback: an end date is set'
    : stage === 'week'
      ? 'Fallback loan ends in about a week'
      : 'Fallback loan ends in about a day';
}

/**
 * A notice to one holder of a loan left in the fallback state (#3865): the
 * collateral could not be sold through any route, so it waits in the
 * borrower's vault under the loan's lien, split three ways, until the date.
 * After the date anyone may finish the loan in kind. The notice names the
 * date as it stands when sent and says it can still move later (paused time
 * does not count, and a sequencer outage moves it), and it names no amount:
 * the split is the contract's record, not the keeper's. English only for now,
 * as the pre-grace warning is.
 */
export function formatFallbackEndNotice(
  chainName: string,
  loanId: number,
  role: FallbackRole,
  stage: FallbackStage,
  endAt: number,
  frontendOrigin: string,
): string {
  const link = appLink(frontendOrigin, `/loans/${loanId}`);
  const when = `${new Date(endAt * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const lead =
    stage === 'entered'
      ? `Loan #${loanId} on ${chainName} could not be sold through any route, so it is in the fallback state. Its collateral waits in the borrower's vault, split between the lender, the treasury and the borrower as the contract recorded it.`
      : `Loan #${loanId} on ${chainName} is still in the fallback state, and its end date is about ${stage === 'week' ? 'a week' : 'a day'} away.`;
  const before =
    role === 'lender'
      ? 'Until then you can claim your part yourself.'
      : 'Until then you can still cure the loan by repaying it or adding collateral.';
  const after =
    role === 'lender'
      ? 'After it, anyone may finish the loan in kind: the recorded split is applied as it stands, your part moves into your vault for your claim, and the loan becomes Defaulted. Nothing is sold.'
      : 'After it, anyone may finish the loan in kind: the recorded split is applied as it stands, your part stays in your vault as your claim, and the loan becomes Defaulted. Nothing is sold.';
  return [
    `\u23F3 ${fallbackEndTitle(stage)}`,
    ``,
    lead,
    ``,
    `End date: ${when}, as it stands now. Time the protocol is paused does not count, and a sequencer outage can move it later.`,
    before,
    after,
    ``,
    `Open ${link} to review the loan.`,
  ].join('\n');
}
