/**
 * The step before taking an offer whose holder has no vault: a payment never
 * makes a vault for the wallet it pays, so the fill refuses until that wallet
 * has one. Anyone may make it. The holder is read live at the click, never
 * taken from the list the reader came from.
 */
import { useState } from 'react';
import { usePublicClient } from 'wagmi';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { readOfferHolderLive } from '../contracts/openingChecks';
import { captureTxError } from '../lib/errors';
import { beginFlow } from '../chainOnly/walletReads';

type State = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'failed'; message: string };

export function MakeHolderVault({ offerId }: { offerId: bigint }) {
  const { walletChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const c = copy.offerFlow;

  async function make() {
    if (!publicClient || !walletChain) return;
    const flow = beginFlow();
    setState({ kind: 'busy' });
    try {
      const holder = await readOfferHolderLive(publicClient, walletChain.diamondAddress, offerId);
      await write(flow, 'getOrCreateUserVault', [holder]);
      setState({ kind: 'done' });
    } catch (e) {
      setState({ kind: 'failed', message: captureTxError(e) });
    }
  }

  if (state.kind === 'done') return <p role="status">{c.makeHolderVaultDone}</p>;
  return (
    <div className="stack">
      <p className="muted">{c.makeHolderVaultNote}</p>
      {state.kind === 'failed' ? <p className="banner banner-error" role="alert">{state.message}</p> : null}
      <button type="button" className="btn btn-secondary" disabled={state.kind === 'busy'} onClick={() => void make()}>
        {state.kind === 'busy' ? c.makeHolderVaultBusy : c.makeHolderVault}
      </button>
    </div>
  );
}
