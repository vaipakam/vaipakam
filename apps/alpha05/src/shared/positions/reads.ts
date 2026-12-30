/**
 * The position book (RW-70, ACC-31, LN-05, LN-11), read by Home and Positions
 * through one reader. The wallet's positions, payouts and offers
 * are OWN state: read through the own rail (`useOwnRead`), bound to the
 * connected identity and chain. The protocol's pause posture and numeraire
 * are chain reads that belong to no one (`useChainRead`).
 *
 * Whose a position is follows the position NFT, never the party recorded at
 * origination: a transfer moves the NFT (and the claim right with it) but not
 * the loan's stored lender or borrower. So loans and offers are enumerated
 * from the NFTs the wallet HOLDS (`getUserPositionLoansPaginated`,
 * `getUserPositionOffersPaginated`), each side derived from the token held,
 * and hydrated in bulk; an offer counts as open only when the protocol's own
 * state reader says Open (not cancelled, expired, accepted or sold).
 *
 * Every walk is the whole inventory up to a stated cap, and a walk the cap
 * stopped is reported incomplete, never shown as all of it. A per-loan figure
 * that could not be read (a deadline, a value, a health reading) is `null`,
 * never a made-up figure.
 */
import { type Abi, type PublicClient } from 'viem';
import {
  LoanClockFacetABI,
  MetricsDashboardFacetABI,
  MetricsFacetABI,
  NumeraireConfigFacetABI,
  NumeraireValueFacetABI,
  RepayPeriodicFacetABI,
} from '@vaipakam/contracts/abis';
import { scanAll } from '../reads/scan';
import { readOfferDueBys } from '@vaipakam/lib/offerDueByRead';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE, LOAN_STATUS_DEFAULTED, LOAN_STATUS_SETTLED, isLiveStatus, positionKey, type Deadlines, type EndedLoanRow, type LiveLoanRow, type LoanSummary } from './model';

const DASHBOARD = MetricsDashboardFacetABI as Abi;
const METRICS = MetricsFacetABI as Abi;
const LOAN_CLOCK = LoanClockFacetABI as Abi;
const PERIODIC = RepayPeriodicFacetABI as Abi;
const VALUE = NumeraireValueFacetABI as Abi;
const NUMERAIRE = NumeraireConfigFacetABI as Abi;

/** Inventory slots or index rows per call, under the views' page limit (100). */
const PAGE = 100;
/** Calls per walk before it stops and says so (5,000 slots at most). */
const MAX_PAGES = 50;
/** Ids per bulk hydration call (the views' `MAX_BATCH_IDS` is 250). */
const BATCH = 200;
/** `LibMetricsTypes.OfferState.Open`. */
const OFFER_STATE_OPEN = 0;

type Hex = `0x${string}`;

/** Every promise settled, each as its value or `null`: one figure that could
 *  not be read never sinks the others, and is never read as zero. */
async function settled<T>(promises: readonly Promise<T>[]): Promise<(T | null)[]> {
  return (await Promise.allSettled(promises)).map((r) => (r.status === 'fulfilled' ? r.value : null));
}

/** The running loans' health factors as a close-out would read them. The
 *  reader is loaded only once a wallet has a running loan: it decodes with
 *  the whole Diamond ABI, which the first screen does not carry. A reader
 *  that did not load leaves the figures unread. */
async function readLiveHealth(client: PublicClient, diamond: Hex, ids: readonly bigint[]): Promise<(bigint | null)[]> {
  if (ids.length === 0) return [];
  try {
    const { readHealthFactors } = await import('../reads/closeOut');
    return await readHealthFactors(client, diamond, ids);
  } catch {
    return ids.map(() => null);
  }
}

/** Walks an ERC-721 inventory view taking `(user, offset, limit)` and
 *  returning `(ids, tokenIds, totalBalance)`, as one bounded scan. */
