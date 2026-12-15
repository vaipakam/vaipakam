import { lazy, Suspense } from 'react';
import { useAccount } from 'wagmi';
import { getSupportedChain } from '../../chain/chains';
import { WalletNeeded } from '../../shared/wallet/WalletNeeded';
import { useCopy } from '../../shared/copy/useCopy';
import { FeeDiscountConsent } from '../../shared/consent/FeeDiscountConsent';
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
 * Home (rulebook §4: positions with next action, deadlines, first-run
 * cards). Its writes: the reward claims of the rewards widget (RW-71,
 * through the shared claim flow), the fee-discount toggle (RW-07, behind the
 * Terms gate when turned on) and, on a testnet, the faucet (ACC-63); each
 * runs the shared signing flow (receipt, re-check, measured outcome).
 *
 * Order, by what the reader needs first:
 * - an urgent protocol status (paused, keeper service paused, unreadable);
 * - with no wallet, the job chooser (ACC-05) and a connect prompt;
 * - with a wallet on a served network, the first-run cards (what needs the
 *   reader now), then the money glance (#4521: free in the vault, lent out,
 *   borrowed, ready to claim), then the wallet's book (payouts ready, the
 *   most urgent live loans with "See all", open offers), then on a
 *   testnet the faucet, then the job chooser, then rewards and VPFI,
 *   then the fee-discount setting; a wallet with nothing yet sees the faucet and the chooser
 *   right after the "nothing yet" line;
 * - a running protocol as one quiet line at the end.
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
      <h1 id="home-title">{text('home.title')}</h1>
      {strip.urgent && strip.node}
      {!connected && (
        <>
          <IntentChooser />
          <p className="tier-b">{text('home.connectPrompt')}</p>
          <WalletNeeded testId="home-wallet-needed" />
        </>
      )}
      {connected && !served && (
        <>
          <p className="tier-b">{text('home.unsupportedChain')}</p>
          <IntentChooser />
        </>
      )}
      {served && (
        <>
          <VaultCodeBanner />
          <FirstRunCards />
          <Suspense fallback={<p className="tier-b">{text('glance.reading')}</p>}>
            <MoneyGlance book={positionBook} />
          </Suspense>
          <YourPositions book={book} />
          <Faucet />
          <IntentChooser />
          <RewardsWidget />
          <FeeDiscountConsent />
        </>
      )}
      {!strip.urgent && strip.node}
    </main>
  );
}
