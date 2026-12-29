/**
 * #4533 — what a move between two of the caller's own borrowings stands on.
 *
 * Both halves go in one transaction (`MulticallFacet.multicall`), so either
 * both happen or neither does. The first half is the ordinary withdrawal of
 * collateral from one loan, under its own rule and review
 * (`readTakeBackReview`). The second adds that collateral to the other loan
 * from the vault, or sells it through the platform's swap routes to repay
 * the other loan.
 *
 * What is released is the holder's own free balance. A protected account
 * spends only its Ready balance in one step, and a release never becomes
 * Ready by itself, so for such an account the move is two steps with the
 * account's own delay between them; this screen then says so and sends
 * nothing. A move that sells has no such second step in this app, and the
 * screen says that instead. The protocol's dry run of the whole transaction is the last word.
 */
import type { Abi, Hex as Bytes, PublicClient } from 'viem';
import { AddCollateralFacetABI, ConfigFacetABI, LoanFacetABI, ReadyBalanceFacetABI, RepayFacetABI, RepayPeriodicFacetABI, RiskFacetABI, VaultAssetRepayFacetABI } from '@vaipakam/contracts/abis';
import type { AdapterCall } from '@vaipakam/lib/swapRoutes';
import type { OwnStateClient } from '../../chain/ownRail';
import { readTakeBackReview, takeBackBlockers, takeBackChanged, WITHDRAW, type TakeBackReview } from '../collateral/takeBackReview';
import type { SaleRepay } from '../abi/contractStructs';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromData, refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { readyAssetView, releasableReady, type RawReadyView } from '../protection/ready';
import { answerOrNull } from '../reads/answer';
import { collateralChange, readRepaidChange, type RiskChange } from '../risk/riskChange';
import { noRouteWords, quoteSale, type SaleQuote } from '../runYourself/review';
import { batchCall } from '../tx/batch';
import { readValidUntil } from '../tx/deadline';
import { askThrough } from '../tx/simulate';
import { formatSpan, formatUtc } from '../ui/format';
import { askedPrincipal, leastOut, moveKind, repayShare, type MoveKind, type RepayShare } from './movePlan';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const ADD = AddCollateralFacetABI as Abi;
const CONFIG = ConfigFacetABI as Abi;
const LOAN = LoanFacetABI as Abi;
const PERIODIC = RepayPeriodicFacetABI as Abi;
const READY = ReadyBalanceFacetABI as Abi;
const REPAY = RepayFacetABI as Abi;
const RISK = RiskFacetABI as Abi;
const SELL_REPAY = VaultAssetRepayFacetABI as Abi;

export interface MoveDraft {
  from: bigint;
  to: bigint;
  amount: bigint;
  /** How far below the price guard's value a sale may go; null for a move
   *  that sells nothing. */
  belowBps: number | null;
}

/** The sale a repaying move makes, as the owner agrees to it. */
export interface MoveSale {
  /** The price guard's value of what is sold, in the token owed; null while
   *  either token has no price. */
  expected: bigint | null;
  /** The least the owner agreed to, or what their percentage comes to now
   *  when that is more. */
  least: bigint;
  /** What the owner's percentage comes to at the price now. */
  leastNow: bigint;
  /** What the least pays; null when it does not cover the interest due. */
  share: RepayShare | null;
  /** Interest and any late fee the part repayment in `share` pays; 0 when it
   *  has none. */
  charge: bigint;
  /** The full repayment now. */
  payoff: bigint;
  /** The protocol's own refusal of a part repayment; null when it has none. */
  partRefusal: Refusal | null;
  /** When a sale from the vault opens for this holder: null when it is open,
   *  0 when no time is known. */
  opensAt: number | null;
  quote: SaleQuote | null;
}

