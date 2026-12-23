// apps/keeper/src/claimRunUpkeep.ts
//
// #4738 — the COLLECTION RUN, step 9 of `protocolUpkeep`: the keeper's call of
// `ClaimFacet.runClaim(loanId, borrowerSide)` for a repaid loan's side whose
// holder allowed anyone to run its collection (#4736, VLT-036 / VLT-046).
//
// A holder may allow, side by side (`setClaimRunConsent`), that anyone run
// that side's collection once the loan is repaid. The run is the holder's own
// claim: it pays exactly what the holder's claim pays, into the holder's own
// vault, and the caller names no recipient, swap or route and is paid
// nothing. Without a caller the payout waits in the claim row until the
// holder claims it, so the step is permissionless work that needs a keeper
// (`contracts/permissionless-steps.json`).
//
// Per chain, per run:
//
//   1. NOMINATE — no view lists the allowances, so the indexer's ledger of
//      `ClaimRunConsentSet` nominates them: a page a run, rotating above a
//      stored floor every row before which names a side with nothing left to
//      run (`ledgerRotation.ts`; the floor moves only on what the finalized
//      block shows). A row that withdraws an allowance names nothing.
//   2. READ — for each side named: the allowance (`getClaimRunConsent`: the
//      holder it names and whether it is still in force), the loan's status
//      (`getLoanDetails`) and whether the side's claim was already taken
//      (`getClaimableAmount`), plus the chain's switch (`claimRunEnabled`).
//   3. RUN — a side is due when the switch is on, its allowance is in force,
//      the loan is Repaid and the side's claim is not taken. Each is
//      simulated first, and counts as run only when its receipt carries the
//      side's own `ClaimRunFor`. A side the holder claimed, or whose
//      allowance lapsed, between the read and the send
//      (`ClaimRunNotAllowed`) is a race, not a fault.
//
// A side is finished for the floor when nothing can ever be run for it: its
// allowance is gone or no longer in force (the token moved, it was used or
// withdrawn), its claim was taken, or its loan ended in a state other than
// Repaid (a default, a liquidation, a settlement: those claims stay the
// holder's own). A side on a loan still Active or FallbackPending waits.
//
// The step moves no value of the keeper's and is paid nothing; the payout is
// the side's ordinary claim event, into the holder's own vault.
//
// Gated by KEEPER_ENABLED + PROTOCOL_UPKEEP_ENABLED + CLAIM_RUN_ENABLED.
// Ships disarmed.

