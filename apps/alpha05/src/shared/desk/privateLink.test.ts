import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { SIGNED_OFFER_FIELD_NAMES } from '@vaipakam/lib/signedOfferWire';
import { signDraftFrom, signedOrderFrom } from './signNew';
import { privateKeyToAccount } from 'viem/accounts';
import { bookOrderFromLink, checkMakerSignature, isNamedTaker, namesTaker, parsePrivateLink, privateLink, privateLinkFragment, type PrivateLinkOffer } from './privateLink';
import { orderHashOf, SIGNED_OFFER_TYPES, signedOfferDomain, typedMessage } from './signedOrder';
import { checkTicket, DEFAULT_TICKET, ticketDraft, type TicketContext, type TicketInput } from './ticket';

type Hex = `0x${string}`;

const WETH = '0x4200000000000000000000000000000000000006' as Hex;
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Hex;
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex;
const FRIEND = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const market = { lending: USDC, collateral: WETH, durationDays: 90 };
const ctx: TicketContext = { connected: true, sameNetwork: true, market, config: { maxDurationDays: 365n }, decimals: { lending: 6, collateral: 18 }, terms: 'ready', viewer: ME };
const TERMS = { treasuryFeeBps: 200n, lif: { firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 80n, yearlyLimitBps: 300n }, cancelFloor: 0n, stampBasis: null, standing: { lending: 'liquid' as const, collateral: 'liquid' as const }, settingsVersion: 0n };
const SIG = `0x${'ab'.repeat(65)}` as Hex;

function offer(taker: Hex | null = FRIEND): PrivateLinkOffer {
  const input: TicketInput = { ...DEFAULT_TICKET, amount: '12500.5', collateral: '7.25', rate: '9.5', mode: 'private', taker: taker ?? undefined, expiry: '30d' };
  const checked = checkTicket(taker === null ? { ...input, mode: 'sign' } : input, ctx);
  if (!checked.ok) throw new Error(checked.blocker.code);
  const d = signDraftFrom(ticketDraft(input, checked, market, 1_800_000_000n), 84532, ME, TERMS, { nonce: (1n << 127n) + 12345n, taker: checked.taker });
  return { chainId: 84532, order: d.order, orderHash: d.orderHash, signature: SIG };
}

describe('a private order (#4204)', () => {
  it('names its one taker, lowercased, and refuses the signer or no one', () => {
    const o = offer();
    expect(o.order.allowedTaker).toBe(FRIEND.toLowerCase());
    expect(namesTaker(o.order)).toBe(true);
    expect(namesTaker(offer(null).order)).toBe(false);
    const d = { ...ticketDraft({ ...DEFAULT_TICKET, amount: '1', collateral: '1', rate: '1', mode: 'sign' }, { ok: true, amount: 10n ** 6n, minFill: 10n ** 6n, collateral: 10n ** 18n, rateBps: 100n, taker: null, listed: [] }, market, 1_800_000_000n) };
    expect(() => signedOrderFrom(d, ME, 1n, TERMS, ME)).toThrow('one other wallet');
    expect(() => signedOrderFrom(d, ME, 1n, TERMS, `0x${'0'.repeat(40)}` as Hex)).toThrow('one other wallet');
  });
});

const pack = (values: unknown) => deflateRawSync(Buffer.from(typeof values === 'string' ? values : JSON.stringify(values))).toString('base64url');
const valuesOf = (o: PrivateLinkOffer) => SIGNED_OFFER_FIELD_NAMES.map((n) => (o.order as unknown as Record<string, unknown>)[n]);
const linkOf = (o: string, s: string = SIG) => new URLSearchParams({ v: '2', c: '84532', o, s }).toString();

