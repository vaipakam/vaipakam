import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, type Abi, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import type { SingleOffer } from '../offers/acceptTerms';
import type { IntentSummary } from '../offers/intents';
import { buyingCandidates, buyOfferCandidate, cashLegs, cashLogs, getCashKey, handoverCandidates, rankOptions, routeState, searchedAll, sellNowCall, sameSource, type CashLoan, type GetCash, type SellOption } from './getCash';
import { mapLimit } from '../reads/mapLimit';

type Hex = `0x${string}`;
const USDC: Hex = '0x00000000000000000000000000000000000000a1';
const WETH: Hex = '0x00000000000000000000000000000000000000b2';
const ME: Hex = '0x00000000000000000000000000000000000000c3';
const L1: Hex = '0x00000000000000000000000000000000000000d4';
const BORROWER: Hex = '0x00000000000000000000000000000000000000f6';
const DIAMOND: Hex = '0x00000000000000000000000000000000000000e5';

const err = (name: string, args: readonly unknown[] = []) => encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName: name, args } as never) as Hex;

const loan: CashLoan = { loanId: 9n, lending: USDC, collateral: WETH, principal: 1000n, rateBps: 800n, fullTermInterest: false, borrower: BORROWER };

const intent = (p: Partial<IntentSummary> = {}): IntentSummary => ({
  owner: L1,
  lendingAsset: USDC,
  collateralAsset: WETH,
  slot: 0,
  maxExposure: 5000n,
  minRateBps: 500n,
  maxInitLtvBps: 7000,
  maxDurationDays: 90,
  minFillAmount: 10n,
  requiresKeeperAuth: false,
  livePrincipal: 0n,
  couldFill: 2000n,
  lendUntil: 0n,
  acceptsProRata: true,
  ...p,
});

const offer = (p: Partial<SingleOffer> = {}): SingleOffer =>
  ({
    id: 7n,
    creator: L1,
    offerType: 0,
    assetType: 0,
    lendingAsset: USDC,
    collateralKind: 'single',
    collateralAsset: WETH,
    amount: 1000n,
    amountMax: 0n,
    amountFilled: 0n,
    interestRateBps: 900n,
    accepted: false,
    ...p,
  }) as SingleOffer;

describe('routeState', () => {
  it('is open when the verdict lists no refusal', () => {
    expect(routeState([])).toEqual({ kind: 'open' });
  });
  it('names each refusal and reopens when the last one lifts', () => {
    const s = routeState([
      { reason: err('SaleOfferAlreadyExists'), reopensAt: 100n },
      { reason: err('EnforcedPause'), reopensAt: 300n },
    ]);
    expect(s.kind).toBe('closed');
    if (s.kind !== 'closed') return;
    expect(s.refusals.map((r) => r.code)).toEqual(['SaleOfferAlreadyExists', 'EnforcedPause']);
    expect(s.reopensAt).toBe(300);
  });
  it('states no time when any refusal waits on a decision', () => {
    const s = routeState([
      { reason: err('SaleOfferAlreadyExists'), reopensAt: 100n },
      { reason: err('EnforcedPause'), reopensAt: 0n },
    ]);
    expect(s.kind === 'closed' && s.reopensAt).toBeNull();
  });
  it('keeps an error this build cannot name as a stated refusal', () => {
    const s = routeState([{ reason: '0xdeadbeef', reopensAt: 0n }]);
    expect(s.kind === 'closed' && s.refusals[0]!.code).toBe('0xdeadbeef');
  });
});

describe('handoverCandidates', () => {
  it('keeps a slot on the pair that takes the rate and holds the principal', () => {
    expect(handoverCandidates([intent()], loan, ME)).toHaveLength(1);
  });
  it('leaves out the lender’s own, the borrower’s, a dearer slot, one short of capital and another pair', () => {
    const out = [intent({ owner: ME }), intent({ owner: BORROWER }), intent({ minRateBps: 900n }), intent({ couldFill: 999n }), intent({ collateralAsset: USDC })];
    expect(handoverCandidates(out, loan, ME)).toEqual([]);
  });
});

