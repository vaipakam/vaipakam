// @vitest-environment jsdom
/** #5123 — the bell of a wallet that manages another account. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copy } from '../content/copy';
import { shortAddress } from '../lib/format';
import { loadLastSeen, storeLastSeen } from '../lib/notifSeen';

const ME = '0x00000000000000000000000000000000000000b2';
const ACCOUNT = '0x00000000000000000000000000000000000000A1';
const n = copy.notifications;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let data: unknown;
const readChain = { chainId: 1 };
const prompted: number[] = [];

vi.mock('../chain/useActiveChain', () => ({ useActiveChain: () => ({ readChain, address: ME }) }));
vi.mock('../data/notifications', () => ({ useNotifications: () => ({ data }) }));
vi.mock('../data/indexer', () => ({ indexerConfigured: () => true }));
vi.mock('./NotificationTermsDetail', () => ({ NotificationTermsDetail: () => null }));
vi.mock('./NotificationGatherDetail', () => ({ NotificationGatherDetail: () => null }));
vi.mock('./LinkChannelPrompt', () => ({
  LinkChannelPrompt: ({ rows }: { rows: { id: number }[] }) => (prompted.push(...rows.map((r) => r.id)), null),
}));

import { NotificationBell } from './NotificationBell';

const row = (over: Record<string, unknown>) => ({
  id: 1, kind: 'maturity_1d', loanId: 7, offerId: null, eventKind: null, data: null,
  createdAt: 1, blockNumber: 10, logIndex: 0, account: null, ...over,
});
let root: Root;
let el: HTMLElement;
const get = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
function open() {
  el = document.createElement('div');
  root = createRoot(el);
  act(() => root.render(<MemoryRouter><NotificationBell /></MemoryRouter>));
  act(() => get('notif-bell')!.click());
}

beforeEach(() => {
  window.localStorage.clear();
  prompted.length = 0;
});
afterEach(() => act(() => root.unmount()));

describe('NotificationBell', () => {
  it('names the account a row is for, and only on that account’s rows', () => {
    data = { incomplete: false, notifications: [row({ id: 3, blockNumber: 12, account: ACCOUNT }), row({ id: 2 })] };
    open();
    const names = el.querySelectorAll('[data-testid="notif-row-account"]');
    expect([...names].map((x) => x.textContent)).toEqual([n.managedAccount(shortAddress(ACCOUNT))]);
    expect(el.querySelectorAll('a[href="/positions/7"]')).toHaveLength(2);
    expect(get('notif-managed-unread')).toBeNull();
    expect(prompted).not.toContain(3);
    expect(loadLastSeen(1, ME)).toEqual({ block: 10, logIndex: 0, id: 2 });
    expect(loadLastSeen(1, ME, ACCOUNT)).toEqual({ block: 12, logIndex: 0, id: 3 });
  });

  it('states an account’s reward without a link to this wallet’s own claims', () => {
    const reward = { kind: 'reward_final_notice', loanId: null, data: { entryId: '5' } };
    data = { incomplete: false, notifications: [row({ ...reward, account: ACCOUNT })] };
    open();
    expect(el.textContent).toContain(n.managedReward('5'));
    expect(el.querySelector('a[href="/claims"]')).toBeNull();
  });

  it('counts an account’s rows as new until its own inbox was opened, however far the wallet’s was read', () => {
    storeLastSeen(1, ME, { block: 99, logIndex: 0, id: 99 });
    data = { incomplete: false, notifications: [row({ id: 5, blockNumber: 50 }), row({ id: 3, blockNumber: 12, account: ACCOUNT })] };
    open();
    expect(el.querySelectorAll('.notif-row-dot')).toHaveLength(1);
    expect(get('notif-badge')).toBeNull();
    act(() => root.unmount());
    open();
    expect(el.querySelectorAll('.notif-row-dot')).toHaveLength(0);
  });

  it('keeps an account’s read rows read when they load after the panel opened', () => {
    storeLastSeen(1, ME, { block: 12, logIndex: 0, id: 3 }, ACCOUNT);
    data = undefined;
    open();
    data = { incomplete: false, notifications: [row({ id: 3, blockNumber: 12, account: ACCOUNT })] };
    act(() => root.render(<MemoryRouter><NotificationBell /></MemoryRouter>));
    if (!el.querySelector('.notif-panel')) act(() => get('notif-bell')!.click());
    expect(el.querySelectorAll('[data-testid="notif-row"]')).toHaveLength(1);
    expect(el.querySelectorAll('.notif-row-dot')).toHaveLength(0);
  });

  it('says rows may be missing, never "nothing yet", and marks read only the inboxes shown', () => {
    data = { incomplete: true, notifications: [] };
    open();
    expect(el.textContent).toContain(n.managedUnread);
    expect(el.textContent).not.toContain(n.empty);
    act(() => root.unmount());
    data = { incomplete: true, notifications: [row({})] };
    open();
    expect(loadLastSeen(1, ME)).toEqual({ block: 10, logIndex: 0, id: 1 });
    expect(loadLastSeen(1, ME, ACCOUNT)).toBeNull();
  });
});
