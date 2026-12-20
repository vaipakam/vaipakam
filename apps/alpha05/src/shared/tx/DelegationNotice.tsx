/**
 * #3434 — the wallet notice for an EIP-7702 delegation. While the connected
 * key wallet is delegated to a contract its owner has not confirmed in this
 * browser, a tier-A danger notice names the delegate, says what it can do
 * and that the app signs nothing until it is confirmed, and offers "I set
 * this delegation". A wallet provider's own smart account delegate
 * (`chain/knownDelegators.ts`) is named calmly and confirmed once with a
 * plain button, and a confirmed delegate is named in the wallet menu; an
 * unreadable code is said to be unread. The read refreshes on the
 * own-state interval, so a delegation set while the page is open shows.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { useChainRead } from '../reads/chainRead';
import { AddressActions } from '../address/AddressActions';
import { WhyLink } from '../help/WhyLink';
import { Notice } from '../ui/Notice';
import { confirmDelegate, onDelegationConfirmed, onDelegationRead, readDelegation, type DelegationState } from './delegation';

type Hex = `0x${string}`;

/** Both surfaces observe the same wallet/network query and signing checks.
 * Mount per identity so a previous wallet's last read cannot carry over. */
export function useDelegation(account: Hex, chain: SupportedChain) {
  const read = useChainRead(['delegation', account.toLowerCase()], (c) => readDelegation((a) => c.getCode(a), chain.chainId, account), { chain });
  const refetch = useRef(read.refetch);
  useEffect(() => {
    refetch.current = read.refetch;
  });
  useEffect(() => onDelegationConfirmed(() => refetch.current()), []);
  // The latest read of this wallet on this network, wherever it was made: a
  // check before a signature that could not read the code is stated now,
  // not at the next refresh. Mounted per wallet and network (`key`).
  const [latest, setLatest] = useState<DelegationState | null>(null);
  useEffect(
    () =>
      onDelegationRead((id, a, state) => {
        if (id === chain.chainId && a.toLowerCase() === account.toLowerCase()) setLatest(state);
      }),
    [chain.chainId, account],
  );
  // A failed read is said as unread, never as no delegation; nothing shows
  // while the first read is out.
  return latest ?? (read.state === 'failed' ? { kind: 'unread' as const } : (read.data ?? undefined));
}

export function DelegationNotice({ account, chain, noticeHost, onConfirm, children }: {
  account: Hex;
  chain: SupportedChain;
  noticeHost: HTMLDivElement | null;
  onConfirm: () => void;
  children: (details: ReactNode) => ReactNode;
}) {
  const s = useDelegation(account, chain);
  const render = (details: ReactNode, warning?: ReactNode) => <>{children(details)}{noticeHost && warning && createPortal(warning, noticeHost)}</>;
  if (s === undefined || s.kind === 'none') return render(null);
  if (s.kind === 'unread' || s.kind === 'unknown' || (s.kind === 'wallet' && !s.confirmed)) {
    return render(null, <DelegationReview account={account} chain={chain} state={s} onConfirm={onConfirm} />);
  }
  const wallet = s.kind === 'wallet';
  return render(
    <div className="wallet-delegation" data-testid="delegation-confirmed" data-delegate={s.delegate}>
      <WhyLink
        summaryKey={wallet ? 'delegation.walletLabel' : 'delegation.confirmed'}
        detailKey={wallet ? 'delegation.walletDetails' : 'delegation.confirmedDetails'}
        vars={{ delegate: s.delegate, chain: chain.name, ...(wallet ? { provider: s.provider } : {}) }}
      />
      <AddressActions address={s.delegate} explorer={chain.blockExplorer} />
    </div>,
  );
}

export function DelegationReview({ account, chain, state: s, onConfirm }: {
  account: Hex;
  chain: SupportedChain;
  state: Extract<DelegationState, { kind: 'wallet' | 'unknown' | 'unread' }>;
  onConfirm?: () => void;
}) {
  const { text, format } = useCopy();
  const [failed, setFailed] = useState<string | null>(null);
  if (s.kind === 'unread') {
    return (
      <div className="delegation-warning" data-testid="delegation-unread">
        <Notice tone="warn" tier="A">{format('delegation.unread', { chain: chain.name })}</Notice>
      </div>
    );
  }
  const confirm = () => {
    setFailed(null);
    try {
      confirmDelegate(chain.chainId, account, s.delegate);
      onConfirm?.();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
  };
  if (s.kind === 'wallet') {
    // A wallet provider's own smart account: named calmly, confirmed once.
    return (
      <div className="delegation-warning delegation-review" data-testid="delegation-wallet" data-delegate={s.delegate}>
        <Notice tone="info" tier="A">
          <div className="delegation-review-content">
            <WhyLink summaryKey="delegation.walletLabel" detailKey="delegation.walletWhy" vars={{ provider: s.provider, delegate: s.delegate, chain: chain.name }} />
            <p>{format('delegation.walletGate', { provider: s.provider })}</p>
            <div className="stamp-row">
              <span>{format('delegation.walletContract', { chain: chain.name })}</span>
              <AddressActions address={s.delegate} explorer={chain.blockExplorer} />
            </div>
            {failed !== null && <p role="alert">{format('delegation.confirmFailed', { reason: failed })}</p>}
          </div>
          <button type="button" className="btn btn-primary" data-testid="delegation-confirm" onClick={confirm}>
            {text('delegation.walletConfirm')}
          </button>
        </Notice>
      </div>
    );
  }
  return (
    <div className="delegation-warning delegation-review" data-testid="delegation-unknown" data-delegate={s.delegate}>
      <Notice tone="danger" tier="A">
        <WhyLink summaryKey="delegation.unknown" detailKey="delegation.why" vars={{ delegate: s.delegate, chain: chain.name }} />
        {s.confirmed !== null && <p className="tier-a">{format('delegation.changed', { before: s.confirmed, delegate: s.delegate })}</p>}
        <p className="tier-a">{text('delegation.gate')}</p>
        <button type="button" className="btn" data-testid="delegation-confirm" onClick={confirm}>
          {text('delegation.confirm')}
        </button>
        {failed !== null && <p className="tier-a">{format('delegation.confirmFailed', { reason: failed })}</p>}
      </Notice>
    </div>
  );
}