describe('buyOfferCandidate', () => {
  it('takes a single-valued lender offer for exactly the principal, by someone else', () => {
    expect(buyOfferCandidate(offer(), loan, ME)).toBe(true);
  });
  it('refuses a ranged, part-filled, accepted, borrower-side, own or other-amount offer', () => {
    for (const o of [
      offer({ amountMax: 2000n }),
      offer({ amountFilled: 1n }),
      offer({ accepted: true }),
      offer({ offerType: 1 }),
      offer({ creator: ME }),
      offer({ amount: 999n }),
      offer({ lendingAsset: WETH }),
    ])
      expect(buyOfferCandidate(o, loan, ME)).toBe(false);
  });
  it('a basket loan is bought by a basket offer only, and a basket offer buys no other loan', () => {
    const basketLoan: CashLoan = { ...loan, collateral: '0x0000000000000000000000000000000000000000' };
    const basket = { ...offer(), collateralKind: 'basket' } as unknown as Parameters<typeof buyOfferCandidate>[0];
    expect(buyOfferCandidate(basket, basketLoan, ME)).toBe(true);
    expect(buyOfferCandidate(basket, loan, ME)).toBe(false);
    expect(buyOfferCandidate(offer(), basketLoan, ME)).toBe(false);
  });
});

describe('cashLogs', () => {
  const log = (name: string, args: Record<string, unknown>): Log => {
    const item = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string; inputs?: readonly { name: string; type: string; indexed?: boolean }[] }[]).find(
      (x) => x.type === 'event' && x.name === name,
    )!;
    const topics = (encodeEventTopics as (p: unknown) => Hex[])({ abi: [item] as Abi, eventName: name, args });
    const plain = item.inputs!.filter((i) => !i.indexed);
    const data = encodeAbiParameters(plain as never, plain.map((i) => args[i.name]) as never);
    return { address: DIAMOND, topics, data } as unknown as Log;
  };
  it('reads the handover’s payment, the sale and the listing for this loan only', () => {
    const logs = [
      log('InstantTakenOver', { loanId: 9n, outgoingLender: ME, incomingLender: L1, slot: 0, principalPaid: 1000n, interestLeftAsSellerClaim: 5n }),
      log('LoanSaleOfferLinked', { loanId: 9n, saleOfferId: 3n }),
      log('LoanSaleOfferLinked', { loanId: 8n, saleOfferId: 4n }),
    ];
    expect(cashLogs(logs, DIAMOND, 9n)).toEqual({ takenOverPaid: 1000n, sold: false, listed: true, soldNow: null });
    expect(cashLogs(logs, DIAMOND, 7n)).toEqual({ takenOverPaid: null, sold: false, listed: false, soldNow: null });
  });
  it('reads what the sale now measured into the seller\'s vault, and the buyer kind', () => {
    const logs = [log('SellNowFilled', { tokenId: 41n, loanId: 9n, seller: ME, kind: 2, index: 1n, received: 995n, least: 990n })];
    expect(cashLogs(logs, DIAMOND, 9n).soldNow).toEqual({ received: 995n, kind: 'buyingSlot' });
    expect(cashLogs(logs, DIAMOND, 8n).soldNow).toBeNull();
  });
  it('names no buyer kind it does not know', () => {
    const logs = [log('SellNowFilled', { tokenId: 41n, loanId: 9n, seller: ME, kind: 9, index: 1n, received: 995n, least: 990n })];
    expect(cashLogs(logs, DIAMOND, 9n).soldNow).toEqual({ received: 995n, kind: null });
  });
});

const opt = (source: SellOption['source'], received: bigint, held = 0n): SellOption => ({ source, received, held });
const base = (p: Partial<GetCash['sellNow']> = {}): GetCash => ({
  direct: { kind: 'open' },
  listing: { kind: 'open' },
  reach: 'yes',
  sellNow: { options: [], refused: [], complete: true, maxHeld: 0n, ...p },
  principal: 1000n,
  readAt: 0,
});

describe('getCashKey', () => {
  it('changes when a buyer\'s figure, the principal or the search bound changes', () => {
    const one = base({ options: [opt({ kind: 'buyOffer', offerId: 1n, rateBps: 900n }, 990n)] });
    expect(getCashKey(one)).not.toBe(getCashKey(base({ options: [opt({ kind: 'buyOffer', offerId: 1n, rateBps: 900n }, 980n)] })));
    expect(getCashKey(one)).not.toBe(getCashKey({ ...one, principal: 900n }));
    expect(getCashKey(base())).not.toBe(getCashKey(base({ complete: false })));
  });
});

