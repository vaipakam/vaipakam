/**
 * Where the account's OWN withdrawal goes: the one rule behind every step that
 * takes an asset out of a vault to a wallet (the vault card, the VPFI page and
 * the VPFI leg of Claim all). They all run the protocol's one withdrawal
 * (`LibVaultWithdraw.withdraw`, or `escapeWithdraw` during an emergency exit),
 * so they all read this one answer:
 *
 * - a locked account pays nothing out, in an emergency exit too;
 * - a protected account's withdrawal is queued for the later of its own delay
 *   and the wait of the withdrawal limit;
 * - without protection it is paid at once, unless the limit makes it wait: then
 *   the WHOLE amount waits in the same queue and none of it is paid first;
 * - a pause refuses every withdrawal that would pay now, until it ends or its
 *   emergency exit opens; a protected account may still ask, since asking only
 *   queues, and the release waits for the pause or the exit;
 * - a full queue refuses whatever would have to queue;
 * - while a long pause's emergency exit is open the limit makes nothing wait
 *   and a recovery address in force is paid at once in place of the wallet; a
 *   protected account without one still queues, for its own delay alone.
 *
 * Every withdrawal names its payee (`withdrawalPayee`), and the contracts
 * refuse one that names anyone but a recovery address in force, so a payee the
 * user was not shown is never signed for.
 *
 * A part that could not be read is its own case and nothing is sent on it: the
 * user is told neither a destination nor a wait the app has not read.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parseEventLogs, type Log, type PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { copy } from '../content/copy';
import { MAX_OPEN_ROWS, useProtectedAccount, type AssetKind, type ProtectedAccountSnapshot } from './protectedAccount';

type Address = `0x${string}`;

/** What a withdrawal is asked about: one asset and amount. */
export interface WithdrawAsk {
  kind: AssetKind;
  asset: Address;
  amount: bigint;
}

/** The withdrawal limit (the platform's and the vault's own), asked about one withdrawal. `notAsked`
 *  while there is no amount to ask about, or nothing for the limit to hold. */
export type LimitRead =
  | { kind: 'notAsked' }
  | { kind: 'checking' }
  | { kind: 'failed' }
  | { kind: 'clear' }
  | { kind: 'waits'; delaySeconds: number };

export type OwnWithdrawalPlan =
  | { kind: 'checking' }
  | { kind: 'unread'; what: 'protection' | 'escape' | 'recovery' | 'limit' }
  | { kind: 'retired'; controller: Address }
  | { kind: 'locked' }
  | { kind: 'queueFull' }
  /** Paused, and no emergency exit is open yet. `exitOpensAt`: when one opens;
   *  null for a pause that opens none, or an unread date. */
  | { kind: 'paused'; exitOpensAt: number | null }
  /** Paid at once. `viaEscape`: through the emergency exit's own entry. */
  | { kind: 'wallet'; viaEscape: boolean }
  | { kind: 'recovery'; to: Address; viaEscape: boolean }
  | {
      kind: 'queued';
      delaySeconds: number;
      /** What makes it wait: the account's protection, or only the limit. */
      by: 'protection' | 'limit';
      /** For a protected account: what the limit adds to its own delay. */
      limit: 'none' | 'longer';
      cosign: boolean;
      /** Asked in a pause: nothing is released until it ends or the exit opens. */
      paused: boolean;
    };

type PlanSnapshot = Pick<
  ProtectedAccountSnapshot,
  'supported' | 'recordFailed' | 'record' | 'payouts' | 'escapeOpen' | 'paused' | 'escapeOpensAt' | 'recovery' | 'vault'
>;

export const withdrawalSendable = (
  p: OwnWithdrawalPlan,
): p is Extract<OwnWithdrawalPlan, { kind: 'wallet' | 'recovery' | 'queued' }> =>
  p.kind === 'wallet' || p.kind === 'recovery' || p.kind === 'queued';

/** Who a withdrawal under this plan pays: the wallet that signs it, or the
 *  recovery address the emergency exit pays instead. Null while nothing can
 *  be sent. */
export function withdrawalPayee(p: OwnWithdrawalPlan, wallet: Address | null | undefined): Address | null {
  if (!withdrawalSendable(p)) return null;
  return p.kind === 'recovery' ? p.to : (wallet ?? null);
}

