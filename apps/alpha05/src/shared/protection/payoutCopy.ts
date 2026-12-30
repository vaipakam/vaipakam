/**
 * Where a payment lands, in words: the one way every flow that pays the
 * account states where a payment goes before signing and where it went
 * after, whether credited to its own vault (a loan claim, a new loan's
 * principal) or routed by protected account mode. Each flow names its own plain wallet route (a take-back says the
 * collateral comes from the vault, a claim does not); everything the mode
 * changes is said here, once, so two flows cannot describe the same queue
 * differently.
 */
import type { CopyAccess } from '../copy/useCopy';
import { formatSpan, formatUtc, shortAddress } from '../ui/format';
import type { LegOutcome } from '../tx/outcome';
import { escapeRecovery, queueWait, type WithdrawExit } from './ownWithdrawal';
import type { PayoutOutcome, PayoutRoute, Protection } from './payout';

type Copy = Pick<CopyAccess, 'text' | 'format'>;
type Hex = `0x${string}`;

/** The wallet a queued payout is released to, in words: the account's own,
 *  or, once a replacement retired it, the wallet that now manages it
 *  (`LibProtectedAccount.gate` queues to the controller). `to` is the
 *  measured recipient when the logs name one. */
export function queuedWallet(protection: Protection | null, copy: Copy, to?: Hex): string {
  if (protection?.retired !== true) return copy.text('payout.yourWallet');
  return copy.format('payout.controllerWallet', { address: shortAddress(to ?? protection.controller) });
}

/** What the words about a route need beyond the route and the mode. */
export interface RouteContext {
  /** The account the reader acts for when the payment is not the reader's
   *  own: a credit is then named as that account's vault. */
  managed?: Hex | null;
  /** What the account's own withdrawal stands on beyond the mode (the
   *  platform's withdrawal limit, the escape's recovery address); other
   *  payments pass none. */
  exit?: WithdrawExit | null;
  /** How much the limit would let out at once now, in words; null when not
   *  known. */
  atOnce?: string | null;
}

/** Where a payment the mode routes away from the wallet lands, or null for
 *  the plain wallet route (the flow names it) and for an unread mode. A
 *  queued release that needs a secondary signer says so. */
export function routedDestination(route: PayoutRoute, protection: Protection | null, copy: Copy, { managed = null, exit = null }: RouteContext = {}): string | null {
  switch (route) {
    case 'queued':
      return copy.format(protection?.requireCosign ? 'payout.toQueuedCosign' : 'payout.toQueued', {
        delay: formatSpan(queueWait(protection, exit?.limit)),
        wallet: queuedWallet(protection, copy),
      });
    case 'limited':
      return exit?.limit ? copy.format('payout.toLimited', { delay: formatSpan(exit.limit.delaySeconds) }) : copy.text('payout.toLimitedUnread');
    case 'recovery':
      return copy.format('payout.toRecovery', { address: exit === null ? '' : (escapeRecovery(exit) ?? '') });
    case 'held':
      return copy.text('payout.toHeld');
    case 'vault':
      return copy.text('payout.toVault');
    case 'credit':
      return managed !== null ? copy.format('payout.toCreditManaged', { address: shortAddress(managed) }) : copy.text('payout.toCredit');
    case 'wallet':
    case 'unknown':
      return null;
  }
}

