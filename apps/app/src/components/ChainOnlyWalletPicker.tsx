/**
 * #4431 — the chain-only copy's wallet picker: the browser wallets that
 * announced themselves through EIP-6963 (the only connectors the copy's
 * wagmi config has), as a plain list, styled from the copy's own stylesheet (see
 * `chain/walletModal.tsx` for why ConnectKit's modal is not used). When a
 * wallet is connected it shows the address and a way to disconnect.
 */
import { useEffect, useRef, useState } from 'react';
import { useAccount, useConnect, useConnectors, useDisconnect } from 'wagmi';
import { copy } from '../content/copy';
import { AddressName } from './AddressName';

/**
 * A wallet's announced icon, shown only when it is a `data:image/` URI
 * (Security, 2026-12-16): the page policy loads images from the copy and
 * `data:` only, and the icon is never inlined as markup.
 */
export function walletIcon(icon: string | undefined): string | undefined {
  return typeof icon === 'string' && icon.startsWith('data:image/') ? icon : undefined;
}

export function ChainOnlyWalletPicker({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { address, isConnected } = useAccount();
  const connectors = useConnectors();
  const { connect, isPending, error, variables } = useConnect({ mutation: { onSuccess: onClose } });
  const { disconnect } = useDisconnect();
  const [linkCopied, setLinkCopied] = useState(false);
  // With no wallet in this browser, the way forward is to open this same
  // link inside a wallet app's browser, so the picker offers to copy it.
  const copyLink = () => {
    void navigator.clipboard?.writeText(window.location.href).then(
      () => setLinkCopied(true),
      () => setLinkCopied(false),
    );
  };

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={ref} className="wallet-picker" onClose={onClose} aria-labelledby="wallet-picker-title">
      <h2 id="wallet-picker-title" className="wallet-picker-title">
        {isConnected ? copy.chainOnlyCopy.walletConnected : copy.wallet.connect}
      </h2>
      {isConnected && address ? (
        <div className="wallet-picker-body">
          <div className="connect-addr" data-address={address}>
            <AddressName address={address} />
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={() => {
              disconnect();
              onClose();
            }}
          >
            {copy.chainOnlyCopy.disconnect}
          </button>
        </div>
      ) : (
        connectors.length === 0 ? (
          <div className="wallet-picker-body">
            <p>{copy.chainOnlyCopy.noWallets}</p>
            <button type="button" className="btn btn-primary btn-block" onClick={copyLink}>
              {linkCopied ? copy.chainOnlyCopy.linkCopied : copy.chainOnlyCopy.copyLink}
            </button>
          </div>
        ) : (
        <ul className="wallet-picker-list">
          {connectors.map((c) => (
            <li key={c.uid}>
              <button
                type="button"
                className="btn btn-secondary btn-block"
                disabled={isPending}
                onClick={() => connect({ connector: c })}
              >
                {walletIcon(c.icon) ? <img src={walletIcon(c.icon)} alt="" width={20} height={20} className="wallet-picker-icon" /> : null}
                {isPending && variables?.connector === c ? copy.chainOnlyCopy.connecting(c.name) : c.name}
              </button>
            </li>
          ))}
        </ul>
        )
      )}
      {error ? (
        <p className="wallet-picker-error" role="alert">
          {copy.chainOnlyCopy.connectFailed}
        </p>
      ) : null}
      <button type="button" className="btn btn-ghost btn-block" onClick={onClose}>
        {copy.chainOnlyCopy.close}
      </button>
    </dialog>
  );
}
