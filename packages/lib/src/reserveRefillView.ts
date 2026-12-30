/**
 * @file reserveRefillView.ts
 * @notice #4534 step 3b — the owner's refill rule on a borrowing's collateral
 *         reserve, as both apps read it, check it and end it (one rule, one
 *         reader). Free balance of the same asset, in the owner's own vault,
 *         joins the reserve when a loan falls below the rule's level and the
 *         reserve cannot cover it. No token moves.
 *
 *         Where each fact comes from:
 *         - the RULE and its limits live in the owner's vault, so they are
 *           read there (`refillRoomOf`), not from the platform's plan: that
 *           plan is empty while the network's switch is off, and a rule is
 *           still recorded, and can still be ended, then;
 *         - what a refill would do NOW is the platform's one plan
 *           (`refillPlan`), which prices the loans;
 *         - the two WALLETS may differ after an owner replacement: a rule is
 *           recorded only by the borrowing's owner while it still manages
 *           its account (`setter`), and ended only by the vault's owner
 *           (`ender`), on the vault itself.
 *
 *         Trust rules: a Diamond that does not route the refill reads as
 *         `unsupported`; every other failed read throws, for the surface to
 *         state as a failed read. A rule that could not be read is therefore
 *         never shown as "no rule". Every figure is read at one block.
 */
import { decodeFunctionResult, encodeFunctionData, keccak256, encodeAbiParameters, parseAbi, parseEventLogs, type Abi, type Address, type Hex, type Log } from 'viem';
import { DIAMOND_ABI_VIEM, VaipakamVaultImplementationABI } from '@vaipakam/contracts/abis';
import { LIQUIDITY_ANSWER, liquidNow } from './liquidityAnswer';
import type { RefillRule } from './vaultFundingCommitment';

const ZERO = '0x0000000000000000000000000000000000000000';
const NO_COMMITMENT = `0x${'0'.repeat(64)}`;

/**
 * The vault's refill entries. `VaultLedger` runs inside the vault, behind its
 * `ledger(bytes)` entry, and is in no exported ABI, so its two fragments and
 * one event are written here and pinned to the contract by this module's test.
 */
export const VAULT_REFILL_ABI = parseAbi([
  'struct Refill { bytes32 commitment; address asset; uint64 endsAt; bool ended; uint256 triggerHf; uint256 targetHf; uint256 floor; uint256 maxPerRefill; uint256 maxPerWindow; address owner; bytes32 signers; uint64 recoveryOuts; }',
  'struct RefillRoom { Refill rule; uint256 room; uint8 reason; uint256 nextAt; uint256 windowLeft; uint256 aboveFloor; uint256 rowAmount; uint256 window; uint256 spacing; }',
  'function refillRoomOf(uint256 borrowingId) view returns (RefillRoom)',
  'function endRefillRule(uint256 borrowingId)',
  'event RefillRuleEnded(bytes32 indexed key, bytes32 indexed commitment, uint8 by)',
]);

const VAULT = VaipakamVaultImplementationABI as Abi;

/** The rule as the owner's vault holds it. */
export interface StoredRefillRule extends RefillRule {
  commitment: Hex;
  asset: Address;
  ended: boolean;
}

/** `LibVaultLienTypes.RefillRoom`: the vault's own figures for the rule. */
export interface RefillRoom {
  /** Null when the vault holds no rule for the borrowing. */
  rule: StoredRefillRule | null;
  room: bigint;
  /** The vault's first reason no refill can run (`RefillRefused`); 0 = none. */
  reason: number;
  nextAt: bigint;
  /** What the most per day still allows for the asset. */
  windowLeft: bigint;
  /** The owner's free balance above the rule's floor. */
  aboveFloor: bigint;
  /** The most-per-day window and the least time between refills, seconds. */
  window: bigint;
  spacing: bigint;
}

/** `StandingInstructionPlanFacet.RefillPlan`, without the vault's figures. */
export interface RefillPlan {
  /** What the loans due still lack after the reserve; 0 = nothing is due. */
  gap: bigint;
  room: bigint;
  amount: bigint;
  reason: number;
  nextAt: bigint;
  binding: number;
}

