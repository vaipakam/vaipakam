import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signedTakerStage } from '@vaipakam/lib/signedOfferWire';
import { copy as COPY } from '../../content/copy';
import { bookOrderFromLink, linksFor, linkWallet, parsePrivateLink, privateLink, privateLinkFragment } from './privateLink';
import { keepPrivateOffer, keptFrom, lettingNow, ordersLetting, resetPrivateOffersCache } from './privateOffers';
import { signBlockers, signDraftFrom, signNewReceipt } from './signNew';
import { fillAuth } from './signedFill';
import { checkTicket, DEFAULT_TICKET, firstTurn, listOpenAt, listOpenAtForExpiry, openToAllAt, severalChoices, tickAll, ticketDraft, ticketTakers, type TicketContext, type TicketInput } from './ticket';

type Hex = `0x${string}`;

const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Hex;
const WETH = '0x4200000000000000000000000000000000000006' as Hex;
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex;
const wallet = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Hex;
const [ANA, BEN, CAY, DOT] = [0xa1a, 0xb2b, 0xc3c, 0xd4d].map(wallet) as [Hex, Hex, Hex, Hex];
const market = { lending: USDC, collateral: WETH, durationDays: 30 };
const ctx: TicketContext = { connected: true, sameNetwork: true, market, config: { maxDurationDays: 365n }, decimals: { lending: 6, collateral: 18 }, terms: 'ready', viewer: ME, signedFormat: 'current' };
const TERMS = { treasuryFeeBps: 200n, lif: { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n, yearlyLimitBps: 300n }, cancelFloor: 0n, stampBasis: null, standing: { lending: 'liquid' as const, collateral: 'liquid' as const }, settingsVersion: 0n };
const NOW = 1_800_000_000n;
const SIG = `0x${'ab'.repeat(65)}` as Hex;
const base: TicketInput = { ...DEFAULT_TICKET, amount: '100', collateral: '1', rate: '5', mode: 'private', takers: 'several', listed: [ANA, BEN, CAY], expiry: '7d' };

const words = COPY as unknown as Record<string, Record<string, { text: string }>>;
const text = (k: string) => {
  const [s, key] = k.split('.') as [string, string];
  const v = words[s]?.[key];
  if (v === undefined) throw new Error(`no copy ${k}`);
  return typeof v === 'string' ? v : v.text;
};
const copy = { text, format: (k: string, v: Record<string, string>) => text(k).replace(/\{\{(\w+)\}\}/g, (_, n: string) => v[n] ?? `?${n}`) } as unknown as Parameters<typeof signNewReceipt>[3];

function draft(patch: Partial<TicketInput> = {}) {
  const input = { ...base, ...patch };
  const c = checkTicket(input, ctx);
  if (!c.ok) throw new Error(c.blocker.code);
  return signDraftFrom(ticketDraft(input, c, market, NOW), 84532, ME, TERMS, { nonce: 7n, taker: c.taker, listed: c.listed, listOpenAt: listOpenAt(input, NOW), openToAllAt: openToAllAt(input, NOW), publish: false });
}
const offerOf = (d: ReturnType<typeof draft>) => ({ chainId: 84532, order: d.order, orderHash: d.orderHash, signature: SIG });

