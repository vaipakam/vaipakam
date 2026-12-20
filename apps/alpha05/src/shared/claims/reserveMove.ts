/**
 * #4534 — move a collateral reserve from one of the owner's borrowings to
 * another, as one signed batch.
 *
 * A collateral reserve (kind 1) is the owner's own collateral token, set
 * aside in their own vault for one borrowing, which a standing top-up
 * instruction draws on. Moving it is two protocol steps in one transaction
 * (`MulticallFacet.multicall`, the signer the caller of both, all or
 * nothing):
 *   1. `withdrawBorrowingReserve(account, from, 1, amount)` releases the
 *      amount back into the owner's own free vault balance;
 *   2. `fundCollateralReserveFromVault(to, 0, amount, proof)` sets that
 *      same balance aside for the other borrowing.
 * No token leaves the vault in either step. The second step carries the
 * owner's `Reserve` commitment (the token, the amount, the destination
 * borrowing, kind 1), signed in the vault's own domain, good once and until
 * the transaction's deadline. A Permit2 proof is refused there.
 *
 * The app's own rule (this module) only refuses what it can read for
 * certain: a pause, a flagged wallet, nothing reserved, the same borrowing,
 * a borrowing this wallet does not own, a different collateral token, or an
 * amount above the reserve. Everything else (the account's manager, a lock,
 * a protected account's Ready balance, whether the collateral is priced) is
 * the protocol's dry run's to say.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { StandingInstructionPlanFacetABI } from '@vaipakam/contracts/abis';
import { RESERVE_COLLATERAL as LIB_RESERVE_COLLATERAL, reserveCommitment } from '@vaipakam/lib/vaultFundingCommitment';
import { signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import type { CopyAccess } from '../copy/useCopy';
import { closed, OPEN, unknownVerdict, type Refusal, type Verdict } from '../eligibility/types';
import { answerOrNull } from '../reads/answer';
import { frozenRefusal, type FrozenState } from '../sanctions/posture';
import { batchCall, type BatchStep } from '../tx/batch';
import { freshNonce, signedProof, type Proved, type VaultProof } from '../post/vaultCommit';
import { RESERVE_COLLATERAL, STANDING, type CollateralReserve } from './reserve';

type Hex = `0x${string}`;

const PLAN = StandingInstructionPlanFacetABI as Abi;
const ZERO = /^0x0{40}$/i;

// The app's kind and the commitment builder's kind are one number.
if (RESERVE_COLLATERAL !== LIB_RESERVE_COLLATERAL) throw new Error('collateral reserve kind drifted');

/** The destination borrowing as the move reads it: its owner and its
 *  collateral token, and what this wallet already reserved in it. */
export interface MoveTarget {
  borrowingId: bigint;
  owner: Hex;
  asset: Hex;
  reserved: bigint;
}

/** `getBorrowingReserve(to, wallet)` for the destination, at `blockNumber`;
 *  null when unread. A borrowing that does not exist reads with no owner. */
export async function readMoveTarget(c: PublicClient, diamond: Hex, to: bigint, wallet: Hex, blockNumber: bigint): Promise<MoveTarget | null> {
  const v = await answerOrNull(
    c.readContract({ address: diamond, abi: PLAN, functionName: 'getBorrowingReserve', args: [to, wallet], blockNumber }) as Promise<{
      owner: Hex;
      collateralAsset: Hex;
      collateralReserve: bigint;
    }>,
  );
  return v === null ? null : { borrowingId: to, owner: v.owner, asset: v.collateralAsset, reserved: v.collateralReserve };
}

/** The two steps, in order, for `amount` moved from `from` to `to`. */
export function moveSteps(account: Hex, from: bigint, to: bigint, amount: bigint, proof: VaultProof): BatchStep[] {
  return [
    { abi: STANDING, functionName: 'withdrawBorrowingReserve', args: [account, from, RESERVE_COLLATERAL, amount] },
    { abi: STANDING, functionName: 'fundCollateralReserveFromVault', args: [to, 0n, amount, proof] },
  ];
}

/** The batch as one contract call. */
export function moveCall(account: Hex, from: bigint, to: bigint, amount: bigint, proof: VaultProof) {
  return batchCall(moveSteps(account, from, to, amount, proof));
}

/** The typed data the owner signs: the `Reserve` commitment for the
 *  destination, in the vault's own domain. `loanId` is 0 because the call
 *  names the borrowing. */
export function moveTypedData(chainId: number, vault: Hex, asset: Hex, to: bigint, amount: bigint, nonce: bigint, deadline: bigint) {
  return signatureProofTypedData(reserveCommitment({ asset, amount, borrowingId: to, loanId: 0n, kind: RESERVE_COLLATERAL }, { nonce, deadline }), chainId, vault);
}

