import { beforeEach, describe, expect, it } from 'vitest';
import { canonicalOrderJson } from '@vaipakam/lib/signedOfferWire';
import { isAppKey } from '../dataRights/dataRights';
import { earlierFormatCount, forgetPrivateOffer, keepPrivateOffer, keptFrom, readPrivateOffers, resetPrivateOffersCache, subscribePrivateOffers } from './privateOffers';
import { signDraftFrom } from './signNew';
import { checkTicket, DEFAULT_TICKET, ticketDraft } from './ticket';

type Hex = `0x${string}`;

const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Hex;
const WETH = '0x4200000000000000000000000000000000000006' as Hex;
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex;
const FRIEND = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const SIG = `0x${'cd'.repeat(65)}` as Hex;
const market = { lending: USDC, collateral: WETH, durationDays: 30 };
const TERMS = { treasuryFeeBps: 200n, lif: { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n, yearlyLimitBps: 300n }, cancelFloor: 0n, stampBasis: null, standing: { lending: 'liquid' as const, collateral: 'liquid' as const }, settingsVersion: 0n };

function offer(nonce: bigint, taker: Hex | null = FRIEND) {
  const input = { ...DEFAULT_TICKET, amount: '100', collateral: '1', rate: '5', mode: 'private' as const, taker: taker ?? undefined };
  const c = checkTicket(taker === null ? { ...input, mode: 'sign' } : input, { connected: true, sameNetwork: true, market, config: { maxDurationDays: 365n }, decimals: { lending: 6, collateral: 18 }, terms: 'ready', viewer: ME });
  if (!c.ok) throw new Error(c.blocker.code);
  const d = signDraftFrom(ticketDraft(input, c, market, 1_800_000_000n), 84532, ME, TERMS, { nonce, taker: c.taker });
  return { chainId: 84532, order: d.order, orderHash: d.orderHash, signature: SIG };
}

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  resetPrivateOffersCache();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } },
  });
});

