import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAccount, useDisconnect, useSwitchChain } from 'wagmi';
import { DEFAULT_CHAIN, SUPPORTED_CHAINS, getSupportedChain, supportedChainNames } from '../chain/chains';
import { useCopy } from '../shared/copy/useCopy';
import { refusalFromError } from '../shared/eligibility/refusal';
import { useHelp } from '../shared/help/HelpContext';
import { WhyLink } from '../shared/help/WhyLink';
import { shortAddress } from '../shared/ui/format';
import { Notice } from '../shared/ui/Notice';
import { ConnectTerms } from '../shared/terms/ConnectTerms';
import { PasskeyDialog } from '../shared/passkey/PasskeyDialog';
import { DelegationNotice } from '../shared/tx/DelegationNotice';

/** The wallet list's module (#4443 part 3): fetched when the Terms open, so
 *  it is usually there by the time the visitor ticks them. */
const loadPicker = () => import('./WalletPicker');
/** A list that could not be fetched (a network drop, or a deploy that
 *  replaced its file) says so, instead of a button that silently does
 *  nothing. */
const WalletPicker = lazy(() => loadPicker().catch(() => ({ default: PickerUnavailable })));

function PickerUnavailable() {
  const { text } = useCopy();
  return (
    <Notice tone="danger" tier="A">
      {text('wallet.pickerFailed')}
    </Notice>
  );
}

/**
 * The wallet control in the shell (matrix ACC-01, ACC-03): connect, the
 * connected identity as address and network, and the unsupported-network
 * state as a tier-A notice with the one remedy this session can drive (a
 * switch to a served network). The control itself never hides which identity
 * the page's figures belong to.
 *
 * Connect opens the Terms in force first (#3734, `ConnectTerms`); the
 * wallet list opens only once they are ticked. ConnectKit's modal is used to
 * CONNECT only (its wallet list). Once a wallet
 * is connected, the account surface is this app's own panel (#3476):
 * ConnectKit's connected surfaces (its button renderer, profile page and
 * avatar) each look up an ENS name on Ethereum mainnet, and with no mainnet
 * in this app's chains they read it from a third-party endpoint the page
 * never names, which refuses the page's origin. The app reads nothing on
 * mainnet, so the panel shows the address itself.
 */
export function WalletControl() {
  const { text, format } = useCopy();
  const { address, chainId, status } = useAccount();
  const { switchChainAsync, isPending } = useSwitchChain();
  // Each choice of "a wallet" after the Terms opens the list once more.
  const [pickerRequest, setPickerRequest] = useState(0);
  const [switchError, setSwitchError] = useState<string | null>(null);
  // #3734: Connect opens the Terms first; the wallet list follows the tick.
  const [terms, setTerms] = useState(false);
  // #4203: a passkey account instead of a wallet, after the same Terms.
  const [passkey, setPasskey] = useState(false);
  const chooseWallet = useCallback(() => {
    setTerms(false);
    setPickerRequest((n) => n + 1);
  }, []);
  const chain = getSupportedChain(chainId);

  const unsupported = status === 'connected' && chain === null;
  const switchTo = async (target: number) => {
    setSwitchError(null);
    try {
      await switchChainAsync({ chainId: target });
    } catch (e) {
      setSwitchError(refusalFromError(e).reason);
    }
  };

  // Only the resume of a session already connected reads as connecting. A
  // connect started from the picker is shown by the picker itself, and the
  // picker may start one before any wallet is chosen (the phone connection
  // prepares its link as the picker opens), which can stay pending after the
  // picker closes. So the label never follows that state, and the button is
  // never disabled: whatever the wallet libraries are doing, pressing it
  // reopens the picker (#3671).
  const connecting = status === 'reconnecting';
  const accountPanel = (delegationDetails: ReactNode) => address
    ? <AccountPanel address={address} chainId={chainId} onSwitch={switchTo} switching={isPending} delegationDetails={delegationDetails} />
    : null;
  return (
    <div className="wallet">
      {status === 'connected' && address ? (
        chain ? (
          <DelegationNotice key={`${chain.chainId}:${address}`} account={address} chain={chain}>
            {accountPanel}
          </DelegationNotice>
        ) : accountPanel(null)
      ) : (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            void loadPicker().catch(() => undefined);
            setTerms(true);
          }}
        >
          {connecting ? text('wallet.connecting') : text('wallet.connect')}
        </button>
      )}
      {terms && (
        <ConnectTerms
          onChoose={chooseWallet}
          onPasskey={() => {
            setTerms(false);
            setPasskey(true);
          }}
          onClose={() => setTerms(false)}
        />
      )}
      {passkey && <PasskeyDialog onClose={() => setPasskey(false)} />}
      {pickerRequest > 0 && (
        <Suspense fallback={null}>
          <WalletPicker request={pickerRequest} />
        </Suspense>
      )}
      {unsupported && (
        <Notice tone="danger" tier="A">
          {format('wallet.unsupported', { chains: supportedChainNames() })}{' '}
          <button type="button" className="btn" onClick={() => void switchTo(DEFAULT_CHAIN.chainId)} disabled={isPending}>
            {format('wallet.switchTo', { chain: DEFAULT_CHAIN.name })}
          </button>
        </Notice>
      )}
      {switchError && (
        <Notice tone="danger" tier="A">
          {format('wallet.switchFailed', { reason: switchError })}
        </Notice>
      )}
    </div>
  );
}