export interface RefillFacts {
  /** The network's switch. Off: no rule can be recorded and none runs. */
  enabled: boolean;
  borrowingId: bigint;
  owner: Address;
  vault: Address;
  /** The one wallet that may record a rule; null when none may (the owner's
   *  account was taken over by a replacement wallet). */
  setter: Address | null;
  /** The one wallet that may end a rule: the vault's owner. */
  ender: Address;
  /** The borrowing's top-up levels; a trigger of 0 = no top-up is set. */
  topUpTriggerHf: bigint;
  topUpTargetHf: bigint;
  /** The highest target the protocol takes. */
  targetMaxHf: bigint;
  /** A basket borrowing: its reserve holds the one leg its owner named. */
  basket: boolean;
  /** What the reserve holds; null until a basket's leg is named. */
  asset: Address | null;
  /** Whether the protocol prices it; null when that could not be read. */
  priced: boolean | null;
  reserved: bigint;
  /** The owner's free balance of the asset in the vault, before any floor;
   *  null when it could not be read. */
  free: bigint | null;
  /** The whole-account reason every automatic step is skipped for now (the
   *  account is locked or replaced); 0 = none. */
  accountSkip: number;
  /** The first counted loan whose collateral sits in another vault. */
  collateralElsewhere: { loanId: bigint; vaultOwner: Address } | null;
  room: RefillRoom;
  plan: RefillPlan;
  nowSec: bigint;
}

export type RefillState =
  | { kind: 'unsupported' }
  /** The loan counts in no borrowing, so no rule can serve it. */
  | { kind: 'noBorrowing'; enabled: boolean }
  | ({ kind: 'ready' } & RefillFacts);

// ─── What the rule is doing ────────────────────────────────────────────

export type RefillStatus =
  | { kind: 'none' }
  | { kind: 'ended' }
  | { kind: 'expired'; at: bigint }
  /** The vault was recovered, or its owner, signers or a payout to the
   *  recovery address changed what the rule was signed under: over for good. */
  | { kind: 'stopped'; why: 'recovered' | 'changed' }
  /** Nothing runs while the vault is locked. */
  | { kind: 'locked' }
  | { kind: 'waiting'; why: 'unlock' | 'spacing'; until: bigint }
  /** The reserve holds another asset than the rule names. */
  | { kind: 'otherAsset' }
  | { kind: 'noRoom'; why: 'window' | 'floor' }
  /** In force, but the borrowing has no top-up set, which a refill serves. */
  | { kind: 'noTopUp' }
  | { kind: 'ready' }
  /** A reason this version does not know. */
  | { kind: 'other'; reason: number };

/**
 * @notice What the rule is doing now, whatever the network's switch says
 *         (state the switch beside it). The vault's reasons come first, in
 *         the vault's order (`LibVaultLienRows.refillBlocker`).
 */
export function refillStatus(f: Pick<RefillFacts, 'room' | 'topUpTriggerHf'>): RefillStatus {
  const { rule, reason, nextAt, windowLeft, aboveFloor } = f.room;
  if (rule === null) return { kind: 'none' };
  if (rule.ended) return { kind: 'ended' };
  switch (reason) {
    case 0:
      break;
    case 2:
      return { kind: 'expired', at: rule.endsAt };
    case 3:
      return { kind: 'locked' };
    case 4:
      return { kind: 'stopped', why: 'recovered' };
    case 5:
      return { kind: 'stopped', why: 'changed' };
    case 6:
      return { kind: 'waiting', why: 'unlock', until: nextAt };
    case 7:
      return { kind: 'waiting', why: 'spacing', until: nextAt };
    case 11:
      return { kind: 'otherAsset' };
    default:
      return { kind: 'other', reason };
  }
  if (f.topUpTriggerHf === 0n) return { kind: 'noTopUp' };
  if (windowLeft === 0n) return { kind: 'noRoom', why: 'window' };
  if (aboveFloor === 0n) return { kind: 'noRoom', why: 'floor' };
  return { kind: 'ready' };
}

