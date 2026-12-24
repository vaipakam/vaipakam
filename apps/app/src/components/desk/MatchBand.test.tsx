// @vitest-environment jsdom
/**
 * Running a match opens a loan between two stored offers. Its checks cover the
 * matcher, both offers' parties and both offers' assets, and are asked again
 * by the send itself, since the network fee card can be held open before it.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const addr = (n: string) => `0x${n.repeat(20)}`;
const w = vi.hoisted(() => ({
  flagged: new Set<string>(),
  paused: new Set<string>(),
  matchable: true,
  enabled: true,
  /** What happens while the network fee card is open. */
  whileHeld: () => {},
  sent: [] as unknown[],
}));

vi.mock('wagmi', () => ({
  usePublicClient: () => ({
    readContract: async (c: { functionName: string; args?: readonly unknown[] }) => {
      switch (c.functionName) {
        case 'openingSanctionsStatus':
          return w.flagged.has(c.args![0] as string) ? 1 : 0;
        case 'getOffer':
          return {
            creator: c.args![0] === 5n ? addr('05') : addr('06'),
            positionTokenId: c.args![0],
            refinanceTargetLoanId: 0n,
            lendingAsset: addr('0a'),
            collateralAsset: addr('0b'),
          };
        case 'isAssetPaused':
          return w.paused.has(c.args![0] as string);
        case 'getPartialFillEnabled':
          return w.enabled;
      }
      throw new Error(`unexpected read ${c.functionName}`);
    },
  }),
}));
// The holder of each offer's position token is someone other than its creator.
vi.mock('../../contracts/positionNft', () => ({
  readPositionHolderOn: async (_c: unknown, _d: unknown, id: bigint) => (id === 5n ? addr('15') : addr('16')),
}));
vi.mock('../../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    address: addr('01'),
    walletChain: { chainId: 84532, diamondAddress: addr('02') },
    onSupportedChain: true,
    readChain: { chainId: 84532 },
  }),
}));
vi.mock('../../data/protocol', () => ({ usePartialFillEnabled: () => ({ data: true }) }));
vi.mock('../../data/desk', () => ({
  topOfBookMatchPair: () => ({ lenderOfferId: 5, borrowerOfferId: 6 }),
  usePreviewMatch: () => ({ data: { errorCode: 0, matchAmount: 10n, matchRateBps: 500 } }),
  usePreviewMatchRiskBlock: () => ({ data: 0 }),
  readMatchPreviewLive: async () => ({ errorCode: w.matchable ? 0 : 1, matchAmount: 10n }),
  readMatchRiskBlockLive: async () => 0,
}));
// The send as `useDiamondWrite` runs it: the fee card, the step's checks, the wallet.
vi.mock('../../contracts/diamond', async () => {
  const { runStepCheck } = await import('../../contracts/approvalFlow');
  return {
    DIAMOND_ABI_VIEM: [],
    useDiamondWrite: () => ({
      write: async (flow: object, fn: string, args: unknown) => {
        w.whileHeld();
        await runStepCheck(flow);
        w.sent.push([fn, args]);
      },
    }),
  };
});

import { copy } from '../../content/copy';
import type { DeskLadder } from '../../data/desk';
import { MatchBand } from './MatchBand';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function runMatch(): Promise<string> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () =>
    createRoot(host).render(
      <QueryClientProvider client={new QueryClient()}>
        <MatchBand ladder={{ asks: [], bids: [] } as unknown as DeskLadder} decimals={0} symbol="USD" />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    host.querySelector('button')!.click();
    await new Promise((r) => setTimeout(r, 20));
  });
  return host.textContent ?? '';
}

beforeEach(() => {
  w.flagged.clear();
  w.paused.clear();
  w.matchable = true;
  w.enabled = true;
  w.whileHeld = () => {};
  w.sent = [];
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('running a match from the desk', () => {
  it('sends a clean match', async () => {
    expect(await runMatch()).toContain(copy.desk.match.executed);
    expect(w.sent).toEqual([['matchOffers', [5n, 6n]]]);
  });

  const facts: [string, () => void, string][] = [
    ['the lender offer’s creator', () => w.flagged.add(addr('05')), copy.match.counterpartyBlocked],
    ['the lender offer’s holder', () => w.flagged.add(addr('15')), copy.match.counterpartyBlocked],
    ['the borrower offer’s creator', () => w.flagged.add(addr('06')), copy.match.counterpartyBlocked],
    ['the borrower offer’s holder', () => w.flagged.add(addr('16')), copy.match.counterpartyBlocked],
    ['the lending asset’s pause', () => w.paused.add(addr('0a')), copy.errors.assetPaused],
    ['the collateral’s pause', () => w.paused.add(addr('0b')), copy.errors.assetPaused],
    ['the match itself', () => void (w.matchable = false), copy.desk.match.noLongerMatchable],
    ['the matching switch', () => void (w.enabled = false), copy.desk.match.matchingDisabled],
  ];

  it.each(facts)('asks before the send: %s', async (_name, change, message) => {
    change();
    expect(await runMatch()).toContain(message);
    expect(w.sent).toEqual([]);
  });

  it.each(facts)('asks again after the fee card was held open: %s', async (_name, change, message) => {
    w.whileHeld = change;
    expect(await runMatch()).toContain(message);
    expect(w.sent).toEqual([]);
  });
});