export interface MoveReview {
  identity: string;
  draft: MoveDraft;
  kind: MoveKind;
  from: TakeBackReview;
  to: { loan: LoanDetails; healthFactor: bigint | null; ltvBps: bigint | null; change: RiskChange | null };
  /** What a protected account may spend in one step now; null when the
   *  account is not protected; 'unread' when either could not be read. */
  ready: bigint | null | 'unread';
  sale: MoveSale | null;
  /** The protocol's dry run of both halves together: null when it passes or
   *  was not asked. */
  dryRun: Refusal | null | 'unread';
  /** Whether both halves were asked together. */
  asked: boolean;
  readAt: number;
}

export function moveCall(r: Pick<MoveReview, 'draft' | 'kind' | 'from' | 'sale'>, validUntil: bigint) {
  const { from, to, amount } = r.draft;
  const release = { abi: WITHDRAW, functionName: 'partialWithdrawCollateral', args: [from, amount] };
  if (r.kind === 'add') return batchCall([release, { abi: ADD, functionName: 'addCollateralFromVault', args: [to, amount] }]);
  const share = r.sale?.share;
  if (r.kind !== 'repay' || !r.sale || !share || r.sale.quote?.route !== 'found') throw new Error('no move to send');
  const request: SaleRepay = {
    loanId: to,
    payAsset: r.from.loan.collateralAsset as Hex,
    sellAmount: amount,
    minOut: r.sale.least,
    full: share.full,
    partialAmount: share.full ? 0n : share.principal,
    acceptUnpriced: false,
    validUntil,
  };
  return batchCall([release, { abi: SELL_REPAY, functionName: 'repayWithVaultAsset', args: [request, r.sale.quote.calls as readonly AdapterCall[]] }]);
}

/** The platform's limit on how far below the guard's value such a sale may
 *  go, in basis points. */
export async function readSaleCap(c: PublicClient, diamond: Hex): Promise<number> {
  return Number(await c.readContract({ address: diamond, abi: CONFIG, functionName: 'getMaxSwapToRepaySlippageBps' }));
}

type RawPreview = { priced: boolean; expectedOut: bigint; holderStepCode: number; opensAt: bigint };
type RawPart = { refusal: Bytes; payerTotal: bigint };

async function readSale(c: PublicClient, diamond: Hex, account: Hex, d: MoveDraft, sell: Hex, loan: LoanDetails, prior: MoveReview | null): Promise<Omit<MoveSale, 'quote'>> {
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) => c.readContract({ address: diamond, abi, functionName, args }) as Promise<T>;
  const [p, payoff] = await Promise.all([
    read<RawPreview>(SELL_REPAY, 'previewRepayWithVaultAsset', [d.to, account, sell, d.amount, 0n, true, 0n]),
    read<bigint>(REPAY, 'calculateRepaymentAmount', [d.to]),
  ]);
  const opensAt = Number(p.holderStepCode) === 0 ? null : Number(p.opensAt);
  if (!p.priced) return { expected: null, least: agreedLeast(prior, 0n), leastNow: 0n, share: null, charge: 0n, payoff, partRefusal: null, opensAt };
  const partOf = (principal: bigint) => read<RawPart>(PERIODIC, 'previewPartialRepay', [d.to, principal, account]);
  const leastNow = leastOut(p.expectedOut, d.belowBps ?? 0);
  const least = agreedLeast(prior, leastNow);
  const base = { expected: p.expectedOut, least, leastNow, payoff, opensAt };
  const held = prior !== null && keepsShare(prior, least, loan.principal) ? prior.sale!.share : null;
  const sized = held ?? (await sizeShare(partOf, least, loan, payoff));
  if (sized === null || 'refused' in sized) return { ...base, share: null, charge: 0n, partRefusal: sized === null ? null : refusalFromData(sized.refused, 0n) };
  if (sized.full) return { ...base, share: sized, charge: 0n, partRefusal: null };
  // The protocol's answer for the principal that is really sent.
  const sent = await partOf(sized.principal);
  const refused = sent.refusal !== '0x';
  return { ...base, share: sized, charge: refused ? 0n : sent.payerTotal - sized.principal, partRefusal: refused ? refusalFromData(sent.refusal, 0n) : null };
}

