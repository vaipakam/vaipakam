// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TxStoreProvider } from '../tx/txStore';
import { loadLastPair } from '../offers/assets';
import { useFormPair } from './useFormPair';

const market = { lending: '0x1111111111111111111111111111111111111111', collateral: '0x2222222222222222222222222222222222222222' } as const;
const other = { lending: market.collateral, collateral: market.lending };

it('restores the assets of a composing form across navigation even without browser storage', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  function Form({ composing, incoming }: { composing: boolean; incoming: boolean }) {
    const pair = useFormPair('test.pair', 84532, composing, incoming ? market : other, incoming ? market : undefined);
    return String(pair.lending) + pair.collateral;
  }
  function render(composing: boolean, incoming = false) {
    act(() => root.render(createElement(TxStoreProvider, { children: createElement(Form, { composing, incoming }) })));
  }
  try {
    render(false, true);
    expect(loadLastPair('test.pair', 84532)).toEqual(market);
    render(true, true);
    act(() => root.render(createElement(TxStoreProvider, { children: null })));
    localStorage.removeItem('test.pair:84532');
    render(true);
    expect(container.textContent).toBe(market.lending + market.collateral);
    render(false);
    expect(container.textContent).toBe(other.lending + other.collateral);
    render(true);
    expect(container.textContent).toBe(other.lending + other.collateral);
  } finally {
    act(() => root.unmount());
    localStorage.removeItem('test.pair:84532');
    vi.unstubAllGlobals();
  }
});