describe('the private link (#4204)', () => {
  it('reads back exactly the order and signature it carries, on its network', async () => {
    const o = offer();
    const f = await privateLinkFragment(o);
    expect(await parsePrivateLink(f)).toEqual(o);
    expect(await parsePrivateLink(`#${f}`)).toEqual(o);
  });

  it('is a URL on this app’s own origin with everything after the #', async () => {
    const link = await privateLink(offer(), 'https://app.example');
    expect(link.startsWith('https://app.example/private#v=2&c=84532&o=')).toBe(true);
    expect(new URL(link).search).toBe('');
  });

  it('stays short enough for an easily scanned code', async () => {
    expect((await privateLink(offer(), 'https://alpha05.vaipakam.com')).length).toBeLessThan(700);
  });

  it('refuses a link from another version, a damaged one, and one naming no taker', async () => {
    const f = await privateLinkFragment(offer());
    expect(await parsePrivateLink(f.replace('v=2', 'v=1'))).toEqual({ problem: 'version' });
    expect(await parsePrivateLink('')).toEqual({ problem: 'version' });
    expect(await parsePrivateLink(f.replace(/s=0x[0-9a-f]+/, 's=nothex'))).toEqual({ problem: 'malformed' });
    expect(await parsePrivateLink(f.replace('c=84532', 'c=0'))).toEqual({ problem: 'malformed' });
    expect(await parsePrivateLink(f.replace('c=84532', 'c=84532.5'))).toEqual({ problem: 'malformed' });
    expect(await parsePrivateLink(f.replace(/o=[^&]+/, 'o=%%%'))).toEqual({ problem: 'malformed' });
    expect(await parsePrivateLink(f.replace(/o=[^&]+/, 'o=AAAA'))).toEqual({ problem: 'malformed' });
    // Not the order's values: too few, or an object.
    expect(await parsePrivateLink(linkOf(pack(valuesOf(offer()).slice(1))))).toEqual({ problem: 'malformed' });
    expect(await parsePrivateLink(linkOf(pack(offer().order)))).toEqual({ problem: 'malformed' });
    // Something that inflates past any real order is refused, not read.
    expect(await parsePrivateLink(linkOf(pack(' '.repeat(100_000))))).toEqual({ problem: 'malformed' });
    // An order naming no taker cannot be put in a link, and one carried in a
    // hand-made link is refused.
    await expect(privateLinkFragment(offer(null))).rejects.toThrow('names its taker');
    expect(await parsePrivateLink(linkOf(pack(valuesOf(offer(null)))))).toEqual({ problem: 'no-taker' });
  });

  it('reads an order edited in the link as a different order, and refuses a non-canonical one', async () => {
    const o = offer();
    const edited = valuesOf(o).map((v) => (v === '950' ? '9500' : v));
    const back = await parsePrivateLink(linkOf(pack(edited)));
    // It still reads, but as a different order: its hash is recomputed, so
    // the signature over the original binds nothing at the fill.
    if ('problem' in back) throw new Error('expected an order');
    expect(back.order.interestRateBps).toBe('9500');
    expect(back.orderHash).not.toBe(o.orderHash);
    expect(back.orderHash).toBe(orderHashOf(back.order));
    // The same values written another way are not the signed text.
    expect(await parsePrivateLink(linkOf(pack(` ${JSON.stringify(valuesOf(o))}`)))).toEqual({ problem: 'malformed' });
    const upper = valuesOf(o).map((v) => (v === o.order.allowedTaker ? FRIEND : v));
    expect(await parsePrivateLink(linkOf(pack(upper)))).toEqual({ problem: 'malformed' });
  });

  it('fills as a signed order held back by nothing, for the named wallet only', () => {
    const o = offer();
    expect(bookOrderFromLink(o)).toEqual({ orderHash: o.orderHash, order: o.order, replayPending: false, signature: SIG, set: null });
    expect(isNamedTaker(o.order, FRIEND)).toBe(true);
    expect(isNamedTaker(o.order, ME)).toBe(false);
    expect(isNamedTaker(o.order, null)).toBe(false);
  });
});

describe('the maker named in a private link (#4204)', () => {
  // Anvil's second dev account, whose address is ME: a public test key.
  const maker = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  const DIAMOND = '0x1111111111111111111111111111111111111111' as Hex;
  const signed = async () => {
    const p = offer();
    const signature = await maker.signTypedData({ domain: signedOfferDomain(p.chainId, DIAMOND), types: SIGNED_OFFER_TYPES, primaryType: 'SignedOffer', message: typedMessage(p.order) });
    return { ...p, signature };
  };
  const network = (answer: boolean | Error) => ({
    calls: 0,
    async verifyTypedData() {
      this.calls++;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });

  it('reads the maker’s own signature as theirs without asking the network', async () => {
    const n = network(new Error('not asked'));
    expect(await checkMakerSignature(n, DIAMOND, await signed())).toBe('valid');
    expect(n.calls).toBe(0);
  });

  it('asks the network about any other signature, and says invalid when it does not match', async () => {
    const p = await signed();
    // Signed for another deployment: it recovers to some other wallet.
    expect(await checkMakerSignature(network(false), '0x2222222222222222222222222222222222222222', p)).toBe('invalid');
    expect(await checkMakerSignature(network(false), DIAMOND, { ...p, signature: '0x00' })).toBe('invalid');
    // A smart account's signature the network accepts.
    expect(await checkMakerSignature(network(true), DIAMOND, { ...p, signature: '0x00' })).toBe('valid');
  });

  it('lets a failed network read surface as a failure, never as a refusal', async () => {
    await expect(checkMakerSignature(network(new Error('rpc down')), DIAMOND, { ...(await signed()), signature: '0x00' })).rejects.toThrow('rpc down');
  });
});

