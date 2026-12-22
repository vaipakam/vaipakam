/**
 * #4534 — the shared top-up of a borrowing (one owner's group of loans), as
 * both apps read it (one rule, one reader): the owner's setting that lets the collateral top-up walk move spare collateral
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
type Hex = `0x${string}`;

/** `LibVaipakam.SharedTopUp`. */
export interface SharedSetting {
  on: boolean;
  /** Keep level, 1e18-scaled health factor. */
  keepHf: bigint;
}

/** `SharedTopUpFacet.SharedTopUpView`. */
export interface SharedTopUpRaw {
  owner: Hex;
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
  /** A basket loan (#4537): the protocol refuses the shared top-up on its
   *  borrowing, which holds that one loan, so a surface shows nothing. */
  | { kind: 'basket' }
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
      manager: Hex;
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

/** How a surface reads: every call answered at ONE block, that block's
 *  time, and the surface's own test for a selector the Diamond does not
 *  route (each app has one; the rule here never guesses from text). */
export interface SharedTopUpIo {
  read<T>(functionName: string, args?: readonly unknown[]): Promise<T>;
  blockTime(): Promise<bigint>;
  isMissing(e: unknown): boolean;
}

/** `CollateralKind.Basket`. */
const KIND_BASKET = 1;

/** Reads every figure the two readers need. A Diamond without the step is
 *  `unsupported`; a failed first read is `unknown`; any later failure throws,
 *  for the surface to state as a failed read. */
export async function readSharedTopUpWith(io: SharedTopUpIo, loanId: bigint): Promise<SharedTopUpState> {
  let enabled: boolean;
  try {
    enabled = await io.read<boolean>('sharedTopUpEnabled');
  } catch (e) {
    return io.isMissing(e) ? { kind: 'unsupported' } : { kind: 'unknown' };
  }
  // A Diamond without baskets has no such loan.
  const kind = await io.read<readonly [number, unknown]>('getLoanCollateral', [loanId]).then(
    ([k]) => Number(k),
    (e: unknown) => {
      if (io.isMissing(e)) return 0;
      throw e;
    },
  );
  if (kind === KIND_BASKET) return { kind: 'basket' };
  const [on, borrowingId, keepHf] = await io.read<readonly [boolean, bigint, bigint]>('sharedTopUpCoverOf', [loanId]);
  const cover: SharedCover = { on, borrowingId, keepHf: BigInt(keepHf) };
  if (borrowingId === 0n) return { kind: 'noBorrowing', enabled, cover };
  const view = await io.read<SharedTopUpRaw>('getSharedTopUp', [borrowingId]);
  const [manager, borrowing, nowSec] = await Promise.all([
    // A Diamond without the protected-account host has no manager but the
    // owner's own wallet.
    io.read<Hex>('protectionManagerOf', [view.owner]).catch((e: unknown) => {
      if (io.isMissing(e)) return view.owner;
      throw e;
    }),
    io.read<{
      instructions: { topUpTriggerHf: bigint; topUpTargetHf: bigint };
      countedLoans: readonly bigint[];
    }>('getBorrowing', [borrowingId]),
    io.blockTime(),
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
    nowSec,
  };
}

/** A 1e18-scaled health factor as two decimals (rounded down). */
export function hfTwoDecimals(hf: bigint): string {
  const hundredths = hf / 10n ** 16n;
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`;
}
