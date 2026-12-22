import { WhyLink } from '../../shared/help/WhyLink';
import { SettingsTopic } from './SettingsTopic';
import { useEffect, useState } from 'react';
import type { PublicClient } from 'viem';
import { useAccount, useConfig, useDisconnect } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import { getSupportedChain } from '../../chain/chains';
import { readAddedOwner, type ChainOwner } from '../../shared/passkey/ownerChange';
import { bundlerRoutes } from '../../chain/passkey/bundler';
import { passkeyRpId } from '../../chain/passkey/credential';
import { PASSKEY_CONNECTOR_ID } from '../../chain/passkey/id';
import { planOf, readRecord, writeRecord } from '../../chain/passkey/store';
import { isMainnetChain, rpcProxyOrigin } from '../../chain/endpoints';
import { useCopy } from '../../shared/copy/useCopy';
import { WEAK_POINTS } from '../../shared/passkey/PasskeyDialog';
import { AddOwner } from '../../shared/passkey/AddOwner';

/**
 * #4203 — Settings for a passkey account: its signers, the relays in use on
 * this network (or that there are none), the weak points again, and the way
 * out. Shown only while the passkey account is the connected one.
 */
export function PasskeySettings() {
  const { text, format } = useCopy();
  const { connector, chainId } = useAccount();
  const { disconnect } = useDisconnect();
  const config = useConfig();
  const record = readRecord();
  // Who can move funds on this network, read from the chain: a record that
  // names no added owner is not proof that none was added (another device
  // may have), so the statement waits for the chain and says when it cannot.
  const account = record?.account;
  const key = `${chainId ?? ''}:${account ?? ''}`;
  const [read, setRead] = useState<{ key: string; value: ChainOwner } | null>(null);
  const onChain: ChainOwner | 'checking' = read?.key === key ? read.value : 'checking';
  useEffect(() => {
    const r = readRecord();
    const ch = getSupportedChain(chainId);
    if (r === null || ch === null) return;
    let live = true;
    const c = getPublicClient(config, { chainId: ch.chainId }) as PublicClient | undefined;
    const unreadable: ChainOwner = { kind: 'refused', why: 'unreadable' };
    (c ? readAddedOwner(c, { account: r.account, plan: planOf(r), diamond: ch.diamondAddress }) : Promise.resolve(unreadable)).then(
      (value) => live && setRead({ key, value }),
      () => live && setRead({ key, value: unreadable }),
    );
    return () => {
      live = false;
    };
  }, [config, chainId, key]);
  if (connector?.id !== PASSKEY_CONNECTOR_ID || record === null || chainId === undefined) return null;
  const routes = bundlerRoutes(chainId, import.meta.env.VITE_PASSKEY_BUNDLERS, rpcProxyOrigin(import.meta.env), isMainnetChain(chainId));
  // The signers as the chain has them; the added owner is never taken from
  // this device's record alone.
  const added = onChain !== 'checking' && onChain.kind === 'found' ? onChain.added : null;
  const signers = [text('passkey.settingsPasskey'), ...(record.second ? [record.second] : []), ...(added ? [format('passkey.settingsAdded', { owner: added.owner, threshold: String(added.threshold) })] : [])].join(', ');
  return (
    <section className="settings-row" aria-labelledby="settings-passkey" data-testid="settings-passkey">
      <header className="settings-card-heading">
        <h3 id="settings-passkey" tabIndex={-1}><SettingsTopic icon="passkeys">{text('passkey.settingsTitle')}</SettingsTopic></h3>
        <WhyLink summaryKey="passkey.settingsTitle" detailKey="passkey.settingsWhy" contextId="settings-passkey" />
      </header>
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
        {onChain === 'checking'
          ? text('passkey.settingsChecking')
          : onChain.kind === 'none'
            ? text('passkey.settingsPasskeyNeeded')
            : onChain.kind === 'found'
              ? onChain.added.threshold === 1n
                ? format('passkey.settingsAddedAlone', { owner: onChain.added.owner })
                : format('passkey.settingsAddedTogether', { owner: onChain.added.owner })
              : format('passkey.settingsUnknown', { why: onChain.why })}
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