export async function walkInventory(client: PublicClient, diamond: Hex, account: Hex, functionName: string) {
  return scanAll<{ id: bigint; tokenId: bigint }>(
    async (cursor, maxScan) => {
      const [ids, tokenIds, total] = (await client.readContract({
        address: diamond,
        abi: METRICS,
        functionName,
        args: [account, cursor, BigInt(maxScan)],
      })) as [readonly bigint[], readonly bigint[], bigint];
      const reached = cursor + BigInt(maxScan);
      const nextCursor = reached < total ? reached : total > cursor ? total : cursor;
      return { rows: ids.map((id, i) => ({ id, tokenId: tokenIds[i]! })), nextCursor };
    },
    { maxScan: PAGE, maxPages: MAX_PAGES },
  );
}

/** Bulk hydration in chunks the view accepts, positions preserved. */
export async function inBatches<T>(ids: readonly bigint[], read: (chunk: bigint[]) => Promise<readonly T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += BATCH) out.push(...(await read(ids.slice(i, i + BATCH))));
  return out;
}

/** A loan position the wallet holds, with the side its token stands for and
 *  the party the protocol recorded for that side at origination. */
export interface HeldPosition {
  loan: LoanSummary;
  borrowerSide: boolean;
  recordedParty: Hex;
}

export interface LiveLoans {
  rows: LiveLoanRow[];
  complete: boolean;
  /** Keyed by `positionKey`; null = the read failed. */
  deadlines: Readonly<Record<string, Deadlines | null>>;
  /** Each position's principal in the numeraire (1e18), a debt rounded up
   *  and an asset rounded down; null = the protocol could not value it now
   *  (an NFT leg, an unpriced asset, or a failed read). */
  values: Readonly<Record<string, bigint | null>>;
}

export interface PayoutRow {
  loanId: bigint;
  side: 'lender' | 'borrower';
}

export interface Payouts {
  rows: PayoutRow[];
  complete: boolean;
  /** Held positions on ended (or fallback) loans that may still have
   *  something to claim but that the pending view does not list, so whether
   *  these pay out is not known here. Never a position already in `rows`.
   *  Each keeps its side, so a side choice narrows them with the listed
   *  rows. */
  unlisted: PayoutRow[];
}

/** Held positions on loans that have ended (repaid, defaulted, settled or
 *  internally matched), most recent loan first. */
export interface EndedLoans {
  rows: EndedLoanRow[];
  complete: boolean;
}

export interface PositionBook {
  loans: LiveLoans;
  payouts: Payouts;
  ended: EndedLoans;
}

/**
 * The loan positions the wallet holds, split into live loans (with their
 * deadlines, values and health readings) and payouts ready to collect.
 *
 * A payout is listed when the protocol's pending rule (#941, the dashboard's
 * claimables view) says a claim is pending on a position the wallet holds,
 * received ones included, since the claim pays the holder. A held position
 * that view does not list, but that may still have something to claim, is
 * listed apart (`unlisted`) rather than guessed.
 */