/** The consequences the route adds to a receipt. */
export function routeNotes(route: PayoutRoute, protection: Protection | null, copy: Copy, { managed = null, exit = null, atOnce = null }: RouteContext = {}): string[] {
  switch (route) {
    case 'queued':
      return [
        protection?.retired === true ? copy.format('payout.queuedControllerNote', { address: protection.controller }) : copy.text('payout.queuedNote'),
        ...(protection?.requireCosign ? [copy.text('payout.cosignNote')] : []),
        ...limitBesideDelay(protection, exit, copy),
      ];
    case 'limited':
      return [
        copy.text('payout.limitedNote'),
        ...(atOnce !== null ? [copy.format('payout.limitedAtOnce', { amount: atOnce })] : []),
      ];
    case 'recovery':
      return [copy.text('payout.recoveryNote')];
    case 'held':
      return [copy.text('payout.heldNote')];
    case 'vault':
      return [copy.text('payout.vaultNote')];
    case 'credit':
      if (managed !== null) return [copy.format('payout.creditManagedNote', { address: shortAddress(managed) })];
      // Credited whatever the account's mode; only taking it out to the
      // wallet later is a payout the mode delays.
      return [
        copy.text('payout.creditNote'),
        ...(protection?.enabled === true ? [copy.format('payout.creditProtectedNote', { delay: formatSpan(protection.delaySeconds) })] : []),
      ];
    case 'unknown':
      // The part that was not read is named: the mode, or, once the mode is
      // known, what decides a withdrawal without it.
      if (protection === null || exit === null) return [copy.text('payout.protectionUnread')];
      return [copy.text(exit.escaping === true ? 'payout.recoveryUnread' : 'payout.limitUnread')];
    case 'wallet':
      return [];
  }
}

/** A credit's finish-card line: the reader's vault, or the vault of the
 *  account they manage. */
export function creditLeg(what: string, copy: Copy, managed: Hex | null = null): string {
  return managed !== null ? copy.format('payout.legCreditManaged', { what, address: shortAddress(managed) }) : copy.format('payout.legCredit', { what });
}

/** What a queued withdrawal of a protected account says about the platform's
 *  withdrawal limit: nothing while it cannot lengthen the wait. */
function limitBesideDelay(protection: Protection | null, exit: WithdrawExit | null, copy: Copy): string[] {
  if (exit === null) return [];
  if (exit.limit === null) return [copy.text('payout.limitUnread')];
  const longer = exit.limit.delaySeconds > (protection?.delaySeconds ?? 0);
  if (!longer || exit.limit.waits === false) return [];
  return [copy.format(exit.limit.waits === true ? 'payout.limitLonger' : 'payout.limitMayBeLonger', { delay: formatSpan(exit.limit.delaySeconds) })];
}

/** A routed payment's finish-card line: `what` (an amount or an NFT, in
 *  words) queued, kept in the vault, or paid into it. */
export function routedLeg(o: PayoutOutcome, what: string, protection: Protection | null, copy: Copy, managed: Hex | null = null): string {
  if (o.kind === 'queued')
    return copy.format(protection?.requireCosign ? 'payout.legQueuedCosign' : 'payout.legQueued', {
      what,
      wallet: queuedWallet(protection, copy, o.recipient),
      time: formatUtc(Number(o.releaseAt)),
    });
  // The cause of a payout kept in the vault is named only when the account
  // read as locked.
  if (o.kind === 'held') return copy.format(protection?.locked === true ? 'payout.legHeld' : 'payout.legHeldEither', { what });
  if (o.kind === 'credit') return creditLeg(what, copy, managed);
  return copy.format('payout.legVault', { what });
}

/** Whether a re-read moved anything the review said about the route: the
 *  route itself; for a queued payment, how long it waits, the secondary
 *  signer or the wallet its release goes to; for one the limit holds, how
 *  long; for one the escape redirects, the address. How much the limit
 *  would let out at once is not a change: it refills with every block. */
export function routeChanged(a: Routed, b: Routed): boolean {
  if (a.route !== b.route) return true;
  const [x, y] = [a.exit ?? null, b.exit ?? null];
  switch (a.route) {
    case 'queued':
      return queueChanged(a.protection, b.protection) || queueWait(a.protection, x?.limit) !== queueWait(b.protection, y?.limit);
    case 'limited':
      return x?.limit?.delaySeconds !== y?.limit?.delaySeconds;
    case 'recovery':
      return (x && escapeRecovery(x))?.toLowerCase() !== (y && escapeRecovery(y))?.toLowerCase();
    default:
      return false;
  }
}

