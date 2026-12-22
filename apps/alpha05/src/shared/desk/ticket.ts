/**
 * The desk's order ticket (OFF-74): an exact-rate offer or request on the
 * market the desk shows, typed in one compact form and handed to the same
 * posting review the guided flows use (RB-REVIEW), so consent, the dry run
 * and the risk warning are the guided flows' own.
 *
 * The market fixes the lending token, the collateral token and the term.
 * The ticket adds the side, the amount, the collateral, the rate, how long
 * it stays open and how matches may fill it. A partial or
 * immediate-or-cancel ticket also takes the smallest single fill, because
 * the protocol fills a match only between the offer's smallest and largest
 * amount: without one, every fill would be the whole amount whatever the
 * mode said. Everything else is the guided flows' default, stated on the
 * ticket: full-term interest, no partial repayment, interest paid at
 * repayment, no collateral range, no fee tariff and no price guard.
 *
 * OFF-59: a ticket is either posted on the chain or signed without gas and
 * listed on the offer book. A signed order is one size, all or none, and
 * lapses at its expiry (`signedOrderFrom`), so in sign mode the fill choice
 * is all or none whatever was picked for posting, and "never lapses" stops
 * the ticket. The posting choice is kept, so switching back restores it.
 *
 * Only the FIRST thing that stops the ticket is reported, beneath the
 * action, in a fixed order: the wallet, the network, the market, the reads
 * the ticket needs, the term, then each field in the order it is typed.
 */
import { formatUnits } from 'viem';
import {
  DEFAULT_INPUT,
  durationOk,
  expiresAt,
  fillModeBlock,
  parseAmount,
  parseRateBps,
  type ExpiryChoice,
  type FillMode,
  type FillModeBlock,
  type ParseError,
  type PostSide,
} from '../post/postModel';
import type { PostDraft } from '../post/postReview';

type Hex = `0x${string}`;

/** The expiry presets the ticket offers, shortest first; a custom number
 *  of days is the guided flows' option. */
export const TICKET_EXPIRIES = ['1d', '7d', '30d', 'never'] as const satisfies readonly ExpiryChoice[];
export type TicketExpiry = (typeof TICKET_EXPIRIES)[number];

/** What the reader typed, kept as text so nothing is rounded on the way. */
export interface TicketInput {
  side: PostSide;
  amount: string;
  collateral: string;
  /** The yearly rate in percent, as typed ("8.5"). */
  rate: string;
  expiry: TicketExpiry;
  fillMode: FillMode;
  /** The smallest single fill, as typed; read only for a partial or
   *  immediate-or-cancel ticket (all or none is one fill of the whole). */
  minFill: string;
  /** How it is sent; absent (a ticket typed before OFF-59) is posting. */
  mode?: TicketMode;
  /** #4204 — the one wallet a private order names as its taker, as typed;
   *  read only in private mode. */
  taker?: string;
  /** #4810 — when a private order opens to any wallet, counted from the
   *  chain's clock when the review opens; absent or 'off' keeps it for the
   *  named wallet until it lapses. Read only in private mode. */
  openToAll?: OpenToAllChoice;
  /** #4810 — whether the offer book may keep the order and list it from its
   *  open time (the maker signs a consent for that). Absent reads as on
   *  once an open time is set, the recommended default; read only then. */
  publish?: boolean;
}

/** #4810 — how long after signing a private order opens to any wallet. */
export const OPEN_TO_ALL_CHOICES = ['off', '1h', '1d', '3d', '7d'] as const;
export type OpenToAllChoice = (typeof OPEN_TO_ALL_CHOICES)[number];
const OPEN_TO_ALL_SECONDS: Readonly<Record<Exclude<OpenToAllChoice, 'off'>, bigint>> = {
  '1h': 3_600n,
  '1d': 86_400n,
  '3d': 3n * 86_400n,
  '7d': 7n * 86_400n,
};
const TICKET_EXPIRY_SECONDS: Readonly<Record<Exclude<TicketExpiry, 'never'>, bigint>> = {
  '1d': 86_400n,
  '7d': 7n * 86_400n,
  '30d': 30n * 86_400n,
};

/** The open-to-all choice a ticket sends: only a private order has one. */
export function sentOpenToAll(input: Pick<TicketInput, 'mode' | 'openToAll'>): OpenToAllChoice {
  return ticketMode(input) === 'private' ? (input.openToAll ?? 'off') : 'off';
}

/** #4810 — the time a private order opens to any wallet, from the chain's
 *  clock when the review opens; 0 when it never does. */
export function openToAllAt(input: Pick<TicketInput, 'mode' | 'openToAll'>, chainNow: bigint): bigint {
  const choice = sentOpenToAll(input);
  return choice === 'off' ? 0n : chainNow + OPEN_TO_ALL_SECONDS[choice];
}

/** #4810 — the open time for a draft whose expiry was fixed from the same
 *  clock (expiry = clock + the ticket's lapse), so a review opened later,
 *  after a Terms step, keeps the gap the ticket chose. */