describe('searchedAll', () => {
  it('follows whether the search saw every candidate', () => {
    expect(searchedAll(base())).toBe(true);
    expect(searchedAll(base({ complete: false }))).toBe(false);
  });
});

describe('rankOptions', () => {
  it('puts the most to the seller first and keeps read order on a tie', () => {
    const a = opt({ kind: 'takeover', owner: L1, slot: 0 }, 1000n);
    const b = opt({ kind: 'buyOffer', offerId: 2n, rateBps: 900n }, 990n);
    const c = opt({ kind: 'buyingSlot', owner: L1, slot: 1 }, 1000n);
    expect(rankOptions([b, a, c])).toEqual([a, c, b]);
  });
});

describe('sameSource', () => {
  it('compares buyers by identity', () => {
    expect(sameSource({ kind: 'takeover', owner: L1, slot: 0 }, { kind: 'takeover', owner: L1.toUpperCase().replace('0X', '0x') as Hex, slot: 0 })).toBe(true);
    expect(sameSource({ kind: 'takeover', owner: L1, slot: 0 }, { kind: 'buyingSlot', owner: L1, slot: 0 })).toBe(false);
    expect(sameSource({ kind: 'buyOffer', offerId: 1n, rateBps: 1n }, { kind: 'buyOffer', offerId: 1n, rateBps: 2n })).toBe(true);
  });
});

describe('sellNowCall', () => {
  it('sends at most eight buyers, in order, with the kinds the door names', () => {
    const many = Array.from({ length: 10 }, (_, i) => opt({ kind: 'buyOffer', offerId: BigInt(i + 1), rateBps: 900n }, 1000n));
    const call = sellNowCall(41n, [opt({ kind: 'takeover', owner: L1, slot: 3 }, 1000n), ...many], 1000n, 5n, 99n);
    const [tokenId, sources, least, maxHeld, validUntil] = call.args;
    expect([tokenId, least, maxHeld, validUntil]).toEqual([41n, 1000n, 5n, 99n]);
    expect(sources).toHaveLength(8);
    expect(sources[0]).toEqual({ kind: 0, slotOwner: L1, slot: 3, offerId: 0n });
    expect(sources[1]).toEqual({ kind: 1, slotOwner: '0x0000000000000000000000000000000000000000', slot: 0, offerId: 1n });
  });
});

describe('buyingCandidates', () => {
  it('keeps another lender\'s slot on the pair, not the borrower\'s or the seller\'s', () => {
    expect(buyingCandidates([intent()], loan, ME)).toHaveLength(1);
    expect(buyingCandidates([intent({ owner: ME }), intent({ owner: BORROWER }), intent({ collateralAsset: USDC })], loan, ME)).toEqual([]);
  });
  it('keeps a slot that could lend nothing new: a buying slot pays the loan\'s price, which the preview judges', () => {
    expect(buyingCandidates([intent({ couldFill: 0n })], loan, ME)).toHaveLength(1);
  });
});

describe('mapLimit', () => {
  it('keeps the order and never runs more than the limit at once', async () => {
    let running = 0;
    let most = 0;
    const out = await mapLimit([5, 1, 3, 2, 4], 2, async (n) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, n));
      running -= 1;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20, 40]);
    expect(most).toBe(2);
  });
});

describe('what a successful transaction is said to have done', () => {
  const words = {
    sold: (received: bigint) => `Sold: ${received}`,
    listed: 'Listed for sale',
    sale: 'The sale',
    listing: 'The listing',
    unread: 'could not read what it did',
  };
  const none = { takenOverPaid: null, sold: false, listed: false, soldNow: null };

  it('states the measured amount when the event is there', () => {
    expect(cashLegs({ ...none, soldNow: { received: 995n, kind: 'takeover' } }, 'now', words)).toEqual([{ status: 'done', label: 'Sold: 995' }]);
    expect(cashLegs({ ...none, listed: true }, 'list', words)).toEqual([{ status: 'done', label: 'Listed for sale' }]);
  });
  it('says unknown, naming no amount, when the event is missing', () => {
    for (const route of ['now', 'list'] as const) {
      const [leg] = cashLegs(none, route, words);
      expect(leg.status).toBe('unknown');
      expect(leg.label).not.toMatch(/\d/);
    }
  });
});
