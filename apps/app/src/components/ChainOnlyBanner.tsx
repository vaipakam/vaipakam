/**
 * #4431 — the chain-only copy says what it is on every screen: it reads
 * only the chain, who sees what the user looks up, that service features
 * are off, and what the wallet relay sees. The hosted app renders nothing.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link2Off } from 'lucide-react';
import { copy } from '../content/copy';
import { isChainOnlyBuild } from '../lib/endpoints';
import { useActiveChain } from '../chain/useActiveChain';
import { chainDisplayName, getSupportedChain } from '../chain/chains';
import {
  onReadAgain,
  publicReadChainIds,
  publicReadMethods,
  readAgain,
  subscribeWalletReadSource,
  walletReadChainId,
  walletReadVersion,
} from '../chainOnly/walletReads';

export function ChainOnlyBanner() {
  if (!isChainOnlyBuild(import.meta.env)) return null;
  return <ChainOnlyBannerBody />;
}

function ChainOnlyBannerBody() {
  const { readChain } = useActiveChain();
  const queryClient = useQueryClient();
  // When the read source changes (a wallet connects, leaves or switches
  // network), every cached figure is dropped and read again, so what the
  // screens show was read through the source the line below names
  // (Security, #4636 r1).
  useEffect(() => onReadAgain(() => void queryClient.resetQueries()), [queryClient]);
  useSyncExternalStore(subscribeWalletReadSource, walletReadVersion);
  const walletChainId = walletReadChainId();
  const publicUrl = readChain.rpcEndpoints[0]?.url;
  const host = publicUrl ? new URL(publicUrl).host : copy.chainOnlyCopy.figureUnknown;
  const throughWallet = walletChainId === readChain.chainId;
  const mixed = throughWallet && publicReadMethods(readChain.chainId).length > 0;
  const reads = mixed
    ? copy.chainOnlyCopy.readsMixed(readChain.name, host)
    : throughWallet
      ? copy.chainOnlyCopy.readsWallet(readChain.name, host)
      : copy.chainOnlyCopy.readsPublic(readChain.name, host);
  // Another network a page reads (a position looked up on another chain, a
  // wallet's positions across networks) goes to that network's public
  // endpoint unless the wallet is on it; each one that answered is named.
  const others = publicReadChainIds()
    .filter((id) => id !== readChain.chainId)
    .map((id) => {
      const url = getSupportedChain(id)?.rpcEndpoints[0]?.url;
      return {
        id,
        line: copy.chainOnlyCopy.readsOther(
          chainDisplayName(id) ?? String(id),
          url ? new URL(url).host : copy.chainOnlyCopy.figureUnknown,
        ),
      };
    });
  return (
    <div className="banner banner-info" role="note" data-testid="chain-only-banner">
      <Link2Off aria-hidden />
      <div className="banner-body">
        <div className="banner-title">{copy.chainOnlyCopy.title}</div>
        <div>{copy.chainOnlyCopy.body}</div>
        <div data-testid="chain-only-reads">{reads}</div>
        {others.map((o) => (
          <div key={o.id} data-testid="chain-only-reads-other">
            {o.line}
          </div>
        ))}
        {mixed ? (
          <button type="button" className="btn btn-secondary btn-sm" onClick={readAgain}>
            {copy.chainOnlyCopy.readAgain}
          </button>
        ) : null}
      </div>
    </div>
  );
}
