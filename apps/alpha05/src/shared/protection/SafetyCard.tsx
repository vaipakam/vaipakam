import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { isAddress, getAddress } from 'viem';
import { useMode } from '../../app/ModeContext';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { useOwnRead } from '../reads/useOwnRead';
import { copyText } from '../address/AddressBook';
import { SectionHeading } from '../ui/SectionHeading';
import { FormField } from '../ui/FormField';
import { Notice } from '../ui/Notice';
import { OwnStamp } from '../ui/OwnStamp';
import { formatSpan, formatUtc, shortAddress } from '../ui/format';
import { useNow } from '../ui/useNow';
import { PayoutQueue } from './PayoutQueue';
import { usePasskeyRecoveryRefusal } from '../passkey/usePasskeyRecoveryRefusal';
import { answerFits, hasRecovery, parseRecoveryProof, recoveryAddressProblem, recoveryRequestLink } from './recovery';
import { changeState, changeText, pendingChanges, readSafetyFacts, safetyClock, type PendingChange, type SafetyAction, type SafetyDraft, type SafetyFacts, type SafetyMode } from './safety';
import { SafetyActionFlow, useSafetyHeld } from './SafetyAction';

const DAY = 86_400;

/**
 * ACC-36 (Basic face) — the Vault page's safety card: whether the account
 * runs protected mode, its delay, whether it is locked and by whom (a vault
 * can be locked with protected mode on or off), what waits in its payout queue, and every change still pending, read at one
 * block; with the safety actions Basic mode offers (turn it on, lock now,
 * ask to unlock, apply a change that has waited, each on its own). A Diamond without the
 * feature says "unavailable", never "off"; an unread mode offers no control.
 * The full Protection page (destinations, signers, replacement) is Advanced
 * and comes later; the card says so.
 */