export function openToAllAtForExpiry(input: Pick<TicketInput, 'mode' | 'openToAll' | 'expiry'>, expiresAt: bigint): bigint {
  if (input.expiry === 'never' || expiresAt === 0n) return 0n;
  return openToAllAt(input, expiresAt - TICKET_EXPIRY_SECONDS[input.expiry]);
}

/** #4810 — whether the maker lets the offer book keep the order and list it
 *  from its open time: only for an order that opens, on unless turned off. */
export function sentPublish(input: Pick<TicketInput, 'mode' | 'openToAll' | 'publish'>): boolean {
  return sentOpenToAll(input) !== 'off' && input.publish !== false;
}

/** Posted on the chain, signed without gas and listed on the offer book, or
 *  signed without gas for one named wallet and shared by link (#4204). */
export type TicketMode = 'post' | 'sign' | 'private';

/** Whether the ticket is signed rather than posted (listed or private). */
export function signsOrder(mode: TicketMode): boolean {
  return mode !== 'post';
}

export const DEFAULT_TICKET: TicketInput = { side: 'lender', amount: '', collateral: '', rate: '', expiry: '7d', fillMode: 'aon', minFill: '', mode: 'post' };

export function ticketMode(input: Pick<TicketInput, 'mode'>): TicketMode {
  return input.mode ?? 'post';
}

/** The fill mode the ticket sends: all or none for a signed order. */
export function sentFillMode(input: Pick<TicketInput, 'mode' | 'fillMode'>): FillMode {
  return signsOrder(ticketMode(input)) ? 'aon' : input.fillMode;
}

/** The market a ticket posts on. */
export interface TicketMarket {
  lending: Hex;
  collateral: Hex;
  durationDays: number;
}

/** What the ticket needs read before it can be reviewed. `null` while a
 *  read is still in flight; a failed read carries its reason. */
export interface TicketContext {
  connected: boolean;
  /** The wallet is on a served network, and on the one the desk shows. */
  sameNetwork: boolean;
  market: TicketMarket | null;
  /** The longest term open and the list fee (`readPostFormInputs`). */
  config: { maxDurationDays: bigint } | { failed: string } | null;
  /** The two tokens' decimals. */
  decimals: { lending: number; collateral: number } | { failed: string } | null;
  /** Whether the Terms in force could be read (a needed acceptance is not
   *  a blocker: the review asks for it first). */
  terms: 'ready' | 'loading' | { failed: string };
  /** The connected wallet, which a private order may not name as its
   *  taker. */
  viewer?: Hex | null;
  /** #4810 — which signed-order format this network's protocol takes, from
   *  whether it routes the current fill (`signedFormatOf`). Absent reads as
   *  current. */
  signedFormat?: SignedFormat;
}

/** The signed-order format the protocol here takes: the current one, an
 *  earlier one (no order this app signs could fill), or not yet read. */
export type SignedFormat = 'current' | 'earlier' | { unread: string } | 'reading';

/** Why a typed taker cannot be named: nothing typed, not an address, the
 *  zero address, or the signer's own wallet. */
export type TakerError = 'empty' | 'invalid' | 'zero' | 'self';

export type TicketField = 'amount' | 'collateral' | 'minFill';

export type TicketBlocker =
  | { code: 'connect' }
  | { code: 'network' }
  | { code: 'no-market' }
  | { code: 'loading' }
  | { code: 'unread'; reason: string }
  | { code: 'term-closed'; maxDays: bigint }
  | { code: 'field'; field: TicketField; error: ParseError }
  | { code: 'rate'; error: ParseError | 'high' }
  | { code: 'min-fill' }
  | { code: 'fill'; block: FillModeBlock }
  /** A signed order must lapse: only an on-chain cancel would stop one
   *  that never does. */
  | { code: 'sign-never' }
  /** #4204 — a private order names one other wallet. */
  | { code: 'taker'; error: TakerError }
  /** #4810 — an open time at or after the lapse would never open. */
  | { code: 'open-after-lapse' }
  /** #4810 — this network's protocol still signs the earlier order format. */
  | { code: 'sign-format' }
  | { code: 'terms-unread'; reason: string };

/** `amount` is the whole amount; `minFill` the smallest single fill, equal
 *  to `amount` for an all-or-none ticket. */
export type TicketCheck =
  | { ok: true; amount: bigint; minFill: bigint; collateral: bigint; rateBps: bigint; taker: Hex | null }
  | { ok: false; blocker: TicketBlocker };

/** The taker a private ticket names, read from what was typed. */
export function parseTaker(typed: string | undefined, viewer: Hex | null | undefined): { ok: true; taker: Hex } | { ok: false; error: TakerError } {
  const t = (typed ?? '').trim();
  if (t === '') return { ok: false, error: 'empty' };
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return { ok: false, error: 'invalid' };
  if (/^0x0{40}$/i.test(t)) return { ok: false, error: 'zero' };
  if (viewer != null && t.toLowerCase() === viewer.toLowerCase()) return { ok: false, error: 'self' };
  return { ok: true, taker: t.toLowerCase() as Hex };
}

