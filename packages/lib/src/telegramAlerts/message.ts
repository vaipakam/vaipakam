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
import { protectedCopy, shortAddress } from './protectedCopy';
import { DOMAIN_DOT, PLAIN } from './plainText';

/** The LOCK outcomes the keeper reports (`protectedTelegram.ts`). */
export const LOCK_OUTCOMES = ['locked', 'locked-again', 'already-locked', 'not-protected', 'not-allowed', 'expired', 'refused'] as const;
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
 *  step on this network now; `unread` means the reason could not be read. */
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
/** Most movements one outflow alert lists; the rest are counted. */
export const OUTFLOW_ITEMS_MAX = 10;

/** One message, as the keeper posts it. `wallet` names the vault the message
 *  is about; the agent sends to the chat linked to `wallet` on `chainId`
 *  unless `to` names the wallet whose chat receives it (a protected account's
 *  manager). */
export type TelegramAlert =
  | { kind: 'hf'; band: 'warn' | 'alert' | 'critical'; loanId: number; hf: number }
  | { kind: 'preGrace'; loanId: number; hoursToEnd: number }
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
  | { kind: 'payout'; what: string; recipient: string; releaseAt: number; code: string; lockHint: boolean }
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
  /** #3734 — a new version of the Terms is announced, and the wallet holds
   *  commitments it would affect: which kinds, the version, and when it comes
   *  into force. Sent once per wallet per announcement. */
  | { kind: 'termsAnnounced'; version: number; effectiveAt: number; offers: boolean; autoLend: boolean; instructions: boolean; plans: boolean }
  /** #3434 — movements out of the owner's vault in one transaction, as the
   *  chain recorded them (`VaultOutflow`, or `VaultGrantSettled` for what a spender took
   *  through an allowance). `more` counts those not listed. */
  | { kind: 'outflow'; txHash: string; items: OutflowItem[]; more: number }
  /** #3434 — the wallet's EIP-7702 delegation changed: `delegate` is the
   *  contract it is delegated to now (null: none), `previous` the one seen
   *  before (null: none). */
  | { kind: 'delegation'; delegate: string | null; previous: string | null }
  /** #3422 — a change to the platform's vault code that reaches (or reached)
   *  this owner's vault. See {@link VaultCodeAlert}. */
  | VaultCodeAlert;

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
  alert: TelegramAlert;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NAME = /^[A-Za-z0-9_]{1,64}$/;

/** `s` reduced to what a free field of a message accepts (`PLAIN`): every
 *  other character dropped, spaces collapsed, at most 96 characters. Null when
 *  nothing is left. The keeper fills a payout's asset description from a
 *  token's own symbol, which any deployer chooses, so it reduces it here
 *  rather than have the agent refuse the whole alert. */
export function plainField(s: string): string | null {
  const kept = [...s.replace(/\s+/g, ' ')].filter((ch) => PLAIN.test(ch)).join('').trim();
  const cut = [...kept].slice(0, 96).join('').trim();
  return cut.length > 0 && PLAIN.test(cut) ? cut : null;
}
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
  const alert = parseAlert(r.alert);
  if (!alert) return null;
  return { chainId: r.chainId, wallet: r.wallet.toLowerCase(), ...(r.to ? { to: (r.to as string).toLowerCase() } : {}), alert };
}

