import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { useOwnStateClient, type OwnStateClient } from '../../chain/ownRail';
import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { useOwnRead } from '../reads/useOwnRead';
import { Notice } from '../ui/Notice';
import { OwnStamp } from '../ui/OwnStamp';
import { formatSpan, formatUtc } from '../ui/format';
import { useNow } from '../ui/useNow';
import { pinChoices, pinTarget, proposalEffect, readVaultCodeFacts, type PinAction, type ProposalEffect, type VaultCodeFacts } from './vaultCode';
import { VaultCodeActionFlow, useVaultCodeHeld } from './VaultCodeAction';
import { pinWhat } from './vaultCodeReceipt';
import { PinDelayActionFlow, usePinDelayHeld } from './PinDelayAction';
import { delayChoices, hoursToSeconds } from './pinDelay';
import { delayWords, exactDelay } from './pinDelayReceipt';

type Hex = `0x${string}`;
type Copy = ReturnType<typeof useCopy>;

const readKey = (diamond: Hex, account: Hex) => ['vault', 'code', diamond, account] as const;

/** The chain's time now, carried forward from the block the facts were read at. */
export function chainNow(f: VaultCodeFacts, nowMs: number): number {
  return f.chainNow + Math.max(0, Math.floor((nowMs - f.readAt) / 1000));
}

/** The registry's pending change, in the owner's terms; null when none. */
export function effectSentence(e: ProposalEffect, copy: Pick<Copy, 'format'>): string {
  const at = formatUtc(e.at);
  switch (e.kind) {
    case 'follows':
      return copy.format('vaultCode.effFollows', { to: String(e.to), at });
    case 'staysPinned':
      return copy.format(e.patch ? 'vaultCode.effStaysOnPatch' : 'vaultCode.effStaysPinned', { to: String(e.to), on: String(e.on), at });
    case 'pinWithdrawn': {
      const what = e.patch ? 'vaultCode.effPatchWithdrawn' : 'vaultCode.effPinWithdrawn';
      return e.to === null
        ? copy.format(`${what}Current`, { from: String(e.from), at })
        : copy.format(what, { from: String(e.from), to: String(e.to), at });
    }
    case 'uncertain':
      return copy.format('vaultCode.effUncertain', { at });
    case 'currentWithdrawn':
      return copy.format('vaultCode.effCurrentWithdrawn', { from: String(e.from), to: String(e.to), at });
    default:
      return copy.format('vaultCode.effOther', { at });
  }
}

/** Whether the home banner points the owner at the section: a change that
 *  would move this vault is proposed, a newer version is current while the
 *  vault keeps an older one, or the owner's own request is due. */
export function needsAttention(f: VaultCodeFacts, now: number): boolean {
  const e = proposalEffect(f);
  // A proposal whose effect on this vault is unknown is shown, not hidden.
  if (f.proposal !== null && f.proposal !== undefined && e === null) return true;
  if (e !== null && (e.kind === 'follows' || e.kind === 'pinWithdrawn' || e.kind === 'currentWithdrawn' || e.kind === 'uncertain')) return true;
  if (f.pinned !== null && f.pinned !== 0 && f.pinnedStatus === 'registered' && f.current !== null && f.current !== f.pinned) return true;
  return f.pendingPin !== null && f.pendingPin !== undefined && now >= f.pendingPin.executableAt;
}

/**
 * #3422 — the Vault page's code version section. It states which version
 * the vault runs and whether it follows the platform's current version or
 * keeps one the owner chose; the owner's change delay; a request of theirs
 * still waiting; and any change to the platform's vault code that is
 * proposed, said as what it does to this vault. It offers one tap to keep
 * the version the vault runs now, to update a kept version, to follow the
 * current version again, and to cancel or apply a waiting request. With
 * protected mode on and no version kept, it says keeping one is open. Every
 * fact it cannot read is said to be unread, never shown as "none".
 */
