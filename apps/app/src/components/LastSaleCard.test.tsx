// @vitest-environment jsdom
/**
 * #3640: the last sale card. What it states, and that a purchase is sent only
 * for the reviewed collateral at no more than the reviewed price.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import type { LastSale, LastSaleState } from '../data/lastSale';

const ME = '0x00000000000000000000000000000000000000a1';
const DIAMOND = '0x00000000000000000000000000000000000000d1';
const COL = '0x00000000000000000000000000000000000000c1';
const PAY = '0x00000000000000000000000000000000000000b1';
const NOW = 1_800_000_000n;
const HOUR = 3_600n;

const m = vi.hoisted(() => ({
  state: undefined as unknown,
  reads: [] as unknown[],
  metas: {} as Record<string, { decimals: number; symbol: string }>,
  write: vi.fn(),
  allow: vi.fn(),
  flow: {},
  ended: vi.fn(),
  left: false,
  balance: vi.fn(),
  barred: vi.fn(),
  terms: vi.fn(),
  check: {} as { data?: unknown; isError?: boolean },
}));

vi.mock('wagmi', () => ({ usePublicClient: () => ({}), useWalletClient: () => ({ data: {} }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('../chain/useActiveChain', () => {
  const chain = { chainId: 84532, diamondAddress: DIAMOND };
  return { useActiveChain: () => ({ readChain: chain, walletChain: chain, onSupportedChain: true, address: ME }) };
});
vi.mock('../contracts/diamond', async (orig) => ({
  ...(await orig<object>()),
  useDiamondWrite: () => ({ write: m.write }),
  useTermsBlockNonExitWrites: () => m.terms,
}));
vi.mock('../contracts/erc20', async (orig) => ({
  ...(await orig<object>()),
  useTokenMetas: () => (a: string) => m.metas[a.toLowerCase()],
  ensureAllowance: m.allow,
}));
// The end of the step's approvals is approvalFlow's own; here only that the
// purchase runs inside it, so it is what puts an unused approval back.
vi.mock('../contracts/approvalFlow', async (orig) => ({
  ...(await orig<object>()),
  withApprovals: async (ui: { setError: (e: unknown) => void }, step: (flow: object) => Promise<unknown>) => {
    await step(m.flow);
    m.ended();
    if (m.left) ui.setError((e: string | null) => [e, copy.errors.approvalCleanupFailed].filter(Boolean).join(' '));
  },
}));
vi.mock('../contracts/preflights', async (orig) => ({ ...(await orig<object>()), assertErc20BalanceLive: m.balance }));
vi.mock('../data/sanctions', async (orig) => ({ ...(await orig<object>()), assertRecipientNotBarredLive: m.barred }));
vi.mock('../data/tokenSecurity', async (orig) => ({ ...(await orig<object>()), useTokenSecurity: () => m.check }));
vi.mock('../data/lastSale', async (orig) => ({
  ...(await orig<object>()),
  useLastSale: () => ({ data: m.state }),
  readLastSale: async () => m.reads.shift(),
}));

const { LastSaleCard, purchaseOutcome } = await import('./LastSaleCard');
const c = copy.lastSale;

const sale = (p: Partial<LastSale> = {}): LastSale => ({
  phase: 'on-sale', silentAsset: COL, countedFor: 100n, waitFor: 100n, confirmedAt: NOW - 72n * HOUR, saleFor: 72n * HOUR,
  endsAt: NOW + 72n * HOUR, lot: [{ asset: COL, amount: 5n }], payAsset: PAY, owed: 100n, slowFrom: 80n, priceNow: 900n, refusal: null, ...p,
});
const ready = (p: Partial<LastSale> = {}, window = 'waits-for-price'): LastSaleState =>
  ({ kind: 'ready', window, now: NOW, sale: sale(p) }) as LastSaleState;

let root: Root;
let host: HTMLDivElement;
const get = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = async (el: HTMLElement | null | undefined) => {
  await act(async () => el!.click());
};
const confirmButton = () => [...host.querySelectorAll('button')].find((b) => b.textContent === c.buy);
async function mount(p: { active?: boolean; isRental?: boolean } = {}) {
  await act(async () => {
    root.render(<LastSaleCard loanId={3} active={p.active ?? true} isRental={p.isRental ?? false} busy={false} setBusy={() => {}} />);
  });
}
async function review() {
  await mount();
  await press(get('last-sale-review'));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  m.state = ready();
  m.reads = [];
  m.check = { data: { kind: 'clean' } };
  m.metas = { [COL]: { decimals: 0, symbol: 'COL' }, [PAY]: { decimals: 0, symbol: 'PAY' } };
  for (const f of [m.write, m.allow, m.ended, m.balance, m.barred, m.terms]) f.mockReset();
  m.terms.mockResolvedValue('ok');
  m.left = false;
  m.write.mockResolvedValue({ receipt: { logs: [] } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('what the review says about the tokens bought', () => {
  const note = () => get('token-check')!;
  const n = copy.tokenSecurity.note;

  it('states a result for each token, a check that did not answer included, and none holds the purchase back', async () => {
    m.reads = [ready({ lot: [{ asset: COL, amount: 5n }, { asset: PAY, amount: 1n }] })];
    m.check = { data: undefined, isError: true };
    await review();
    expect(note().querySelectorAll('p').length).toBe(2);
    expect(note().textContent).toContain('COL (0x');
    const said = (text: string) => expect(note().textContent).toContain(text.slice(text.indexOf(')') + 1));
    said(n.unknown('()'));
    m.check = { data: { kind: 'block', reasons: ['r'] } };
    await mount();
    expect(note().className).toContain('banner-danger');
    await press(get('last-sale-consent'));
    expect(confirmButton()!.disabled).toBe(false);
  });

  it('asks for the consent again when a result arrives after it was given', async () => {
    m.reads = [ready()];
    m.check = {};
    await review();
    await press(get('last-sale-consent'));
    expect(confirmButton()!.disabled).toBe(false);
    m.check = { data: { kind: 'warn', reasons: ['r'] } };
    await mount();
    expect(confirmButton()!.disabled).toBe(true);
  });
});

describe('what the card states', () => {
  it('shows nothing for a loan that needs none of this, or whose read failed', async () => {
    for (const s of [ready({ phase: 'none' }, 'before-grace-end'), { kind: 'unknown' }, { kind: 'unsupported' }, undefined]) {
      m.state = s;
      await mount();
      expect(get('last-sale')).toBeNull();
    }
  });

  it('says a loan past its grace period waits for a price, before any silence counts', async () => {
    m.state = ready({ phase: 'none' });
    await mount();
    expect(host.textContent).toContain(c.waits);
    expect(host.querySelector('button')).toBeNull();
  });

  it('counts the wait, then says it is not confirmed, then why the sale is not open', async () => {
    m.state = ready({ phase: 'waiting', countedFor: 40n, confirmedAt: 0n });
    await mount();
    const counting = get('last-sale-wait')!.textContent;
    expect(counting).not.toBe(c.unconfirmed);
    m.state = ready({ phase: 'waiting', confirmedAt: 0n });
    await mount();
    expect(get('last-sale-wait')!.textContent).toBe(c.unconfirmed);
    m.state = ready({ phase: 'waiting', refusal: '0xd93c0665' });
    await mount();
    expect(get('last-sale-wait')!.textContent!.length).toBeGreaterThan(c.notYet('').length);
    expect(get('last-sale-start')).toBeNull();
  });

  it('states the price, the lot and the steps ahead of a running sale', async () => {
    await mount();
    expect(get('last-sale-price')!.textContent).toBe(c.onSale(['900', 'PAY'].join(' '), ['100', 'PAY'].join(' ')));
    expect(get('last-sale-lot')!.textContent).toBe('5 COL');
    expect(get('last-sale-steps')!.children).toHaveLength(3);
  });

  it('states raw units when a token does not say its decimals', async () => {
    m.metas = {};
    await mount();
    expect(get('last-sale-lot')!.textContent).toContain('5');
    expect(get('last-sale-lot')!.textContent).not.toContain('COL');
  });
});

describe('starting the sale', () => {
  it('sends the one call', async () => {
    m.state = ready({ phase: 'open', priceNow: 0n });
    await mount();
    await press(get('last-sale-start'));
    expect(m.write).toHaveBeenCalledWith(expect.anything(), 'startLastSale', [3n]);
    expect(host.textContent).toContain(c.started);
  });
});

describe('buying', () => {
  it('needs the consent, then pays no more than the price read at the confirm and names every amount', async () => {
    m.reads = [ready(), ready({ priceNow: 850n })];
    await review();
    expect(confirmButton()!.disabled).toBe(true);
    await press(get('last-sale-consent'));
    await press(confirmButton());
    expect(m.balance).toHaveBeenCalledWith(expect.objectContaining({ token: PAY, amount: 850n }));
    expect(m.allow).toHaveBeenCalledWith(expect.objectContaining({ token: PAY, amount: 850n, spender: DIAMOND }));
    expect(m.write).toHaveBeenCalledWith(expect.anything(), 'buyAtLastSale', [3n, 850n, [5n]]);
    expect(host.textContent).toContain(c.boughtUnread);
  });

  it('sends nothing when the price or the lot is not what was reviewed, or the sale is over', async () => {
    for (const [now, said] of [
      [ready({ priceNow: 901n }), c.moved],
      [ready({ lot: [{ asset: COL, amount: 4n }] }), c.moved],
      [ready({ phase: 'in-kind' }), c.over],
      [{ kind: 'unknown' }, c.unread],
    ] as const) {
      m.reads = [ready(), now];
      await review();
      await press(get('last-sale-consent'));
      await press(confirmButton());
      expect(host.querySelector('[role="alert"]')!.textContent).toBe(said);
      expect(get('last-sale-consent')).toBeNull();
    }
    expect(m.allow).not.toHaveBeenCalled();
    expect(m.write).not.toHaveBeenCalled();
  });

  it('sends nothing for a wallet that has not accepted the terms or may not receive', async () => {
    m.terms.mockResolvedValueOnce('blocked');
    m.reads = [ready(), ready()];
    await review();
    await press(get('last-sale-consent'));
    await press(confirmButton());
    expect(host.textContent).toContain(copy.errors.termsNotAccepted);
    m.barred.mockRejectedValueOnce(new Error('barred'));
    await press(confirmButton());
    expect(m.barred).toHaveBeenCalled();
    expect(m.allow).not.toHaveBeenCalled();
  });

  it('takes its approval back after a failed purchase, and says so when it could not', async () => {
    m.write.mockRejectedValue(new Error('refused'));
    m.left = true;
    m.reads = [ready(), ready()];
    await review();
    await press(get('last-sale-consent'));
    await press(confirmButton());
    expect(m.allow).toHaveBeenCalledWith(expect.objectContaining({ flow: m.flow }));
    expect(m.write).toHaveBeenCalledWith(m.flow, 'buyAtLastSale', expect.anything());
    expect(m.ended).toHaveBeenCalled();
    expect(host.textContent).toContain(copy.errors.approvalCleanupFailed);
  });

  it('keeps the outcome on screen once the loan has closed', async () => {
    m.reads = [ready(), ready()];
    await review();
    await press(get('last-sale-consent'));
    await press(confirmButton());
    await mount({ active: false });
    expect(host.textContent).toContain(c.boughtUnread);
  });
});

describe('purchaseOutcome', () => {
  it('reads who was paid what from the purchase itself', () => {
    const ev = (DIAMOND_ABI_VIEM as readonly AbiEvent[]).find((e) => e.type === 'event' && e.name === 'LastSaleBought')!;
    const args: Record<string, unknown> = {
      loanId: 3n, buyer: ME, payAsset: PAY, paid: 900n, lenderPaid: 98n, treasuryPaid: 2n, borrowerHeld: 800n,
      lotAssets: [COL], lots: [5n], received: [5n],
    };
    const log = {
      address: DIAMOND,
      topics: encodeEventTopics({ abi: [ev], eventName: 'LastSaleBought', args } as never),
      data: encodeAbiParameters(ev.inputs.filter((i) => !i.indexed), ev.inputs.filter((i) => !i.indexed).map((i) => args[i.name!]) as never),
    } as unknown as Log;
    const meta = () => ({ decimals: 0, symbol: 'PAY' }) as never;
    const p = (v: string) => `${v} PAY`;
    expect(purchaseOutcome([log], DIAMOND, 3, meta)).toBe(c.bought(p('900'), p('98'), p('2'), p('800')));
    expect(purchaseOutcome([log], DIAMOND, 4, meta)).toBe(c.boughtUnread);
    expect(purchaseOutcome([log], ME, 3, meta)).toBe(c.boughtUnread);
  });
});
