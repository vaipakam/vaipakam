/**
 * #4431 — the app's one way to open the wallet picker.
 *
 * The hosted app uses ConnectKit's modal. The chain-only copy cannot: its
 * page policy allows style only from the copy's own files, and ConnectKit
 * injects style elements at runtime, which the policy refuses (the modal
 * then fails to open). So the copy mounts no ConnectKit provider and opens
 * its own plain picker (`ChainOnlyWalletPicker`), built on the same wagmi
 * connectors. Every surface asks this module, never `connectkit` directly,
 * so the two builds cannot drift apart surface by surface.
 */
import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { ConnectKitProvider, useModal } from 'connectkit';
import { useTheme } from '../app/ThemeContext';

const ChainOnlyWalletPicker = lazy(() =>
  import('../components/ChainOnlyWalletPicker').then((m) => ({ default: m.ChainOnlyWalletPicker })),
);

interface WalletModal {
  /** Open (true) or close (false) the wallet picker. */
  setOpen: (open: boolean) => void;
}

const WalletModalContext = createContext<WalletModal | null>(null);

/** The wallet picker's controls, wherever the provider is mounted. */
export function useWalletModal(): WalletModal {
  const ctx = useContext(WalletModalContext);
  if (ctx === null) throw new Error('useWalletModal outside WalletModalProvider');
  return ctx;
}

/** Hands ConnectKit's own modal control to the app's context. */
function ConnectKitBridge({ children }: { children: ReactNode }) {
  const { setOpen } = useModal();
  const value = useMemo(() => ({ setOpen }), [setOpen]);
  return <WalletModalContext.Provider value={value}>{children}</WalletModalContext.Provider>;
}

/** ConnectKit needs the RESOLVED theme (it has no 'system' mode that
 *  tracks ours), so this bridge lives under ThemeProvider. */
function HostedWalletModal({ children }: { children: ReactNode }) {
  const { resolved } = useTheme();
  return (
    <ConnectKitProvider
      mode={resolved}
      // Let wallets on UNSUPPORTED chains connect — app's own
      // NetworkBanner then guides the switch. ConnectKit's default
      // gate would block the connection before the banner can render.
      options={{ initialChainId: 0, enforceSupportedChains: false }}
    >
      <ConnectKitBridge>{children}</ConnectKitBridge>
    </ConnectKitProvider>
  );
}

function ChainOnlyWalletModal({ children }: { children: ReactNode }) {
  const [open, setOpenState] = useState(false);
  const setOpen = useCallback((next: boolean) => setOpenState(next), []);
  const value = useMemo(() => ({ setOpen }), [setOpen]);
  return (
    <WalletModalContext.Provider value={value}>
      {children}
      {open ? (
        <Suspense fallback={null}>
          <ChainOnlyWalletPicker onClose={() => setOpenState(false)} />
        </Suspense>
      ) : null}
    </WalletModalContext.Provider>
  );
}

/** Mounts the build's wallet picker under the wagmi and query providers. */
export function WalletModalProvider({ children }: { children: ReactNode }) {
  return __CHAIN_ONLY__ ? (
    <ChainOnlyWalletModal>{children}</ChainOnlyWalletModal>
  ) : (
    <HostedWalletModal>{children}</HostedWalletModal>
  );
}