/** Whether the rule can still refill, now or later: what "End the rule" is
 *  offered on. A rule that is over does not need ending. */
export function refillLive(s: RefillStatus): boolean {
  return s.kind !== 'none' && s.kind !== 'ended' && s.kind !== 'expired' && s.kind !== 'stopped';
}

/** The levels a refill really acts on: the top-up run serves only loans
 *  below its own trigger, and never past its own target. */
export function effectiveLevels(rule: Pick<RefillRule, 'triggerHf' | 'targetHf'>, topUpTriggerHf: bigint, topUpTargetHf: bigint) {
  return {
    triggerHf: rule.triggerHf < topUpTriggerHf ? rule.triggerHf : topUpTriggerHf,
    targetHf: rule.targetHf < topUpTargetHf ? rule.targetHf : topUpTargetHf,
  };
}

/** What set a refill's amount (`BINDS_*`). */
export type RefillBinding = 'need' | 'perRefill' | 'perDay' | 'floor' | 'spendable';
const BINDINGS: Readonly<Record<number, RefillBinding>> = { 1: 'need', 2: 'perRefill', 3: 'perDay', 4: 'floor', 5: 'spendable' };
export const refillBinding = (code: number): RefillBinding | null => BINDINGS[code] ?? null;

/** Why a refill that was due did not run (`ReserveRefillSkipped.reason`, and
 *  the plan's): the vault's codes, 12 the owner could spend nothing from the
 *  vault, 13 the attempt was refused. */
export type RefillSkip =
  | 'noRule' | 'expired' | 'locked' | 'recovered' | 'changed' | 'unlockWait' | 'spacing'
  | 'amount' | 'perDayUsed' | 'atFloor' | 'otherAsset' | 'nothingSpendable' | 'refused';
const SKIPS: readonly (RefillSkip | null)[] = [
  null, 'noRule', 'expired', 'locked', 'recovered', 'changed', 'unlockWait', 'spacing',
  'amount', 'perDayUsed', 'atFloor', 'otherAsset', 'nothingSpendable', 'refused',
];
export const refillSkip = (code: number): RefillSkip | null => SKIPS[code] ?? null;

// ─── What the contract would refuse, before anyone signs ───────────────

export type RefillRefusal =
  | { code: 'switchOff' }
  | { code: 'notSetter'; setter: Address | null }
  | { code: 'accountLocked' }
  | { code: 'noTopUp' }
  | { code: 'legNotNamed' }
  | { code: 'notPriced' }
  | { code: 'collateralElsewhere'; loanId: bigint; vaultOwner: Address }
  | { code: 'targetAboveMax'; maxHf: bigint }
  | { code: 'triggerNotBelowTarget' }
  | { code: 'zeroLimit'; limit: 'perRefill' | 'perDay' }
  | { code: 'endPassed' };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Why `wallet` cannot record any rule now, in the contract's order. Terms
 *  acceptance and address screening are the surface's own gates. */
export function refillOfferRefusals(f: RefillFacts, wallet: string): RefillRefusal[] {
  const out: RefillRefusal[] = [];
  if (!f.enabled) out.push({ code: 'switchOff' });
  if (f.setter === null || !same(f.setter, wallet)) out.push({ code: 'notSetter', setter: f.setter });
  else if (f.accountSkip !== 0) out.push({ code: 'accountLocked' });
  if (f.topUpTriggerHf === 0n) out.push({ code: 'noTopUp' });
  if (f.asset === null) out.push({ code: 'legNotNamed' });
  else if (f.priced === false) out.push({ code: 'notPriced' });
  if (f.collateralElsewhere !== null) out.push({ code: 'collateralElsewhere', ...f.collateralElsewhere });
  return out;
}

/** What the contract and the vault would refuse in `rule` itself. */
export function refillRuleRefusals(rule: RefillRule, f: Pick<RefillFacts, 'targetMaxHf' | 'nowSec'>): RefillRefusal[] {
  const out: RefillRefusal[] = [];
  if (rule.targetHf > f.targetMaxHf) out.push({ code: 'targetAboveMax', maxHf: f.targetMaxHf });
  if (rule.triggerHf >= rule.targetHf) out.push({ code: 'triggerNotBelowTarget' });
  if (rule.maxPerRefill === 0n) out.push({ code: 'zeroLimit', limit: 'perRefill' });
  if (rule.maxPerWindow === 0n) out.push({ code: 'zeroLimit', limit: 'perDay' });
  if (rule.endsAt <= f.nowSec) out.push({ code: 'endPassed' });
  return out;
}