describe('private orders kept on this device (#4204)', () => {
  it('keeps the newest first, once each, and forgets one without touching the rest', () => {
    const a = offer(1n);
    const b = offer(2n);
    expect(keepPrivateOffer(a, 1)).toBe(true);
    expect(keepPrivateOffer(b, 2)).toBe(true);
    expect(keepPrivateOffer(a, 3)).toBe(true);
    resetPrivateOffersCache();
    const [raw] = [...store.values()];
    const back = keptFrom(raw ?? null, 84532, ME);
    expect(back.map((o) => [o.orderHash, o.madeAt])).toEqual([
      [a.orderHash, 3],
      [b.orderHash, 2],
    ]);
    forgetPrivateOffer(84532, ME, a.orderHash);
    resetPrivateOffersCache();
    expect(keptFrom([...store.values()][0] ?? null, 84532, ME).map((o) => o.orderHash)).toEqual([b.orderHash]);
  });

  it('reads back only private orders by this signer on this network, in canonical form', () => {
    const a = offer(1n);
    const row = { chainId: 84532, order: canonicalOrderJson(a.order), signature: SIG, madeAt: 1 };
    expect(keptFrom(JSON.stringify([row]), 84532, ME)).toHaveLength(1);
    expect(keptFrom(JSON.stringify([row]), 1, ME)).toHaveLength(0);
    expect(keptFrom(JSON.stringify([row]), 84532, FRIEND)).toHaveLength(0);
    expect(keptFrom(JSON.stringify([{ ...row, order: canonicalOrderJson(offer(2n, null).order) }]), 84532, ME)).toHaveLength(0);
    expect(keptFrom(JSON.stringify([{ ...row, order: ` ${row.order}` }]), 84532, ME)).toHaveLength(0);
    expect(keptFrom(JSON.stringify([{ ...row, signature: 'nothex' }]), 84532, ME)).toHaveLength(0);
    expect(keptFrom('not json', 84532, ME)).toEqual([]);
    expect(keptFrom(null, 84532, ME)).toEqual([]);
  });

  it('never drops an order on its own, however many are kept', () => {
    const n = 120;
    for (let i = 0; i < n; i++) expect(keepPrivateOffer(offer(BigInt(i + 1)), i)).toBe(true);
    resetPrivateOffersCache();
    const back = keptFrom([...store.values()][0] ?? null, 84532, ME);
    expect(back).toHaveLength(n);
    expect(back[0]!.madeAt).toBe(n - 1);
    expect(back[n - 1]!.madeAt).toBe(0);
    // Each save reads the whole list back and hashes every order in it, so 120
    // saves take about as long as the default five-second limit.
  }, 60_000);

  it('says when the browser would not store it', () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: () => null,
          setItem: () => {
            throw new Error('quota');
          },
        },
      },
    });
    expect(keepPrivateOffer(offer(9n))).toBe(false);
  });

  it('starts each change from what another tab stored, never from a stale copy', () => {
    const a = offer(1n);
    const b = offer(2n);
    const c = offer(3n);
    // This tab reads the list (empty) and keeps that copy.
    keepPrivateOffer(a, 1);
    // Another tab, sharing the browser's storage, keeps b.
    const rows = JSON.parse([...store.values()][0]!) as unknown[];
    store.set([...store.keys()][0]!, JSON.stringify([{ chainId: 84532, order: canonicalOrderJson(b.order), signature: SIG, madeAt: 2 }, ...rows]));
    // This tab keeps c, then forgets a: b stays, a does not come back.
    keepPrivateOffer(c, 3);
    forgetPrivateOffer(84532, ME, a.orderHash);
    resetPrivateOffersCache();
    expect(keptFrom([...store.values()][0] ?? null, 84532, ME).map((o) => o.orderHash)).toEqual([c.orderHash, b.orderHash]);
  });

  it('is stored under the app prefix, so it is among the app records', () => {
    keepPrivateOffer(offer(1n));
    expect(isAppKey([...store.keys()][0]!)).toBe(true);
  });

  it('keeps an order the browser refused through another tab\'s write, and stores it once room returns', () => {
    let full = true;
    let onStorage: ((e: { key: string | null }) => void) | null = null;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            if (full) throw new Error('quota');
            store.set(k, v);
          },
        },
        addEventListener: (_: string, h: (e: { key: string | null }) => void) => void (onStorage = h),
        removeEventListener: () => {},
      },
    });
    const stop = subscribePrivateOffers(() => {});
    const a = offer(1n);
    const b = offer(2n);
    const c = offer(3n);
    // Stored earlier, by this or another tab.
    store.set('alpha05.privateOffers.v2:84532:' + ME.toLowerCase(), JSON.stringify([{ chainId: 84532, order: canonicalOrderJson(a.order), signature: SIG, madeAt: 1 }, { chainId: 84532, order: canonicalOrderJson(b.order), signature: SIG, madeAt: 2 }]));
    // The store is full: c is kept for this visit only.
    expect(keepPrivateOffer(c, 3)).toBe(false);
    // Another tab forgets a and its write lands.
    store.set('alpha05.privateOffers.v2:84532:' + ME.toLowerCase(), JSON.stringify([{ chainId: 84532, order: canonicalOrderJson(b.order), signature: SIG, madeAt: 2 }]));
    onStorage!({ key: 'alpha05.privateOffers.v2:84532:' + ME.toLowerCase() });
    expect(readPrivateOffers(84532, ME).map((o) => o.orderHash)).toEqual([c.orderHash, b.orderHash]);
    // Room returns: the next change stores c with the rest.
    full = false;
    forgetPrivateOffer(84532, ME, b.orderHash);
    resetPrivateOffersCache();
    expect(keptFrom([...store.values()][0] ?? null, 84532, ME).map((o) => o.orderHash)).toEqual([c.orderHash]);
    stop();
  });

  it('keeps every order for this visit when the browser refuses storage', () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: { getItem: () => null, setItem: () => { throw new Error('quota'); } } },
    });
    const a = offer(1n);
    const b = offer(2n);
    expect(keepPrivateOffer(a, 1)).toBe(false);
    expect(keepPrivateOffer(b, 2)).toBe(false);
    forgetPrivateOffer(84532, ME, a.orderHash);
    expect(readPrivateOffers(84532, ME).map((o) => o.orderHash)).toEqual([b.orderHash]);
  });

  it('counts earlier-format rows for one network without reading them as orders (#4810)', () => {
    const rows = JSON.stringify([{ chainId: 84532, order: '{}', signature: '0x12', madeAt: 1 }, { chainId: 84532 }, { chainId: 1 }, null]);
    expect(earlierFormatCount(rows, 84532)).toBe(2);
    expect(earlierFormatCount(rows, 1)).toBe(1);
    expect(earlierFormatCount('not json', 84532)).toBe(0);
    expect(earlierFormatCount(null, 84532)).toBe(0);
  });
});
