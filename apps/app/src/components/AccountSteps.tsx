/**
 * The pieces the Vault protection page and the page that recovers an account
 * both show: one component each, so the two pages cannot differ on them.
 */
import { useState } from 'react';
import { isAddress } from 'viem';
import { replacementArgs } from '@vaipakam/lib/protectedAccountView';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { formatDateTime, formatExactSpan } from '../lib/format';
import {
  hasReplacement,
  isManager,
  isSignerOf,
  replacementStage,
  type ProtectedAccountSnapshot,
} from '../data/protectedAccount';

export function Feedback({ error, done }: { error: string | null; done: boolean }) {
  if (error) {
    return (
      <div className="banner banner-danger" role="alert">
        <span className="banner-body">{error}</span>
      </div>
    );
  }
  if (done) {
    return (
      <p className="muted" role="status">
        {copy.protection.done}
      </p>
    );
  }
  return null;
}

/** A single-address input with its own validation. */
export function AddressAction({
  placeholder,
  label,
  disabled,
  onSubmit,
}: {
  placeholder: string;
  label: string;
  disabled: boolean;
  onSubmit: (a: `0x${string}`) => void;
}) {
  const [value, setValue] = useState('');
  const valid = isAddress(value.trim());
  return (
    <form
      className="cluster"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSubmit(value.trim() as `0x${string}`);
      }}
    >
      <input
        className="input"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => setValue(e.target.value)}
        aria-invalid={value !== '' && !valid}
      />
      <button type="submit" className="btn btn-secondary" disabled={disabled || !valid}>
        {label}
      </button>
      {value !== '' && !valid ? <span className="muted">{copy.protection.invalidAddress}</span> : null}
    </form>
  );
}

/**
 * The emergency lock. `over`: a signer locks over a lock held by the owner's
 * wallet. `byOwner` words the button for the account's own wallet.
 */
export function LockCard({
  over,
  byOwner,
  busy,
  onLock,
  children,
}: {
  over: boolean;
  byOwner: boolean;
  busy: boolean;
  onLock: () => void;
  /** Said between the explanation and the button. */
  children?: React.ReactNode;
}) {
  const p = copy.protection;
  return (
    <section className="card">
      <h2 className="card-title">{p.lockTitle}</h2>
      <p>{over ? p.lockOverBody : p.lockBody}</p>
      {children}
      <button type="button" className="btn btn-danger" disabled={busy} onClick={onLock}>
        {byOwner ? p.lockNow : p.lockAccount}
      </button>
    </section>
  );
}

/**
 * The move of an account to a new wallet: where the proposal stands, and the
 * step the connected wallet may take in it. A signer proposes and a majority
 * approves; the manager may propose too; the new wallet completes it with its
 * own key, which also shows that somebody holds that key.
 */
export function ReplacementCard({
  account,
  snap,
  now,
  busy,
  act,
  children,
}: {
  account: `0x${string}`;
  snap: ProtectedAccountSnapshot;
  now: bigint;
  busy: boolean;
  /** Sends one of the vault's protection calls. */
  act: (fn: string, args?: readonly unknown[]) => void;
  /** Said between the title and the proposal. */
  children?: React.ReactNode;
}) {
  const p = copy.protection;
  const { address } = useActiveChain();
  const record = snap.record!;
  const repl = snap.replacement;
  const open = hasReplacement(repl);
  const stage = repl && open ? replacementStage(repl, record, account, snap.signers, now) : null;
  const signer = isSignerOf(snap, address);
  const manager = isManager(account, record, address);
  // The one rule for stopping or redirecting a replacement: a signer always
  // may; the manager may unless a signer holds a lock on the account.
  const held = manager && !signer && record.locked && isSignerOf(snap, record.lockedBy);
  const mayRedirect = signer || (manager && !held);
  // A move is not completed until a pause ends.
  const paused = snap.paused === true;
  const nominee = Boolean(repl && address && repl.nominee.toLowerCase() === address.toLowerCase());
  const at = (t: bigint) => (t > 0n ? formatDateTime(Number(t)) : p.unknownWhen);
  return (
    <section className="card" data-testid="replacement">
      <h2 className="card-title">{p.replacementTitle}</h2>
      {children}
      {repl === null ? (
        // The account record read but the proposal did not: a live takeover
        // proposal may exist, so this is stated as unknown, never as "no move
        // proposed".
        <p className="banner banner-warn">{p.replacementUnknown}</p>
      ) : !open ? (
        <p className="muted">{p.replacementNone}</p>
      ) : (
        <>
          {/* In full: a signer approves this very wallet. */}
          <p style={{ overflowWrap: 'anywhere' }}>{p.replacementLine(repl.nominee, repl.approvals, repl.threshold)}</p>
          {stage === 'scheduled' || stage === 'due' ? <p>{p.replacementReady(at(repl.readyAt), at(repl.lapsesAt))}</p> : null}
          {stage === 'lapsed' ? <p className="banner banner-warn">{p.replacementLapsed}</p> : null}
          {stage === 'quorumLost' ? <p className="banner banner-warn">{p.replacementQuorumLost}</p> : null}
          {stage === 'nomineeIsSigner' ? <p className="banner banner-warn">{p.replacementNomineeIsSigner}</p> : null}
          {stage === null ? <p className="banner banner-warn">{p.replacementStageUnknown}</p> : null}
          {signer ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => act('replacement', replacementArgs('approve', repl.nominee))}
            >
              {p.approveReplacement}
            </button>
          ) : null}
          {held ? (
            <p className="muted" role="status">
              {p.signerLockHoldsMove}
            </p>
          ) : null}
          {mayRedirect ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => act('replacement', replacementArgs('cancel', repl.nominee))}
            >
              {p.cancel}
            </button>
          ) : null}
          {stage === 'due' && nominee ? (
            <>
              <p className="muted">{p.replacementAfterNote(formatExactSpan(record.delaySeconds))}</p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || paused}
                onClick={() => act('completeReplacement')}
              >
                {p.finalizeReplacement}
              </button>
            </>
          ) : null}
          {(stage === 'due' || stage === 'scheduled') && !nominee ? (
            <p style={{ overflowWrap: 'anywhere' }}>{p.replacementByNominee(repl.nominee)}</p>
          ) : null}
        </>
      )}
      {mayRedirect && repl !== null && !open ? (
        <AddressAction
          placeholder={p.nomineePlaceholder}
          label={p.proposeReplacement}
          disabled={busy}
          onSubmit={(a) => act('replacement', replacementArgs('propose', a))}
        />
      ) : null}
    </section>
  );
}
