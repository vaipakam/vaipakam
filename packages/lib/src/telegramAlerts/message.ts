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
  'Backstop',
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
  Backstop: 'sale',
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
  | { kind: 'delegation'; delegate: string | null; previous: string | null };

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
    default:
      return null;
  }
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
  }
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
