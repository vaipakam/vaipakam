import { describe, expect, it } from 'vitest';
import { parseStoredOrderJson, canonicalOrderJson } from '@vaipakam/lib/signedOfferWire';
import { createParams } from '../post/postModel';
import { IndexerUnavailable, type IndexerPoster } from '../reads/world/indexerClient';
import {
  freshSignCheck,
  identityOf,
  listSignedOrder,
  openToAllTime,
  opensToAll,
  SIGNED_FILL_SELECTOR,
  signedFormatOf,
  refusalSentence,
  signBlockers,
  signDraftFrom,
  signedOrderFrom,
  signNewReceipt,
  stakeShortfall,
  type SignReview,
} from './signNew';
import { bookAnswer, nonceAboveFloor, orderHashOf, randomNonce, signedOfferDomain } from './signedOrder';
import { checkTicket, DEFAULT_TICKET, ticketDraft, type TicketContext, type TicketInput } from './ticket';

type Hex = `0x${string}`;

const WETH = '0x00000000000000000000000000000000000000A1' as Hex;
const LIQ = '0x00000000000000000000000000000000000000B2' as Hex;
const ME = '0x00000000000000000000000000000000000000C3' as Hex;
const DIAMOND = '0x00000000000000000000000000000000000000e5' as Hex;
const market = { lending: WETH, collateral: LIQ, durationDays: 30 };
const ctx: TicketContext = {
  connected: true,
  sameNetwork: true,
  market,
  config: { maxDurationDays: 365n },
  decimals: { lending: 18, collateral: 6 },
  terms: 'ready',
};
const NOW = 1_000_000n;
/** #3327 — the live fees and the signer's cancel floor a review signs against. */
const TERMS = { treasuryFeeBps: 200n, lif: { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 50n, yearlyLimitBps: 300n }, cancelFloor: 0n, stampBasis: null, standing: { lending: 'liquid' as const, collateral: 'liquid' as const }, settingsVersion: 0n };

function draftOf(patch: Partial<TicketInput> = {}) {
  const input: TicketInput = { ...DEFAULT_TICKET, amount: '0.5', collateral: '250', rate: '6', mode: 'sign', ...patch };
  const checked = checkTicket(input, ctx);
  if (!checked.ok) throw new Error(`ticket blocked: ${checked.blocker.code}`);
  return ticketDraft(input, checked, market, NOW);
}

