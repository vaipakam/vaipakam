/**
 * #4534 — the shared top-up of a borrowing (one owner's group of loans): the
 * owner's setting that lets the collateral top-up walk move spare collateral
 * from one of their loans to another in the same borrowing, inside the owner's
 * own vault (a lien moves, no token moves).
 *
 * Two readers, one read:
 *   - the borrowing's OWNER sees the setting as stored and in force, the
 *     network's switch, the lowest keep level allowed now, and whether a
 *     change waits their protection delay;
 *   - the loan's LENDER sees `sharedTopUpCoverOf(loanId)`: whether the loan's
 *     collateral may move to the borrower's other loans, and the lowest
 *     health factor it may fall to that way (a waiting change counts from when
 *     it waits, so the lender sees the lowest level the loan may reach).
 *
 * Trust rules: a Diamond that does not route the shared top-up reads as
 * `unsupported` (said, never drawn as "off"); any other failed read is
 * `unknown`, never "off". Every figure is read at one block, and that block's
 * time is the clock a waiting change is compared against.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { freshData } from '../lib/freshData';
import { isFunctionDoesNotExistRevert } from '../contracts/preflights';

/** `LibVaipakam.SharedTopUp`. */
export interface SharedSetting {
  on: boolean;
  /** Keep level, 1e18-scaled health factor. */
  keepHf: bigint;
}

/** `SharedTopUpFacet.SharedTopUpView`. */
export interface SharedTopUpRaw {
  owner: Address;
  enabled: boolean;
  live: SharedSetting;
  pending: SharedSetting;
  pendingAt: bigint;
  lapsed: boolean;
  inForce: SharedSetting;
  keepFloorHf: bigint;
}

/** What the lender of a loan is told (`sharedTopUpCoverOf`). */
export interface SharedCover {
  on: boolean;
  borrowingId: bigint;
  keepHf: bigint;
}

/** The owner's setting, classified for the screen. */
export type OwnerStatus =
  | { kind: 'off' }
  | { kind: 'on'; keepHf: bigint }
  /** A change waits the owner's protection delay until `at`; `current` stays
   *  in force meanwhile. */
  | { kind: 'waiting'; next: bigint; at: bigint; current: SharedSetting }
  /** A lock of the owner's account ended the setting: nothing is in force. */
  | { kind: 'lapsed' };

export type SharedTopUpState =
  | { kind: 'unsupported' }
  | { kind: 'unknown' }
  /** The loan counts in no borrowing, so nothing can move its collateral. */
  | { kind: 'noBorrowing'; enabled: boolean; cover: SharedCover }
  | {
      kind: 'ready';
      enabled: boolean;
      borrowingId: bigint;
      cover: SharedCover;
      view: SharedTopUpRaw;
      /** The wallet that may change the setting: the owner account's
       *  manager (its own wallet, or the replacement that took over its
       *  vault), as `LibBorrowing.requireOwnerManager` decides. */
      manager: Address;
      /** The borrowing's collateral top-up trigger and target (1e18); a
       *  trigger of 0 means no top-up is set, which the shared top-up needs. */
      topUpTriggerHf: bigint;
      topUpTargetHf: bigint;
      /** The loans that count in the borrowing now. */
      countedLoans: readonly bigint[];
      nowSec: bigint;
    };

/** The owner's setting as it stands at `nowSec`. Mirrors the facet's
 *  `_inForce`: a lock ends it; a waiting change applies once its time has
 *  come; else the live setting. */
export function ownerStatus(v: SharedTopUpRaw, nowSec: bigint): OwnerStatus {
  if (!v.live.on && v.pendingAt === 0n) return { kind: 'off' };
  if (v.lapsed) return { kind: 'lapsed' };
  if (v.pendingAt !== 0n && v.pendingAt > nowSec) {
    return { kind: 'waiting', next: v.pending.keepHf, at: v.pendingAt, current: v.live };
  }
  return v.inForce.on ? { kind: 'on', keepHf: v.inForce.keepHf } : { kind: 'off' };
}

/** Whether setting `keepHf` now waits the owner's protection delay, as
 *  `setSharedTopUp` decides: protected mode governs (on, or retired by a
 *  replacement), a delay is set, and the change turns the setting on or
 *  lowers the keep level in force. Null while the record is unread. */
