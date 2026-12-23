/**
 * LN-53 — where a wallet stands with the sanctions screen, read from the
 * protocol's own views, and what that means for money the protocol holds for
 * it (RB-FROZEN).
 *
 * The protocol never seizes a flagged party's proceeds and never lets a
 * close-out wait on them: a repayment, a default or a liquidation completes
 * and the other party receives what its side recovers, while the flagged
 * party's share is parked in a vault, locked, until the wallet is de-listed.
 * What the app can say from the chain:
 * - no screen configured: nothing is frozen on this chain;
 * - the screen flags the wallet: every claim refuses it now (each claim
 *   screens its caller first), so what is held for it waits, locked, not lost;
 * - the screen cannot be read, and the wallet, or the source its vault is
 *   barred for (VLT-173), was confirmed flagged before: the protocol still
 *   treats it as flagged, so every claim refuses it as above, until the screen
 *   answers again. An outage alone never freezes anyone else;
 * - otherwise nothing is frozen for this wallet.
 * Whether the wallet is barred is the protocol's own answer
 * (`isRecipientBarred`); the screen's status says why.
 *
 * What it cannot say: which loan sides recorded this wallet as their frozen
 * party (the protocol keeps that per loan with no view), so a claim on a side
 * frozen for an EARLIER holder is refused only by the dry run, whose refusal
 * is then stated in these words too (#3340 asks for the view).
 */
import type { Abi, PublicClient } from 'viem';
import { ProfileFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import type { Refusal } from '../eligibility/types';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const PROFILE = ProfileFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';

/** `LibVaipakam.SanctionsRead`, in its order. */
const READS = ['clean', 'flagged', 'unavailable'] as const;
export type SanctionsRead = (typeof READS)[number];

export interface SanctionsPosture {
  /** A screen is configured on this chain; null when unread. */
  configured: boolean | null;
  /** The screen's answer for the wallet; null when unread or not asked
   *  (no screen configured). */
  read: SanctionsRead | null;
  /** The protocol's own answer to "is this wallet barred now": flagged, or
   *  confirmed flagged before (itself or its vault's declared source) while
   *  the screen cannot be read; null when unread or not asked. */
  barred: boolean | null;
}

/** The wallet's posture at one block (or the head). Every read is a
 *  contract's own answer or null; a failed source is thrown, so the own rail
 *  tries the next one. */
export async function readSanctionsPosture(c: PublicClient, diamond: Hex, account: Hex, blockNumber?: bigint): Promise<SanctionsPosture> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const read = <T>(functionName: string, args: readonly unknown[] = []) =>
    answerOrNull(c.readContract({ address: diamond, abi: PROFILE, functionName, args, ...at }) as Promise<T>);
  const oracle = await read<Hex>('getSanctionsOracle');
  if (oracle === null) return { configured: null, read: null, barred: null };
  if (oracle.toLowerCase() === ZERO) return { configured: false, read: null, barred: null };
  const [status, barred] = await Promise.all([read<number | bigint>('sanctionsStatus', [account]), read<boolean>('isRecipientBarred', [account])]);
  return { configured: true, read: status === null ? null : (READS[Number(status)] ?? null), barred };
}

/** What the posture means for money held for the wallet:
 *  - `flagged`: the screen flags it, so nothing can be collected now;
 *  - `outage`: the screen cannot be read and the wallet (or its vault's
 *    declared source) was confirmed flagged before, so nothing can be collected until it can;
 *  - `unknown`: the posture could not be read;
 *  - null: nothing is frozen for this wallet. */
export type FrozenState = 'flagged' | 'outage' | 'unknown' | null;

export function frozenState(p: SanctionsPosture | null | undefined): FrozenState {
  if (!p || p.configured === null) return 'unknown';
  if (!p.configured) return null;
  if (p.barred === null || p.read === null) return 'unknown';
  if (!p.barred) return null;
  return p.read === 'unavailable' ? 'outage' : 'flagged';
}

/** Why the protocol refuses this wallet itself on every step that opens
 *  nothing (a claim, a withdrawal, a payment), or null when it does not. It
 *  bars a flagged wallet and one confirmed flagged before during an outage
 *  alike (`isRecipientBarred`), so a step closed for one is closed for both;
 *  only the words differ. An unread standing bars nobody: the dry run decides. */
export function callerBar(state: FrozenState | undefined): 'flagged' | 'outage' | null {
  return state === 'flagged' || state === 'outage' ? state : null;
}

/** The answer the protocol acts on when the wallet opens something: a
 *  deposit into its vault, an adoption, an offer. It covers the whole screen,
 *  so it can refuse a wallet whose own money is not frozen
 *  ({@link frozenState} answers for that: withdrawals, claims, repayments).
 *  - `flagged` and `unavailable` are both refused;
 *  - `unknown`: the answer could not be read;
 *  - null: the screen lets the step go, also where no screen is set. */
export type OpeningState = 'flagged' | 'unavailable' | 'unknown' | null;

export async function readOpeningState(c: PublicClient, diamond: Hex, account: Hex, blockNumber?: bigint): Promise<OpeningState> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const status = await answerOrNull(
    c.readContract({ address: diamond, abi: PROFILE, functionName: 'openingSanctionsStatus', args: [account], ...at }) as Promise<number>,
  );
  const read = status === null ? undefined : READS[Number(status)];
  return read === undefined ? 'unknown' : read === 'clean' ? null : read;
}

/** Whether a preview's one "screened" answer for these wallets means the
 *  screen can't be read, not that one of them is flagged. A preview of an
 *  opening step reports both with the same code. */
export async function screenOutage(c: PublicClient, diamond: Hex, wallets: readonly Hex[], blockNumber?: bigint): Promise<boolean> {
  const states = await Promise.all(wallets.map((w) => readOpeningState(c, diamond, w, blockNumber)));
  return !states.includes('flagged') && states.includes('unavailable');
}

/** The errors with which a claim refuses a frozen party: the caller is
 *  flagged, or a fail-closed release could not prove the recorded party
 *  clean (`SanctionsOracleUnavailable` when the screen cannot be read). */
const FROZEN_CODES = new Set(['SanctionedAddress', 'SanctionsOracleUnavailable']);

export function isFrozenRefusal(r: Pick<Refusal, 'code'> | null | undefined): boolean {
  return !!r && FROZEN_CODES.has(r.code);
}

const FROZEN_WORDS = {
  flagged: 'frozen.claimFlagged',
  outage: 'frozen.claimOutage',
  recorded: 'frozen.claimRecorded',
  recordedOutage: 'frozen.claimRecordedOutage',
} as const;

/** The refusal a claim states for a frozen party, in one set of words
 *  everywhere: `flagged` and `outage` for this wallet ({@link callerBar}),
 *  `recorded` and `recordedOutage` for a party the protocol recorded on that
 *  loan side (the app cannot read who), as the dry run refused it. */
export function frozenRefusal(kind: keyof typeof FROZEN_WORDS, copy: Pick<CopyAccess, 'text'>): Refusal {
  return { code: 'SanctionedAddress', reason: copy.text(FROZEN_WORDS[kind]), reopensAt: null, remedy: null };
}

/** A claim's sanctions refusal from the dry run, once this wallet's own
 *  standing did not close it: a party recorded on the loan side, whose
 *  release waits for the screen when that is what could not be read. */
export function recordedRefusal(dryRun: Pick<Refusal, 'code'>, copy: Pick<CopyAccess, 'text'>): Refusal {
  return frozenRefusal(dryRun.code === 'SanctionsOracleUnavailable' ? 'recordedOutage' : 'recorded', copy);
}
