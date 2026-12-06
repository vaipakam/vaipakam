/**
 * Keeper approvals (Settings, advanced mode), read-only plus revoke
 * (#3934 K3).
 *
 * No loan step this app offers needs a keeper permission any more (see
 * `data/keepers.ts`), so the card grants nothing. It lists the keepers the
 * wallet approved earlier, with Revoke, and keeps the keeper-access switch,
 * so a standing approval can always be withdrawn from here. A bit no
 * contract reads is named as granting nothing; a bit this app does not
 * show is named as kept by any other surface that uses it.
 *
 * A failed background refetch never hides the list: revoking has to stay
 * reachable during degraded RPC, so retained data is flagged instead.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient, useWalletClient } from 'wagmi';
import { Bot } from 'lucide-react';
import { copy } from '../content/copy';
import { captureTxError } from '../lib/errors';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { RETIRED_ACTIONS_MASK, useKeeperConfig } from '../data/keepers';
import { shortAddress } from '../lib/format';

export function KeeperSettingsCard() {
  const { address, onSupportedChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const config = useKeeperConfig();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const walletReady =
    onSupportedChain && Boolean(walletClient) && Boolean(publicClient) && Boolean(address);

  async function run(fn: () => Promise<void>, doneMsg: string) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      setDone(doneMsg);
      // Await the refetch: the controls render from query data, so dropping
      // busy before fresh data lands would re-enable a stale control.
      await queryClient.invalidateQueries({ queryKey: ['keeperConfig'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  const cfg = config.data;

  return (
    <section className="card" data-testid="keeper-settings">
      <div className="card-title">
        <Bot aria-hidden />
        <h2 style={{ margin: 0 }}>{copy.keepers.title}</h2>
      </div>
      <p className="muted">{copy.keepers.blurb}</p>

      {!address ? (
        <p className="muted">{copy.wallet.connectFirst}</p>
      ) : config.isError && !cfg ? (
        <p className="muted">{copy.keepers.unavailable}</p>
      ) : !cfg ? (
        <p className="muted">{copy.keepers.loading}</p>
      ) : (
        <div className="stack" style={{ gap: 16 }}>
          {config.isError ? (
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">{copy.keepers.staleWarning}</span>
            </div>
          ) : null}
          <label className="cluster" style={{ alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={cfg.enabled}
              disabled={busy || !walletReady}
              onChange={(e) =>
                void run(async () => {
                  await write('setKeeperAccess', [e.target.checked]);
                }, e.target.checked ? copy.keepers.enabledOn : copy.keepers.enabledOff)
              }
            />
            <span>{copy.keepers.masterLabel}</span>
          </label>

          {cfg.keepers.length === 0 ? <p className="muted">{copy.keepers.none}</p> : null}
          {cfg.keepers.map((entry) => {
            const bits = entry.actions;
            return (
              <div key={entry.keeper.toLowerCase()} className="card" style={{ padding: 12 }}>
                <div className="spread">
                  <strong>{shortAddress(entry.keeper)}</strong>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || !walletReady}
                    onClick={() =>
                      void run(async () => {
                        await write('revokeKeeper', [entry.keeper]);
                      }, copy.keepers.revoked)
                    }
                  >
                    {copy.keepers.revoke}
                  </button>
                </div>
                {bits === null ? (
                  <p className="muted" style={{ marginTop: 8 }}>
                    {copy.keepers.maskUnreadable}
                  </p>
                ) : (
                  <>
                    {(bits & RETIRED_ACTIONS_MASK) !== 0 ? (
                      <p className="muted" style={{ marginTop: 8 }} data-testid="keeper-retired-bits">
                        {copy.keepers.retiredBitsNote}
                      </p>
                    ) : null}
                    {(bits & ~RETIRED_ACTIONS_MASK) !== 0 ? (
                      <p className="muted" style={{ marginTop: 8 }}>
                        {copy.keepers.extraBitsNote}
                      </p>
                    ) : null}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {done ? (
        <div className="banner banner-info" role="status" style={{ marginTop: 12 }}>
          <span className="banner-body">{done}</span>
        </div>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginTop: 12 }}>
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </section>
  );
}
