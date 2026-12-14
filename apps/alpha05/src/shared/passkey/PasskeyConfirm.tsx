import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { setConfirmer } from '../../chain/passkey/confirm';
import { useCopy } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import type { Pending } from './PasskeyConfirmDialog';

/** Loaded on the first passkey step, not with the first screen (#4443). If
 *  it cannot load, the step is declined and the reader is told why: the
 *  passkey never signs what it has not shown. */
const ConfirmDialog = lazy(() => import('./PasskeyConfirmDialog').catch(() => ({ default: DialogUnavailable })));

let nextId = 0;

/**
 * #4203 (C5) — what the passkey would sign, shown before its prompt opens.
 * Mounted once in the shell; while it is not mounted, the passkey account
 * signs nothing (`confirm.ts`). One request at a time: a second waits behind
 * the first.
 *
 * - An operation: each call decoded, the most it can cost, when it expires,
 *   and whether a second signer follows or an ordinary wallet must send it.
 * - A message: its text or typed data, in full.
 * - A signed operation no relay sent: the transaction any ordinary wallet can
 *   send, with its data to copy.
 */
export function PasskeyConfirm() {
  const [pending, setPending] = useState<Pending | null>(null);
  const queue = useRef<Pending[]>([]);

  useEffect(() => {
    const enqueue = (p: Omit<Pending, 'id'>) => {
      queue.current.push({ ...p, id: nextId++ } as Pending);
      setPending((cur) => cur ?? queue.current[0] ?? null);
    };
    return setConfirmer({
      operation: (req) => new Promise((done) => enqueue({ kind: 'operation', req, done })),
      message: (req) => new Promise((done) => enqueue({ kind: 'message', req, done })),
      selfSend: (req) => new Promise((done) => enqueue({ kind: 'self-send', req, done: () => done() })),
    });
  }, []);

  const finish = (answer: boolean) => {
    const p = queue.current.shift();
    if (p?.kind === 'self-send') p.done();
    else p?.done(answer);
    setPending(queue.current[0] ?? null);
  };

  if (pending === null) return null;
  return (
    <Suspense fallback={null}>
      <ConfirmDialog key={pending.id} pending={pending} finish={finish} />
    </Suspense>
  );
}


function DialogUnavailable({ finish }: { pending: Pending; finish: (ok: boolean) => void }) {
  const { text } = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (el && typeof el.showModal === 'function' && !el.open) el.showModal();
  }, []);
  const decline = () => {
    dialog.current?.close();
    finish(false);
  };
  return (
    <dialog ref={dialog} className="terms-prompt" aria-label={text('passkey.confirmUnavailable')} data-testid="passkey-confirm-unavailable" onCancel={decline}>
      <Notice tone="danger" tier="A">
        {text('passkey.confirmUnavailable')}
      </Notice>
      <p className="actions">
        <button type="button" className="btn" onClick={decline}>
          {text('passkey.decline')}
        </button>
      </p>
    </dialog>
  );
}
