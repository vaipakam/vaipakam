/**
 * #4431 — the chain-only copy says what it is on every screen: it reads
 * only the chain, who sees what the user looks up, that service features
 * are off, and what the wallet relay sees. The hosted app renders nothing.
 */
import { useSyncExternalStore } from 'react';
import { Link2Off } from 'lucide-react';
import { copy } from '../content/copy';
import { isChainOnlyBuild } from '../lib/endpoints';
import { useActiveChain } from '../chain/useActiveChain';
import { subscribeWalletReadSource, walletReadChainId } from '../chainOnly/walletReads';

export function ChainOnlyBanner() {
  if (!isChainOnlyBuild(import.meta.env)) return null;
  return <ChainOnlyBannerBody />;
}

function ChainOnlyBannerBody() {
  const { readChain } = useActiveChain();
  const walletChainId = useSyncExternalStore(subscribeWalletReadSource, walletReadChainId);
  const publicUrl = readChain.rpcEndpoints[0]?.url;
  const host = publicUrl ? new URL(publicUrl).host : copy.chainOnlyCopy.figureUnknown;
  const reads =
    walletChainId === readChain.chainId
      ? copy.chainOnlyCopy.readsWallet(readChain.name, host)
      : copy.chainOnlyCopy.readsPublic(readChain.name, host);
  return (
    <div className="banner banner-info" role="note" data-testid="chain-only-banner">
      <Link2Off aria-hidden />
      <div className="banner-body">
        <div className="banner-title">{copy.chainOnlyCopy.title}</div>
        <div>{copy.chainOnlyCopy.body}</div>
        <div data-testid="chain-only-reads">{reads}</div>
      </div>
    </div>
  );
}
