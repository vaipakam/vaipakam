/**
 * #4431 — the chain-only copy says what it is on every screen: it reads
 * only the chain, who sees what the user looks up, that service features
 * are off, and what the wallet relay sees. The hosted app renders nothing.
 */
import { Link2Off } from 'lucide-react';
import { copy } from '../content/copy';
import { isChainOnlyBuild } from '../lib/endpoints';

export function ChainOnlyBanner() {
  if (!isChainOnlyBuild(import.meta.env)) return null;
  return (
    <div className="banner banner-info" role="note" data-testid="chain-only-banner">
      <Link2Off aria-hidden />
      <div className="banner-body">
        <div className="banner-title">{copy.chainOnlyCopy.title}</div>
        <div>{copy.chainOnlyCopy.body}</div>
      </div>
    </div>
  );
}
