// apps/keeper/src/walletCommitments.ts
//
// #3734 — the ONE read of what a wallet has standing that the Terms opening
// rule can refuse once a new version is in force (TermsAcceptanceEnforcement
// Design §5.2): the commitments a wallet that is not current would find
// stopped, or would be unable to change, on the date.
//
// Every source is read in full, paged to its end, and the read is all or
// nothing: a source that fails makes the whole read UNREAD, named, and never
// "no commitments". A wallet read in part is tried again on a later run.
//
// The kinds, and the rule each answers to (the rule's hosts, found from
// `LibTerms.requireMayOpen` / `requireCurrentTerms`):
//
//   offers       An open offer on the book (`getUserActiveOffers`), or a
//                signed offer off the book that is still active, unexpired
//                and inside its signature deadline (the indexer's
//                `signed_offers`). A fill opens a loan, which asks the rule of
//                the offer's creator (`LoanFacet`).
//   autoLend     An active Auto-lend slot (`getLenderIntentsByOwner`, paged
//                to its total). A slot fill opens a loan the same way. A
//                lending balance lends only through a slot, so it needs no
//                kind of its own.
//   instructions A standing instruction on a borrowing whose owner is the
//                wallet and which counts a loan (`getBorrowing`): a top-up,
//                an interest payment or a repayment at the due date switched
//                on, an exit instruction live, or an exit change waiting.
//                Setting or changing one asks the Terms; running one does not.
//                The borrowings are found from the wallet's own borrower
//                positions (`borrowingOf`): a loan counts in a borrowing only
//                while the borrowing's owner holds its borrower token, so a
//                borrowing with a counted loan is always reached this way.
//   plans        A due-date plan on the wallet's side of a loan whose
//                position it holds (borrower: auto-extend or auto-refinance
//                caps on; lender: auto-extend caps on). Each starts a new
//                term, which the rule refuses (`AutoLifecycleFacet`, and the
//                refinance's own accept through `LoanFacet`). A borrower's
//                extension limits waiting out a protected owner's delay
//                (`getBorrowing`'s `extendCapsPending`, switched on) count
//                too: they come into force by themselves, so the plan stands
//                although `getAutoExtendBorrowerCaps` reads only the limits
//                in force.
//
// Not kinds, said so they are not looked for again: a sale listing and the
// held-payment re-commit and roll ask only the network-closing part of the
// rule, never the Terms; a collection offer is an offer on the book; the
// aggregator adapter asks the rule of itself, not of a user.

import type { Abi, Address } from 'viem';
import {
  AutoLifecycleSettingsFacetABI,
  BorrowingFacetABI,
  LenderIntentViewFacetABI,
  LoanFacetABI,
  MetricsFacetABI,
} from '@vaipakam/contracts/abis';
import { chunkD1InList } from '@vaipakam/lib/d1Binds';
import { signedOfferCurrentSql, signedTakeableSql } from '@vaipakam/lib/offerTermSql';
import { batchedRead, type ReadClient } from './batchRead';
import { shortErr } from './callErrors';

/** Entries read per page of a paged source. */
export const PAGE = 64;
/** Loans read per batch (five reads each). */
export const LOAN_BATCH = 32;
/** Borrowings read per batch. */
const BORROWING_BATCH = 64;
const LOAN_ACTIVE = 0;

const ABI = [
  ...(MetricsFacetABI as Abi).filter((x) => x.type === 'function' && ['getUserActiveOffers', 'getUserPositionLoansPaginated'].includes(x.name)),
  ...(AutoLifecycleSettingsFacetABI as Abi).filter(
    (x) => x.type === 'function' && ['getAutoExtendBorrowerCaps', 'getAutoExtendLenderCaps', 'getAutoRefinanceCaps'].includes(x.name),
  ),
  ...(LenderIntentViewFacetABI as Abi).filter((x) => x.type === 'function' && x.name === 'getLenderIntentsByOwner'),
  ...(LoanFacetABI as Abi).filter((x) => x.type === 'function' && x.name === 'getLoanDetails'),
  ...(BorrowingFacetABI as Abi).filter((x) => x.type === 'function' && ['getBorrowing', 'borrowingOf'].includes(x.name)),
] as Abi;

/** The kinds of commitment a wallet holds that the announcement affects. */
export interface Commitments {
  offers: boolean;
  autoLend: boolean;
  instructions: boolean;
  /** A loan whose position the wallet holds is set to extend in place or to
   *  refinance at its due date, on the wallet's side. */
  plans: boolean;
}

export const holdsAny = (c: Commitments): boolean => c.offers || c.autoLend || c.instructions || c.plans;

