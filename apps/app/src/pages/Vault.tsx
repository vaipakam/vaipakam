/**
 * Your Vaipakam Vault — the trust surface: where the user's assets
 * actually sit. Per asset: total (clamped to protocol-tracked),
 * locked (backing open offers/loans/rentals), and free.
 */
import { useState } from 'react';
import { Landmark, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWalletModal } from '../chain/walletModal';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useVaultAssets } from '../data/vault';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { formatTokenAmount, shortAddress } from '../lib/format';
import { LIST_WINDOW_PAGE, WindowedRowList } from '../lib/visibleWindow';
import { CopyAddress } from '../components/CopyAddress';
import { DepositoryCard } from '../components/DepositoryCard';
import { ProtectionReminder } from '../components/ProtectionOffer';
import { useProtectedAccount } from '../data/protectedAccount';
import { useVaultReminderValue } from '../data/protectionPrompt';

export function Vault() {
  const { isConnected, address, readChain, walletChain } = useActiveChain();
  const { setOpen } = useWalletModal();
  // #1247 PAG-001 rider — the scanned-candidate window (the per-token
  // reads fan out inside the vault query). Render-phase reset on the
  // wallet/chain identity, like the approvals card.
  const [scanWindow, setScanWindow] = useState(LIST_WINDOW_PAGE);
  const scanKey = `${readChain.chainId}|${address?.toLowerCase() ?? ''}`;
  const [prevScanKey, setPrevScanKey] = useState(scanKey);
  if (prevScanKey !== scanKey) {
    setPrevScanKey(scanKey);
    setScanWindow(LIST_WINDOW_PAGE);
  }
  const vault = useVaultAssets(scanWindow);
  // #4064 — the protection read follows the wallet's network and the asset
  // list the read network, so the reminder shows only while the two are the
  // same network (otherwise it could not be backed).
  const sameNetwork = walletChain?.chainId === readChain.chainId;
  const protection = useProtectedAccount();
  const protectionRecord =
    protection.data && !protection.isError && !protection.data.recordFailed ? protection.data.record : undefined;
  const protectionOn = protectionRecord ? protectionRecord.enabled : null;
  const listComplete =
    vault.data !== undefined &&
    vault.data.unreadable.length === 0 &&
    vault.data.moreTokens === 0 &&
    vault.depsCaveats.length === 0;
  const reminderValue = useVaultReminderValue(
    sameNetwork && vault.data?.vaultAddress ? vault.data.assets : undefined,
    listComplete,
  );
  // UX-023 — empty states point forward: on a seeded testnet the
  // natural first hop is the faucet, otherwise the guided journeys.
  const hasFaucet =
    readChain.testnet && Boolean(getDeployment(readChain.chainId)?.testnetMocks);
  const forwardCta = hasFaucet ? (
    <Link to="/faucet" className="btn btn-primary">
      {copy.vault.emptyCtaFaucet}
    </Link>
  ) : (
    <Link to="/" className="btn btn-primary">
      {copy.vault.emptyCta}
    </Link>
  );

  return (
    <div>
      <h1 className="page-title">{copy.vault.title}</h1>
      <p className="page-lede">{copy.vault.lede}</p>

      {!isConnected ? (
        <EmptyState
          icon={Landmark}
          title={copy.wallet.connectFirst}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
              {copy.wallet.connect}
            </button>
          }
        />
      ) : vault.isLoading || vault.depsLoading ? (
        <EmptyState icon={LoaderCircle} title={copy.vault.loading} />
      ) : vault.depsUnavailable || vault.isError || !vault.data ? (
        <UnavailableState body={copy.vault.unavailable} />
      ) : vault.data.vaultAddress === null ? (
        <EmptyState
          icon={Landmark}
          title={copy.vault.noVaultTitle}
          body={copy.vault.noVaultYet}
          action={forwardCta}
        />
      ) : (
        <div className="stack">
          <section className="card">
            <p className="muted" style={{ margin: 0 }}>
              {copy.vault.addressLabel}{' '}
              <CopyAddress
                address={vault.data.vaultAddress}
                explorerBase={readChain.blockExplorer}
              />{' '}
              {copy.vault.onChain(readChain.name)}
            </p>
          </section>

          {sameNetwork && address && reminderValue.data !== undefined ? (
            // #4064 — the one later protection reminder; keyed on wallet and
            // network so a switch reads that pair's own record.
            <ProtectionReminder
              key={`${readChain.chainId}|${address.toLowerCase()}`}
              chainId={readChain.chainId}
              account={address}
              protectionOn={protectionOn}
              value={reminderValue.data}
            />
          ) : null}
          {vault.depsCaveats.map((c) => (
            // #2536 — the asset list is built from the wallet's positions;
            // one note per gap in those lists, both when both apply.
            <div key={c} className="banner banner-warn" role="status">
              <span className="banner-body">
                {c === 'lagging' ? copy.vault.sourcesDegraded : copy.vault.sourcesPartial}
              </span>
            </div>
          ))}
          {vault.data.unreadable.length > 0 ? (
            // A token whose reads failed this scan may hold REAL locked
            // funds — never let the list look complete without it.
            <div className="banner banner-warn" role="status">
              <span className="banner-body">
                {copy.vault.unreadableWarn(
                  copy.vault.unreadableCount(vault.data.unreadable.length),
                  vault.data.unreadable.map((t) => shortAddress(t)).join(', '),
                )}
              </span>
            </div>
          ) : null}
          {vault.data.nftCollections.length > 0 ? (
            // Deposited NFTs are not listed as token rows; name their
            // collections so the vault never reads as empty while it
            // holds them.
            <div className="banner banner-info" role="status">
              <span className="banner-body">
                {copy.vault.nftCollectionsNote(
                  vault.data.nftCollections.map((t) => shortAddress(t)).join(', '),
                )}
              </span>
            </div>
          ) : null}
          {vault.data.assets.length === 0 && vault.data.moreTokens === 0 && vault.data.nftCollections.length > 0 ? null : vault.data.assets.length === 0 && vault.data.moreTokens === 0 ? (
            vault.data.unreadable.length > 0 ? (
              <UnavailableState body={copy.vault.unavailable} />
            ) : (
              <EmptyState
                icon={Landmark}
                title={copy.vault.emptyTitle}
                body={copy.vault.emptyBody}
                action={forwardCta}
              />
            )
          ) : (
            <section className="card">
              {/* #1247 PAG-001 rider — the distinct-asset set grows
                  with the same 500/2000 source caps; window it like
                  every other data-fed list. An empty FIRST window with
                  candidates still unscanned must not read as "nothing
                  in your vault" (Codex #1265 r2) — the widen control
                  below stays reachable. */}
              {vault.data.assets.length === 0 ? (
                <p className="muted" style={{ marginBottom: 8 }}>
                  {copy.vault.noBalancesInWindow(scanWindow)}
                </p>
              ) : null}
              <WindowedRowList
                rows={vault.data.assets}
                resetKey={`${readChain.chainId}|${address?.toLowerCase() ?? ''}`}
                render={(asset) => (
                  <div key={asset.token} className="item-row">
                    <span className="row-main">
                      <span className="row-title">
                        {formatTokenAmount(asset.total, asset.decimals)} {asset.symbol}
                      </span>
                      <br />
                      <span className="row-sub">
                        {copy.vault.lockedFreeBreakdown(
                          formatTokenAmount(asset.locked, asset.decimals),
                          formatTokenAmount(asset.free, asset.decimals),
                        )}
                      </span>
                    </span>
                    <span
                      className={`badge ${asset.locked > 0n ? 'badge-info' : 'badge-ok'}`}
                    >
                      {asset.locked > 0n
                        ? copy.vault.badgePartlyLocked
                        : copy.vault.badgeFree}
                    </span>
                  </div>
                )}
              />
              {vault.data.moreTokens > 0 ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ marginTop: 12 }}
                  onClick={() => setScanWindow((w) => w + LIST_WINDOW_PAGE)}
                >
                  {vault.data.moreTokens > LIST_WINDOW_PAGE
                    ? copy.approvals.checkMoreUnchecked(
                        Math.min(LIST_WINDOW_PAGE, vault.data.moreTokens),
                        vault.data.moreTokens,
                      )
                    : copy.approvals.checkMore(
                        Math.min(LIST_WINDOW_PAGE, vault.data.moreTokens),
                      )}
                </button>
              ) : null}
              <p className="muted" style={{ marginTop: 12 }}>
                {copy.vault.lockedHint}
              </p>
            </section>
          )}
        </div>
      )}

      {/* One card for every vault state, outside the branches above: a first
          deposit creates the vault and flips this page to the vault view,
          and a card inside either branch would be remounted by that flip,
          losing its result. It is also a way IN, so it shows before a vault
          exists and while the asset list is loading or unavailable. */}
      {isConnected ? (
        <div className="stack" style={{ marginTop: 16 }}>
          {/* Protection is reached from every vault state, so a recovery
              signer or the controller of a moved account, neither of whom
              needs a vault of their own, can always find it. */}
          <section className="card">
            <p style={{ margin: 0 }}>
              <Link to="/vault/protection">
                <strong>{copy.protection.vaultLink}</strong>
              </Link>{' '}
              <span className="muted">{copy.protection.vaultCardBody}</span>
            </p>
            <p style={{ marginBottom: 0 }}>
              <Link to="/vault/recover-account">{copy.protection.recoverLink}</Link>
            </p>
          </section>
          <DepositoryCard />
        </div>
      ) : null}
    </div>
  );
}