/** The connected wallet's chip and the panel it opens: the full address
 *  (with a copy action), the network, a switch to each other served network,
 *  and disconnect. Escape or a press outside closes it. */
function AccountPanel({
  address,
  chainId,
  onSwitch,
  switching,
  delegationDetails,
}: {
  address: `0x${string}`;
  chainId: number | undefined;
  onSwitch: (chainId: number) => Promise<void>;
  switching: boolean;
  delegationDetails: ReactNode;
}) {
  const { text, format } = useCopy();
  const { request: helpOpen } = useHelp();
  const { disconnect } = useDisconnect();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const chain = getSupportedChain(chainId);
  const chainName = chain?.name ?? `chain ${chainId ?? '?'}`;

  useEffect(() => {
    if (!open || helpOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      chip.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open, helpOpen]);

  // The panel hangs below the chip, right-aligned to it, but the chip is not
  // always at the window's right edge (an unsupported-network notice wraps
  // the wallet slot onto its own row on a phone). Measure where it landed and
  // shift it back inside the window, 16px from either side. The effect owns
  // the panel's transform outright (React never sets it), so each opening
  // and each resize measures from the unshifted place and writes the result.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const el = panel.current;
      if (!el) return;
      el.style.transform = '';
      const r = el.getBoundingClientRect();
      const gutter = 16;
      const right = window.innerWidth - gutter;
      const shift = r.left < gutter ? gutter - r.left : r.right > right ? right - r.right : 0;
      el.style.transform = shift ? `translateX(${shift}px)` : '';
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
  };

  return (
    <div className="wallet-account" ref={root}>
      <button
        type="button"
        ref={chip}
        className="btn wallet-chip"
        onClick={() => {
          setCopied(null);
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={format('wallet.account', { address, chain: chainName })}
        data-testid="wallet-chip"
      >
        <span className="wallet-address">{shortAddress(address)}</span>
        <span className="wallet-chain">{chainName}</span>
      </button>
      {open && (
        <div
          className="wallet-panel"
          ref={panel}
          id={panelId}
          role="group"
          aria-label={text('wallet.panel')}
          data-testid="wallet-panel"
        >
          <p className="wallet-full">{address}</p>
          <button type="button" className="btn" onClick={() => void copy()}>
            {text('wallet.copy')}
          </button>
          {copied && (
            <span className="tier-b" role="status">
              {text(copied === 'copied' ? 'wallet.copied' : 'wallet.copyFailed')}
            </span>
          )}
          {delegationDetails}
          <p className="tier-b wallet-panel-network">{format('wallet.network', { chain: chainName })}</p>
          {SUPPORTED_CHAINS.filter((c) => c.chainId !== chainId).map((c) => (
            <button key={c.chainId} type="button" className="btn" disabled={switching} onClick={() => void onSwitch(c.chainId).then(() => setOpen(false))}>
              {format('wallet.switchTo', { chain: c.name })}
            </button>
          ))}
          <button
            type="button"
            className="btn wallet-disconnect"
            onClick={() => {
              setOpen(false);
              disconnect();
            }}
          >
            {text('wallet.disconnect')}
          </button>
        </div>
      )}
    </div>
  );
}

/** The identity line a page's figures belong to (RB-RAILS), with its "Why?". */
export function IdentityLine() {
  const { address, chainId, status } = useAccount();
  const chain = getSupportedChain(chainId);
  if (status !== 'connected' || !address || !chain) return null;
  return <WhyLink summaryKey="wallet.account" detailKey="wallet.accountWhy" vars={{ address: shortAddress(address), chain: chain.name }} />;
}
