/**
 * #4534 step 3b — the refill rule on a borrowing's collateral reserve, as the
 * loan page reads it. The reading, the status and the refusals are the shared
 * module's (`@vaipakam/lib/reserveRefillView`); this binds them to the app's
 * client and query, and says each in the app's words.
 *
 * Trust rules: a failed read is a failed query, never "no rule"; a network
 * without the feature reads `unsupported`. Every figure is read at one block.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Abi, Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  readReserveRefillWith,
  refillBinding,
  refillSkip,
  refillStatus,
  type RefillFacts,
  type RefillRefusal,
  type RefillState,
  type RefillStatus,
} from '@vaipakam/lib/reserveRefillView';
import { parseHealthFactor } from '@vaipakam/lib/basketTopUp';
import type { RefillRule } from '@vaipakam/lib/vaultFundingCommitment';
import { useActiveChain } from '../chain/useActiveChain';
import { isFunctionDoesNotExistRevert } from '../contracts/preflights';
import { copy } from '../content/copy';
import { freshData } from '../lib/freshData';
import { formatDateTime, parseExactUnits, shortAddress } from '../lib/format';
import { hfText } from '../components/RefinanceCarryCard';

/** Reads every figure at one block; throws when any read fails. */
export async function readReserveRefill(client: PublicClient, diamond: Address, loanId: number): Promise<RefillState> {
  const blockNumber = await client.getBlockNumber();
  const readAt = <T,>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address, abi, functionName, args, blockNumber } as never) as Promise<T>;
  return readReserveRefillWith(
    {
      read: (functionName, args) => readAt(diamond, DIAMOND_ABI_VIEM as Abi, functionName, args),
      readAt,
      blockTime: async () => (await client.getBlock({ blockNumber })).timestamp,
      isMissing: isFunctionDoesNotExistRevert,
    },
    BigInt(loanId),
  );
}

export function useReserveRefill(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['reserveRefill', readChain.chainId, loanId],
    enabled: enabled && Boolean(client),
    // A rule's waits, end date and 24-hour room move with chain time.
    refetchInterval: (query: { state: { data?: RefillState; status: string } }) => {
      const d = query.state.data;
      return query.state.status === 'error' || (d?.kind === 'ready' && d.room.rule !== null) ? 60_000 : false;
    },
    queryFn: () => readReserveRefill(client as PublicClient, readChain.diamondAddress as Address, loanId),
  });
  return { ...q, data: freshData(q) };
}

/** What the rule is doing now, in one sentence. */
export function statusText(s: RefillStatus): string {
  const c = copy.reserveRefill.status;
  switch (s.kind) {
    case 'expired':
      return c.expired(formatDateTime(Number(s.at)));
    case 'stopped':
      return s.why === 'recovered' ? c.recovered : c.changed;
    case 'waiting':
      return (s.why === 'unlock' ? c.afterUnlock : c.spacing)(formatDateTime(Number(s.until)));
    case 'noRoom':
      return s.why === 'window' ? c.dayUsed : c.atFloor;
    case 'other':
      return c.other(String(s.reason));
    default:
      return c[s.kind];
  }
}

/** What a run now would refill, or that a due refill would not run; null when
 *  none is due or the switch is off (the card says that itself). */
export function dueText(f: RefillFacts, amount: (v: bigint) => string): string | null {
  const c = copy.reserveRefill;
  if (!f.enabled || f.plan.gap === 0n || f.room.rule === null) return null;
  const over = refillStatus(f).kind;
  if (over === 'ended' || over === 'expired' || over === 'stopped') return null;
  if (f.plan.reason === 0 && f.plan.amount > 0n) return c.due(amount(f.plan.amount));
  return refillSkip(f.plan.reason) === 'nothingSpendable' ? c.dueNoFree : c.dueBlocked;
}

/** Why a refill that was due did not run, from an event's code. */
export function skippedText(code: number): string {
  const key = refillSkip(code);
  return key === null ? copy.reserveRefill.skipped.other(String(code)) : copy.reserveRefill.skipped[key];
}

/** Why the platform ended a rule, from an event's code. */
export function endedText(code: number): string {
  const c = copy.reserveRefill.endedWhy;
  return code === 1 ? c.holderChanged : code === 2 ? c.assetChanged : c.other(String(code));
}

/** The limit that held a refill below the need; null when none did. */
export function boundText(code: number): string | null {
  const key = refillBinding(code);
  return key === null || key === 'need' ? null : copy.reserveRefill.bound[key];
}

/** A refusal the contract would give, before anyone signs. */
export function refusalText(r: RefillRefusal): string {
  const c = copy.reserveRefill;
  switch (r.code) {
    case 'switchOff':
      return c.switchOff;
    case 'notSetter':
      return r.setter === null ? c.refusal.noSetter : c.refusal.notSetter(shortAddress(r.setter));
    case 'collateralElsewhere':
      return c.refusal.collateralElsewhere(r.loanId.toString(), shortAddress(r.vaultOwner));
    case 'targetAboveMax':
      return c.refusal.targetAboveMax(hfText(r.maxHf));
    default:
      return c.refusal[r.code];
  }
}

export interface RefillForm {
  trigger: string;
  target: string;
  perRefill: string;
  perDay: string;
  floor: string;
  /** A date input's value, `YYYY-MM-DD`. */
  end: string;
}
export const EMPTY_REFILL_FORM: RefillForm = { trigger: '', target: '', perRefill: '', perDay: '', floor: '', end: '' };

/** The last second of a typed day, in the reader's own time zone. */
export function endOfDay(value: string): bigint | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = new Date(`${value}T23:59:59`).getTime();
  return Number.isFinite(ms) ? BigInt(Math.floor(ms / 1000)) : null;
}

/** The typed rule, or null until every field is a figure the token and the
 *  contract can carry exactly. An empty floor is not read as zero. */
export function parseRefillForm(f: RefillForm, decimals: number): RefillRule | null {
  const triggerHf = parseHealthFactor(f.trigger);
  const targetHf = parseHealthFactor(f.target);
  const maxPerRefill = parseExactUnits(f.perRefill, decimals);
  const maxPerWindow = parseExactUnits(f.perDay, decimals);
  const floor = parseExactUnits(f.floor, decimals);
  const endsAt = endOfDay(f.end);
  if (triggerHf === null || targetHf === null || endsAt === null) return null;
  if (typeof maxPerRefill !== 'bigint' || typeof maxPerWindow !== 'bigint' || typeof floor !== 'bigint') return null;
  return { triggerHf, targetHf, floor, maxPerRefill, maxPerWindow, endsAt };
}
