// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { getAddress } from 'viem';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CopyAccess } from '../copy/useCopy';
import { ContactPicker } from './ContactPicker';
import { addContacts, CONTACTS_KEY, resetContactsForTest } from './contacts';

type Hex = `0x${string}`;
const FRIEND = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Hex;
const POISON = getAddress('0x3c4' + '0'.repeat(34) + '3bc') as Hex;
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}` } as unknown as CopyAccess;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.removeItem(CONTACTS_KEY);
  resetContactsForTest();
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  localStorage.removeItem(CONTACTS_KEY);
  vi.unstubAllGlobals();
});

const render = (value: string, onPick: (a: Hex) => void = () => {}) =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(ContactPicker, { value, onPick, copy }))));
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);

it('points to Settings when no contact is saved', () => {
  render('');
  expect(q('contact-picker-empty')?.textContent).toContain('contacts.pickEmpty');
  expect(q('contact-picker-select')).toBeNull();
});

it('fills the field from a picked contact and names a typed contact', () => {
  addContacts([{ address: FRIEND, nickname: 'Asha' }]);
  const onPick = vi.fn();
  render('', onPick);
  const select = q('contact-picker-select') as HTMLSelectElement;
  expect([...select.options].map((o) => o.value)).toEqual(['', FRIEND]);
  act(() => {
    select.value = FRIEND;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onPick).toHaveBeenCalledWith(FRIEND);
  render(FRIEND.toLowerCase());
  expect(q('contact-picker-is')?.textContent).toContain('Asha');
  expect(q('contact-picker-lookalike')).toBeNull();
});

it('warns when the typed wallet starts and ends like a contact but is another one', () => {
  addContacts([{ address: FRIEND, nickname: 'Asha' }]);
  render(POISON);
  expect(q('contact-picker-is')).toBeNull();
  expect(q('contact-picker-lookalike')?.textContent).toContain('contacts.typedLookalike');
});
