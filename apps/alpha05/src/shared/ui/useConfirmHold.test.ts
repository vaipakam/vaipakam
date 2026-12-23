// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Recheck } from './ActionFlow';
import { useConfirmHold } from './useConfirmHold';

const REVIEW = { kind: 'review' };
let hold: ReturnType<typeof useConfirmHold>;
function Step(p: { phase: object; subject: string }) {
  const h = useConfirmHold(p.phase, p.subject);
  return createElement('span', { ref: () => void (hold = h) });
}

let root: Root;
const draw = (subject: string, phase: object = REVIEW) => act(async () => root.render(createElement(Step, { phase, subject })));
/** Press Confirm; the returned function ends the re-check. */
const press = async () => {
  let end: (r: Recheck) => void = () => undefined;
  await act(async () => void hold.during(() => new Promise((resolve) => (end = resolve))));
  return (r: Recheck) => act(async () => end(r));
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  await draw('5/0');
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('useConfirmHold', () => {
  it('holds from Confirm until the tracker leaves the review', async () => {
    expect(hold.held).toBe(false);
    const end = await press();
    expect(hold.held).toBe(true);
    await end({ kind: 'ok' });
    expect(hold.held).toBe(true);
    await draw('5/0', { kind: 'signing' });
    expect(hold.held).toBe(false);
  });

  it('frees the inputs when the re-check does not pass', async () => {
    const end = await press();
    await end({ kind: 'unreadable', reason: 'x' });
    expect(hold.held).toBe(false);
  });

  it('frees them when what was agreed to changed while the re-check ran, and not before it ends', async () => {
    const end = await press();
    await draw('5/1000');
    expect(hold.held).toBe(true);
    await end({ kind: 'ok' });
    expect(hold.held).toBe(false);
  });
});
