import { useEffect } from 'react';
import { ConnectKitProvider, getDefaultConfig, useModal } from 'connectkit';
import { APP_ICON, APP_NAME } from '../chain/wagmi';
import { useTheme } from './ThemeContext';
import { WalletNeeded } from '../shared/wallet/WalletNeeded';

// ConnectKit names the app in its picker from values `getDefaultConfig`
// records. Called here, not in the wagmi setup, so the picker's library is
// fetched only when someone opens the picker (#4443 part 3). The config it
// returns is not used: the wagmi config is built in ../chain/wagmi.ts, and
// passing no connectors and no transports keeps this call from creating any.
getDefaultConfig({ appName: APP_NAME, appIcon: APP_ICON, chains: [], connectors: [], transports: {} } as unknown as Parameters<typeof getDefaultConfig>[0]);

/**
 * The wallet list, loaded the first time someone asks to connect (#4443
 * part 3). ConnectKit, with the animation and styling libraries it brings,
 * was about a third of the scripts on the first screen, while a visitor
 * who never connects, or one whose wallet reconnects by itself, never sees
 * its list. It stays mounted once loaded, so a connection the list started
 * (a phone wallet's link, say) is not cut off when the list closes.
 *
 * `request` counts the times the visitor chose "a wallet" after the Terms
 * (#3734); each new count opens the list. The picker carries the
 * self-custody notice (#3671) as its disclaimer, as before.
 */
export default function WalletPicker({ request }: { request: number }) {
  const { resolved } = useTheme();
  return (
    <ConnectKitProvider mode={resolved} options={{ hideNoWalletCTA: true, hideQuestionMarkCTA: true, disclaimer: <WalletNeeded testId="picker-wallet-needed" /> }}>
      <OpenOnRequest request={request} />
    </ConnectKitProvider>
  );
}

function OpenOnRequest({ request }: { request: number }) {
  const { setOpen } = useModal();
  useEffect(() => {
    if (request > 0) setOpen(true);
  }, [request, setOpen]);
  return null;
}