/** How much of the loan `least` pays. The part is first asked for the most
 *  it could be: its late fee grows with the principal, so the smaller part
 *  that is left after that charge never costs more than was set aside. */
async function sizeShare(partOf: (principal: bigint) => Promise<RawPart>, least: bigint, loan: LoanDetails, payoff: bigint): Promise<RepayShare | { refused: Bytes } | null> {
  const asked = askedPrincipal(least, loan.principal);
  const part = asked > 0n ? await partOf(asked) : null;
  const refused = part !== null && part.refusal !== '0x';
  const charge = part === null || refused ? 0n : part.payerTotal - asked;
  const share = repayShare({ least, principal: loan.principal, rateBps: BigInt(loan.interestRateBps), payoff, charge });
  return refused && !share?.full ? { refused: part.refusal } : share;
}

/** The least of a sale read again: never below what the owner was already
 *  shown, whatever the protocol answered to it, and what their percentage
 *  comes to now when the price has risen. Accepting less takes a new review. */
export function agreedLeast(prior: Pick<MoveReview, 'sale'> | null, leastNow: bigint): bigint {
  const agreed = prior?.sale?.least ?? 0n;
  return agreed > leastNow ? agreed : leastNow;
}

/** Whether what the least pays still stands as shown: the protocol accepted
 *  it, for the same least and the same principal owed. */
export function keepsShare(prior: Pick<MoveReview, 'sale' | 'asked' | 'dryRun' | 'to'>, least: bigint, principal: bigint): boolean {
  return prior.sale !== null && prior.asked && prior.dryRun === null && prior.sale.least === least && prior.to.loan.principal === principal;
}

/** Reads the move. `prior` is the review the owner is looking at: its
 *  least is never lowered (`agreedLeast`), and what it pays and the route
 *  found stay while the protocol accepts them. */
export async function readMoveReview(own: OwnStateClient, diamond: Hex, draft: MoveDraft, identity: string, copy: Pick<CopyAccess, 'text'>, prior: MoveReview | null = null): Promise<MoveReview> {
  const account = own.account;
  const from = await readTakeBackReview(own, diamond, draft.from, draft.amount, identity, copy);
  const sell = from.loan.collateralAsset as Hex;
  const facts = await own
    .read(async (c: PublicClient) => {
      const read = <T>(abi: Abi, functionName: string, args: readonly unknown[]) => answerOrNull(c.readContract({ address: diamond, abi, functionName, args }) as Promise<T>);
      const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [draft.to] })) as LoanDetails;
      const kind = moveKind({ collateralAsset: sell }, { collateralAsset: loan.collateralAsset as Hex, principalAsset: loan.principalAsset as Hex });
      const guarded = from.protection?.enabled === true;
      const [healthFactor, ltvBps, rawReady, block, sale] = await Promise.all([
        read<bigint>(RISK, 'calculateHealthFactor', [draft.to]),
        read<bigint>(RISK, 'calculateLTV', [draft.to]),
        guarded ? read<RawReadyView>(READY, 'getReadyBalance', [account, sell]) : null,
        guarded ? c.getBlock({ blockTag: 'latest' }) : null,
        kind === 'repay' ? readSale(c, diamond, account, draft, sell, loan, prior) : null,
      ]);
      const now = { healthFactor, ltvBps };
      const change =
        kind === 'add'
          ? collateralChange(loan, healthFactor, ltvBps, loan.collateralAmount + draft.amount)
          : sale?.share && !sale.share.full
            ? await readRepaidChange(c, diamond, { ...loan, principalAsset: loan.principalAsset as Hex, collateralAsset: loan.collateralAsset as Hex }, now, loan.principal - sale.share.principal)
            : null;
      const view = rawReady ? readyAssetView(rawReady) : null;
      const ready: MoveReview['ready'] =
        from.protection === null || (guarded && view === null) ? 'unread' : !guarded ? null : view!.status === 'counts' ? releasableReady(view!, Number(block!.timestamp)).amount : 0n;
      return { kind, to: { loan, ...now, change }, ready, sale };
    })
    .then((x) => x.value);

  const base: MoveReview = { identity, draft, from, ...facts, sale: facts.sale && { ...facts.sale, quote: null }, dryRun: null, asked: false, readAt: Date.now() };
  // The venues are asked only for a move nothing else stops, and a route
  // found is kept while the protocol still accepts it.
  if (blockersBefore(base, { text: (k) => k, format: (k) => k }).length > 0) return base;
  if (base.sale) {
    const held = prior?.sale?.quote;
    base.sale.quote = held?.route === 'found' && prior!.dryRun === null && prior!.sale!.least === base.sale.least ? held : await quoteSale(own, diamond, { sellToken: sell, buyToken: base.to.loan.principalAsset as Hex, sellAmount: draft.amount });
    if (base.sale.quote.route !== 'found') return base;
  }
  const validUntil = base.sale ? await readValidUntil(own, 'swapToRepay') : 0n;
  const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...moveCall(base, validUntil), account }));
  return { ...base, asked: true, dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null };
}