/** A complete read, or the source that could not be read. */
export type CommitmentRead = { commitments: Commitments } | { unread: string };

/** A borrowing as `getBorrowing` reads it, the fields this read uses. */
export interface BorrowingRead {
  owner: string;
  instructions: { topUpTriggerHf: number | bigint; payInterest: boolean; repayAtDue: boolean };
  exitLive: { form: number | bigint };
  exitPending: { form: number | bigint };
  exitPendingAt: number | bigint;
  extendCapsPending: { enabled: boolean };
  extendCapsPendingAt: number | bigint;
  countedLoans: readonly (number | bigint)[];
}

/** Whether a borrowing carries a standing instruction now: a borrower
 *  instruction switched on, an exit instruction live, or an exit change
 *  waiting (it will run unless the owner clears it). Pure. */
export function carriesInstruction(b: BorrowingRead): boolean {
  const i = b.instructions;
  if (BigInt(i.topUpTriggerHf) !== 0n || i.payInterest || i.repayAtDue) return true;
  if (Number(b.exitLive.form) !== 0) return true;
  return BigInt(b.exitPendingAt) !== 0n && Number(b.exitPending.form) !== 0;
}

/** Whether a borrowing has extension limits switched on waiting out the
 *  owner's delay: a due-date plan that will be in force on its own unless the
 *  owner clears it. Pure. */
export function waitsForExtendPlan(b: BorrowingRead): boolean {
  return BigInt(b.extendCapsPendingAt) !== 0n && b.extendCapsPending.enabled;
}

export interface CommitmentSources {
  client: ReadClient;
  diamond: Address;
  /** The wallets (lowercase) of the batch with a live signed offer off the
   *  book, or null when the book could not be read. */
  signedOffers: ReadonlySet<string> | null;
}

/** A source that could not be read, named (`what`, already formatted through
 *  `shortErr` where it carries a cause). Not an Error: it is the read's own
 *  outcome, never a caught value turned into text. */
class Unread {
  constructor(readonly what: string) {}
}

/** One batch of reads, through the keeper's one batch-read helper (it
 *  supplies the Multicall3 address a chainless client lacks); any failure is
 *  the named source unread. A rejected aggregate costs no serial retry: the
 *  whole batch reads as unread and the wallet is read again on a later run. */
async function batch(src: CommitmentSources, what: string, calls: { functionName: string; args: readonly unknown[] }[]): Promise<unknown[]> {
  if (calls.length === 0) return [];
  const r = await batchedRead(
    src.client,
    calls.map((c) => ({ address: src.diamond, abi: ABI, ...c })),
    `termsAnnouncementAlert ${what}`,
    undefined,
    'unread',
  );
  const bad = r.findIndex((x) => x.status !== 'success' || x.result === undefined);
  if (bad >= 0 || r.length !== calls.length) throw new Unread(`${what}${bad >= 0 && r[bad].error ? ` (${shortErr(r[bad].error)})` : ''}`);
  return r.map((x) => x.result);
}

/** Pages `read(offset)` until `offset` reaches the total it reports. */
async function pageAll<T>(read: (offset: bigint) => Promise<{ items: readonly T[]; total: bigint }>): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0n; ; offset += BigInt(PAGE)) {
    // eslint-disable-next-line no-await-in-loop
    const p = await read(offset);
    out.push(...p.items);
    if (offset + BigInt(PAGE) >= p.total) return out;
  }
}

/** Every commitment of `wallet` (lowercase), read in full, or the source that
 *  could not be read. Never reads a part as none. */
