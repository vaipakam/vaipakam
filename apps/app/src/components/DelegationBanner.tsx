/**
 * #4339 — warns, before anything is signed, when the connected wallet runs a
 * delegated contract's code (EIP-7702), and says so when that could not be
 * read, and while the first read is still running. Mounted in the shell for every connected page, so it stands above
 * every step that asks for a signature or a transaction.
 */
import { OctagonAlert, Info } from 'lucide-react';
import { copy } from '../content/copy';
import { useWalletDelegation } from '../data/walletDelegation';

export function DelegationBanner() {
  const state = useWalletDelegation();
  if (state.status === 'delegated') {
    return (
      <div className="banner banner-danger" role="alert" data-testid="wallet-delegation-banner">
        <OctagonAlert aria-hidden />
        <div className="banner-body">
          <div className="banner-title">{copy.walletDelegation.title}</div>
          <p style={{ margin: '6px 0 0', overflowWrap: 'anywhere' }}>
            {copy.walletDelegation.delegatedTo(state.delegate)}
          </p>
          <p style={{ margin: '6px 0 0' }}>{copy.walletDelegation.reach}</p>
          <p style={{ margin: '6px 0 0' }}>{copy.walletDelegation.neverAsks}</p>
        </div>
      </div>
    );
  }
  if (state.status === 'unknown') {
    return (
      <div className="banner banner-info" role="status" data-testid="wallet-delegation-unknown">
        <Info aria-hidden />
        <div className="banner-body">
          <div className="banner-title">{copy.walletDelegation.unknownTitle}</div>
          <p style={{ margin: '6px 0 0' }}>{copy.walletDelegation.unknownBody}</p>
        </div>
      </div>
    );
  }
  if (state.status === 'checking') {
    // Until the first read settles a delegated wallet would otherwise show
    // nothing, the same as a wallet with none; say the check is running.
    return (
      <div className="banner banner-info" role="status" data-testid="wallet-delegation-checking">
        <Info aria-hidden />
        <div className="banner-body">
          <p style={{ margin: 0 }}>{copy.walletDelegation.checking}</p>
        </div>
      </div>
    );
  }
  return null;
}