interface Routed {
  route: PayoutRoute;
  protection: Protection | null;
  exit?: WithdrawExit | null;
}

/** Whether the queue a payout would wait in reads differently: its delay,
 *  its secondary signer, or the wallet a release goes to. */
export function queueChanged(a: Protection | null, b: Protection | null): boolean {
  return a?.delaySeconds !== b?.delaySeconds || a?.requireCosign !== b?.requireCosign || a?.retired !== b?.retired || a?.controller?.toLowerCase() !== b?.controller?.toLowerCase();
}

/** A payment's finish-card legs, measured from the transaction's logs: one
 *  per place it went (the queue, kept in the vault, paid into the vault, and
 *  `wallet`, what reached the wallet itself), and whether they come to
 *  `expected` in all. `what` names an amount, `walletLeg` the wallet line,
 *  and `walletOther` a wallet-only payment that is not `expected`. */
export function payoutLegs(
  p: {
    outcomes: readonly PayoutOutcome[];
    wallet: bigint;
    expected: bigint;
    protection: Protection | null;
    what: (amount: bigint) => string;
    exact: (amount: bigint) => string;
    walletLeg: (what: string) => string;
    walletOther: (got: string, expected: string) => string;
    /** A routed line for a payment to someone else (the reader is not the
     *  payee); the payee's own wording otherwise. */
    routed?: (o: PayoutOutcome, what: string) => string;
    /** The line for a payment whose expected place is not the wallet (a
     *  claim credits the vault), used when nothing landed anywhere; the
     *  wallet line otherwise. */
    none?: (what: string) => string;
  },
  copy: Copy,
): LegOutcome[] {
  const routed = p.routed ?? ((o: PayoutOutcome, what: string) => routedLeg(o, what, p.protection, copy));
  const legs: LegOutcome[] = p.outcomes.map((o) => ({ status: 'done', label: routed(o, p.what(o.amount)) }));
  if (p.wallet > 0n) legs.push({ status: 'done', label: p.walletLeg(p.what(p.wallet)) });
  else if (p.outcomes.length === 0) legs.push({ status: 'done', label: p.none ? p.none(p.what(p.expected)) : p.walletLeg(p.what(p.wallet)) });
  const total = p.outcomes.reduce((t, o) => t + o.amount, p.wallet);
  if (total === p.expected) return legs;
  const reason =
    p.outcomes.length === 0 ? p.walletOther(p.exact(total), p.exact(p.expected)) : copy.format('payout.totalOther', { amount: p.exact(total), expected: p.exact(p.expected) });
  const last = legs.at(-1)!;
  legs[legs.length - 1] = { status: 'unknown', label: last.label, reason };
  return legs;
}

/** The finish-card leg for an amount the payout rule frees in a vault (an
 *  offer's escrow returned to its holder's vault, Auto-lend capital released
 *  in its own vault), measured from the protocol's own `VaultOutflow` record
 *  (`freedInVault`): done when it records `expected`, unknown when it
 *  records nothing or another amount. `label` names
 *  the line for the measured destination. */
export function freedLeg(
  p: {
    freed: { amount: bigint; ownVault: boolean } | null;
    expected: bigint;
    what: (amount: bigint) => string;
    exact: (amount: bigint) => string;
    label: (what: string, ownVault: boolean) => string;
  },
  copy: Copy,
): LegOutcome {
  const got = p.freed?.amount ?? 0n;
  const label = p.label(p.what(p.freed === null ? p.expected : got), p.freed?.ownVault ?? true);
  if (got === p.expected && p.freed !== null) return { status: 'done', label };
  return { status: 'unknown', label, reason: copy.format('payout.freedOther', { amount: p.exact(got), expected: p.exact(p.expected) }) };
}