export async function readWalletCommitments(src: CommitmentSources, wallet: Address): Promise<CommitmentRead> {
  try {
    if (src.signedOffers === null) throw new Unread('the signed offers off the book');
    const w = wallet.toLowerCase();

    const [offerIds] = await batch(src, 'its open offers', [{ functionName: 'getUserActiveOffers', args: [wallet] }]);
    const offers = (offerIds as readonly bigint[]).length > 0 || src.signedOffers.has(w);

    const slots = await pageAll(async (offset) => {
      const [r] = await batch(src, 'its Auto-lend slots', [{ functionName: 'getLenderIntentsByOwner', args: [wallet, offset, BigInt(PAGE)] }]);
      const [items, total] = r as readonly [readonly { active: boolean }[], bigint];
      return { items, total: BigInt(total) };
    });
    const autoLend = slots.some((s) => s.active);

    const positions = await pageAll(async (offset) => {
      const [r] = await batch(src, 'its positions', [{ functionName: 'getUserPositionLoansPaginated', args: [wallet, offset, BigInt(PAGE)] }]);
      const [loanIds, tokenIds, total] = r as readonly [readonly bigint[], readonly bigint[], bigint];
      return { items: loanIds.map((l, i) => ({ loanId: BigInt(l), tokenId: BigInt(tokenIds[i]) })), total: BigInt(total) };
    });

    // Each position's loan: its plan on the wallet's side, and the borrowing
    // a held borrower position counts in.
    let plans = false;
    const borrowings = new Set<bigint>();
    for (let i = 0; i < positions.length; i += LOAN_BATCH) {
      const part = positions.slice(i, i + LOAN_BATCH);
      // eslint-disable-next-line no-await-in-loop
      const r = await batch(
        src,
        "its loans' due-date plans and borrowings",
        part.flatMap(({ loanId }) => [
          { functionName: 'getLoanDetails', args: [loanId] },
          { functionName: 'getAutoExtendBorrowerCaps', args: [loanId] },
          { functionName: 'getAutoRefinanceCaps', args: [loanId] },
          { functionName: 'getAutoExtendLenderCaps', args: [loanId] },
          { functionName: 'borrowingOf', args: [loanId] },
        ]),
      );
      part.forEach(({ tokenId }, j) => {
        const loan = r[5 * j] as { status: number | bigint; lenderTokenId: bigint; borrowerTokenId: bigint };
        const on = (k: number) => (r[5 * j + k] as { enabled: boolean }).enabled;
        const asBorrower = BigInt(loan.borrowerTokenId) === tokenId;
        const asLender = BigInt(loan.lenderTokenId) === tokenId;
        if (Number(loan.status) === LOAN_ACTIVE && ((asBorrower && (on(1) || on(2))) || (asLender && on(3)))) plans = true;
        const b = BigInt(r[5 * j + 4] as bigint);
        if (asBorrower && b !== 0n) borrowings.add(b);
      });
    }

    let instructions = false;
    const ids = [...borrowings];
    for (let i = 0; i < ids.length && !(instructions && plans); i += BORROWING_BATCH) {
      const part = ids.slice(i, i + BORROWING_BATCH);
      // eslint-disable-next-line no-await-in-loop
      const r = (await batch(src, 'its borrowings', part.map((id) => ({ functionName: 'getBorrowing', args: [id] })))) as BorrowingRead[];
      const own = r.filter((b) => b.owner.toLowerCase() === w && b.countedLoans.length > 0);
      if (own.some(carriesInstruction)) instructions = true;
      if (own.some(waitsForExtendPlan)) plans = true;
    }

    return { commitments: { offers, autoLend, instructions, plans } };
  } catch (err) {
    if (err instanceof Unread) return { unread: err.what };
    return { unread: `its commitments (${shortErr(err)})` };
  }
}

/** The wallets of `wallets` (any spelling) with a signed offer off the book
 *  that can still fill: active in the indexer's book, in the shape this
 *  release signs, unexpired, inside its signature deadline (0 = none for
 *  either) and with a term its interest schedule still admits. An order held
 *  for a named wallet or a list counts: that taker can fill it. So does one
 *  waiting for its replay (`replay_pending_through`): its signature may still
 *  be good, and leaving it out could skip a notice its maker needs. Lowercase. Null when the book
 *  cannot be read. The list is read in chunks under D1's bound-parameter cap. */
export async function d1SignedOfferSigners(
  db: Pick<D1Database, 'prepare'>,
  chainId: number,
  wallets: readonly string[],
  nowSec: number,
): Promise<Set<string> | null> {
  const lower = [...new Set(wallets.map((x) => x.toLowerCase()))];
  const out = new Set<string>();
  try {
    for (const c of chunkD1InList(lower, { before: [chainId, nowSec, nowSec, nowSec] })) {
      // signed-offer-read: never served; the maker's own Terms notice. An order
      // held for a named wallet or a list can fill, so it counts here.
      // eslint-disable-next-line no-await-in-loop
      const r = await db
        .prepare(
          `SELECT DISTINCT signer FROM signed_offers
            WHERE chain_id = ? AND status = 'active'
              AND (expires_at = 0 OR expires_at > ?)
              AND (deadline = 0 OR deadline > ?)
              AND ${signedOfferCurrentSql('signed_offers')}
              AND ${signedTakeableSql('', '?')}
              AND signer IN (${c.placeholders})`,
        )
        .bind(...c.binds)
        .all<{ signer: string }>();
      for (const x of r.results ?? []) out.add(x.signer.toLowerCase());
    }
  } catch {
    return null;
  }
  return out;
}