export function setWaits(
  record: { enabled: boolean; retired: boolean; delaySeconds: number; locked: boolean } | null,
  inForce: SharedSetting,
  keepHf: bigint,
): { waits: boolean; delaySeconds: number; locked: boolean } | null {
  if (record === null) return null;
  const governs = (record.enabled || record.retired) && record.delaySeconds !== 0;
  const loosens = !inForce.on || keepHf < inForce.keepHf;
  return { waits: governs && loosens, delaySeconds: record.delaySeconds, locked: record.locked };
}

/** A typed health factor ("1.8", "1.80") as 1e18, or null when it is not a
 *  positive number with at most two decimals. */
export function parseHf(text: string): bigint | null {
  const m = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!m) return null;
  const v = BigInt(m[1]) * 10n ** 18n + BigInt((m[2] ?? '').padEnd(2, '0')) * 10n ** 16n;
  return v > 0n ? v : null;
}

/** The lowest keep level, rounded UP to the two decimals the field takes, so
 *  a pre-filled level is never below the floor the contract refuses. */
export function floorInput(floorHf: bigint): string {
  const step = 10n ** 16n;
  const hundredths = (floorHf + step - 1n) / step;
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`;
}

type Ctx = { client: PublicClient; diamond: Address };

/** Reads every figure at one block. */
export async function readSharedTopUp(ctx: Ctx, loanId: number): Promise<SharedTopUpState> {
  const blockNumber = await ctx.client.getBlockNumber();
  const read = <T>(functionName: string, args: readonly unknown[] = []) =>
    ctx.client.readContract({
      address: ctx.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: functionName as never,
      args: args as never,
      blockNumber,
    }) as Promise<T>;
  let enabled: boolean;
  try {
    enabled = await read<boolean>('sharedTopUpEnabled');
  } catch (e) {
    return isFunctionDoesNotExistRevert(e) ? { kind: 'unsupported' } : { kind: 'unknown' };
  }
  const id = BigInt(loanId);
  const [on, borrowingId, keepHf] = await read<readonly [boolean, bigint, bigint]>('sharedTopUpCoverOf', [id]);
  const cover: SharedCover = { on, borrowingId, keepHf: BigInt(keepHf) };
  if (borrowingId === 0n) return { kind: 'noBorrowing', enabled, cover };
  const view = await read<SharedTopUpRaw>('getSharedTopUp', [borrowingId]);
  const [manager, borrowing, block] = await Promise.all([
    // A Diamond without the protected-account host has no manager but the
    // owner's own wallet.
    read<Address>('protectionManagerOf', [view.owner]).catch((e: unknown) => {
      if (isFunctionDoesNotExistRevert(e)) return view.owner;
      throw e;
    }),
    read<{
      instructions: { topUpTriggerHf: bigint; topUpTargetHf: bigint };
      countedLoans: readonly bigint[];
    }>('getBorrowing', [borrowingId]),
    ctx.client.getBlock({ blockNumber }),
  ]);
  return {
    kind: 'ready',
    enabled,
    borrowingId,
    cover,
    manager,
    view: {
      ...view,
      pendingAt: BigInt(view.pendingAt),
      keepFloorHf: BigInt(view.keepFloorHf),
      live: { on: view.live.on, keepHf: BigInt(view.live.keepHf) },
      pending: { on: view.pending.on, keepHf: BigInt(view.pending.keepHf) },
      inForce: { on: view.inForce.on, keepHf: BigInt(view.inForce.keepHf) },
    },
    topUpTriggerHf: BigInt(borrowing.instructions.topUpTriggerHf),
    topUpTargetHf: BigInt(borrowing.instructions.topUpTargetHf),
    countedLoans: borrowing.countedLoans,
    nowSec: block.timestamp,
  };
}

export const sharedTopUpQueryKey = (chainId: number, loanId: number) => ['sharedTopUp', chainId, loanId] as const;

export function useSharedTopUp(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: sharedTopUpQueryKey(readChain.chainId, loanId),
    enabled: enabled && Boolean(client),
    // A waiting change applies on chain time, so a waiting card is read again.
    refetchInterval: (query: { state: { data?: SharedTopUpState } }) => {
      const d = query.state.data;
      if (d?.kind === 'ready' && d.view.pendingAt !== 0n) return 30_000;
      return d?.kind === 'unknown' ? 60_000 : false;
    },
    queryFn: async (): Promise<SharedTopUpState> => {
      try {
        return await readSharedTopUp({ client: client as PublicClient, diamond: readChain.diamondAddress as Address }, loanId);
      } catch {
        return { kind: 'unknown' };
      }
    },
  });
  return { ...q, data: freshData(q) };
}