/** What stops the move before the venues and the protocol are asked. */
function blockersBefore(r: MoveReview, copy: Copy, amountText: (v: bigint) => string = String): string[] {
  const { text, format } = copy;
  if (r.draft.from === r.draft.to) return [text('move.sameLoan')];
  if (r.kind === 'lending') return [text('move.lendingToken')];
  const first = takeBackBlockers(r.from, copy, amountText);
  if (first.length > 0) return first;
  if (r.from.protection?.locked) return [text('move.locked')];
  if (r.ready === 'unread') return [text('move.protectionUnread')];
  if (r.ready !== null && r.ready < r.draft.amount && r.kind === 'repay') return [format('move.saleNotReady', { ready: amountText(r.ready) })];
  if (r.ready !== null && r.ready < r.draft.amount)
    return [format('move.twoSteps', { ready: amountText(r.ready), wait: formatSpan(r.from.protection?.delaySeconds ?? 0) }), text('move.twoStepsHow')];
  const s = r.sale;
  if (s === null) return [];
  if (s.opensAt !== null) return [s.opensAt === 0 ? text('move.heldNoTime') : format('move.heldUntil', { time: formatUtc(s.opensAt) })];
  if (s.expected === null) return [text('move.unpriced')];
  if (s.partRefusal !== null) return [text('move.notWhole'), s.partRefusal.reason];
  if (s.share === null) return [text('move.tooLittle')];
  return [];
}

/** What stops the move here, in words (empty when nothing does). */
export function moveBlockers(r: MoveReview, copy: Copy, amountText: (v: bigint) => string): string[] {
  const before = blockersBefore(r, copy, amountText);
  if (before.length > 0) return before;
  const q = r.sale?.quote;
  if (r.sale && q?.route !== 'found') return q ? noRouteWords(q, copy.text) : [copy.text('move.dryRunUnread')];
  if (!r.asked || r.dryRun === 'unread') return [copy.text('move.dryRunUnread')];
  if (r.dryRun !== null) {
    const kept = r.sale !== null && r.sale.least > r.sale.leastNow ? [copy.text('move.leastKept')] : [];
    return [copy.format('move.dryRunRefused', { reason: r.dryRun.reason }), ...kept];
  }
  return [];
}

const TO_STATED = ['status', 'collateralAsset', 'collateralAmount', 'principal', 'principalAsset', 'borrowerTokenId'] as const satisfies readonly (keyof LoanDetails)[];

/** What a re-read found changed, in words, or null. */
export function moveChanged(a: MoveReview, b: MoveReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const first = takeBackChanged(a.from, b.from, copy);
  if (first !== null) return first;
  if (TO_STATED.some((k) => a.to.loan[k] !== b.to.loan[k])) return copy.text('repay.changedLoan');
  const x = a.sale;
  const y = b.sale;
  const paid = (s: RepayShare | null | undefined) => (!s ? null : s.full ? 'full' : s.principal);
  if (x?.least !== y?.least || paid(x?.share) !== paid(y?.share)) return copy.text('move.changedSale');
  return null;
}