function parseAlert(raw: unknown): TelegramAlert | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const a = raw as Record<string, unknown>;
  switch (a.kind) {
    case 'hf':
      if (a.band !== 'warn' && a.band !== 'alert' && a.band !== 'critical') return null;
      if (!isInt(a.loanId, 0, Number.MAX_SAFE_INTEGER)) return null;
      if (typeof a.hf !== 'number' || !Number.isFinite(a.hf) || a.hf < 0 || a.hf > 1e6) return null;
      return { kind: 'hf', band: a.band, loanId: a.loanId, hf: a.hf };
    case 'preGrace':
      if (!isInt(a.loanId, 0, Number.MAX_SAFE_INTEGER) || !isInt(a.hoursToEnd, 0, 24 * 365)) return null;
      return { kind: 'preGrace', loanId: a.loanId, hoursToEnd: a.hoursToEnd };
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
      return { kind: 'payout', what: a.what.replace(DOMAIN_DOT, '\u2024'), recipient: a.recipient.toLowerCase(), releaseAt: a.releaseAt, code: a.code, lockHint: a.lockHint };
    case 'change':
      return parseChange(a);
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
  return { kind: 'outflow', txHash: a.txHash.toLowerCase(), items, more: a.more };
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

/** The text and the Push title of a message. */
export function renderTelegramAlert(m: AddressedAlert, ctx: RenderContext): { text: string; title: string } {
  const a = m.alert;
  const copy = protectedCopy(ctx.locale);
  const w = shortAddress(m.wallet);
  const c = m.chainId;
  switch (a.kind) {
    case 'hf':
      return {
        text: formatAlert(a.band, ctx.locale, { chainName: ctx.chainName, loanId: a.loanId, hf: a.hf, frontendOrigin: ctx.appOrigin }),
        title: pushTitle(a.band, ctx.locale),
      };
    case 'preGrace':
      return { text: formatPreGraceWarning(ctx.chainName, a.loanId, a.hoursToEnd, ctx.appOrigin), title: 'Auto-refinance: no match found yet' };
    case 'automationNotRun':
      return { text: formatAutomationNotRun(ctx.chainName, a, ctx.appOrigin), title: automationNotRunTitle(a.stage) };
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
              : a.outcome === 'not-protected'
                ? copy.lockNotProtected(w, c)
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
      return { text: copy.alertPayout(w, c, a.what, a.recipient, when, a.code, a.lockHint), title: copy.pushTitle };
    }
    case 'change': {
      const when = new Date(a.effectiveAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const what = copy.change(a.change, { subject: a.subject, value: a.value, what: a.what });
      return { text: copy.alertChange(w, c, what, a.by, when, a.lockHint), title: copy.pushTitle };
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
  const page = `${frontendOrigin}/vault#vault-code`;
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
 * chain recorded them: what, where to, of what kind and for which loan or
 * offer, and the transaction. Facts only: it says nothing about whether a
 * movement was expected, and where to look. English only for now, like the
 * pre-grace warning.
 */
export function formatVaultOutflow(
  chainName: string,
  wallet: string,
  a: { txHash: string; items: readonly OutflowItem[]; more: number },
  frontendOrigin: string,
): string {
  const lines = [`\u{1F4E4} Money left your vault on ${chainName}`, ``, `Vault of ${wallet}`];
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
    `Your vault and its activity: ${frontendOrigin}/vault. If you did not expect this, the Vault protection page has the emergency lock: ${frontendOrigin}/vault/protection.`,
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
  lines.push(``, `If you did not sign this, the Vault protection page has the emergency lock: ${frontendOrigin}/vault/protection.`);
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
  const when = new Date(a.effectiveAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const stops: string[] = [];
  if (a.offers) stops.push('• your open offers stop filling');
  if (a.autoLend) stops.push('• your Auto-lend stops filling');
  const lines = [
    `📜 New Terms of use on ${chainName}`,
    ``,
    `Version ${a.version} comes into force on ${when} UTC.`,
    `To keep your commitments working after that, open ${frontendOrigin} and accept it. Accepting is one small transaction from your wallet; the platform charges nothing for it.`,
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
  return [
    `⚠️ Auto-refinance pre-grace warning`,
    ``,
    `Your loan #${loanId} on ${chainName} enters its grace period in ~${hoursToEnd}h.`,
    `Auto-refinance is best-effort — if no compatible lender offer is matched before grace expires, your loan will default.`,
    ``,
    `What to do now:`,
    `• Open ${frontendOrigin}/loans/${loanId} to review terms`,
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
  tokenMoved: "the loan's borrower position moved",
  reserveEmpty: 'the payment reserve is empty',
  reserveShort: 'the payment reserve is short of the whole repayment',
  busy: 'a sale, offset, refinance or intent is live on the loan',
  priceUnread: 'a price the step needs could not be read',
  paused: 'the platform is paused',
  locked: 'your account is locked or was replaced',
  collateralNotMoved: "the collateral has not yet moved to the holder's vault",
  attemptRefused: 'the last attempt was refused, so nothing moved',
  sanctioned: 'the owner is flagged by the sanctions screen',
  notCalm: 'the market is not calm',
  checkpointMissing: 'a price checkpoint the step needs is missing',
  collateralShort: 'even the whole collateral cannot cover it',
};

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
  const noneTried = a.steps.every((x) => x.reason === 'notRunning');
  const after = noneTried
    ? a.stage === 'repaymentOpen'
      ? `None of these steps is being tried on this network now, so none of them will run by itself. You can act yourself before the due date, or in the grace period with the late fee, until ${at(a.graceEndAt)}.`
      : `None of these steps is being tried on this network now, so none of them will run by itself. You can act yourself, with the late fee, until the grace period ends at ${at(a.graceEndAt)}. After that the loan can be defaulted.`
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
    `You can repay or act by hand at any time: open ${frontendOrigin}/loans/${a.loanId}.`,
  ].join('\n');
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
    `Open ${frontendOrigin}/loans/${loanId} to review the loan.`,
  ].join('\n');
}
