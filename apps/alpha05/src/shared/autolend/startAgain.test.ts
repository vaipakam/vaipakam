import { describe, expect, it } from 'vitest';
import { dropUnsentLendForms, LEND_TERMS_KEY, startAgainPair, startAgainWaits } from './startAgain';
import type { TxPhase } from '../tx/outcome';
import type { TxEntry } from '../tx/txStore';
import { TxStore } from '../tx/txStore';
import { LEND_ACCEPT_KEY } from '../accept/AcceptOffer';
import { LEND_OFFER_KEY } from '../post/OfferForm';
import { AUTOLEND_KEY } from './AutoLendForm';

const WETH = '0x4200000000000000000000000000000000000006';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const DAI = '0x00000000000000000000000000000000000000d1';

describe('#4100 Start again', () => {
  it('opens on the pair last used for the asset on this network', () => {
    expect(startAgainPair({ chainId: 1, lending: WETH }, 1, { lending: WETH.toUpperCase().replace('0X', '0x') as `0x${string}`, collateral: USDC })).toEqual({ lending: WETH, collateral: USDC });
  });
  it('asks for the collateral when the last pair lent another asset, or there is none', () => {
    expect(startAgainPair({ chainId: 1, lending: WETH }, 1, { lending: DAI, collateral: USDC })).toEqual({ lending: WETH, collateral: null });
    expect(startAgainPair({ chainId: 1, lending: WETH }, 1, null)).toEqual({ lending: WETH, collateral: null });
  });
  it('does nothing on another network, or with nothing asked', () => {
    expect(startAgainPair({ chainId: 1, lending: WETH }, 2, null)).toBeNull();
    expect(startAgainPair(null, 1, null)).toBeNull();
  });
});

describe('#4100 Start again drops what was not sent', () => {
  const fill = (store: TxStore) => {
    store.setValue(`${LEND_TERMS_KEY}:session`, { open: true });
    for (const k of [LEND_ACCEPT_KEY, LEND_OFFER_KEY, AUTOLEND_KEY]) store.setValue(`${k}:pending`, { held: k });
    store.setValue(`${AUTOLEND_KEY}:input`, { amount: '1' });
  };
  it('drops the Terms prompt and the actions it holds', () => {
    const store = new TxStore();
    fill(store);
    dropUnsentLendForms(store);
    expect(store.value(`${LEND_TERMS_KEY}:session`)).toBeNull();
    for (const k of [LEND_ACCEPT_KEY, LEND_OFFER_KEY, AUTOLEND_KEY]) expect(store.value(`${k}:pending`)).toBeNull();
    expect(store.value(`${AUTOLEND_KEY}:input`)).toBeNull();
  });
  it('waits while any Lend page transaction, a flow or a step inside one, is with the wallet or the chain or may still be running', () => {
    const at = (kind: TxPhase['kind']): TxEntry => ({ phase: { kind } as TxPhase, frozen: null, submission: null, note: null, moved: null, shown: 0 });
    expect(startAgainWaits([[LEND_TERMS_KEY, at('signing')]])).toBe(true);
    expect(startAgainWaits([[`${AUTOLEND_KEY}.risk`, at('submitted')]])).toBe(true);
    expect(startAgainWaits([[LEND_OFFER_KEY, at('mined')]])).toBe(true);
    expect(startAgainWaits([[`${LEND_ACCEPT_KEY}.risk`, at('receipt-unknown')]])).toBe(true);
    expect(startAgainWaits([[`${AUTOLEND_KEY}.risk`, at('review')], [LEND_TERMS_KEY, at('idle')]])).toBe(false);
    expect(startAgainWaits([['borrow.accept.risk', at('signing')], [`${AUTOLEND_KEY}x.risk`, at('signing')]])).toBe(false);
  });
});