describe('the ticket for several contacts (#4811)', () => {
  it('needs two ticked wallets, none of them the signer', () => {
    expect(checkTicket({ ...base, listed: undefined }, ctx)).toEqual({ ok: false, blocker: { code: 'list-few' } });
    expect(checkTicket({ ...base, listed: [ANA] }, ctx)).toEqual({ ok: false, blocker: { code: 'list-few' } });
    expect(checkTicket({ ...base, listed: [ANA, ME] }, ctx)).toEqual({ ok: false, blocker: { code: 'list', problem: { kind: 'maker', index: 1 } } });
    expect(checkTicket(base, ctx)).toMatchObject({ ok: true, taker: null, listed: [ANA, BEN, CAY] });
  });

  it('gives the first turn to one ticked wallet and leaves it off the list', () => {
    expect(ticketTakers({ ...base, first: BEN }, ME)).toEqual({ ok: true, taker: BEN, listed: [ANA, CAY] });
    // A first turn for a wallet no longer ticked is no first turn.
    expect(firstTurn({ ...base, first: DOT })).toBeNull();
    expect(ticketTakers({ ...base, first: DOT }, ME)).toMatchObject({ taker: null });
    // One wallet, or an order that is not private, reads none of it.
    expect(ticketTakers({ ...base, takers: 'one', taker: DOT, first: BEN }, ME)).toEqual({ ok: true, taker: DOT, listed: [] });
    expect(ticketTakers({ ...base, mode: 'sign', first: BEN }, ME)).toEqual({ ok: true, taker: null, listed: [] });
  });

  it('refuses stages that never open or open out of order', () => {
    expect(checkTicket({ ...base, first: BEN, listAfter: '7d' }, ctx)).toEqual({ ok: false, blocker: { code: 'list-after-lapse' } });
    expect(checkTicket({ ...base, first: BEN, listAfter: '1d', openToAll: '1d' }, ctx)).toEqual({ ok: false, blocker: { code: 'open-not-after-list' } });
    expect(checkTicket({ ...base, first: BEN, listAfter: '1d', openToAll: '3d' }, ctx)).toMatchObject({ ok: true });
  });

  it('counts the others’ time from the clock the expiry was fixed on', () => {
    const input = { ...base, first: BEN, listAfter: '3d' as const };
    expect(listOpenAt(input, NOW)).toBe(NOW + 3n * 86_400n);
    expect(listOpenAtForExpiry(input, NOW + 7n * 86_400n)).toBe(NOW + 3n * 86_400n);
    expect(listOpenAt(base, NOW)).toBe(0n);
  });

  it('offers the contacts and whatever is ticked, never the reader’s own wallet', () => {
    expect(severalChoices([ANA, ME], [DOT], ME)).toEqual([ANA, DOT]);
    expect(tickAll([ANA], [BEN, ANA])).toEqual([ANA, BEN]);
  });
});