export function VaultCodeSection({ own, chain }: { own: OwnStateClient; chain: SupportedChain }) {
  const copy = useCopy();
  const { text, format } = copy;
  const diamond = chain.diamondAddress;
  const account = own.account;
  const facts = useOwnRead(readKey(diamond, account), (c) => readVaultCodeFacts(c, diamond, account), { perBlock: true });
  const held = useVaultCodeHeld();
  const delayHeld = usePinDelayHeld();
  const [hours, setHours] = useState('');
  const nowMs = useNow(1000);
  const f = facts.data;

  const close = () => {
    held.open(null);
    facts.refetch();
  };
  const closeDelay = () => {
    delayHeld.open(null);
    facts.refetch();
  };
  const busy = held.inFlight || held.action !== null || delayHeld.inFlight || delayHeld.action !== null;
  const flow = (
    <>
      {held.action !== null && <VaultCodeActionFlow chain={chain} own={own} action={held.action} onClose={close} />}
      {delayHeld.action !== null && <PinDelayActionFlow chain={chain} own={own} action={delayHeld.action} onClose={closeDelay} />}
    </>
  );

  if (f === null || f === undefined) {
    return (
      <section className="home-section portfolio-panel" aria-labelledby="vault-code-title" id="vault-code" data-testid="vault-code" data-state={facts.state}>
        <h2 id="vault-code-title">{text('vaultCode.title')}</h2>
        <p className="tier-b">{facts.state === 'failed' ? format('vaultCode.failed', { reason: facts.error ?? '' }) : text('vaultCode.reading')}</p>
        {flow}
      </section>
    );
  }

  const now = chainNow(f, nowMs);
  const lines: { key: string; tone?: 'warn'; text: string }[] = [];
  if (f.beacon === null) {
    lines.push({ key: 'none', text: text('vaultCode.noRegistry') });
  } else {
    if (f.vault === null) lines.push({ key: 'novault', text: text('vaultCode.noVaultYet') });
    else if (f.resolved !== null) {
      lines.push({ key: 'runs', text: format('vaultCode.runs', { version: String(f.resolved) }) });
      if (f.pinned === 0) lines.push({ key: 'mode', text: text('vaultCode.following') });
      else if (f.pinned !== null && f.pinnedStatus === 'registered') {
        lines.push({ key: 'mode', text: format('vaultCode.pinnedOn', { version: String(f.pinned) }) });
        if (f.current !== null && f.current !== f.pinned) lines.push({ key: 'newer', text: format('vaultCode.newer', { current: String(f.current), pinned: String(f.pinned) }) });
      } else if (f.pinned !== null && f.pinned !== 0 && f.pinnedStatus === 'revoked') {
        lines.push({ key: 'mode', text: format('vaultCode.pinnedWithdrawn', { pinned: String(f.pinned), version: String(f.resolved) }) });
      }
      if (f.pinDelay !== null) lines.push({ key: 'delay', text: f.pinDelay === 0 ? text('vaultCode.delayNone') : format('vaultCode.delay', { delay: exactDelay(f.pinDelay) }) });
      if (f.pendingDelay === undefined) lines.push({ key: 'delay-pending', tone: 'warn', text: text('vaultCode.delayPendingUnread') });
      else if (f.pendingDelay !== null) {
        const d = delayWords(f.pendingDelay.delay, copy);
        lines.push(
          now >= f.pendingDelay.executableAt
            ? { key: 'delay-pending', text: format('vaultCode.delayPendingDue', { delay: d }) }
            : { key: 'delay-pending', text: format('vaultCode.delayPending', { delay: d, at: formatUtc(f.pendingDelay.executableAt), left: formatSpan(f.pendingDelay.executableAt - now) }) },
        );
      }
      if (f.pendingPin === undefined) lines.push({ key: 'pending', text: text('vaultCode.pendingUnread') });
      else if (f.pendingPin !== null) {
        const what = pinWhat(f.pendingPin.target, copy);
        lines.push(
          now >= f.pendingPin.executableAt
            ? { key: 'pending', text: format('vaultCode.pendingDue', { what }) }
            : { key: 'pending', text: format('vaultCode.pending', { what, at: formatUtc(f.pendingPin.executableAt), left: formatSpan(f.pendingPin.executableAt - now) }) },
        );
      }
    }
    if (f.proposal !== undefined && f.proposal !== null && proposalEffect(f) === null) lines.push({ key: 'proposal', tone: 'warn', text: text('vaultCode.proposalEffectUnread') });
    else if (f.proposal === undefined) lines.push({ key: 'proposal', tone: 'warn', text: text('vaultCode.proposalUnread') });
    else {
      const e = proposalEffect(f);
      if (e !== null) lines.push({ key: 'proposal', tone: e.kind === 'other' || e.kind === 'staysPinned' ? undefined : 'warn', text: effectSentence(e, copy) });
    }
  }

  const choices = pinChoices(f, now);
  const delayOpts = delayChoices(f, now);
  const askedDelay = hoursToSeconds(hours);
  const offerProtected = f.posture?.enabled === true && choices.includes('pin') && f.resolved !== null;
  const label = (a: PinAction) => {
    const v = pinTarget(a, f);
    return a === 'pin' || a === 'update' ? format(`vaultCode.${a}`, { version: String(v ?? '') }) : text(`vaultCode.${a}`);
  };

  return (
    <section className="home-section portfolio-panel" aria-labelledby="vault-code-title" id="vault-code" data-testid="vault-code" data-state="ready">
      <h2 id="vault-code-title">{text('vaultCode.title')}</h2>
      {lines.map((l) =>
        l.tone === 'warn' ? (
          <Notice key={l.key} tone="warn" tier="A">
            <span data-testid={`vault-code-${l.key}`}>{l.text}</span>
          </Notice>
        ) : (
          <p key={l.key} className="tier-b" data-testid={`vault-code-${l.key}`}>
            {l.text}
          </p>
        ),
      )}
      {offerProtected && (
        <p className="tier-a" data-testid="vault-code-protected-offer">
          {format('vaultCode.protectedOffer', { version: String(f.resolved) })}
        </p>
      )}
      {choices.length > 0 && (
        <p className="actions">
          {choices.map((a) => (
            <button
              key={a}
              type="button"
              className={a === 'pin' || a === 'apply' ? 'btn btn-primary' : 'btn'}
              disabled={busy}
              onClick={() => held.open(a)}
              data-testid={`vault-code-${a}`}
            >
              {label(a)}
            </button>
          ))}
        </p>
      )}
      {delayOpts.length > 0 && (
        <div className="vault-code-delay" data-testid="vault-code-delay-controls">
          <h3>{text('vaultCode.delayTitle')}</h3>
          <p className="tier-a">{text('vaultCode.delayRule')}</p>
          {delayOpts.includes('change') && (
            <p className="actions">
              <label>
                {text('vaultCode.delayHoursLabel')}{' '}
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={f.maxPinDelay !== null ? Math.floor(f.maxPinDelay / 3600) : undefined}
                  step={1}
                  value={hours}
                  onChange={(e) => setHours(e.target.value)}
                  className="days-input"
                  data-testid="vault-code-delay-hours"
                />{' '}
                {text('vaultCode.delayHours')}
              </label>{' '}
              <button type="button" className="btn" disabled={busy || askedDelay === null} onClick={() => askedDelay !== null && delayHeld.open({ kind: 'set', delay: askedDelay })} data-testid="vault-code-delay-set">
                {text('vaultCode.delaySet')}
              </button>
            </p>
          )}
          {f.maxPinDelay !== null && <p className="tier-b">{format('vaultCode.delayMax', { max: exactDelay(f.maxPinDelay) })}</p>}
          {(delayOpts.includes('apply') || delayOpts.includes('withdraw')) && (
            <p className="actions">
              {delayOpts.includes('apply') && (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => delayHeld.open({ kind: 'apply' })} data-testid="vault-code-delay-apply">
                  {text('vaultCode.delayApply')}
                </button>
              )}
              {delayOpts.includes('withdraw') && (
                <button type="button" className="btn" disabled={busy} onClick={() => delayHeld.open({ kind: 'withdraw' })} data-testid="vault-code-delay-withdraw">
                  {text('vaultCode.delayWithdraw')}
                </button>
              )}
            </p>
          )}
        </div>
      )}
      {f.beacon !== null && <p className="tier-a" data-testid="vault-code-guardian">{text('vaultCode.fixNote')}</p>}
      {f.beacon !== null && (
        <p className="tier-b vault-guardian-address" data-testid="vault-code-guardian-who">
          {f.guardian === undefined ? text('vaultCode.guardianUnread') : f.guardian === null ? text('vaultCode.guardianNone') : format('vaultCode.guardianIs', { address: f.guardian })}
        </p>
      )}
      <OwnStamp reads={[facts]} />
      <WhyLink summaryKey="vaultCode.whySummary" detailKey="vaultCode.why" />
      {flow}
    </section>
  );
}