import { decodeEventLog, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { ClaimFacetABI, ClaimViewFacetABI, LoanFacetABI } from '@vaipakam/contracts/abis';
import { deadlineClient, PastRunDeadline, settledGroupedRead } from './batchRead';
import { boundedCall, finalizedBy } from './passReader';
import { shortErr } from './callErrors';
import type { EventLedger } from './eventLedger';
import { attemptOrder, readLedgerRotation, type LedgerRotation } from './ledgerRotation';
import { priorStageCutoffMs, readCutoffMs } from './runWindow';
import type { FinalBlock, ScanCursors } from './scanCursors';
import type { StepSender } from './stepSender';

export const CLAIM_RUN_ABI = [...(ClaimFacetABI as Abi), ...(ClaimViewFacetABI as Abi), ...(LoanFacetABI as Abi)] as Abi;

/** Ledger rows of allowances read per run, rotating above the floor. */
export const CONSENT_PAGE = 200;
export const CONSENT_FLOOR_ITEM = 'claim-run-floor';
export const CONSENT_NEXT_ITEM = 'claim-run-next';
const CONSENT_EVENT = 'ClaimRunConsentSet';
/** Sides read per aggregate (three reads each). */
const READ_CHUNK = 40;
/** The refusal that means the side's allowance or loan changed since it was read. */
export const CLAIM_RUN_RACES: readonly string[] = ['ClaimRunNotAllowed'];

/** `LibVaipakam.LoanStatus`, by ordinal. */
export const LOAN_ACTIVE = 0;
export const LOAN_REPAID = 1;
export const LOAN_FALLBACK_PENDING = 4;

const ZERO_ADDRESS = /^0x0{40}$/i;

/** One side of one loan an allowance names. */
export interface ClaimSide {
  loanId: bigint;
  borrowerSide: boolean;
}

/** What the chain says of one side, at one block. */
export interface SideState {
  /** The allowance names a holder and is still in force. */
  inForce: boolean;
  /** `LibVaipakam.LoanStatus` ordinal. */
  status: number;
  /** The side's claim was already taken. */
  claimed: boolean;
}

/** What the step reads and signs with. */
export interface ClaimRunDeps {
  /** Plain client for every read here; each read carries its own cutoff. */
  readClient: PublicClient;
  sendDeadline: number;
  /** Where the rotated reads start this run. */
  visit: number;
  cursors: ScanCursors;
  ledger: EventLedger;
  finalized: () => Promise<FinalBlock | null>;
}

/** What the step did on one chain. */
export interface ClaimRunReport {
  /** Why it did nothing this run, when it did nothing. */
  off: string | null;
  /** Sides the ledger page named. */
  nominated: number;
  /** Sides due to run this run. */
  due: number;
  /** Sides whose allowance is in force on a loan not yet repaid. */
  waiting: number;
  /** Runs that landed, each confirmed by its own `ClaimRunFor`: `loan:side`. */
  ran: string[];
  /** Runs that landed whose receipt carried no `ClaimRunFor` for the side,
   *  or whose receipt was not read. */
  landedUnconfirmed: string[];
}

export function emptyClaimRunReport(): ClaimRunReport {
  return { off: null, nominated: 0, due: 0, waiting: 0, ran: [], landedUnconfirmed: [] };
}

/** `loan 7 borrower` / `loan 7 lender`. */
export const sideLabel = (k: ClaimSide) => `${k.loanId}:${k.borrowerSide ? 'borrower' : 'lender'}`;

/** The step's figures for the run's line. */
export function describeClaimRun(r: ClaimRunReport | null): string[] {
  if (r === null) return ['claim-run=off (CLAIM_RUN_ENABLED not armed)'];
  if (r.off !== null) return [`claim-run=not worked (${r.off})`];
  const list = (xs: readonly string[]) => xs.join(',') || 'none';
  return [
    `claim-run-nominated=${r.nominated} sides, ${r.due} due, ${r.waiting} waiting on a loan not yet repaid`,
    `claim-run-ran=${list(r.ran)}`,
    ...(r.landedUnconfirmed.length > 0 ? [`claim-run-unconfirmed=${list(r.landedUnconfirmed)} (landed, and its receipt showed no ClaimRunFor for the side)`] : []),
  ];
}

/** The side a ledger row names, or null: a withdrawal, or a row not readable. */
export function consentNominee(args: Record<string, unknown>): ClaimSide | null {
  const allowed = args.allowed;
  if (allowed !== true && allowed !== 'true') return null;
  const side = args.borrowerSide;
  if (side !== true && side !== false && side !== 'true' && side !== 'false') return null;
  try {
    const loanId = BigInt(String(args.loanId));
    return loanId > 0n ? { loanId, borrowerSide: side === true || side === 'true' } : null;
  } catch {
    return null;
  }
}

/** Nothing can ever be run for the side: the floor may pass its rows. */
export function sideDone(st: SideState | undefined): boolean {
  if (st === undefined) return false;
  if (!st.inForce) return true;
  if (st.status === LOAN_REPAID) return st.claimed;
  // A loan still open may yet be repaid; any other state never runs.
  return st.status !== LOAN_ACTIVE && st.status !== LOAN_FALLBACK_PENDING;
}

/** The side may be run now, the switch aside. */
export function sideDue(st: SideState | undefined): boolean {
  return st !== undefined && st.inForce && st.status === LOAN_REPAID && !st.claimed;
}

const sideKey = (k: ClaimSide) => `${k.loanId}:${k.borrowerSide ? 1 : 0}`;

/** Each side's state from its three reads, or nothing when one failed. */
function readStates(raw: ReadonlyMap<ClaimSide, readonly { status: string; result?: unknown }[]>): Map<string, SideState> {
  const out = new Map<string, SideState>();
  for (const [k, res] of raw) {
    const [consent, loan, claim] = res;
    if (consent?.status !== 'success' || loan?.status !== 'success' || claim?.status !== 'success') continue;
    try {
      const [holder, inForce] = consent.result as readonly [Address, boolean];
      const status = Number((loan.result as { status: number | bigint }).status);
      const claimed = (claim.result as readonly [Address, bigint, boolean])[2];
      if (typeof inForce !== 'boolean' || typeof claimed !== 'boolean' || !Number.isInteger(status)) continue;
      out.set(sideKey(k), { inForce: inForce && !ZERO_ADDRESS.test(String(holder)), status, claimed });
    } catch {
      // A result of another shape is not read.
    }
  }
  return out;
}

/** One chain's step. It never throws for running out of time: a stage that
 *  reaches its cutoff is reported in the step's own report. */
export async function runClaimRuns(chainId: number, diamond: Address, sender: StepSender, deps: ClaimRunDeps): Promise<ClaimRunReport> {
  const out = emptyClaimRunReport();
  // The side reads stop by the read cutoff, which reserves the sends' time;
  // the ledger page and the switch a stage reserve before that.
  const readCutoff = readCutoffMs(deps.sendDeadline);
  const gateCutoff = priorStageCutoffMs(readCutoff);
  const gateClient = deadlineClient(deps.readClient, gateCutoff);

  // 1. Nominate.
  let page: LedgerRotation<ClaimSide> | null;
  try {
    page = await readLedgerRotation<ClaimSide>({
      ledger: deps.ledger,
      cursors: deps.cursors,
      chainId,
      kinds: [CONSENT_EVENT],
      floorItem: CONSENT_FLOOR_ITEM,
      nextItem: CONSENT_NEXT_ITEM,
      limit: CONSENT_PAGE,
      nominee: (row) => consentNominee(row.args),
      id: sideKey,
      cutoff: gateCutoff,
    });
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    sender.noteUnread('claim-run', `the event ledger of collection allowances (${shortErr(err)})`);
    out.off = 'the event ledger of collection allowances was not read by its stage cutoff';
    return out;
  }
  if (page === null) {
    sender.noteUnread('claim-run', 'the event ledger of collection allowances');
    out.off = 'the event ledger of collection allowances could not be read';
    return out;
  }
  const sides = page.nominees;
  out.nominated = sides.length;

  const statesAt = async (ks: readonly ClaimSide[], blockNumber?: bigint) =>
    readStates(
      await settledGroupedRead(
        deps.readClient,
        ks,
        READ_CHUNK,
        (k) => [
          { address: diamond, abi: CLAIM_RUN_ABI, functionName: 'getClaimRunConsent', args: [k.loanId, k.borrowerSide] },
          { address: diamond, abi: CLAIM_RUN_ABI, functionName: 'getLoanDetails', args: [k.loanId] },
          { address: diamond, abi: CLAIM_RUN_ABI, functionName: 'getClaimableAmount', args: [k.loanId, !k.borrowerSide] },
        ],
        `protocolUpkeep claim-run sides${blockNumber === undefined ? '' : ' (finalized)'}`,
        readCutoff,
        deps.visit,
        blockNumber,
      ),
    );
  const lift = (head: ReadonlyMap<string, SideState>) =>
    page.liftFloor(finalizedBy(readCutoff, deps.finalized), (k) => sideDone(head.get(sideKey(k))), async (ks, block) => {
      const at = await statesAt(ks, block.number);
      return (k) => sideDone(at.get(sideKey(k)));
    });
  if (sides.length === 0) {
    await lift(new Map());
    return out;
  }

  // 2. Read.
  let enabled: boolean;
  try {
    enabled = await boundedCall(gateCutoff, "the collection run's switch", () =>
      gateClient.readContract({ address: diamond, abi: CLAIM_RUN_ABI, functionName: 'claimRunEnabled' }) as Promise<boolean>,
    );
  } catch (err) {
    sender.noteUnread('claim-run', `the collection run's switch (${shortErr(err)})`);
    out.off = "the collection run's switch could not be read";
    return out;
  }
  const head = await statesAt(sides);
  const unread = sides.filter((k) => !head.has(sideKey(k)));
  if (unread.length > 0) sender.noteUnread('claim-run', `the allowance, loan or claim of ${unread.length} side(s) the ledger names`);
  await lift(head);
  const due = sides.filter((k) => sideDue(head.get(sideKey(k))));
  out.due = due.length;
  out.waiting = sides.filter((k) => {
    const st = head.get(sideKey(k));
    return st !== undefined && st.inForce && (st.status === LOAN_ACTIVE || st.status === LOAN_FALLBACK_PENDING);
  }).length;
  if (!enabled) {
    out.off = 'collections run by others are switched off on this chain (claimRunEnabled is false)';
    return out;
  }

  // 3. Run, from a point that moves each run, so a side refused in simulation
  // at the top cannot hold back the ones below it.
  for (const i of attemptOrder(due.length, deps.visit)) {
    if (sender.stopped || sender.budgetReached.has('claim-run')) break;
    const k = due[i]!;
    const label = sideLabel(k);
    // eslint-disable-next-line no-await-in-loop
    const res = await sender.call('claim-run', label, 'runClaim', [k.loanId, k.borrowerSide]);
    if (res !== 'landed') continue;
    if (sender.receipt !== null && ranFor(diamond, k, sender.receipt.logs)) out.ran.push(label);
    else out.landedUnconfirmed.push(label);
  }
  return out;
}

/** Whether the receipt carries the side's own `ClaimRunFor`. */
export function ranFor(diamond: Address, k: ClaimSide, logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]): boolean {
  for (const log of logs) {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: CLAIM_RUN_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    if (ev.eventName !== 'ClaimRunFor') continue;
    const a = ev.args as unknown as { loanId: bigint; borrowerSide: boolean };
    if (a.loanId === k.loanId && a.borrowerSide === k.borrowerSide) return true;
  }
  return false;
}