/** Whether protection queues this account's every withdrawal. */
const isProtected = (snap: PlanSnapshot): boolean => snap.supported && snap.record?.enabled === true;

/** Whether the limit has a say: it holds back what is paid or queued, so not
 *  where a pause refuses, nor in the emergency exit, which never waits for it. */
export function limitApplies(snap: PlanSnapshot): boolean {
  const gate = pauseGate(snap);
  return gate === 'live' || (gate === 'paused' && isProtected(snap));
}

/** What the pause lets out of a vault, as the contract's one gate reads it
 *  (`requireLiveOrEscape`): everything while the protocol is `live`, nothing
 *  while it is `paused`, and the emergency exit's own rules once that is open
 *  (`escape`). Null: unread. A Diamond without protected account mode has no
 *  exit. */
function pauseGate(snap: PlanSnapshot): 'live' | 'paused' | 'escape' | null {
  const open = snap.supported ? snap.escapeOpen : false;
  if (open) return 'escape';
  if (open === null || snap.paused === null) return null;
  return snap.paused ? 'paused' : 'live';
}

/**
 * The plan for a withdrawal asked for by the account's manager, in the
 * contract's own order. `asController` is true when the connected wallet
 * manages a retired account it took over.
 */
export function ownWithdrawalPlan(
  snap: PlanSnapshot | undefined,
  readFailed: boolean,
  limit: LimitRead,
  asController = false,
): OwnWithdrawalPlan {
  if (readFailed) return { kind: 'unread', what: 'protection' };
  if (!snap) return { kind: 'checking' };
  const r = snap.record;
  if (snap.supported && (snap.recordFailed || r === null)) return { kind: 'unread', what: 'protection' };
  if (r?.retired && !asController) return { kind: 'retired', controller: r.controller };
  if (r?.locked) return { kind: 'locked' };
  const protectedMode = isProtected(snap);

  const gate = pauseGate(snap);
  if (gate === null) return { kind: 'unread', what: 'escape' };
  if (gate === 'paused' && !protectedMode) return { kind: 'paused', exitOpensAt: snap.escapeOpensAt ? Number(snap.escapeOpensAt) : null };
  const exit = gate === 'escape';
  if (exit) {
    if (snap.recovery === null && snap.vault !== null) return { kind: 'unread', what: 'recovery' };
    const to = snap.recovery?.inForce ?? null;
    if (to !== null) return { kind: 'recovery', to, viaEscape: !protectedMode };
    if (!protectedMode) return { kind: 'wallet', viaEscape: true };
  }

  // The limit can add to either answer, so no answer is given without it. An
  // open emergency exit never waits for it.
  if (!exit && limit.kind === 'checking') return { kind: 'checking' };
  if (!exit && limit.kind === 'failed') return { kind: 'unread', what: 'limit' };
  if (!protectedMode && limit.kind !== 'waits') return { kind: 'wallet', viaEscape: false };

  // From here the withdrawal takes a place in the queue.
  if (snap.supported && snap.payouts === null) return { kind: 'unread', what: 'protection' };
  if ((snap.payouts?.length ?? 0) >= MAX_OPEN_ROWS) return { kind: 'queueFull' };
  const own = protectedMode ? r!.delaySeconds : 0;
  const wait = !exit && limit.kind === 'waits' ? limit.delaySeconds : 0;
  return {
    kind: 'queued',
    delaySeconds: Math.max(own, wait),
    by: protectedMode ? 'protection' : 'limit',
    limit: protectedMode && wait > own ? 'longer' : 'none',
    cosign: protectedMode && r!.requireCosign,
    paused: gate === 'paused',
  };
}

/** Whether two plans say the same thing to the user. */
export function sameWithdrawalPlan(a: OwnWithdrawalPlan, b: OwnWithdrawalPlan): boolean {
  const flat = (p: OwnWithdrawalPlan) => JSON.stringify(Object.entries(p).sort(([x], [y]) => (x < y ? -1 : 1))).toLowerCase();
  return flat(a) === flat(b);
}

/** Asks the limit about one withdrawal to `payee`. A failed read is thrown, for
 *  the caller to state: a network that doesn't answer the question is unread,
 *  never one without a limit. */
