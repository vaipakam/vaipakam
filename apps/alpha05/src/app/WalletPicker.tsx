import { useEffect, useRef, useState } from 'react';
import { ConnectKitProvider, getDefaultConfig, useModal } from 'connectkit';
import { APP_ICON, APP_NAME } from '../chain/wagmi';
import { useTheme } from './ThemeContext';
import { useCopy } from '../shared/copy/useCopy';
import { PasskeyDialog } from '../shared/passkey/PasskeyDialog';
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
 * `request` counts the times the visitor asked to connect
 * (#3734); each new count opens the list. The picker carries the
 * self-custody notice (#3671) as its disclaimer, as before.
 */
export default function WalletPicker({ request }: { request: number }) {
  const [passkey, setPasskey] = useState(false);
  const { resolved } = useTheme();
  return (
    <>
      <ConnectKitProvider mode={resolved} options={{ hideNoWalletCTA: true, hideQuestionMarkCTA: true, disclaimer: <PickerOptions onPasskey={() => setPasskey(true)} /> }}>
        <OpenOnRequest request={request} />
      </ConnectKitProvider>
      {passkey && <PasskeyDialog onClose={() => setPasskey(false)} />}
    </>
  );
}

function PickerOptions({ onPasskey }: { onPasskey: () => void }) {
  const { text } = useCopy();
  const { setOpen } = useModal();
  return (
    <>
      <WalletNeeded testId="picker-wallet-needed" />
      <button type="button" className="btn" data-testid="picker-passkey" onClick={() => {
        setOpen(false);
        onPasskey();
      }}>{text('passkey.entry')}</button>
    </>
  );
}

function OpenOnRequest({ request }: { request: number }) {
  const { setOpen } = useModal();
  // ConnectKit hands back a new `setOpen` on every provider render, so the
  // effect runs again when the list closes or changes view. Open it only for
  // a request not yet handled, or closing the list would open it again.
  //
  // The open waits one task. ConnectKit's own modal, rendered after this
  // component inside the provider, closes the list from an effect on its
  // first mount when no wallet is connected; opened in the same pass, the
  // list was closed again before it showed. A request counts as handled
  // only once the open has run, so an effect re-run that cancels the timer
  // does not lose it.
  const handled = useRef(0);
  useEffect(() => {
    if (request <= handled.current) return;
    const timer = window.setTimeout(() => {
      handled.current = request;
      setOpen(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [request, setOpen]);
  return null;
}