/** Both lists: everything known now that recording `rule` would be refused
 *  for. Empty is not a verdict: the dry run is. */
export function checkRefillRule(rule: RefillRule, f: RefillFacts, wallet: string): RefillRefusal[] {
  return [...refillOfferRefusals(f, wallet), ...refillRuleRefusals(rule, f)];
}

// ─── Reads ─────────────────────────────────────────────────────────────

/** How a surface reads: every call answered at ONE block, that block's time,
 *  and its own test for a selector the Diamond does not route. */
export interface RefillIo {
  /** A read of the Diamond. */
  read<T>(functionName: string, args?: readonly unknown[]): Promise<T>;
  /** A read of any contract (`eth_call`, whatever its mutability). */
  readAt<T>(to: Address, abi: Abi, functionName: string, args?: readonly unknown[]): Promise<T>;
  blockTime(): Promise<bigint>;
  isMissing(e: unknown): boolean;
}

/** `LiquidityStatus.Liquid`, `AssetType.ERC20`. */
const ERC20 = 0;

/** The rule and the vault's figures for it, from the owner's vault. */
export async function readRefillRoom(io: Pick<RefillIo, 'readAt'>, vault: Address, borrowingId: bigint): Promise<RefillRoom> {
  const data = encodeFunctionData({ abi: VAULT_REFILL_ABI, functionName: 'refillRoomOf', args: [borrowingId] });
  const ret = await io.readAt<Hex>(vault, VAULT, 'ledger', [data]);
  const v = decodeFunctionResult({ abi: VAULT_REFILL_ABI, functionName: 'refillRoomOf', data: ret });
  const r = v.rule;
  return {
    rule:
      r.commitment === NO_COMMITMENT
        ? null
        : {
            commitment: r.commitment,
            asset: r.asset,
            ended: r.ended,
            triggerHf: r.triggerHf,
            targetHf: r.targetHf,
            floor: r.floor,
            maxPerRefill: r.maxPerRefill,
            maxPerWindow: r.maxPerWindow,
            endsAt: r.endsAt,
          },
    room: v.room,
    reason: v.reason,
    nextAt: v.nextAt,
    windowLeft: v.windowLeft,
    aboveFloor: v.aboveFloor,
    window: v.window,
    spacing: v.spacing,
  };
}

/** Everything a refill surface states for the borrowing `loanId` counts in. */
export async function readReserveRefillWith(io: RefillIo, loanId: bigint): Promise<RefillState> {
  const first = await readSwitch(io);
  if (first === null) return { kind: 'unsupported' };
  const borrowingId = await io.read<bigint>('borrowingOf', [loanId]);
  if (borrowingId === 0n) return { kind: 'noBorrowing', enabled: first };
  return readBorrowing(io, borrowingId, first);
}

/** The same for a borrowing named directly (its loans may all have left). */
export async function readReserveRefillOf(io: RefillIo, borrowingId: bigint): Promise<RefillState> {
  const enabled = await readSwitch(io);
  return enabled === null ? { kind: 'unsupported' } : readBorrowing(io, borrowingId, enabled);
}

async function readSwitch(io: RefillIo): Promise<boolean | null> {
  try {
    return await io.read<boolean>('reserveRefillEnabled');
  } catch (e) {
    if (io.isMissing(e)) return null;
    throw e;
  }
}