export async function readWithdrawLimit(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  account: Address,
  ask: WithdrawAsk,
  payee: Address,
): Promise<LimitRead> {
  const [reason, , delay] = (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'wouldWait',
    args: [account, ask.kind, ask.asset, ask.amount, payee],
  })) as readonly [number, bigint, bigint];
  return Number(reason) === 0 ? { kind: 'clear' } : { kind: 'waits', delaySeconds: Number(delay) };
}

/** What a confirmed withdrawal did. */
export type WithdrawalOutcome = { kind: 'wallet' } | { kind: 'queued' } | { kind: 'recovery'; to: string };

/**
 * What a confirmed transaction did with the account's own withdrawal, from the
 * withdrawal's record in its receipt, never assumed: null when it holds none (a
 * batch skipped it). `wallet` is the wallet that sent it. The emergency exit's
 * own entry leaves a record that names no recipient, so there the plan it was
 * confirmed under answers.
 */
export function withdrawalOutcome(
  logs: readonly Log[],
  account: string,
  wallet: string,
  plan: OwnWithdrawalPlan,
): WithdrawalOutcome | null {
  const mine = <T extends { account: string }>(eventName: 'VaultWithdrawRequested' | 'EscapeWithdrawal') =>
    parseEventLogs({ abi: DIAMOND_ABI_VIEM, eventName, logs: logs as Log[] })
      .map((e) => e.args as unknown as T)
      .find((a) => a.account.toLowerCase() === account.toLowerCase());
  const asked = mine<{ account: string; recipient: string; queued: boolean }>('VaultWithdrawRequested');
  if (asked) {
    if (asked.queued) return { kind: 'queued' };
    return asked.recipient.toLowerCase() === wallet.toLowerCase() ? { kind: 'wallet' } : { kind: 'recovery', to: asked.recipient };
  }
  if (!mine<{ account: string }>('EscapeWithdrawal')) return null;
  return plan.kind === 'recovery' ? { kind: 'recovery', to: plan.to } : { kind: 'wallet' };
}

/**
 * The plan for withdrawing `ask` from `account` (default: the connected
 * wallet's own). `confirm` reads everything again just before sending and
 * refuses when the answer is no longer the one on screen.
 */
export function useOwnWithdrawal(ask: WithdrawAsk | null, account?: Address) {
  const { address, walletChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();
  const protection = useProtectedAccount(account);
  const owner = account ?? address;
  const asController = account !== undefined;
  // One question for what is on screen and for what is confirmed.
  const asksLimit = (snap: PlanSnapshot | undefined): boolean => ask !== null && snap !== undefined && limitApplies(snap);
  const asks = asksLimit(protection.data);
  const options = {
    queryKey: ['withdrawLimit', walletChain?.chainId, owner?.toLowerCase(), ask?.kind, ask?.asset.toLowerCase(), ask?.amount.toString(), address?.toLowerCase()],
    queryFn: () => readWithdrawLimit(client!, walletChain!.diamondAddress as Address, owner as Address, ask!, address as Address),
  };
  const q = useQuery({
    ...options,
    enabled: Boolean(asks && client && owner && address && walletChain?.diamondAddress),
    // The limit's room refills and other withdrawals use it, with no event for
    // this account, so it is asked again like the protection state.
    refetchInterval: 30_000,
  });
  const limit: LimitRead = !asks
    ? { kind: 'notAsked' }
    : q.isError
      ? { kind: 'failed' }
      : (q.data ?? { kind: 'checking' });
  const plan = ownWithdrawalPlan(protection.data, protection.isError, limit, asController);

  async function confirm(): Promise<OwnWithdrawalPlan> {
    const fresh = await protection.refetch();
    let again: LimitRead = { kind: 'notAsked' };
    if (asksLimit(fresh.data)) {
      again = await queryClient.fetchQuery({ ...options, staleTime: 0 }).catch((): LimitRead => ({ kind: 'failed' }));
    }
    const now = ownWithdrawalPlan(fresh.data, fresh.isError, again, asController);
    if (!withdrawalSendable(now) || !sameWithdrawalPlan(now, plan)) throw new Error(copy.withdrawal.changed);
    return now;
  }

  return { protection, plan, confirm };
}
