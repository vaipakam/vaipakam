/**
 * Wallet connect button — thin wrapper over ConnectKit so every
 * surface shows the same connect affordance. Shows the connected
 * account's ENS name when it has one, else the short address
 * (#1030); the full picker/account modal is ConnectKit's.
 */
import { ConnectKitButton } from 'connectkit';
import { Wallet } from 'lucide-react';
import { useAccount } from 'wagmi';
import { copy } from '../content/copy';
import { useWalletModal } from '../chain/walletModal';
import { AddressName } from './AddressName';

interface ButtonState {
  isConnected: boolean;
  show: () => void;
  address?: `0x${string}`;
}

/** #4431 — the chain-only copy mounts no ConnectKit provider, so its
 *  button reads the account from wagmi and opens the copy's own picker. */
function ChainOnlyConnectButton({ block }: { block: boolean }) {
  const { isConnected, address } = useAccount();
  const { setOpen } = useWalletModal();
  return <ConnectButtonView block={block} isConnected={isConnected} show={() => setOpen(true)} address={address} />;
}

export function ConnectButton({ block = false }: { block?: boolean }) {
  if (__CHAIN_ONLY__) return <ChainOnlyConnectButton block={block} />;
  return (
    <ConnectKitButton.Custom>
      {({ isConnected, show, address }) => (
        <ConnectButtonView block={block} isConnected={isConnected} show={show ?? (() => undefined)} address={address} />
      )}
    </ConnectKitButton.Custom>
  );
}

function ConnectButtonView({ block, isConnected, show, address }: ButtonState & { block: boolean }) {
  return (
        <button
          type="button"
          className={`btn ${isConnected ? 'btn-secondary' : 'btn-primary'} ${block ? 'btn-block' : ''} connect-btn`}
          onClick={show}
        >
          <Wallet aria-hidden size={18} className="connect-btn-icon" />
          {isConnected && address ? (
            /* The shortened address is one token — never let the header
               chip wrap it onto two lines ("0x1DAe…" / "8282" reads
               like two unrelated values on phones — UX-020). Long ENS
               reverse names get ellipsized instead of forcing the chip
               wider than a narrow viewport (Codex #1156 r2). Styling
               lives on .connect-addr (not inline) so the phone-width
               header rules can tighten it — UX2-001. */
            <span className="connect-addr" data-address={address}>
              <AddressName address={address} />
            </span>
          ) : (
            /* One token too — the label used to wrap "Connect /
               wallet" onto two lines at 390px (UX2-006). */
            <span className="connect-label">{copy.wallet.connect}</span>
          )}
        </button>
  );
}