export function SafetyCard({ own, chain }: { own: OwnStateClient; chain: SupportedChain }) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress;
  const wallet = own.account;
  const facts = useOwnRead(['safety', diamond, wallet], (c) => readSafetyFacts(c, diamond, wallet), { perBlock: true });
  const held = useSafetyHeld();
  const [choosing, setChoosing] = useState(false);
  const nowMs = useNow(1000);
  const f = facts.data;
  const m = f?.mode;

  // #3246 part 2 — an answer link from the recovery wallet (`rp_*`) opens
  // its review here, once per answer, when it belongs to this wallet, this
  // network and this vault; any other answer is said not to fit.
  const [params] = useSearchParams();
  const answered = params.has('rp_sig');
  const answer = answered ? parseRecoveryProof(params) : null;
  // #4203 (C11), #4223: a passkey account refuses a recovery address its
  // passkey controls or one already an owner of the account.
  const answerControlled = usePasskeyRecoveryRefusal(answer?.recovery ?? null);
  const answerFitsHere =
    answer !== null && f !== null && f !== undefined && answerFits(answer, chain.chainId, diamond, wallet, f.vault) && !answerControlled.checking && answerControlled.refusal === null;
  const openedAnswer = useRef<string | null>(null);
  useEffect(() => {
    if (!answerFitsHere || answer === null || held.choice !== null || openedAnswer.current === answer.sig) return;
    openedAnswer.current = answer.sig;
    held.open({ action: 'recovery', draft: null, proof: answer });
    // Opened once per answer; the held choice carries it from here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answerFitsHere, answer?.sig]);

  const open = (action: SafetyAction, draft: SafetyDraft | null = null) => {
    setChoosing(false);
    held.open({ action, draft });
  };
  const close = () => {
    held.open(null);
    facts.refetch();
  };

  const body = (() => {
    if (f === null || f === undefined) {
      return facts.state === 'failed' ? (
        <p className="tier-a" data-testid="vault-safety-unread">
          {format('safety.cardUnread', { reason: facts.error ?? '' })}
        </p>
      ) : (
        <p className="tier-b">{text('flow.reading')}</p>
      );
    }
    if (m === 'absent')
      return (
        <p className="tier-a" data-testid="vault-safety-unavailable">
          {text('safety.cardUnavailable')}
        </p>
      );
    if (m === null || m === undefined)
      return (
        <p className="tier-a" data-testid="vault-safety-unread">
          {text('safety.cardModeUnread')}
        </p>
      );
    if (m.retired)
      return (
        <p className="tier-a" data-testid="vault-safety-retired">
          {format('safety.cardRetired', { address: shortAddress(m.controller) })}
        </p>
      );
    const now = safetyClock(f, nowMs);
    return (
      <>
        <SafetyState
          mode={m}
          now={now}
          openRows={f.openRows}
          wallet={wallet}
          hasVault={f.vault !== null}
          busy={held.choice !== null}
          choosing={choosing}
          recoveryReady={f.recovery !== null && hasRecovery(f.recovery)}
          onChoose={() => setChoosing(true)}
          onAction={open}
          onApply={(change) => held.open({ action: 'apply', draft: null, change })}
        />
        {f.platformWaits === true && held.choice === null && (
          <div data-testid="vault-safety-platform">
            <p className="tier-a">{text(m.locked ? 'safety.platformWaitsLocked' : 'safety.platformWaits')}</p>
            <div className="row-actions">
              <button type="button" className="btn" onClick={() => open('platform')} data-testid="vault-safety-platform-apply">
                {text('safety.platformApply')}
              </button>
            </div>
          </div>
        )}
        <RecoverySection facts={f} chainId={chain.chainId} diamond={diamond} enabled={m.enabled} busy={held.choice !== null} onCancel={() => open('recoveryCancel')} />
      </>
    );
  })();

  return (
    <section className="home-section portfolio-panel" aria-labelledby="vault-safety" data-testid="vault-safety">
      <SectionHeading id="vault-safety">{text('safety.cardTitle')}</SectionHeading>
      {answered && (answer === null || (f && !answerFitsHere && !answerControlled.checking)) && (
        <Notice tone="warn" tier="A">
          <span data-testid="recovery-answer-unfit">
            {text(
              answer === null
                ? 'recovery.proofBad'
                : answerControlled.refusal === 'is-owner'
                  ? 'recovery.proofIsOwner'
                  : answerControlled.refusal !== null
                    ? 'recovery.proofControlled'
                  : f?.vault === null
                    ? 'recovery.proofNoVault'
                    : 'recovery.proofOther',
            )}
          </span>
        </Notice>
      )}
      {body}
      {choosing && held.choice === null && f && m && m !== 'absent' && !m.enabled && (
        <TurnOnForm bounds={f.bounds} onCancel={() => setChoosing(false)} onChosen={(d) => open('enable', d)} />
      )}
      {held.choice !== null && <SafetyActionFlow own={own} chain={chain} choice={held.choice} onClose={close} />}
      <OwnStamp reads={[facts]} />
      <p className="tier-b" data-testid="vault-safety-more">
        <Link to="/protection">{text('safety.cardMore')}</Link>
      </p>
      <WhyLink summaryKey="safety.whySummary" detailKey="safety.why" />
      {f && m && m !== 'absent' && (m.enabled || (f.openRows ?? 0) > 0) && (
        <div data-testid="vault-safety-queue">
          <h3>{text('safety.queueTitle')}</h3>
          <PayoutQueue own={own} chain={chain} />
        </div>
      )}
    </section>
  );
}

interface StateProps {
  mode: SafetyMode;
  now: number | null;
  openRows: number | null;
  wallet: `0x${string}`;
  /** Whether the account has a vault: without one nothing can be locked. */
  hasVault: boolean;
  busy: boolean;
  choosing: boolean;
  /** Whether a recovery address is set or pending: switching on needs one. */
  recoveryReady: boolean;
  onChoose: () => void;
  onAction: (a: SafetyAction) => void;
  onApply: (change: PendingChange) => void;
}

/** What the account's mode is, in words, and the actions it allows now. */
function SafetyState({ mode: m, now, openRows, wallet, hasVault, busy, choosing, recoveryReady, onChoose, onAction, onApply }: StateProps) {
  const { text, format } = useCopy();
  const lockText = m.locked
    ? format('safety.stateLocked', { at: formatUtc(m.lockedAt), by: m.lockedBy.toLowerCase() === wallet.toLowerCase() ? text('safety.byYou') : shortAddress(m.lockedBy) })
    : null;
  if (!m.enabled) {
    return (
      <>
        {lockText !== null && (
          <p className="tier-a" data-testid="vault-safety-locked">
            {lockText}
          </p>
        )}
        <p className="tier-a" data-testid="vault-safety-state" data-state="off">
          {text(m.locked ? 'safety.stateOffLocked' : 'safety.stateOff')}
        </p>
        <p className="tier-b">{text('safety.offLead')}</p>
        {m.nftLock === true && (
          <p className="tier-a" data-testid="vault-safety-nfts-own-lock">
            {text('safety.nftsStillLocked')}
          </p>
        )}
        <WaitingChanges mode={m} now={now} busy={busy} onApply={onApply} />
        {hasVault && !m.locked && <p className="tier-b">{format('safety.offLock', { delay: formatSpan(m.unlockWait) })}</p>}
        {!busy && !choosing && (
          <div className="row-actions">
            <LockButtons mode={m} now={now} hasVault={hasVault} onAction={onAction} />
            <UnlockNfts mode={m} now={now} onAction={onAction} />
          </div>
        )}
        {!recoveryReady && (
          <p className="tier-b" data-testid="vault-safety-recovery-first">
            {text('recovery.first')}
          </p>
        )}
        {!busy && !choosing && recoveryReady && (
          <button type="button" className="btn btn-primary" onClick={onChoose} data-testid="vault-safety-turn-on">
            {text('safety.turnOn')}
          </button>
        )}
      </>
    );
  }
  return (
    <>
      <p className="tier-a" data-testid="vault-safety-state" data-state={m.locked ? 'locked' : 'on'}>
        {lockText ?? format('safety.stateOn', { delay: formatSpan(m.delaySeconds) })}
      </p>
      {m.nftLock === false && m.nftVault === 'free' && (
        <p className="tier-a" data-testid="vault-safety-nfts-unlocked">
          {text('safety.nftsNotLocked')}
        </p>
      )}
      <dl className="facts">
        <dt>{text('safety.factDelay')}</dt>
        <dd data-testid="vault-safety-delay">{formatSpan(m.delaySeconds)}</dd>
        <dt>{text('safety.factCosign')}</dt>
        <dd>{text(m.requireCosign ? 'safety.cosignOn' : 'safety.cosignOff')}</dd>
        <dt>{text('safety.factNfts')}</dt>
        <dd data-testid="vault-safety-nfts">
          {m.nftLock === null
            ? text('safety.nftsUnread')
            : !m.nftLock
              ? text(m.nftVault === 'holds' ? 'safety.nftsVaultHolds' : m.nftVault === 'unread' ? 'safety.nftsVaultUnread' : 'safety.nftsOff')
              : text('safety.nftsOn')}
        </dd>
        <dt>{text('safety.factQueued')}</dt>
        <dd data-testid="vault-safety-queued">{openRows === null ? text('safety.queuedUnread') : format('safety.payoutCount', { count: String(openRows) })}</dd>
      </dl>
      <WaitingChanges mode={m} now={now} busy={busy} onApply={onApply} />
      {!busy && (
        <div className="row-actions">
          <LockButtons mode={m} now={now} hasVault={hasVault} onAction={onAction} />
          {(m.nftLock === false || m.nftUnlockAt !== 0) && (
            <button type="button" className="btn" onClick={() => onAction('lockNfts')} data-testid="vault-safety-lock-nfts">
              {text('safety.lockNftsNow')}
            </button>
          )}
          <UnlockNfts mode={m} now={now} onAction={onAction} />
        </div>
      )}
    </>
  );
}

/** Locking the account, or asking to unlock it while no request can still be
 *  applied: offered with protected mode on or off. */
function LockButtons({ mode: m, now, hasVault, onAction }: Pick<StateProps, 'mode' | 'now' | 'hasVault' | 'onAction'>) {
  const { text } = useCopy();
  if (!hasVault) return null;
  if (!m.locked)
    return (
      <button type="button" className="btn btn-danger" onClick={() => onAction('lock')} data-testid="vault-safety-lock">
        {text('safety.lockNow')}
      </button>
    );
  const asked = pendingChanges(m).find((p) => p.change === 'unlock');
  if (asked !== undefined && (now === null || changeState(asked, now) !== 'expired')) return null;
  return (
    <button type="button" className="btn" onClick={() => onAction('unlock')} data-testid="vault-safety-unlock">
      {text('safety.requestUnlock')}
    </button>
  );
}

/** Every change waiting on the account, with its two dates, each ready one
 *  with its own apply button. */
function WaitingChanges({ mode: m, now, busy, onApply }: Pick<StateProps, 'mode' | 'now' | 'busy' | 'onApply'>) {
  const { text, format } = useCopy();
  const pending = pendingChanges(m);
  if (pending.length === 0) return null;
  return (
    <ul className="rows" data-testid="vault-safety-pending">
      {pending.map((p) => {
        const state = now === null ? null : changeState(p, now);
        const change = changeText(p.change, m, { text, format });
        return (
          <li key={p.change} data-testid={`vault-safety-pending-${p.change}`} data-state={state ?? 'unknown'}>
            {state === 'expired'
              ? format('safety.pendingLapsed', { change, at: formatUtc(p.lapsesAt) })
              : state === 'ready'
                ? format('safety.pendingReady', { change, by: formatUtc(p.lapsesAt) })
                : format('safety.pendingAt', { change, at: formatUtc(p.at), by: formatUtc(p.lapsesAt) })}
            {state === 'ready' && !busy && (
              <div className="row-actions">
                <button type="button" className="btn btn-primary" onClick={() => onApply(p.change)} data-testid={`vault-safety-apply-${p.change}`}>
                  {format('safety.applyChange', { change })}
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Asking to unlock the position tokens: offered while only their own lock
 *  holds them and no request can still be applied. */
function UnlockNfts({ mode: m, now, onAction }: Pick<StateProps, 'mode' | 'now' | 'onAction'>) {
  const { text } = useCopy();
  const asked = pendingChanges(m).find((p) => p.change === 'nftUnlock');
  if (m.nftLock !== true || m.nftVault === 'holds') return null;
  if (asked !== undefined && (now === null || changeState(asked, now) !== 'expired')) return null;
  return (
    <button type="button" className="btn" onClick={() => onAction('unlockNfts')} data-testid="vault-safety-unlock-nfts">
      {text('safety.unlockNftsNow')}
    </button>
  );
}

/** Turning the mode on: in Basic, the shortest delay the protocol allows,
 *  said; in Advanced, the reader chooses the delay in whole days inside the
 *  protocol's bounds. In both, locking the position tokens is chosen
 *  already, with a box to untick (#3721, owner decision 2026-11-19). */
function TurnOnForm({ bounds, onCancel, onChosen }: { bounds: { min: number; max: number } | null; onCancel: () => void; onChosen: (d: SafetyDraft) => void }) {
  const { text, format } = useCopy();
  const { isAdvanced } = useMode();
  const min = bounds?.min ?? null;
  const days = bounds === null ? [] : Array.from({ length: Math.floor(bounds.max / DAY) - Math.ceil(bounds.min / DAY) + 1 }, (_, i) => (Math.ceil(bounds.min / DAY) + i) * DAY);
  const [delay, setDelay] = useState<number | null>(min);
  const [nfts, setNfts] = useState(true);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (delay !== null) onChosen({ delaySeconds: isAdvanced ? delay : min!, protectNfts: nfts });
  };
  if (bounds === null)
    return (
      <Notice tone="warn" tier="A">
        {text('safety.boundsUnreadForm')}
      </Notice>
    );
  return (
    <form className="partial-form" onSubmit={submit} noValidate data-testid="vault-safety-form">
      {isAdvanced ? (
        <>
          <FormField label={text('safety.delayLabel')}>
            {({ id }) => (
              <select id={id} value={delay ?? undefined} onChange={(e) => setDelay(Number(e.target.value))} data-testid="vault-safety-delay-choice">
                {days.map((d) => (
                  <option key={d} value={d}>
                    {formatSpan(d)}
                  </option>
                ))}
              </select>
            )}
          </FormField>
        </>
      ) : (
        <p className="tier-b" data-testid="vault-safety-basic-choice">
          {format('safety.basicChoice', { delay: formatSpan(bounds.min), max: formatSpan(bounds.max) })}
        </p>
      )}
      <label className="choice">
        <input type="checkbox" checked={nfts} onChange={(e) => setNfts(e.target.checked)} data-testid="vault-safety-nfts-choice" />
        <span>{text('safety.nftsLabel')}</span>
      </label>
      <p className="tier-b">{text(nfts ? 'safety.nftsHint' : 'safety.nftsHintOff')}</p>
      <div className="row-actions">
        <button type="submit" className="btn btn-primary" data-testid="vault-safety-review">
          {text('safety.reviewTurnOn')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {text('flow.cancel')}
        </button>
      </div>
    </form>
  );
}

/**
 * #3246 part 2 — the account's recovery address: in force, pending (and
 * when it comes into force), or none, and the first half of setting one:
 * the owner names the address and gets the link that wallet signs from.
 * The vault keeps the address, so an account with no vault creates it first.
 */
function RecoverySection({
  facts: f,
  chainId,
  diamond,
  enabled,
  busy,
  onCancel,
}: {
  facts: SafetyFacts;
  chainId: number;
  diamond: `0x${string}`;
  enabled: boolean;
  busy: boolean;
  onCancel: () => void;
}) {
  const { text, format } = useCopy();
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const r = f.recovery;
  const valid = isAddress(typed.trim(), { strict: false });
  const problem = valid && f.vault !== null ? recoveryAddressProblem(getAddress(typed.trim()), f.account, f.vault, diamond, r) : null;
  // #4203 (C11), #4223: a passkey account may not name an address its passkey
  // controls or one already an owner of the account.
  const controlled = usePasskeyRecoveryRefusal(valid ? getAddress(typed.trim()) : null);
  const error =
    typed.trim() === ''
      ? null
      : !valid
        ? text('recovery.badAddress')
        : problem !== null
          ? text(PROBLEM[problem])
          : controlled.refusal === 'is-owner'
            ? text('passkey.recoveryIsOwner')
            : controlled.refusal !== null
              ? text('passkey.recoveryRefused')
            : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || problem !== null || controlled.checking || controlled.refusal !== null) return;
    setLink(recoveryRequestLink({ chainId, account: f.account, recovery: getAddress(typed.trim()) }));
    setCopied(false);
  };
  return (
    <div data-testid="vault-safety-recovery">
      <h3>{text('recovery.sectionTitle')}</h3>
      <p className="tier-b">{text('recovery.lead')}</p>
      {r === null ? (
        <p className="tier-a" data-testid="vault-safety-recovery-state" data-state="unread">
          {text('recovery.unreadCard')}
        </p>
      ) : (
        <>
          {r.inForce !== null && (
            <p className="tier-a" data-testid="vault-safety-recovery-state" data-state="in-force">
              {format('recovery.inForce', { address: r.inForce })}
            </p>
          )}
          {r.pending !== null && (
            <p className="tier-a" data-testid="vault-safety-recovery-pending" data-state="pending">
              {format('recovery.pending', { address: r.pending, at: formatUtc(r.pendingAt) })}
            </p>
          )}
          {r.pending !== null && !busy && (
            <p className="actions">
              <button type="button" className="btn" onClick={onCancel} data-testid="vault-safety-recovery-cancel">
                {text('recovery.cancel')}
              </button>
            </p>
          )}
          {!hasRecovery(r) && (
            <p className="tier-a" data-testid="vault-safety-recovery-state" data-state="none">
              {text(enabled ? 'recovery.first' : 'recovery.none')}
            </p>
          )}
        </>
      )}
      {r !== null && !r.recovered && f.vault === null && <p className="tier-b">{text('recovery.needsVault')}</p>}
      {r !== null && !r.recovered && f.vault !== null && !busy && !asking && (
        <p className="actions">
          <button type="button" className="btn" onClick={() => setAsking(true)} data-testid="vault-safety-recovery-choose">
            {text(r.inForce !== null || r.pending !== null ? 'recovery.change' : 'recovery.choose')}
          </button>
        </p>
      )}
      {asking && f.vault !== null && (
        <form className="partial-form" onSubmit={submit} noValidate data-testid="vault-safety-recovery-form">
          <FormField label={text('recovery.addressLabel')} hint={text('recovery.addressHint')} error={error}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="text"
                inputMode="text"
                autoComplete="off"
                spellCheck={false}
                value={typed}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                onChange={(e) => {
                  setTyped(e.target.value);
                  setLink(null);
                }}
                data-testid="vault-safety-recovery-address"
              />
            )}
          </FormField>
          <div className="row-actions">
            <button type="submit" className="btn btn-primary" disabled={!valid || problem !== null} data-testid="vault-safety-recovery-link-make">
              {text('recovery.makeLink')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAsking(false);
                setTyped('');
                setLink(null);
              }}
            >
              {text('flow.cancel')}
            </button>
          </div>
          {link !== null && (
            <>
              <p className="tier-b">{format('recovery.sendLink', { address: getAddress(typed.trim()) })}</p>
              <textarea readOnly value={link} rows={3} aria-label={text('book.copyLink')} data-testid="vault-safety-recovery-link" onFocus={(e) => e.currentTarget.select()} />
              <p className="actions">
                <button type="button" className="btn" onClick={() => void copyText(link).then(setCopied)}>
                  {text(copied ? 'book.copied' : 'book.copyLink')}
                </button>
              </p>
              <p className="tier-b">{text('recovery.waitAnswer')}</p>
            </>
          )}
        </form>
      )}
    </div>
  );
}

const PROBLEM = {
  self: 'recovery.problemSelf',
  vault: 'recovery.problemVault',
  protocol: 'recovery.problemProtocol',
  current: 'recovery.problemCurrent',
} as const;
