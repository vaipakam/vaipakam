import { useEffect, useRef, useState } from 'react';
import { formatEther } from 'viem';
import { getSupportedChain } from '../../chain/chains';
import { type ConfirmRequest, type MessageRequest, type SelfSendRequest } from '../../chain/passkey/confirm';
import { useCopy } from '../copy/useCopy';
import { formatUtc } from '../ui/format';
import { Notice } from '../ui/Notice';
import { describeCall } from './describeCall';

export type Pending = { id: number } & (
  | { kind: 'operation'; req: ConfirmRequest; done: (ok: boolean) => void }
  | { kind: 'message'; req: MessageRequest; done: (ok: boolean) => void }
  | { kind: 'self-send'; req: SelfSendRequest; done: () => void }
);

/**
 * The confirmation itself, kept out of the first screen's scripts (#4443):
 * it decodes each call against the whole Diamond ABI, so it loads only when
 * a passkey step is waiting for an answer. `PasskeyConfirm` holds the queue.
 */
export default function ConfirmDialog({ pending, finish }: { pending: Pending; finish: (ok: boolean) => void }) {
  const { text, format } = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const el = dialog.current;
    if (el && typeof el.showModal === 'function' && !el.open) el.showModal();
  }, []);
  const chainId = pending.kind === 'operation' ? pending.req.draft.chainId : pending.req.chainId;
  const chain = getSupportedChain(chainId);
  const coin = chain?.nativeGasSymbol ?? 'ETH';
  const answer = (ok: boolean) => {
    dialog.current?.close();
    finish(ok);
  };

  return (
    <dialog ref={dialog} className="terms-prompt" aria-labelledby="passkey-confirm-title" data-testid="passkey-confirm" onCancel={() => answer(false)}>
      {pending.kind === 'operation' && (
        <>
          <h2 id="passkey-confirm-title">{text('passkey.confirmTitle')}</h2>
          <ol className="passkey-calls" data-testid="passkey-confirm-calls">
            {pending.req.draft.calls.map((c, i) => {
              const d = describeCall(c);
              return (
                <li key={i}>
                  <p className="tier-b">{format('passkey.confirmCall', { to: d.to, value: formatEther(d.value), coin })}</p>
                  <p className="tier-b passkey-data">{d.decoded ?? format('passkey.confirmData', { data: d.data })}</p>
                </li>
              );
            })}
          </ol>
          <p className="tier-a" data-testid="passkey-confirm-cost">
            {format('passkey.confirmCost', { amount: formatEther(pending.req.draft.maxCost), coin })}
          </p>
          <p className="tier-b">{format('passkey.confirmExpiry', { time: formatUtc(pending.req.draft.validity.validUntil) })}</p>
          {pending.req.second !== null && <p className="tier-b">{text('passkey.confirmSecond')}</p>}
          <UnreadDelegation wallets={pending.req.unreadDelegation} chain={chain?.name ?? `chain ${chainId}`} />
          {!pending.req.relayAvailable && (
            <Notice tone="info" tier="A">
              {text('passkey.confirmNoRelay')}
            </Notice>
          )}
          <p className="actions">
            <button type="button" className="btn btn-primary" onClick={() => answer(true)} data-testid="passkey-confirm-approve">
              {text('passkey.approve')}
            </button>
            <button type="button" className="btn" onClick={() => answer(false)}>
              {text('passkey.decline')}
            </button>
          </p>
        </>
      )}
      {pending.kind === 'message' && (
        <>
          <h2 id="passkey-confirm-title">{text('passkey.messageTitle')}</h2>
          <pre className="passkey-message" data-testid="passkey-confirm-message">
            {pending.req.preview}
          </pre>
          <UnreadDelegation wallets={pending.req.unreadDelegation} chain={chain?.name ?? `chain ${chainId}`} />
          <p className="actions">
            <button type="button" className="btn btn-primary" onClick={() => answer(true)} data-testid="passkey-confirm-approve">
              {text('passkey.approve')}
            </button>
            <button type="button" className="btn" onClick={() => answer(false)}>
              {text('passkey.decline')}
            </button>
          </p>
        </>
      )}
      {pending.kind === 'self-send' && (
        <>
          <h2 id="passkey-confirm-title">{text('passkey.selfSendTitle')}</h2>
          <p className="tier-a">{format('passkey.selfSendLead', { chain: chain?.name ?? `chain ${chainId}` })}</p>
          <p className="tier-b">{text('passkey.selfSendTo')}</p>
          <p className="passkey-data mono" data-testid="passkey-self-send-to">
            {pending.req.to}
          </p>
          <textarea className="passkey-data" readOnly rows={4} value={pending.req.data} aria-label={text('passkey.copyData')} data-testid="passkey-self-send-data" />
          <p className="actions">
            <button
              type="button"
              className="btn"
              data-testid="passkey-self-send-copy"
              onClick={() => {
                void navigator.clipboard?.writeText(pending.req.data).then(() => setCopied(true), () => setCopied(false));
              }}
            >
              {text('passkey.copyData')}
            </button>
            <button
              type="button"
              className="btn"
              data-testid="passkey-self-send-copy-to"
              onClick={() => {
                void navigator.clipboard?.writeText(pending.req.to).then(() => setCopied(true), () => setCopied(false));
              }}
            >
              {text('passkey.copyTo')}
            </button>
            {copied && <span role="status">{text('passkey.copied')}</span>}
            <button type="button" className="btn btn-primary" onClick={() => answer(true)} data-testid="passkey-self-send-done">
              {text('passkey.selfSendDone')}
            </button>
          </p>
        </>
      )}
    </dialog>
  );
}

/** #3434: a wallet in this step whose delegation could not be read. The step
 *  is not stopped for it, so the confirmation says it, before the passkey. */
function UnreadDelegation({ wallets, chain }: { wallets: readonly string[]; chain: string }) {
  const { format } = useCopy();
  if (wallets.length === 0) return null;
  return (
    <Notice tone="warn" tier="A">
      {wallets.map((w) => (
        <p key={w} data-testid="passkey-confirm-delegation-unread">
          {format('passkey.confirmDelegationUnread', { wallet: w, chain })}
        </p>
      ))}
    </Notice>
  );
}