export async function readPositionBook(client: PublicClient, diamond: Hex, account: Hex): Promise<PositionBook> {
  const inventory = await walkInventory(client, diamond, account, 'getUserPositionLoansPaginated');
  const views = await inBatches(
    inventory.rows.map((r) => r.id),
    async (chunk) =>
      (await client.readContract({ address: diamond, abi: DASHBOARD, functionName: 'getLoansBatch', args: [chunk] })) as readonly {
        loan: LoanSummary;
        lender: Hex;
        borrower: Hex;
      }[],
  );
  const held: HeldPosition[] = [];
  inventory.rows.forEach((r, i) => {
    const v = views[i];
    if (!v || v.loan.id === 0n) return;
    if (r.tokenId === v.loan.borrowerTokenId) held.push({ loan: v.loan, borrowerSide: true, recordedParty: v.borrower });
    else if (r.tokenId === v.loan.lenderTokenId) held.push({ loan: v.loan, borrowerSide: false, recordedParty: v.lender });
  });

  const live = held.filter((h) => isLiveStatus(h.loan.status));
  // Read once: whether periodic settlement is switched on. Unread, a loan
  // with a cadence has an unknown deadline (its checkpoint may or may not
  // let collateral be sold); a loan without one is unaffected.
  const periodicOn =
    live.length === 0 ? Promise.resolve(false) : (client.readContract({ address: diamond, abi: NUMERAIRE, functionName: 'getPeriodicInterestEnabled' }) as Promise<boolean>);
  periodicOn.catch(() => undefined);

  const [healthList, deadlineList, valueList, payouts] = await Promise.all([
    readLiveHealth(client, diamond, live.map((h) => h.loan.id)),
    settled(
      // Both dates the loan answers to: maturity and, with a periodic-interest
      // cadence, the current checkpoint and whether it is enforced. Any of
      // them unread leaves the deadline unknown rather than half-known.
      live.map(async (h) => {
        const [[, pauseCredit, maturity, graceEnd], [cadence, periodEndAt, graceEndsAt, , , shortfall]] = (await Promise.all([
          client.readContract({ address: diamond, abi: LOAN_CLOCK, functionName: 'getLoanDeadlines', args: [h.loan.id] }),
          client.readContract({ address: diamond, abi: PERIODIC, functionName: 'previewPeriodicSettle', args: [h.loan.id] }),
        ])) as [[bigint, bigint, bigint, bigint], [number, bigint, bigint, bigint, bigint, bigint, boolean]];
        const periodic = cadence === 0 ? null : { periodEndAt, graceEndsAt, shortfall, enforced: await periodicOn };
        return { maturity, graceEnd, pauseCredit, periodic } satisfies Deadlines;
      }),
    ),
    settled(
      live.map(async (h) => {
        if (h.loan.assetType !== ASSET_ERC20) throw new Error('an NFT leg has no numeraire value');
        return (await client.readContract({
          address: diamond,
          abi: VALUE,
          functionName: 'getNumeraireValue',
          args: [h.loan.principalAsset, h.loan.principal, h.borrowerSide],
        })) as bigint;
      }),
    ),
    readPayouts(client, diamond, account, held, inventory.complete),
  ]);

  const rows: LiveLoanRow[] = live.map((h, i) => ({ loan: h.loan, borrowerSide: h.borrowerSide, healthFactor: healthList[i] ?? null }));
  const deadlines: Record<string, Deadlines | null> = {};
  const values: Record<string, bigint | null> = {};
  rows.forEach((r, i) => {
    deadlines[positionKey(r)] = deadlineList[i] ?? null;
    values[positionKey(r)] = valueList[i] ?? null;
  });
  const ended: EndedLoanRow[] = held
    .filter((h) => !isLiveStatus(h.loan.status))
    .map((h) => ({ loan: h.loan, borrowerSide: h.borrowerSide }))
    .sort((a, b) => (a.loan.id < b.loan.id ? 1 : a.loan.id > b.loan.id ? -1 : a.borrowerSide === b.borrowerSide ? 0 : a.borrowerSide ? 1 : -1));
  return { loans: { rows, complete: inventory.complete, deadlines, values }, payouts, ended: { rows: ended, complete: inventory.complete } };
}

/** A claim can be open on a loan that is still live (a lender's claim on a
 *  FallbackPending loan, recorded at fallback entry), so the pending rows are
 *  matched against every held position, not only ended ones. */
