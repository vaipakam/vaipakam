import { useAccount, useDisconnect } from 'wagmi';
import { bundlerRoutes } from '../../chain/passkey/bundler';
import { passkeyRpId } from '../../chain/passkey/credential';
import { PASSKEY_CONNECTOR_ID } from '../../chain/passkey/id';
import { readRecord, writeRecord } from '../../chain/passkey/store';
import { isMainnetChain, rpcProxyOrigin } from '../../chain/endpoints';
import { useCopy } from '../../shared/copy/useCopy';
import { WEAK_POINTS } from '../../shared/passkey/PasskeyDialog';
import { AddOwner } from '../../shared/passkey/AddOwner';
import { addedOn } from '../../chain/passkey/store';

/**
 * #4203 — Settings for a passkey account: its signers, the relays in use on
 * this network (or that there are none), the weak points again, and the way
 * out. Shown only while the passkey account is the connected one.
 */
export function PasskeySettings() {
  const { text, format } = useCopy();
  const { connector, chainId } = useAccount();
  const { disconnect } = useDisconnect();
  const record = readRecord();
  if (connector?.id !== PASSKEY_CONNECTOR_ID || record === null || chainId === undefined) return null;
  const routes = bundlerRoutes(chainId, import.meta.env.VITE_PASSKEY_BUNDLERS, rpcProxyOrigin(import.meta.env), isMainnetChain(chainId));
  const added = addedOn(record, chainId);
  const signers = [text('passkey.settingsPasskey'), ...(record.second ? [record.second] : []), ...(added ? [format('passkey.settingsAdded', { owner: added.owner, threshold: String(added.threshold) })] : [])].join(', ');
  return (
    <section className="home-section" aria-labelledby="settings-passkey" data-testid="settings-passkey">
      <h2 id="settings-passkey">{text('passkey.settingsTitle')}</h2>
      <p className="tier-b">{format('passkey.settingsSigners', { signers })}</p>
      {added !== null && <p className="tier-a" data-testid="settings-passkey-added-device">{text('passkey.settingsAddedThisDevice')}</p>}
      {routes.length > 0 ? (
        <p className="tier-b">{format('passkey.settingsRelay', { relays: routes.map((r) => r.label).join(', ') })}</p>
      ) : (
        <p className="tier-a">{text('passkey.settingsNoRelay')}</p>
      )}
      <AddOwner />
      <h3>{text('passkey.weakTitle')}</h3>
      <ul className="consequences tier-a">
        {WEAK_POINTS.map((k) => (
          <li key={k}>{k === 'passkey.weakDomain' ? format(k, { host: passkeyRpId() }) : text(k)}</li>
        ))}
      </ul>
      <p className="tier-a">{text('passkey.settingsWayOut')}</p>
      <p className="tier-a" data-testid="settings-passkey-alone">
        {added !== null && added.threshold === 1n ? format('passkey.settingsAddedAlone', { owner: added.owner }) : text('passkey.settingsPasskeyNeeded')}
      </p>
      <p className="actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            disconnect();
            writeRecord(null);
          }}
        >
          {text('passkey.forget')}
        </button>
      </p>
    </section>
  );
}