const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k}(${Object.values(v).join(',')})`,
};
const amount = (asset: Hex, v: bigint) => `${v} of ${asset.slice(-2)}`;

describe('the ticket in sign mode (OFF-59)', () => {
  it('fills all or none whatever was picked for posting, and keeps that pick for posting', () => {
    const input: TicketInput = { ...DEFAULT_TICKET, amount: '0.5', collateral: '250', rate: '6', fillMode: 'partial', minFill: 'ignored', mode: 'sign' };
    const checked = checkTicket(input, ctx);
    expect(checked).toMatchObject({ ok: true, minFill: 5n * 10n ** 17n, amount: 5n * 10n ** 17n });
    if (!checked.ok) throw new Error('blocked');
    expect(ticketDraft(input, checked, market, NOW).parsed.fillMode).toBe('aon');
    expect(input.fillMode).toBe('partial');
  });

  it('refuses an order that never lapses, since only an on-chain cancel would stop it', () => {
    expect(checkTicket({ ...DEFAULT_TICKET, amount: '0.5', collateral: '250', rate: '6', expiry: 'never', mode: 'sign' }, ctx)).toEqual({
      ok: false,
      blocker: { code: 'sign-never' },
    });
    // Posting it is another matter: a posted offer is cancelled like any other.
    expect(checkTicket({ ...DEFAULT_TICKET, amount: '0.5', collateral: '250', rate: '6', expiry: 'never', mode: 'post' }, ctx)).toMatchObject({ ok: true });
  });

  it('reads a ticket typed before sign mode as posting', () => {
    const { mode: _drop, ...old } = { ...DEFAULT_TICKET, amount: '0.5', collateral: '250', rate: '6', fillMode: 'partial' as const, minFill: '0.1' };
    void _drop;
    expect(checkTicket(old, ctx)).toMatchObject({ ok: true, minFill: 10n ** 17n });
  });
});

describe('signedOrderFrom', () => {
  it('signs the terms a posted offer would send, in the wire form the book stores', () => {
    const draft = draftOf();
    const o = signedOrderFrom(draft, ME, 42n, TERMS);
    const p = createParams(draft.parsed, draft.pair, draft.expiresAt, draft.side);
    expect(o).toMatchObject({
      offerType: '0',
      lendingAsset: WETH.toLowerCase(),
      collateralAsset: LIQ.toLowerCase(),
      amount: String(p.amount),
      amountMax: String(p.amountMax),
      collateralAmount: '250000000',
      collateralAmountMax: '250000000',
      interestRateBps: '600',
      interestRateBpsMax: '600',
      durationDays: '30',
      fillMode: '1',
      creatorFull: false,
      creatorMaxCStar: '0',
      // #3327 — the fees the review shows are the caps the maker signs; the
      // app names no taker and no co-signer.
      maxTreasuryFeeBps: '200',
      maxLoanInitiationFeeBps: '20',
      allowedTaker: '0x0000000000000000000000000000000000000000',
      coSigner: '0x0000000000000000000000000000000000000000',
      signer: ME.toLowerCase(),
      nonce: '42',
    });
    // The signature lapses with the order.
    expect(o.deadline).toBe(o.expiresAt);
    expect(BigInt(o.expiresAt)).toBe(NOW + 7n * 86_400n);
    // It is the canonical wire form: the book's own reader takes it as is.
    expect(parseStoredOrderJson(canonicalOrderJson(o))).toEqual({ order: o });
  });

  it('carries a borrower’s whole collateral as one figure', () => {
    const o = signedOrderFrom(draftOf({ side: 'borrower' }), ME, 1n, TERMS);
    expect(o).toMatchObject({ offerType: '1', collateralAmount: '250000000', collateralAmountMax: '250000000', amount: o.amountMax });
  });

  it('#4475 — a borrower’s order signs the stamp read with its terms; a lender’s signs none', () => {
    const stamp = { lineBps: 8_000, discountBps: 350 };
    expect(signedOrderFrom(draftOf({ side: 'borrower' }), ME, 1n, { ...TERMS, stampBasis: { lendingClass: 'liquid', collateralClass: 'liquid', stamp } })).toMatchObject({ minLiquidationLtvBps: '8000', maxLiqDiscountBps: '350' });
    expect(signedOrderFrom(draftOf({ side: 'borrower' }), ME, 1n, TERMS)).toMatchObject({ minLiquidationLtvBps: '0', maxLiqDiscountBps: '10000' });
    expect(signedOrderFrom(draftOf({ side: 'lender' }), ME, 1n, { ...TERMS, stampBasis: { lendingClass: 'liquid', collateralClass: 'liquid', stamp } })).toMatchObject({ minLiquidationLtvBps: '0', maxLiqDiscountBps: '10000' });
  });

  it('refuses every shape a signed order cannot carry', () => {
    const d = draftOf();
    expect(() => signedOrderFrom({ ...d, expiresAt: 0n }, ME, 1n, TERMS)).toThrow('expiry');
    expect(() => signedOrderFrom({ ...d, parsed: { ...d.parsed, fillMode: 'partial' } }, ME, 1n, TERMS)).toThrow('one size');
    expect(() => signedOrderFrom({ ...d, parsed: { ...d.parsed, amount: 1n } }, ME, 1n, TERMS)).toThrow('one size');
    expect(() => signedOrderFrom({ ...d, parsed: { ...d.parsed, collateralFloor: 1n } }, ME, 1n, TERMS)).toThrow('one size');
    expect(() => signedOrderFrom({ ...d, parsed: { ...d.parsed, guardBps: 500 } }, ME, 1n, TERMS)).toThrow('price guard');
    expect(() => signedOrderFrom({ ...d, pair: { ...d.pair, leg: { kind: 'erc721', tokenId: 1n } } }, ME, 1n, TERMS)).toThrow('token collateral');
  });
});

describe('nonceAboveFloor', () => {
  const MAX = (1n << 256n) - 1n;
  it('adds the draw when there is room', () => {
    expect(nonceAboveFloor(10n, 5n)).toBe(15n);
  });
  it('stays at or under the uint256 maximum near the top', () => {
    expect(nonceAboveFloor(MAX, (1n << 128n) - 1n)).toBe(MAX);
    const n = nonceAboveFloor(MAX - 3n, 1000n);
    expect(n >= MAX - 3n && n <= MAX).toBe(true);
  });
});

describe('randomNonce and the domain', () => {
  it('reads 16 random bytes as one number', () => {
    expect(randomNonce((b) => b.fill(0xff))).toBe((1n << 128n) - 1n);
    expect(randomNonce((b) => b.fill(0))).toBe(0n);
    expect(randomNonce()).not.toBe(randomNonce());
  });

  it('binds the signature to one network and one deployment', () => {
    expect(signedOfferDomain(84532, DIAMOND)).toEqual({ name: 'Vaipakam SignedOffer', version: '1', chainId: 84532, verifyingContract: DIAMOND });
  });
});

describe('the review', () => {
  const sign = signDraftFrom(draftOf(), 84532, ME, TERMS, { nonce: 9n });
  const read = (free: SignReview['free'], chainNow = NOW + 10n): SignReview => ({ chainNow, free, readAt: 1 });

  it('is built once, for one wallet on one network', () => {
    expect(sign.identity).toBe(identityOf(84532, ME));
    expect(sign.orderHash).toBe(orderHashOf(sign.order));
  });

  it('stops the signature only for what would make it pointless or wrong', () => {
    const me = identityOf(84532, ME);
    expect(signBlockers(sign, read({ kind: 'read', amount: 0n }), { identity: me, bookConfigured: true })).toEqual([]);
    expect(signBlockers(sign, null, { identity: me, bookConfigured: false })).toEqual(['no-book']);
    expect(signBlockers(sign, null, { identity: identityOf(1, ME), bookConfigured: true })).toEqual(['identity']);
    expect(signBlockers(sign, read({ kind: 'read', amount: 0n }, BigInt(sign.order.expiresAt)), { identity: me, bookConfigured: true })).toEqual(['lapsed']);
  });

  it('states what the vault lacks, and never guesses an unread balance', () => {
    expect(stakeShortfall(sign, read({ kind: 'read', amount: 10n ** 17n }))).toBe(4n * 10n ** 17n);
    expect(stakeShortfall(sign, read({ kind: 'read', amount: 10n ** 18n }))).toBe(0n);
    expect(stakeShortfall(sign, read({ kind: 'unread', reason: 'rpc down' }))).toBeNull();
  });

  it('receipt: the order, its lapse, the whole fill, nothing set aside, the stake from the vault, and the vault now', () => {
    const r = signNewReceipt(sign, read({ kind: 'read', amount: 10n ** 17n }), amount, copy);
    expect(r.prompts).toBe(1);
    expect(r.rows.map((x) => x.label)).toEqual([
      'signNew.rowOrder',
      'signNew.rowLapses',
      'signNew.rowFills',
      'signNew.rowStanding',
      'signNew.rowFeeCaps',
      'signNew.rowNow',
      'signNew.rowAtFill',
      'signNew.rowFree',
    ]);
    expect(r.rows[6]).toMatchObject({ value: { kind: 'amount', asset: WETH.toLowerCase(), amount: 5n * 10n ** 17n }, binding: true, movesOut: true });
    expect(r.consequences).toContain('signedOrders.onlyWay');
    expect(r.consequences).toContain(`signNew.short(${4n * 10n ** 17n} of a1)`);
    const unread = signNewReceipt(sign, read({ kind: 'unread', reason: 'rpc down' }), amount, copy);
    expect(unread.rows[7]!.value).toEqual({ kind: 'unknown', why: 'rpc down' });
    expect(unread.consequences.some((c) => typeof c === 'string' && c.startsWith('signNew.short'))).toBe(false);
  });

  it('#4475 — a borrower’s order states its line and discount only for priced collateral', () => {
    const free = read({ kind: 'read', amount: 10n ** 18n });
    const liquid = signDraftFrom(draftOf({ side: 'borrower' }), 84532, ME, { ...TERMS, stampBasis: { lendingClass: 'liquid', collateralClass: 'liquid', stamp: { lineBps: 8_000, discountBps: 350 } } }, { nonce: 9n });
    const rows = signNewReceipt(liquid, free, amount, copy).rows;
    expect(rows.map((x) => x.label)).toEqual(expect.arrayContaining(['openingStamp.rowLine', 'openingStamp.rowDiscount']));
    // A lender fills it later, so the rows leave what the figures do to the fill (Codex #4490 r4).
    expect(rows.filter((x) => x.label.startsWith('openingStamp.')).map((x) => (x.value.kind === 'text' ? x.value.text : ''))).toEqual([
      'openingStamp.lineLater(80)',
      'openingStamp.discountLater(3.5)',
    ]);
    // No market price now: no stamp read, no bound signed, and one row saying so.
    const illiquid = signDraftFrom(draftOf({ side: 'borrower' }), 84532, ME, { ...TERMS, stampBasis: { lendingClass: 'liquid', collateralClass: 'illiquid', stamp: null } }, { nonce: 9n });
    expect(illiquid.order).toMatchObject({ minLiquidationLtvBps: '0', maxLiqDiscountBps: '10000' });
    const lines = signNewReceipt(illiquid, free, amount, copy).rows.filter((x) => x.label.startsWith('openingStamp.'));
    expect(lines).toEqual([expect.objectContaining({ label: 'openingStamp.rowLine', value: { kind: 'text', text: 'openingStamp.notLiquidLater' } })]);
  });
});

describe('listing on the offer book', () => {
  const sign = signDraftFrom(draftOf(), 84532, ME, TERMS, { nonce: 9n });
  const rec = { identity: sign.identity, chainId: 84532, order: sign.order, orderHash: sign.orderHash, signature: '0xabcd' as Hex };
  const poster = (answer: () => Promise<{ status: number; body: unknown; reference?: string | null }>, seen: unknown[] = []): IndexerPoster => ({
    origin: 'https://index.test',
    postJson: async (path, body) => {
      seen.push({ path, body });
      const a = await answer();
      return { ...a, reference: a.reference ?? null };
    },
  });

  it('posts the order and its signature, and reads the answer by status', async () => {
    const seen: unknown[] = [];
    expect(
      await listSignedOrder(
        poster(async () => ({ status: 201, body: { chainId: 84532, orderHash: sign.orderHash.toUpperCase().replace('0X', '0x') } }), seen),
        rec,
      ),
    ).toEqual({
      kind: 'listed',
      orderHash: sign.orderHash,
      fresh: true,
      reference: null,
    });
    expect(seen).toEqual([{ path: '/signed-offers', body: { chainId: 84532, order: sign.order, signature: '0xabcd' } }]);
    expect(
      await listSignedOrder(
        poster(async () => ({ status: 200, body: { orderHash: sign.orderHash } })),
        rec,
      ),
    ).toMatchObject({ kind: 'listed', fresh: false });
    expect(
      await listSignedOrder(
        poster(async () => ({ status: 409, body: { error: 'nonce-used' } })),
        rec,
      ),
    ).toEqual({ kind: 'refused', code: 'nonce-used', reference: null });
  });

  it('keeps the reference of the send, so a refusal or a lost answer can be quoted (#3922)', async () => {
    expect(await listSignedOrder(poster(async () => ({ status: 409, body: { error: 'nonce-used' }, reference: 'ABCDEFGH23' })), rec)).toEqual({
      kind: 'refused',
      code: 'nonce-used',
      reference: 'ABCDEFGH23',
    });
    expect(await listSignedOrder(poster(async () => ({ status: 503, body: null, reference: 'ABCDEFGH24' })), rec)).toMatchObject({
      kind: 'unknown',
      reference: 'ABCDEFGH24',
    });
    // No answer at all: the reference the app sent, carried by the failure.
    expect(
      await listSignedOrder(
        poster(async () => {
          throw new IndexerUnavailable('network', 'offline', null, null, 'ABCDEFGH25');
        }),
        rec,
      ),
    ).toEqual({ kind: 'unknown', reason: 'offline', reference: 'ABCDEFGH25' });
  });

  it('never reads a listing that names another order, a 5xx or no answer as anything but unknown', async () => {
    expect(
      (
        await listSignedOrder(
          poster(async () => ({ status: 201, body: { orderHash: `0x${'1'.repeat(64)}` } })),
          rec,
        )
      ).kind,
    ).toBe('unknown');
    expect(
      (
        await listSignedOrder(
          poster(async () => ({ status: 503, body: { error: 'chain-not-configured' } })),
          rec,
        )
      ).kind,
    ).toBe('unknown');
    expect(
      (
        await listSignedOrder(
          poster(async () => ({ status: 400, body: null })),
          rec,
        )
      ).kind,
    ).toBe('unknown');
    expect(
      await listSignedOrder(
        poster(async () => {
          throw new Error('offline');
        }),
        rec,
      ),
    ).toEqual({ kind: 'unknown', reason: 'offline', reference: null });
  });

  it('bookAnswer needs the order it was sent', () => {
    expect(bookAnswer(201, { orderHash: sign.orderHash }, sign.orderHash)).toEqual({ kind: 'listed', orderHash: sign.orderHash, fresh: true });
    expect(bookAnswer(201, {}, sign.orderHash).kind).toBe('unknown');
    // A refusal of the request, not of the order, proves nothing about an earlier send.
    expect(bookAnswer(429, { error: 'rate-limited' }, sign.orderHash)).toMatchObject({ kind: 'unknown' });
    expect(bookAnswer(408, { error: 'timeout' }, sign.orderHash)).toMatchObject({ kind: 'unknown' });
    expect(bookAnswer(400, { error: 'bad-signature' }, sign.orderHash)).toEqual({ kind: 'refused', code: 'bad-signature' });
    // An account not set up on the network is a refusal; a chain check that could not run is not an answer.
    expect(bookAnswer(409, { error: 'account-not-deployed' }, sign.orderHash)).toEqual({ kind: 'refused', code: 'account-not-deployed' });
    expect(bookAnswer(503, { error: 'signature-check-unavailable' }, sign.orderHash)).toMatchObject({ kind: 'unknown', reason: expect.stringContaining('could not check the signature') });
  });

  it('names the refusals the book shares with the chain, and quotes any other', () => {
    expect(refusalSentence('bad-signature', copy)).toBe('signNew.refusedSignature');
    expect(refusalSentence('account-not-deployed', copy)).toBe('signNew.refusedNotSetUp');
    expect(refusalSentence('order-consumed', copy)).toBe('signNew.refusedUsed');
    expect(refusalSentence('expired', copy)).toBe('signNew.refusedLapsed');
    expect(refusalSentence('ranged-collateral-ratio', copy)).toBe('signNew.refusedCode(ranged-collateral-ratio)');
  });
});

describe('a private order’s review (#4204)', () => {
  const FRIEND = '0x00000000000000000000000000000000000000d4' as Hex;
  const sign = signDraftFrom(draftOf(), 84532, ME, TERMS, { nonce: 9n, taker: FRIEND });
  const me = identityOf(84532, ME);
  const read: SignReview = { chainNow: NOW + 10n, free: { kind: 'read', amount: 10n ** 18n }, readAt: 1 };

  it('names the taker in the order it signs', () => {
    expect(sign.order.allowedTaker).toBe(FRIEND);
    expect(signDraftFrom(draftOf(), 84532, ME, TERMS, { nonce: 9n }).order.allowedTaker).toBe(`0x${'0'.repeat(40)}`);
  });

  it('needs no offer book, since it is never listed', () => {
    expect(signBlockers(sign, read, { identity: me, bookConfigured: false })).toEqual([]);
  });

  it('states the one wallet, that it is not listed, and that the platform vouches for neither', () => {
    const r = signNewReceipt(sign, read, amount, copy);
    expect(r.title).toBe('privateLink.reviewTitle');
    expect(r.rows[1]).toEqual({ label: 'privateLink.rowTaker', value: { kind: 'text', text: FRIEND }, binding: true });
    expect(r.consequences).toEqual(expect.arrayContaining(['privateLink.notListed', 'privateLink.vouch']));
  });
});

describe('a private order that opens to any wallet (#4810)', () => {
  const FRIEND = '0x00000000000000000000000000000000000000d4' as Hex;
  const draft = draftOf({ mode: 'private', taker: FRIEND });
  const opensAt = NOW + 86_400n;
  const me = identityOf(84532, ME);
  const read = (chainNow: bigint): SignReview => ({ chainNow, free: { kind: 'read', amount: 10n ** 18n }, readAt: 1 });

  it('signs the open time after the taker, and only with a taker before the lapse', () => {
    const o = signedOrderFrom(draft, ME, 1n, TERMS, FRIEND, opensAt);
    expect(o.allowedTaker).toBe(FRIEND);
    expect(o.openToAllAt).toBe(String(opensAt));
    expect(opensToAll(o)).toBe(true);
    expect(openToAllTime(o)).toBe(opensAt);
    expect(opensToAll(signedOrderFrom(draft, ME, 1n, TERMS, FRIEND))).toBe(false);
    expect(() => signedOrderFrom(draft, ME, 1n, TERMS, null, opensAt)).toThrow();
    expect(() => signedOrderFrom(draft, ME, 1n, TERMS, FRIEND, draft.expiresAt)).toThrow();
  });

  it('publishes only an order that opens, and by default then', () => {
    expect(signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt }).publish).toBe(true);
    expect(signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt, publish: false }).publish).toBe(false);
    expect(signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, publish: true }).publish).toBe(false);
  });

  it('needs the book only when it is scheduled there, and stops once the open time passed', () => {
    const scheduled = signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt });
    const linkOnly = signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt, publish: false });
    expect(signBlockers(scheduled, read(NOW), { identity: me, bookConfigured: false })).toEqual(['no-book']);
    expect(signBlockers(linkOnly, read(NOW), { identity: me, bookConfigured: false })).toEqual([]);
    expect(signBlockers(scheduled, read(opensAt), { identity: me, bookConfigured: true })).toEqual(['opened']);
  });

  it('asks for the signature only on the chain’s clock as it stands then', async () => {
    const sign = signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt });
    const ctx = { identity: me, bookConfigured: true };
    expect(await freshSignCheck(async () => read(opensAt - 1n), sign, ctx)).toEqual({ ok: true });
    expect(await freshSignCheck(async () => read(opensAt), sign, ctx)).toEqual({ ok: false, blockers: ['opened'] });
    expect(await freshSignCheck(async () => read(draft.expiresAt), sign, ctx)).toEqual({ ok: false, blockers: ['lapsed'] });
    expect(await freshSignCheck(() => Promise.reject(new Error('no node answered\nmore')), sign, ctx)).toEqual({ ok: false, unread: 'no node answered' });
  });

  it('states the open time as binding and the publication as the maker’s choice, with two prompts when scheduled', () => {
    const scheduled = signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt });
    const r = signNewReceipt(scheduled, read(NOW), amount, copy);
    expect(r.prompts).toBe(2);
    expect(r.rows.find((x) => x.label === 'privateLink.rowOpensToAll')).toMatchObject({ binding: true });
    expect(r.rows[1]).toMatchObject({ label: 'privateLink.rowTakerUntil', value: { kind: 'text', text: FRIEND } });
    expect(r.consequences).toContain('signNew.clockRuns');
    expect(r.rows.find((x) => x.label === 'signNew.rowPublication')).toMatchObject({ binding: false, value: { kind: 'text', text: 'signNew.publishScheduled' } });
    expect(r.consequences).toContain('signNew.publishNote');
    const linkOnly = signNewReceipt(signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt, publish: false }), read(NOW), amount, copy);
    expect(linkOnly.prompts).toBe(1);
    expect(linkOnly.consequences).toContain('signNew.privateOpensNote');
  });

  it('sends the consent with the order, and names the book’s publication refusals', async () => {
    const sign = signDraftFrom(draft, 84532, ME, TERMS, { nonce: 1n, taker: FRIEND, openToAllAt: opensAt });
    const seen: unknown[] = [];
    const poster: IndexerPoster = {
      origin: 'https://index.test',
      postJson: async (path, body) => {
        seen.push({ path, body });
        return { status: 201, body: { orderHash: sign.orderHash }, reference: null };
      },
    };
    const rec = { identity: sign.identity, chainId: 84532, order: sign.order, orderHash: sign.orderHash, signature: '0xabcd' as Hex };
    await listSignedOrder(poster, rec, '0x1234');
    expect(seen).toEqual([{ path: '/signed-offers', body: { chainId: 84532, order: sign.order, signature: '0xabcd', publication: '0x1234' } }]);
    expect(refusalSentence('publication-withdrawn', copy)).toBe('signNew.refusedWithdrawn');
    expect(refusalSentence('publication-consent-missing', copy)).toBe('signNew.refusedConsent');
    expect(refusalSentence('bad-publication-signature', copy)).toBe('signNew.refusedConsent');
  });

  it('reads the signed-order format from the routed accept', () => {
    expect(signedFormatOf(new Set([SIGNED_FILL_SELECTOR]), null)).toBe('current');
    expect(signedFormatOf(new Set(['0x12345678']), null)).toBe('earlier');
    expect(signedFormatOf(null, null)).toBe('reading');
    expect(signedFormatOf(undefined, 'rpc down')).toEqual({ unread: 'rpc down' });
  });
});
