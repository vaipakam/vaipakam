// @vitest-environment jsdom
/**
 * A review that changes while it is on screen: the reader is told what
 * changed, and the next press of Confirm only says they have seen it. Driven
 * through the real refresh, store and flow, with the chain's head stubbed.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../test/i18n';
import { textValue } from '../receipt/types';
import { TxStoreProvider, useStoredValue, useTxEntry, useTxStore, type TxStore } from '../tx/txStore';
import type { TrackedTx } from '../tx/useTrackedTx';
import { useReviewRefresh } from '../tx/useReviewRefresh';
import { ActionFlow, type Recheck } from './ActionFlow';
import { HeldFieldset } from './ReviewHeld';

const chain = vi.hoisted(() => ({ head: 1n }));
vi.mock('wagmi', () => ({ useBlockNumber: () => ({ data: chain.head }) }));
vi.mock('../reads/useVisible', () => ({ useVisible: () => true }));

interface Review {
  payee: string;
  readAt: number;
}
const OLD = 'old-payee';
const NEW = 'new-payee';
const ID = '84532:0xabc';

let next: Review;
let recheck: () => Promise<Recheck>;
const run = vi.fn(async () => undefined);
let store: TxStore;

function Flow() {
  store = useTxStore();
  const entry = useTxEntry('t');
  const [review, setReview] = useStoredValue<Review>('t:review');
  const tx = { key: 't', phase: entry.phase, frozen: null, note: null, held: null, moved: entry.moved, run, review: () => undefined, reset: () => undefined, resume: async () => undefined } as TrackedTx;
  useReviewRefresh<Review>({
    chainId: 84532,
    active: review !== null,
    review,
    read: async () => next,
    sameSubject: () => true,
    changed: (a, b) => (a.payee === b.payee ? null : 'The payee'),
    setReview,
    tx,
  });
  return createElement(ActionFlow, {
    tx,
    identity: ID,
    reviewedFor: ID,
    receipt: review && { title: 'Pay', rows: [{ label: 'To', value: textValue(review.payee), binding: true }], consequences: [], prompts: 1, readAt: review.readAt },
    recheck: () => recheck(),
    gate: { ready: true, node: createElement(HeldFieldset, { className: 'choices' }) },
    describeAsset: () => null,
    explorer: 'https://example.org',
    next: null,
    onClose: () => undefined,
  });
}

let box: HTMLDivElement;
let root: Root;
const draw = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(TxStoreProvider, null, createElement(Flow)))));
const block = async (r: Review) => {
  next = r;
  chain.head += 1n;
  await draw();
};
const press = () => act(async () => (box.querySelector('.btn-primary') as HTMLButtonElement).click());
const moved = () => box.querySelector('[data-testid="flow-moved"]')?.textContent ?? null;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  run.mockClear();
  recheck = async () => ({ kind: 'ok' });
  next = { payee: OLD, readAt: 1 };
  box = document.createElement('div');
  root = createRoot(box);
  await draw();
  await act(async () => {
    store.update('t', (e) => ({ ...e, phase: { kind: 'review' } }));
    store.setValue('t:review', { payee: OLD, readAt: 1 });
  });
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('a review that changes while it is open', () => {
  it('goes to the wallet on one press while nothing changed', async () => {
    await block({ payee: OLD, readAt: 2 });
    expect(moved()).toBeNull();
    await press();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('says what changed, and takes one press to acknowledge it before the next goes on', async () => {
    await block({ payee: NEW, readAt: 2 });
    expect(box.textContent).toContain(NEW);
    expect(moved()).toContain('The payee changed since this review opened.');
    expect(moved()).toContain('only says you have seen this');
    await press();
    expect(run).not.toHaveBeenCalled();
    expect(moved()).toBeNull();
    // What changed stays said until the reader goes on.
    expect(box.textContent).toContain('The payee changed since this review opened. The review shows the new state: check it, then confirm again.');
    await press();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('asks again when it changes again', async () => {
    await block({ payee: NEW, readAt: 2 });
    await press();
    await block({ payee: OLD, readAt: 3 });
    expect(moved()).not.toBeNull();
    await press();
    expect(run).not.toHaveBeenCalled();
  });

  it('does not open the wallet when the change lands while Confirm is checking', async () => {
    let answer: (r: Recheck) => void = () => undefined;
    recheck = () => new Promise((resolve) => (answer = resolve));
    await press();
    await block({ payee: NEW, readAt: 2 });
    await act(async () => answer({ kind: 'ok' }));
    expect(run).not.toHaveBeenCalled();
    expect(moved()).toContain('The payee');
  });

  it('holds the review’s choices from Confirm until the check ends', async () => {
    const held = () => (box.querySelector('.choices') as HTMLFieldSetElement).disabled;
    let answer: (r: Recheck) => void = () => undefined;
    recheck = () => new Promise((resolve) => (answer = resolve));
    expect(held()).toBe(false);
    await press();
    expect(held()).toBe(true);
    // A check that passes but does not reach the wallet frees them too.
    await block({ payee: NEW, readAt: 2 });
    expect(held()).toBe(true);
    await act(async () => answer({ kind: 'ok' }));
    expect(run).not.toHaveBeenCalled();
    expect(held()).toBe(false);
  });

  it('asks nothing for a change that was taken back', async () => {
    await block({ payee: NEW, readAt: 2 });
    await block({ payee: OLD, readAt: 3 });
    expect(moved()).toBeNull();
    await press();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps asking while the change stands, block after block', async () => {
    for (let n = 2; n < 5; n++) await block({ payee: NEW, readAt: n });
    expect(moved()).toContain('The payee');
    await press();
    for (let n = 5; n < 8; n++) await block({ payee: NEW, readAt: n });
    expect(moved()).toBeNull();
    await press();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('forgets the change with the review it was about', async () => {
    await block({ payee: NEW, readAt: 2 });
    await act(async () => store.setValue('t:review', null));
    expect(store.get('t').moved).toBeNull();
  });

  it('uses a flow’s own sentence as it is', async () => {
    recheck = async () => ({ kind: 'changed', what: 'The rate moved.' });
    await press();
    expect(box.textContent).toContain('The rate moved. The review shows the new state');
    expect(box.textContent).not.toContain('moved. changed');
  });
});
