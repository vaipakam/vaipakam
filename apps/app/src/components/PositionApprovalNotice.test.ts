// @vitest-environment jsdom
/**
 * #3721 — the approval notice on the loan page: the approved address and a
 * removal for a held token that carries one; an unread approval said to be
 * unread; nothing for no approval or a token the wallet does not hold. The
 * removal approves the zero address on the position token contract.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '../content/copy';
import { approvalOf, type PositionApprovalRead } from '../data/positionApproval';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NFT = `0x${'0a'.repeat(20)}` as const;
const SPENDER = `0x${'5e'.repeat(20)}` as const;
let approval: PositionApprovalRead;
let lastEnabled: boolean | undefined;
const write = vi.fn(async () => ({ receipt: { logs: [] } }));
const invalidate = vi.fn(async () => undefined);

vi.mock('../data/positionApproval', async (orig) => ({
  ...(await orig<typeof import('../data/positionApproval')>()),
  usePositionApproval: (_t: string, enabled: boolean) => {
    lastEnabled = enabled;
    return enabled ? approval : undefined;
  },
}));
vi.mock('../contracts/diamond', () => ({ useDiamondWrite: () => ({ write }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: invalidate }) }));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    walletChain: { chainId: 84532, positionNft: { nft: NFT } },
    readChain: { chainId: 84532 },
    onSupportedChain: true,
  }),
}));

import { PositionApprovalNotice } from './PositionApprovalNotice';

let root: Root | undefined;
async function render(held: boolean, side: 'lender' | 'borrower' = 'borrower') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(PositionApprovalNotice, { tokenId: '42', side, held })));
}
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  write.mockClear();
});
const a = copy.positions.details.approval;

describe('approvalOf', () => {
  it('reads the zero address as no approval', () => {
    expect(approvalOf('0x0000000000000000000000000000000000000000')).toBeNull();
    expect(approvalOf(SPENDER)).toBe(SPENDER);
  });
});

describe('PositionApprovalNotice', () => {
  it('states the approved address, what it can do and when it ends, with a removal', async () => {
    approval = SPENDER;
    await render(true);
    const text = document.body.textContent ?? '';
    expect(text).toContain(a.borrowerApproved);
    expect(text.toLowerCase()).toContain(SPENDER.toLowerCase());
    expect(text).toContain(a.whatItCanDo);
    expect(text).toContain(a.whenItEnds);
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === a.remove)!;
    await act(async () => button.click());
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ generation: expect.any(Number) }),
      'approve',
      ['0x0000000000000000000000000000000000000000', 42n],
      expect.objectContaining({ target: expect.objectContaining({ address: NFT }) }),
    );
    expect(invalidate).toHaveBeenCalled();
  });

  it('says an unread approval is unread, never none', async () => {
    approval = 'unread';
    await render(true, 'lender');
    expect(document.body.textContent).toContain(a.lenderUnread);
    expect(document.querySelector('button')).toBeNull();
  });

  it('shows nothing when there is no approval or while it loads', async () => {
    approval = null;
    await render(true);
    expect(document.body.textContent).toBe('');
    await act(async () => root!.unmount());
    approval = undefined;
    await render(true);
    expect(document.body.textContent).toBe('');
  });

  it('reads nothing for a token the wallet does not hold', async () => {
    approval = SPENDER;
    await render(false);
    expect(lastEnabled).toBe(false);
    expect(document.body.textContent).toBe('');
  });
});
