import { useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { waitForSentReceipt } from '../tx/accountWallet';
import { batchCall } from '../tx/batch';
import { sendWrite } from '../tx/send';
import { askAfter } from '../tx/simulate';
import { Notice } from '../ui/Notice';
import { gatherResult, gatherSteps } from './signedSources';

type Hex = `0x${string}`;

interface GatherSignedLoansProps {
  chain: SupportedChain;
  own: OwnStateClient;
  /** The borrowing the instant fills opened, and the signed loans outside
   *  it; null when the borrow opened no borrowing to gather into. */
  plan: { borrowingId: bigint; loanIds: bigint[] } | null;
}

type GatherState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done'; waiting: number } | { kind: 'failed'; reason: string };

/**
 * #4786 part 2 — the separate gather step, where the network routes no
 * grouping step inside the borrow: each signed loan into the borrowing the
 * borrow opened, in one batch. It moves no tokens. The outcome is read from
 * the transaction's own logs: a loan that did not join (a protected account
 * whose gather loosens a setting waits its delay) is said to wait, never
 * reported as joined.
 */
export function GatherSignedLoans({ chain, own, plan }: GatherSignedLoansProps) {
  const { text, format } = useCopy();
  const config = useConfig();
  const [state, setState] = useState<GatherState>({ kind: 'idle' });
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;

  if (plan === null)
    return (
      <Notice tone="warn" tier="A">
        {text('borrowNow.gatherNone')}
      </Notice>
    );
  if (plan.loanIds.length === 0) return null;

  const go = async () => {
    setState({ kind: 'busy' });
    try {
      const call = batchCall(gatherSteps(plan.borrowingId, plan.loanIds));
      const dry = await askAfter(own, null, (c, blockNumber) => c.simulateContract({ address: diamond, ...call, account, blockNumber }));
      if (dry.kind === 'reverted') return setState({ kind: 'failed', reason: refusalFromError(dry.error).reason });
      if (dry.kind === 'unreadable') return setState({ kind: 'failed', reason: dry.reason });
      const hash = await sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
      const receipt = await waitForSentReceipt(config, hash, chain.chainId);
      if (receipt.status !== 'success') return setState({ kind: 'failed', reason: text('borrowNow.legUnread') });
      const { waiting } = gatherResult(receipt.logs, diamond, plan.borrowingId, plan.loanIds);
      setState({ kind: 'done', waiting: waiting.length });
    } catch (e) {
      setState({ kind: 'failed', reason: refusalFromError(e).reason });
    }
  };

  return (
    <section className="borrownow-gather" aria-labelledby="borrownow-gather-title" data-testid="borrownow-gather">
      <h3 id="borrownow-gather-title">{text('borrowNow.gatherTitle')}</h3>
      <p className="tier-a">{text('borrowNow.gatherLead')}</p>
      <p className="tier-b">{text('borrowNow.gatherDelay')}</p>
      {state.kind === 'done' ? (
        <p className="tier-a" data-testid="borrownow-gather-done">
          {state.waiting === 0 ? text('borrowNow.gatherDone') : format('borrowNow.legGroupedNot', { count: String(state.waiting) })}
        </p>
      ) : (
        <p>
          <button type="button" className="btn btn-primary" disabled={state.kind === 'busy'} onClick={() => void go()} data-testid="borrownow-gather-go">
            {text('borrowNow.gatherGo')}
          </button>
        </p>
      )}
      {state.kind === 'failed' && (
        <Notice tone="danger" tier="A">
          {format('borrowNow.gatherFailed', { reason: state.reason })}
        </Notice>
      )}
    </section>
  );
}