describe('the order for several contacts (#4811)', () => {
  it('signs the list’s root alone, and a first turn with the time the others join', () => {
    const all = draft();
    expect(all.order).toMatchObject({ allowedTaker: wallet(0), listOpenAt: '0', openToAllAt: '0' });
    expect(all.order.takerRoot).not.toBe(`0x${'0'.repeat(64)}`);
    expect(JSON.stringify(all.order)).not.toContain(ANA.slice(2));
    const turn = draft({ first: BEN, openToAll: '3d' });
    expect(turn.order).toMatchObject({ allowedTaker: BEN, listOpenAt: String(NOW + 86_400n), openToAllAt: String(NOW + 3n * 86_400n) });
    expect(turn.listed).toEqual([ANA, CAY]);
  });

  it('states every wallet, each stage, what the wallet shows and what links reveal', () => {
    const d = draft({ first: BEN, openToAll: '3d' });
    const names = (w: string) => (w === ANA ? `Ana (${w})` : w);
    const receipt = signNewReceipt(d, { chainNow: NOW, readAt: 1n, free: { kind: 'unread', reason: 'x' } } as unknown as Parameters<typeof signNewReceipt>[1], (a, v) => `${v} of ${a}`, copy, names);
    const said = JSON.stringify(receipt, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
    expect(said).toContain(`Ana (${ANA})`);
    expect(said).toContain(CAY);
    expect(said).toContain(`${BEN} alone until`);
    expect(said).toContain(d.order.takerRoot);
    expect(said).toContain(text('signNew.listPrivacy'));
    expect(said).toContain(text('signNew.firstVisible'));
  });

  it('is not signed once the first turn is over on the chain’s clock', () => {
    const d = draft({ first: BEN });
    const at = (chainNow: bigint) => signBlockers(d, { chainNow } as unknown as Parameters<typeof signBlockers>[1], { identity: d.identity, bookConfigured: false });
    expect(at(NOW)).toEqual([]);
    expect(at(NOW + 86_400n)).toEqual(['list-opened']);
  });
});

describe('one link per contact (#4811)', () => {
  it('carries only its own wallet’s proof, which the shared rule accepts', async () => {
    const d = draft({ first: BEN });
    const links = linksFor(offerOf(d), d.listed)!;
    expect(links.map(linkWallet)).toEqual([BEN, ANA, CAY]);
    expect(links[0]!.proof).toBeUndefined();
    for (const l of links.slice(1)) {
      const f = await privateLinkFragment(l);
      const back = await parsePrivateLink(f);
      expect(back).toEqual(l);
      const w = linkWallet(l);
      for (const other of [ANA, CAY].filter((x) => x !== w)) expect(f).not.toContain(other.slice(2));
      expect(signedTakerStage(d.order, w, NOW, true)).toBe('ListNotYetOpen');
      expect(signedTakerStage(d.order, w, NOW + 86_400n, true)).toBeNull();
      expect(fillAuth(bookOrderFromLink(l)).takerProof).toEqual(l.proof!.path);
    }
    expect(fillAuth(bookOrderFromLink(links[0]!)).takerProof).toEqual([]);
  });

  it('is never made from a list the order was not signed for, and refuses another wallet’s proof', async () => {
    const d = draft();
    expect(linksFor(offerOf(d), [ANA, BEN])).toBeNull();
    const [a, b] = linksFor(offerOf(d), d.listed)!;
    await expect(privateLinkFragment({ ...a!, proof: { wallet: ANA, path: b!.proof!.path } })).rejects.toThrow('own proof');
    const f = new URLSearchParams(await privateLinkFragment(a!));
    f.set('w', DOT);
    expect(await parsePrivateLink(f.toString())).toEqual({ problem: 'malformed' });
    // A list order's link without a proof lets no one take it.
    f.delete('w');
    f.delete('p');
    expect(await parsePrivateLink(f.toString())).toEqual({ problem: 'malformed' });
  });

  it('stays scannable for the largest list', async () => {
    const many = Array.from({ length: 256 }, (_, i) => wallet(i + 1000));
    const d = draft({ listed: many });
    // QR version 40 at level M holds 2,331 bytes.
    expect((await privateLink(linksFor(offerOf(d), d.listed)![0]!, 'https://alpha05.vaipakam.com')).length).toBeLessThan(1_400);
  });
});

describe('list orders kept on this device (#4811)', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    resetPrivateOffersCache();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } },
    });
  });
  const kept = () => keptFrom([...store.values()][0] ?? null, 84532, ME);

  it('keeps the wallets so the links can be made again, and the order alone when they do not match', () => {
    const d = draft();
    expect(keepPrivateOffer({ ...offerOf(d), listed: d.listed }, 1)).toBe(true);
    expect(kept()[0]).toMatchObject({ orderHash: d.orderHash, listed: d.listed });
    const [key, raw] = [...store.entries()][0]!;
    store.set(key, raw.replace(ANA, DOT));
    expect(kept()).toHaveLength(1);
    expect(kept()[0]!.listed).toBeUndefined();
  });

  it('finds every order signed for a removed wallet, and leaves its lapse to the chain clock', () => {
    const d = draft({ first: BEN });
    keepPrivateOffer({ ...offerOf(d), listed: d.listed }, 1);
    expect(ordersLetting(kept(), [CAY.toUpperCase().replace('0X', '0x')])).toHaveLength(1);
    expect(ordersLetting(kept(), [BEN])).toHaveLength(1);
    expect(ordersLetting(kept(), [DOT])).toHaveLength(0);
    // A device clock far past the expiry drops nothing.
    vi.useFakeTimers({ now: (Number(NOW) + 400 * 86_400) * 1000 });
    expect(ordersLetting(kept(), [CAY])).toHaveLength(1);
    vi.useRealTimers();
  });

  it('counts only the orders the chain holds as takeable, and never guesses an unread one', () => {
    const [a, b] = [draft(), draft({ first: BEN })];
    keepPrivateOffer({ ...offerOf(a), listed: a.listed }, 1);
    keepPrivateOffer({ ...offerOf(b), listed: b.listed }, 2);
    const orders = ordersLetting(kept(), [CAY]);
    expect(orders).toHaveLength(2);
    expect(lettingNow(orders, new Map([[a.orderHash, 'open'], [b.orderHash, 'used']]))).toEqual({ open: 1, unread: 0 });
    expect(lettingNow(orders, new Map([[a.orderHash, 'nonce-cancelled'], [b.orderHash, 'lapsed']]))).toEqual({ open: 0, unread: 0 });
    expect(lettingNow(orders, new Map([[a.orderHash, 'open']]))).toEqual({ open: 1, unread: 1 });
    expect(lettingNow(orders, null)).toEqual({ open: 0, unread: 2 });
  });
});
