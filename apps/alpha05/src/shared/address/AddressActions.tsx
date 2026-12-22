import { useState } from 'react';
import { useCopy } from '../copy/useCopy';
import { shortAddress } from '../ui/format';
import { addressParts } from './lookalike';
import './addressActions.css';

export function AddressActions({ address, explorer, token = false, full = false, emphasize = false, testId }: {
  address: `0x${string}`;
  explorer?: string;
  token?: boolean;
  full?: boolean;
  emphasize?: boolean;
  testId?: string;
}) {
  const { text } = useCopy();
  const [result, setResult] = useState<{ address: string; copied: boolean } | null>(null);
  const status = result?.address === address ? result : null;
  const label = full || status?.copied === false ? address : shortAddress(address);
  const parts = emphasize ? addressParts(address) : null;
  const value = (
    <code className={emphasize ? 'full-address' : undefined} data-testid={testId} title={address}>
      {parts ? <><strong>{parts.head}</strong>{parts.middle}<strong>{parts.tail}</strong></> : label}
    </code>
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setResult({ address, copied: true });
    } catch {
      setResult({ address, copied: false });
    }
  };

  return (
    <span className="address-actions">
      {explorer ? (
        <a className="address-value" href={`${explorer}/${token ? 'token' : 'address'}/${address}`} target="_blank" rel="noreferrer" title={address}>
          {value}
          {' '}
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 4h6v6M12 4l-8 8" />
          </svg>
        </a>
      ) : <span className="address-value">{value}</span>}
      <button className="address-copy" type="button" title={text('wallet.copy')} aria-label={text('wallet.copy')} onClick={() => void copy()}>
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="7" y="7" width="10" height="10" rx="2" />
          <path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
        </svg>
      </button>
      {status && <span className="tier-b address-status" role="status">{text(status.copied ? 'wallet.copied' : 'wallet.copyFailed')}</span>}
    </span>
  );
}