/**
 * #3422 — the home page's pointer to the Vault page's code version section,
 * shown only when the owner has something to look at: a proposed change
 * that would move their vault, a newer version while they keep an older one,
 * or a request of theirs now due. It reads the registry directly, so it does
 * not depend on any alert service.
 */
export function VaultCodeBanner() {
  const copy = useCopy();
  const { text } = copy;
  const own = useOwnStateClient();
  const { chainId } = useAccount();
  const chain = getSupportedChain(chainId);
  const diamond = chain?.diamondAddress ?? ('0x' as Hex);
  const account = own?.account ?? ('0x' as Hex);
  const facts = useOwnRead(readKey(diamond, account), (c) => readVaultCodeFacts(c, diamond, account), { perBlock: true, enabled: chain !== null && own !== null });
  const nowMs = useNow(1000);
  const f = facts.data;
  if (chain === null) return null;
  // A failed check is said, never read as "nothing to see": a proposed
  // change could be waiting behind it.
  const failed = facts.state === 'failed' || facts.error !== null;
  const attention = f !== null && needsAttention(f, chainNow(f, nowMs));
  if (!attention && !failed) return null;
  if (!attention) {
    return (
      <Notice tone="warn" tier="A">
        <span data-testid="vault-code-banner-unread">
          {copy.format('vaultCode.bannerUnread', { reason: facts.error ?? '' })}
          {facts.readAt !== null ? <> {copy.format('vaultCode.bannerLastChecked', { time: formatUtc(Math.floor(facts.readAt / 1000)) })}</> : null}{' '}
          <Link to="/vault#vault-code">{text('vaultCode.bannerLink')}</Link>
        </span>
      </Notice>
    );
  }
  const e = proposalEffect(f!);
  return (
    <Notice tone="warn" tier="A">
      <span data-testid="vault-code-banner">
        <strong>{text('vaultCode.bannerTitle')}</strong> {e !== null ? effectSentence(e, copy) : null}{' '}
        {failed && facts.readAt !== null ? (
          <span data-testid="vault-code-banner-stale">
            {copy.format('vaultCode.bannerStale', { time: formatUtc(Math.floor(facts.readAt / 1000)), reason: facts.error ?? '' })}{' '}
          </span>
        ) : null}
        <Link to="/vault#vault-code">{text('vaultCode.bannerLink')}</Link>
      </span>
    </Notice>
  );
}