async function readPayouts(client: PublicClient, diamond: Hex, account: Hex, held: readonly HeldPosition[], inventoryComplete: boolean): Promise<Payouts> {
  const heldKeys = new Set(held.map((h) => positionKey(h)));
  const side = (borrowerSide: boolean) =>
    scanAll<PayoutRow>(
      async (cursor, maxScan) => {
        const [loanIds, , nextCursor] = (await client.readContract({
          address: diamond,
          abi: DASHBOARD,
          functionName: 'getUserDashboardClaimables',
          args: [account, borrowerSide, cursor, maxScan],
        })) as [readonly bigint[], readonly unknown[], bigint];
        return { rows: loanIds.map((loanId) => ({ loanId, side: borrowerSide ? 'borrower' : 'lender' }) as PayoutRow), nextCursor };
      },
      { maxScan: PAGE, maxPages: MAX_PAGES },
    );
  const [lender, borrower] = await Promise.all([side(false), side(true)]);
  // The view lists one row per part a claim pays, so a loan can repeat; the
  // page shows one row per position.
  const parts = new Map([...lender.rows, ...borrower.rows].map((p) => [positionKey({ loan: { id: p.loanId }, borrowerSide: p.side === 'borrower' }), p]));
  const rows = [...parts.values()]
    .filter((p) => heldKeys.has(positionKey({ loan: { id: p.loanId }, borrowerSide: p.side === 'borrower' })))
    .sort((a, b) => (a.loanId < b.loanId ? -1 : a.loanId > b.loanId ? 1 : 0));
  // Held positions the pending view did not list but that may still have
  // something to claim: received from another wallet on a loan that is no
  // longer simply Active (ended, or in fallback); also (#4537 C4) a lender
  // position on an ERC-20 loan that ended Defaulted or has settled, since
  // the pending view drops a claimed lender while basket shares a token
  // refused keep the position open for the retry. Each is kept only once its
  // own claim reads open. A position in `rows` is never repeated here: the
  // screens join the two lists.
  const listed = new Set(rows.map((p) => positionKey({ loan: { id: p.loanId }, borrowerSide: p.side === 'borrower' })));
  const basketRetry = (h: HeldPosition) =>
    !h.borrowerSide && h.loan.assetType === ASSET_ERC20 && (h.loan.status === LOAN_STATUS_DEFAULTED || h.loan.status === LOAN_STATUS_SETTLED);
  const unlisted = held
    .filter((h) => !listed.has(positionKey(h)) && ((h.loan.status !== LOAN_STATUS_ACTIVE && h.recordedParty.toLowerCase() !== account.toLowerCase()) || basketRetry(h)))
    .map((h): PayoutRow => ({ loanId: h.loan.id, side: h.borrowerSide ? 'borrower' : 'lender' }));
  return { rows, complete: inventoryComplete && lender.complete && borrower.complete, unlisted };
}

export interface OpenOffer {
  id: bigint;
  offerType: number;
  createdAt: bigint;
  expiresAt: bigint;
  lendingAsset: Hex;
  assetType: number;
  amount: bigint;
  amountMax: bigint;
  amountFilled: bigint;
  interestRateBps: bigint;
  interestRateBpsMax: bigint;
  durationDays: bigint;
  /** #4734 — a dated request's due date; 0 when undated. The dashboard view
   *  does not carry it, so {@link readOpenOffers} reads it per request. */
  dueBy: bigint;
  tokenId: bigint;
  /** An ERC-1155 rental's unit count (1 or 0 for an ERC-721). */
  quantity: bigint;
  /** A rental's fee asset; `amount` is then the daily fee in it. */
  prepayAsset: Hex;
  /** The collateral leg a borrower offer locks in the creator's vault. */
  collateralAsset: Hex;
  collateralAssetType: number;
  collateralTokenId: bigint;
}

export interface OpenOffers {
  rows: OpenOffer[];
  complete: boolean;
}

/** The offers whose position NFT the wallet holds and that the protocol's
 *  state reader calls Open, newest first. */
export async function readOpenOffers(client: PublicClient, diamond: Hex, account: Hex): Promise<OpenOffers> {
  const inventory = await walkInventory(client, diamond, account, 'getUserPositionOffersPaginated');
  const views = await inBatches(
    inventory.rows.map((r) => r.id),
    async (chunk) =>
      (await client.readContract({ address: diamond, abi: DASHBOARD, functionName: 'getOffersWithState', args: [chunk] })) as readonly (Omit<OpenOffer, 'dueBy'> & {
        state: number;
      })[],
  );
  const open = views.filter((v) => v.id !== 0n && v.state === OFFER_STATE_OPEN);
  // #4734 — a request whose due date could not be read is left out and the
  // list marked incomplete: its stored term is not its term.
  const dueBys = await readOfferDueBys(client, diamond, open);
  const rows: OpenOffer[] = [];
  open.forEach((v, i) => {
    const dueBy = dueBys[i];
    if (dueBy !== null && dueBy !== undefined) rows.push({ ...v, dueBy });
  });
  return { rows: rows.sort((a, b) => (a.id > b.id ? -1 : a.id < b.id ? 1 : 0)), complete: inventory.complete && rows.length === open.length };
}
