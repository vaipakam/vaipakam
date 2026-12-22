// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CopyAccess } from '../../shared/copy/useCopy';
import { addContacts, CONTACTS_KEY, resetContactsForTest } from '../../shared/contacts/contacts';
import { keepList, resetKeptListsForTest, SHARED_LISTS_KEY } from '../../shared/contacts/sharedList';
import { DEFAULT_TICKET, type TicketInput } from '../../shared/desk/ticket';
import { SeveralTakers } from './SeveralTakers';

type Hex = `0x${string}`;
const ASHA = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const RAVI = '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as Hex;
const STRANGER = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65' as Hex;
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}` } as unknown as CopyAccess;

let container: HTMLDivElement;
let root: Root;
let input: TicketInput;
const clear = () => {
  localStorage.removeItem(CONTACTS_KEY);
  localStorage.removeItem(SHARED_LISTS_KEY);
  resetContactsForTest();
  resetKeptListsForTest();
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clear();
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  clear();
  vi.unstubAllGlobals();
});

function Host() {
  const [value, setValue] = useState<TicketInput>({ ...DEFAULT_TICKET, mode: 'private', takers: 'several' });
  return createElement(SeveralTakers, { input: value, set: (p) => {
    input = { ...value, ...p };
    setValue(input);
  }, viewer: ME, copy });
}
const render = () => act(() => root.render(createElement(MemoryRouter, null, createElement(Host))));
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const boxes = () => [...container.querySelectorAll<HTMLInputElement>('[data-testid="desk-ticket-several"] input')];

it('points to Settings when there is no contact to tick', () => {
  render();
  expect(q('desk-ticket-several-empty')).not.toBeNull();
});

it('ticks contacts, then offers one of them the first turn', () => {
  addContacts([{ address: ASHA, nickname: 'Asha' }, { address: RAVI, nickname: 'Ravi' }, { address: ME, nickname: 'Me' }]);
  render();
  // The reader's own wallet is not offered, even when saved.
  expect(boxes()).toHaveLength(2);
  expect(q('desk-ticket-first')).toBeNull();
  act(() => boxes()[0]!.click());
  act(() => boxes()[1]!.click());
  expect(input.listed).toHaveLength(2);
  const first = q('desk-ticket-first') as HTMLSelectElement;
  expect(q('desk-ticket-list-after')).toBeNull();
  act(() => {
    first.value = ASHA.toLowerCase();
    first.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(input.first).toBe(ASHA.toLowerCase());
  expect(q('desk-ticket-list-after')).not.toBeNull();
  // Unticking that wallet ends its first turn.
  act(() => boxes().find((b) => b.value === ASHA.toLowerCase())!.click());
  expect(q('desk-ticket-list-after')).toBeNull();
});

it('ticks a shared list’s wallets only when they are the reader’s contacts', () => {
  addContacts([{ address: ASHA, nickname: 'Asha' }, { address: RAVI, nickname: 'Ravi' }]);
  const list = { listId: `0x${'1'.repeat(64)}` as Hex, name: 'Partners', owner: ME, version: 1, wallets: [ASHA, RAVI, STRANGER].map((wallet, i) => ({ wallet, nickname: `w${i}` })), issuedAt: 1 };
  expect(keepList({ list, signature: '0x00' })).toBe(true);
  render();
  const button = q('desk-ticket-tick-list') as HTMLButtonElement;
  expect(button.textContent).toContain('"count":"2","total":"3"');
  act(() => button.click());
  expect(input.listed).toEqual([ASHA.toLowerCase(), RAVI.toLowerCase()]);
});