/** How the send step proves the commitment: read the vault, name the
 *  prompt, then ask the wallet to sign. */
export interface MoveProveIo {
  chainId: number;
  readVault: () => Promise<Hex>;
  say: () => void;
  sign: (typed: ReturnType<typeof moveTypedData>) => Promise<Hex>;
}

/** The send step's proof, good until `deadline`. The vault is read before
 *  any prompt, so an unread vault stops with nothing signed. */
export async function proveMove(io: MoveProveIo, asset: Hex, to: bigint, amount: bigint, deadline: bigint): Promise<Proved> {
  let vault: Hex;
  try {
    vault = await io.readVault();
  } catch (error) {
    return { kind: 'no-vault', error };
  }
  const nonce = freshNonce();
  io.say();
  try {
    const sig = await io.sign(moveTypedData(io.chainId, vault, asset, to, amount, nonce, deadline));
    return { kind: 'proved', proof: signedProof(nonce, deadline, sig) };
  } catch (error) {
    return { kind: 'not-signed', error };
  }
}

/** What the move's rule reads. */
export interface MoveFacts {
  from: bigint;
  /** The source reserve; null when unread. */
  source: CollateralReserve | null;
  /** The destination; null when unread. */
  target: MoveTarget | null;
  amount: bigint;
  paused: boolean | null;
  frozen?: FrozenState;
}

/**
 * The move's rule, in the order the steps check it: the pause (both steps
 * stop under it), the sanctions screen on the caller (only a flagged wallet
 * is refused here), what the source holds, then the destination (another
 * borrowing, one this wallet owns, on the same collateral token), then the
 * amount.
 */
export function moveVerdict(f: MoveFacts, wallet: Hex, copy: Pick<CopyAccess, 'text'>, readAt: number): Verdict {
  const { text } = copy;
  const refuse = (code: string, reason: string, switchClass: '2' | null = null): Verdict =>
    closed([{ code, reason, reopensAt: null, remedy: null } satisfies Refusal], switchClass, readAt, 'own');
  if (f.paused === null) return unknownVerdict(text('reserveMove.unread'));
  if (f.paused) return refuse('EnforcedPause', text('reserveMove.paused'), '2');
  if (f.frozen === 'flagged') return closed([frozenRefusal('flagged', copy)], null, readAt, 'own');
  if (f.source === null) return unknownVerdict(text('reserveMove.unread'));
  if (f.source.reserved === 0n) return refuse('LoanReserveZeroAmount', text('reserveMove.nothing'));
  if (f.target === null) return unknownVerdict(text('reserveMove.targetUnread'));
  if (f.target.borrowingId === f.from) return refuse('ReserveMoveSameBorrowing', text('reserveMove.same'));
  if (ZERO.test(f.target.owner)) return refuse('BorrowingNotFound', text('reserveMove.noBorrowing'));
  if (f.target.owner.toLowerCase() !== wallet.toLowerCase()) return refuse('BorrowingNotOwner', text('reserveMove.notOwner'));
  if (f.target.asset.toLowerCase() !== f.source.asset.toLowerCase()) return refuse('ReserveMoveOtherToken', text('reserveMove.otherToken'));
  if (f.amount === 0n) return refuse('LoanReserveZeroAmount', text('reserveMove.zero'));
  if (f.amount > f.source.reserved) return refuse('ReserveMoveAboveReserve', text('reserveMove.above'));
  return { ...OPEN, readAt, rail: 'own' };
}

/** What the transaction recorded for the move: the release from `from`
 *  and the reservation for `to`, each with what stays reserved after it. */
export interface MoveRecord {
  released: { asset: Hex; amount: bigint; left: bigint } | null;
  reserved: { asset: Hex; amount: bigint; total: bigint } | null;
}

export function moveLogs(logs: readonly Log[], diamond: Hex, from: bigint, to: bigint, holder: Hex): MoveRecord {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: STANDING, logs: [...own], strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  const mine = (e: { args: Record<string, unknown> }, id: bigint) =>
    Number(e.args.kind) === RESERVE_COLLATERAL && BigInt(String(e.args.borrowingId ?? -1)) === id && String(e.args.holder).toLowerCase() === holder.toLowerCase();
  const out = events.find((e) => e.eventName === 'BorrowingReserveWithdrawn' && mine(e, from));
  const into = events.find((e) => e.eventName === 'BorrowingReserveFundedFromVault' && mine(e, to));
  return {
    released: out ? { asset: out.args.asset as Hex, amount: BigInt(String(out.args.amount)), left: BigInt(String(out.args.reserved)) } : null,
    reserved: into ? { asset: into.args.asset as Hex, amount: BigInt(String(into.args.amount)), total: BigInt(String(into.args.reserved)) } : null,
  };
}
