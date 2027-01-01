// @vitest-environment jsdom
/** #5123 — the loans and offers of the accounts a wallet manages. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '../content/copy';
import { shortAddress } from '../lib/format';

const ACCOUNT = '0x00000000000000000000000000000000000000A1';
const m = copy.positions.managed;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let accounts: { data?: string[]; isError: boolean };
let loans: Record<string, unknown>;
let offers: Record<string, unknown>;
const asked: string[] = [];

vi.mock('../data/protectedAccount', () => ({ useRetiredAccountsOf: () => accounts }));
vi.mock('../data/hooks', () => ({
  useMyLoansFull: (a: string) => (asked.push(a), loans),
  useMyOffersFull: (a: string) => (asked.push(a), offers),
}));
vi.mock('./LoanRow', () => ({ LoanRow: ({ loan }: { loan: { loanId: number } }) => <p>{['loan', loan.loanId].join('-')}</p> }));
vi.mock('./OfferRow', () => ({ OfferRow: ({ offer }: { offer: { offerId: number } }) => <p>{['offer', offer.offerId].join('-')}</p> }));

import { ManagedAccounts } from './ManagedAccounts';

const answered = (rows: unknown[], over = {}) => ({
  isLoading: false,
  data: { rows, chainOk: true, indexerOk: true },
  refetch: vi.fn(),
  ...over,
});
let root: Root | null = null;
function show(): string {
  const el = document.createElement('div');
  root = createRoot(el);
  act(() => root!.render(<MemoryRouter><ManagedAccounts /></MemoryRouter>));
  return el.textContent ?? '';
}

afterEach(() => {
  act(() => root?.unmount());
  asked.length = 0;
});

describe('ManagedAccounts', () => {
  it('is nothing for a wallet that manages only itself', () => {
    accounts = { data: [], isError: false };
    expect(show()).toBe('');
  });

  it('lists the account’s loans and offers, asked for the account', () => {
    accounts = { data: [ACCOUNT], isError: false };
    loans = answered([{ loanId: 4, role: 'borrower' }]);
    offers = answered([{ offerId: 9 }]);
    const text = show();
    expect(text).toContain(m.title(shortAddress(ACCOUNT)));
    expect(text).toContain(m.body(ACCOUNT));
    expect(text).toContain('loan-4');
    expect(text).toContain('offer-9');
    expect(new Set(asked)).toEqual(new Set([ACCOUNT]));
  });

  it('says it could not read, never that there is none', () => {
    accounts = { data: [ACCOUNT], isError: false };
    loans = answered([], { data: null });
    offers = answered([]);
    const text = show();
    expect(text).toContain(m.unread);
    expect(text).not.toContain(m.none);
  });

  it('does not say none on a list only one source answered', () => {
    accounts = { data: [ACCOUNT], isError: false };
    loans = answered([], { data: { rows: [], chainOk: false, indexerOk: true } });
    offers = answered([]);
    const text = show();
    expect(text).toContain(copy.positions.sourcesDegraded);
    expect(text).not.toContain(m.none);
  });

  it('says so when it cannot tell whether the wallet manages an account', () => {
    accounts = { isError: true };
    const text = show();
    expect(text).toContain(copy.protection.managedAccountUnknown);
  });
});
