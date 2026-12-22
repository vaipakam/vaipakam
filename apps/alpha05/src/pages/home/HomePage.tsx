import { Link } from 'react-router-dom';
import { PlaceIcon } from '../../shared/ui/Icon';
import { lazy, Suspense } from 'react';
import { useAccount } from 'wagmi';
import { getSupportedChain } from '../../chain/chains';
import { WalletNeeded } from '../../shared/wallet/WalletNeeded';
import { useCopy } from '../../shared/copy/useCopy';
import { Faucet } from './Faucet';
import { FirstRunCards } from './FirstRunCards';
import { IntentChooser } from './IntentChooser';
import { RewardsWidget } from '../../shared/claims/RewardsWidget';
import { useStatusStrip } from './StatusStrip';
import { useHomeBook } from './useHomeBook';
import { YourPositions } from './YourPositions';
import { usePositionBook } from '../../shared/positions/usePositionBook';
import { VaultCodeBanner } from '../../shared/vaultCode/VaultCodeSection';

/**
 * The money glance renders only for a connected wallet on a supported
 * network, so it is loaded on demand and stays out of the first load (#4521:
 * the alpha05 first-load budget). A failed load says so, never an empty gap.
 */
const MoneyGlance = lazy(() =>
  import('./MoneyGlance')
    .then((m) => ({ default: m.MoneyGlance }))
    .catch(() => ({ default: GlanceUnavailable })),
);

function GlanceUnavailable() {
  const { text } = useCopy();
  return <p className="tier-a" data-testid="glance-load-failed">{text('glance.loadFailed')}</p>;
}

/**
 * Home (rulebook §4) puts urgent status, balances and loan actions before
 * onboarding and rewards. The rewards widget and the testnet faucet use
 * the shared signing flow. Fee-discount consent lives in Rewards and Settings.
 */
export function HomePage() {
  const { text } = useCopy();
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const served = connected && getSupportedChain(chainId) !== null;
  const strip = useStatusStrip();
  const book = useHomeBook();
  const positionBook = usePositionBook();

  return (
    <main className="page home" aria-labelledby="home-title">
      {strip.urgent && strip.node}
      {!connected && (
        <div className="home-welcome">
          <h1 id="home-title">{text('home.headline')}</h1>
          <Link className="btn home-explore" to="/markets"><PlaceIcon place="/markets" />{text('home.explore')}</Link>
          <IntentChooser showHeading={false} />
          <div className="home-wallet-note">
            <p className="tier-b">{text('home.connectPrompt')}</p>
            <WalletNeeded testId="home-wallet-needed" />
          </div>
        </div>
      )}
      {connected && !served && (
        <>
          <h1 id="home-title"><PlaceIcon place="/" size={27} />{text('home.title')}</h1>
          <p className="tier-b">{text('home.unsupportedChain')}</p>
          <IntentChooser />
        </>
      )}
      {served && (
        <>
          <header className="workspace-heading journey-bar">
            <h1 id="home-title"><PlaceIcon place="/positions" size={27} />{text('home.portfolio')}</h1>
            <Link className="btn" to="/orders?mine=1">{text('orders.mine')}</Link>
            <Link className="btn btn-primary" to="/markets">{text('home.explore')}</Link>
          </header>
          <VaultCodeBanner />
          <Suspense fallback={<p className="tier-b">{text('glance.reading')}</p>}>
            <MoneyGlance book={positionBook} />
          </Suspense>
          <YourPositions book={book} />
          <IntentChooser />
          <FirstRunCards />
          <Faucet />
          <RewardsWidget />
        </>
      )}
      {!strip.urgent && strip.node}
    </main>
  );
}