async function readBorrowing(io: RefillIo, borrowingId: bigint, enabled: boolean): Promise<RefillState> {
  const b = await io.read<{
    owner: Address;
    collateralAsset: Address;
    instructions: { topUpTriggerHf: bigint; topUpTargetHf: bigint };
    countedLoans: readonly bigint[];
  }>('getBorrowing', [borrowingId]);
  const [vault, reserve, cfg, plan, nowSec, loans] = await Promise.all([
    io.read<Address>('getUserVaultAddress', [b.owner]),
    io.read<{ collateralAsset: Address; collateralReserve: bigint; accountSkipNow: number }>('getBorrowingReserve', [borrowingId, b.owner]),
    io.read<{ targetMaxHf: bigint }>('getStandingInstructionConfig'),
    io.read<RefillPlan>('refillPlan', [borrowingId]),
    io.blockTime(),
    Promise.all(b.countedLoans.map(async (id) => ({ id, borrower: (await io.read<{ borrower: Address }>('getLoanDetails', [id])).borrower }))),
  ]);
  const asset = same(reserve.collateralAsset, ZERO) ? null : reserve.collateralAsset;
  const [room, ender, priced, free] = await Promise.all([
    readRefillRoom(io, vault, borrowingId),
    io.readAt<Address>(vault, VAULT, 'vaultOwner'),
    asset === null ? null : io.read<unknown>(LIQUIDITY_ANSWER, [asset]).then(liquidNow, () => null),
    asset === null ? null : io.read<bigint>('freeHolding', [b.owner, ERC20, asset, 0n]).catch(() => null),
  ]);
  const away = loans.find((l) => !same(l.borrower, b.owner));
  return {
    kind: 'ready',
    enabled,
    borrowingId,
    owner: b.owner,
    vault,
    setter: same(ender, b.owner) ? b.owner : null,
    ender,
    topUpTriggerHf: BigInt(b.instructions.topUpTriggerHf),
    topUpTargetHf: BigInt(b.instructions.topUpTargetHf),
    targetMaxHf: BigInt(cfg.targetMaxHf),
    basket: same(b.collateralAsset, ZERO),
    asset,
    priced,
    reserved: reserve.collateralReserve,
    free,
    accountSkip: Number(reserve.accountSkipNow),
    collateralElsewhere: away ? { loanId: away.id, vaultOwner: away.borrower } : null,
    room,
    plan: {
      gap: plan.gap,
      room: plan.room,
      amount: plan.amount,
      reason: Number(plan.reason),
      nextAt: plan.nextAt,
      binding: Number(plan.binding),
    },
    nowSec,
  };
}

// ─── Ending the rule, and what a transaction recorded ──────────────────

/** The call that ends the rule: on the vault, by its owner, whatever the
 *  network's switch. It moves nothing. */
export function endRefillCall(vault: Address, borrowingId: bigint) {
  return {
    address: vault,
    abi: VAULT,
    functionName: 'ledger' as const,
    args: [encodeFunctionData({ abi: VAULT_REFILL_ABI, functionName: 'endRefillRule', args: [borrowingId] })] as const,
  };
}

/** `LibVaultLienTypes.key(RESERVE, reserveRef(borrowingId, 1))`: how the
 *  vault's events name a borrowing's collateral reserve. */
export function refillRowKey(borrowingId: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }], [5, (borrowingId << 8n) | 1n]));
}

/** The commitment `setRefillRule` recorded for the borrowing, from the
 *  Diamond's own log; null when the transaction recorded none. */
export function refillRuleSet(logs: readonly Log[], diamond: Address, borrowingId: bigint): Hex | null {
  const events = parseEventLogs({
    abi: DIAMOND_ABI_VIEM as Abi,
    logs: logs.filter((l) => same(l.address, diamond)),
    eventName: 'ReserveRefillRuleSet',
    strict: false,
  }) as unknown as { args: { borrowingId?: bigint; commitment?: Hex } }[];
  return events.find((e) => e.args.borrowingId === borrowingId)?.args.commitment ?? null;
}

/** Whether the vault's own log says the borrowing's rule ended. */
export function refillRuleEnded(logs: readonly Log[], vault: Address, borrowingId: bigint): boolean {
  const key = refillRowKey(borrowingId);
  return parseEventLogs({ abi: VAULT_REFILL_ABI, logs: logs.filter((l) => same(l.address, vault)), eventName: 'RefillRuleEnded' }).some(
    (e) => e.args.key === key,
  );
}