/** The ticket's verdict: the parsed figures, or the first thing in the way. */
export function checkTicket(input: TicketInput, ctx: TicketContext): TicketCheck {
  const stop = (blocker: TicketBlocker): TicketCheck => ({ ok: false, blocker });
  if (!ctx.connected) return stop({ code: 'connect' });
  if (!ctx.sameNetwork) return stop({ code: 'network' });
  if (ctx.market === null) return stop({ code: 'no-market' });
  if (ctx.config === null || ctx.decimals === null || ctx.terms === 'loading') return stop({ code: 'loading' });
  if ('failed' in ctx.config) return stop({ code: 'unread', reason: ctx.config.failed });
  if ('failed' in ctx.decimals) return stop({ code: 'unread', reason: ctx.decimals.failed });
  if (!durationOk(ctx.market.durationDays, ctx.config.maxDurationDays)) return stop({ code: 'term-closed', maxDays: ctx.config.maxDurationDays });
  const amount = parseAmount(input.amount, ctx.decimals.lending);
  if (!amount.ok) return stop({ code: 'field', field: 'amount', error: amount.error });
  const collateral = parseAmount(input.collateral, ctx.decimals.collateral);
  if (!collateral.ok) return stop({ code: 'field', field: 'collateral', error: collateral.error });
  const rate = parseRateBps(input.rate);
  if (!rate.ok) return stop({ code: 'rate', error: rate.error });
  // A fill below the whole amount needs a smallest fill below it: an offer
  // of one size only ever fills whole (`LibOfferMatch` keeps each match
  // between the offer's smallest and largest amount).
  let minFill = amount.value;
  const fillMode = sentFillMode(input);
  if (fillMode !== 'aon') {
    const part = parseAmount(input.minFill, ctx.decimals.lending);
    if (!part.ok) return stop({ code: 'field', field: 'minFill', error: part.error });
    if (part.value >= amount.value) return stop({ code: 'min-fill' });
    minFill = part.value;
  }
  const mode = ticketMode(input);
  let taker: Hex | null = null;
  if (mode === 'private') {
    const named = parseTaker(input.taker, ctx.viewer);
    if (!named.ok) return stop({ code: 'taker', error: named.error });
    taker = named.taker;
  }
  if (signsOrder(mode) && input.expiry === 'never') return stop({ code: 'sign-never' });
  const opens = sentOpenToAll(input);
  if (opens !== 'off' && input.expiry !== 'never' && OPEN_TO_ALL_SECONDS[opens] >= TICKET_EXPIRY_SECONDS[input.expiry]) {
    return stop({ code: 'open-after-lapse' });
  }
  const fill = fillModeBlock(fillMode, minFill !== amount.value, input.expiry);
  if (fill !== null) return stop({ code: 'fill', block: fill });
  if (ctx.terms !== 'ready') return stop({ code: 'terms-unread', reason: ctx.terms.failed });
  if (signsOrder(mode)) {
    const format = ctx.signedFormat ?? 'current';
    if (format === 'reading') return stop({ code: 'loading' });
    if (format === 'earlier') return stop({ code: 'sign-format' });
    if (format !== 'current') return stop({ code: 'unread', reason: format.unread });
  }
  return { ok: true, amount: amount.value, minFill, collateral: collateral.value, rateBps: rate.value, taker };
}

/** The field posting locks in the poster's own vault: the amount for a
 *  lender's offer, the collateral for a borrower's request. */
export function stakeField(side: PostSide): TicketField {
  return side === 'lender' ? 'amount' : 'collateral';
}

/** A balance as the ticket types it: exact, every digit, no grouping, so
 *  "fill to balance" never rounds what the wallet holds. */
export function balanceText(balance: bigint, decimals: number): string {
  return formatUnits(balance, decimals);
}

/** The draft the posting review reads: the amount from the smallest single
 *  fill to the whole (one amount for all or none), one collateral (no
 *  collateral range), the market's term, the guided flows' lifecycle
 *  defaults, and an expiry fixed from the chain's own clock now. */
export function ticketDraft(input: TicketInput, checked: Extract<TicketCheck, { ok: true }>, market: TicketMarket, chainNow: bigint, flexible = false): PostDraft {
  return {
    side: input.side,
    parsed: {
      amount: checked.minFill,
      amountMax: checked.amount,
      collateral: checked.collateral,
      collateralFloor: checked.collateral,
      fillMode: sentFillMode(input),
      cadence: 0,
      tariff: null,
      guardBps: null,
      rateBps: checked.rateBps,
      durationDays: market.durationDays,
      expiry: input.expiry,
      fullTerm: flexible ? false : DEFAULT_INPUT.fullTerm,
      shorterTerm: false,
      allowsPartialRepay: flexible || DEFAULT_INPUT.allowsPartialRepay,
    },
    pair: { lending: market.lending, collateral: market.collateral, leg: { kind: 'erc20' } },
    expiresAt: expiresAt(input.expiry, chainNow),
  };
}
