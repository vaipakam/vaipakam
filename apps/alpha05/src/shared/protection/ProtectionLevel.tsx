/**
 * #3345 — the protection level on the Protection page: which of the three
 * presets (Basic, Strong, Maximum) the account meets now, read from its
 * settings in force on the chain; the changes still waiting, each with its
 * date; and, for the level the reader picks, the steps still missing in the
 * order they can be taken, each pointing to where it is done. The page never
 * applies a level for the reader: a signer must accept from its own wallet
 * and a weaker setting waits the delay, so one button could only claim an
 * outcome it cannot deliver (design ruling 2026-12-06).
 */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useCopy, type CopyKey } from '../copy/useCopy';
import type { OwnRead } from '../reads/useOwnRead';
import { tokenAmount, useTokenMeta } from '../reads/tokens';
import { SectionHeading } from '../ui/SectionHeading';
import { formatSpan, formatUtc } from '../ui/format';
import { PRESETS, presetMet, stepsToward, type Preset, type PresetStep } from './preset';
import { levelLine, PRESET_NAME as NAME } from './presetText';
import { countingReady, postureFacts, waitingChanges, waitingComplete, type ReadyPosture, type WaitingChange } from './presetRead';
import { changeText, type SafetyFacts } from './safety';
import type { SignerFacts } from './signers';
import type { DestinationFacts } from './destinations';

const DESC: Record<Preset, CopyKey> = { basic: 'preset.descBasic', strong: 'preset.descStrong', maximum: 'preset.descMaximum' };

interface Props {
  safety: OwnRead<SafetyFacts>;
  signers: OwnRead<SignerFacts>;
  ready: OwnRead<ReadyPosture>;
  destinations: OwnRead<DestinationFacts>;
}

export function ProtectionLevel({ safety, signers, ready, destinations }: Props) {
  const copy = useCopy();
  const { text, format } = copy;
  const facts = postureFacts(safety.data, signers.data, ready.data);
  const met = presetMet(facts);
  const held = countingReady(ready.data?.held ?? null) ?? [];
  const meta = useTokenMeta(held.map((h) => h.asset)).data;
  // A link naming a level (the checkup's "see the steps") opens on it, so
  // finishing Maximum never lands on a weaker level's steps. Until the
  // reader picks one, the default follows the posture as it loads: the next
  // level above the one met, so a Maximum account read late is never shown
  // a weaker level's steps.
  const [params] = useSearchParams();
  const asked = params.get('preset');
  const [picked, setTarget] = useState<Preset | null>(null);
  const target: Preset =
    picked ??
    (PRESETS.includes(asked as Preset)
      ? (asked as Preset)
      : met.kind === 'preset' && met.preset !== 'maximum'
        ? PRESETS[PRESETS.indexOf(met.preset) + 1]
        : met.kind === 'preset'
          ? 'maximum'
          : 'strong');
  const waiting = waitingChanges(safety.data, ready.data, signers.data, destinations.data);
  // Once every read has answered or failed, a source left unread is said
  // beside any change known, never left as an empty list.
  const settled = [safety, signers, ready, destinations].every((r) => r.state === 'ready' || r.state === 'failed');
  const waitingUnread = settled && !waitingComplete(safety.data, ready.data, signers.data, destinations.data);
  const mode = safety.data?.mode && safety.data.mode !== 'absent' ? safety.data.mode : null;
  const steps = stepsToward(target, facts);
  const readyAmounts = held.map((h) => tokenAmount(h.amount + h.pending, h.asset, meta, format)).join(', ');

  const waitText = (k: WaitingChange['kind']): string => {
    switch (k) {
      case 'recovery':
        return text('preset.waitRecovery');
      case 'readyIdle':
        return text('preset.waitReadyIdle');
      case 'signerAdd':
        return text('preset.waitSignerAdd');
      case 'readyTopUp':
        return text('preset.waitReadyTopUp');
      case 'signerRemove':
        return text('preset.waitSignerRemove');
      case 'destinationAdd':
        return text('preset.waitDestinationAdd');
      case 'replacement':
        return text('preset.waitReplacement');
      case 'claimSetting':
        return text('preset.waitClaimSetting');
      case 'claim':
        return text('preset.waitClaim');
      case 'positionMove':
        return text('preset.waitPositionMove');
      case 'nftUnlock':
        return text('preset.waitNftUnlock');
      default:
        return changeText(k, mode, copy);
    }
  };

  const metLine = levelLine(met, ready.data, readyAmounts, copy);

  return (
    <section className="home-section protection-level" aria-labelledby="preset-title" data-testid="preset">
      <SectionHeading id="preset-title">{text('preset.title')}</SectionHeading>
      <p className="tier-b">{text('preset.lead')}</p>
      <p className="row-head" data-testid="preset-met" data-kind={met.kind} data-preset={met.kind === 'preset' ? met.preset : ''}>
        {metLine}
      </p>
      {ready.data !== null && !ready.data.complete && <p className="tier-a">{text('preset.readyIncomplete')}</p>}
      {((ready.data === null && ready.state === 'failed') || (ready.data !== null && ready.data.held === null)) && <p className="tier-a">{text('preset.readyUnread')}</p>}
      {(waiting.length > 0 || waitingUnread) && (
        <>
          <h3>{text('preset.waitingTitle')}</h3>
          {waitingUnread && (
            <p className="tier-a" data-testid="preset-waiting-unread">
              {text('preset.waitingUnread')}
            </p>
          )}
          <ul className="plain" data-testid="preset-waiting">
            {waiting.map((w) => (
              <li key={`${w.kind}:${w.at}`}>
                {format('preset.waitsUntil', {
                  what: waitText(w.kind),
                  at: formatUtc(w.at),
                })}
              </li>
            ))}
          </ul>
          <p className="tier-b">{text('preset.waitingNote')}</p>
        </>
      )}
      <fieldset className="preset-choice">
        <legend>{text('preset.targetLegend')}</legend>
        {PRESETS.map((p) => (
          <label key={p} className="choice">
            <input type="radio" name="preset-target" value={p} checked={target === p} onChange={() => setTarget(p)} data-testid={`preset-target-${p}`} />
            <span>
              <strong>{text(NAME[p])}</strong> {text(DESC[p])}
            </span>
          </label>
        ))}
      </fieldset>
      <p className="tier-b">{text('preset.notCovered')}</p>
      <h3>{format('preset.stepsTitle', { preset: text(NAME[target]) })}</h3>
      {steps.length === 0 ? (
        <p className="tier-b" data-testid="preset-steps-none">
          {text('preset.stepsNone')}
        </p>
      ) : (
        <ol data-testid="preset-steps">
          {steps.map((s, i) => (
            <StepRow key={`${s.kind}:${i}`} step={s} />
          ))}
        </ol>
      )}
      <p className="tier-b">{text('preset.majorityFact')}</p>
      <p className="tier-b">
        <Link to="/checkup">{text('preset.checkupLink')}</Link>
      </p>
    </section>
  );
}

function StepRow({ step }: { step: PresetStep }) {
  const { text, format } = useCopy();
  const vault = (
    <Link to="/vault#vault-safety" className="step-link">
      {text('preset.goVault')}
    </Link>
  );
  const signers = (
    <a href="#signer-title" className="step-link">
      {text('preset.goSigners')}
    </a>
  );
  const readyLink = (
    <a href="#ready-title" className="step-link">
      {text('preset.goReady')}
    </a>
  );
  let body;
  switch (step.kind) {
    case 'enable':
      body = <>{text('preset.stepEnable')} {vault}</>;
      break;
    case 'unlockFirst':
      body = <>{text('preset.stepUnlockFirst')} {vault}</>;
      break;
    case 'lockedForGood':
      body = <>{text('preset.stepLockedForGood')}</>;
      break;
    case 'recovery':
      body =
        step.pendingAt > 0 ? (
          <>{format('preset.stepRecoveryWaiting', { at: formatUtc(step.pendingAt) })}</>
        ) : (
          <>{text('preset.stepRecovery')} {vault}</>
        );
      break;
    case 'inviteSigner':
      body = (
        <>
          {format(step.more === 1 ? 'preset.stepSignerOne' : 'preset.stepSignerMany', { count: String(step.more) })}
          {step.waiting > 0 && <> {format('preset.stepSignersAsked', { count: String(step.waiting) })}</>} {signers}
        </>
      );
      break;
    case 'cosignOn':
      body = <>{text('preset.stepCosignOn')} {signers}</>;
      break;
    case 'cosignOff':
      body = <>{text('preset.stepCosignOff')} {signers}</>;
      break;
    case 'readyIdle':
      body = (
        <>
          {step.seconds === 0 ? text('preset.stepReadyIdleOff') : format(step.waits ? 'preset.stepReadyIdleWaits' : 'preset.stepReadyIdle', { span: formatSpan(step.seconds) })}{' '}
          {readyLink}
        </>
      );
      break;
    case 'releaseReady':
      body = <>{text('preset.stepReleaseReady')} {readyLink}</>;
      break;
    case 'cancelTopUp':
      body = <>{text('preset.stepCancelTopUp')} {readyLink}</>;
      break;
    case 'retired':
      body = <>{text('preset.stepRetired')}</>;
      break;
    case 'unread':
      body = <>{text('preset.stepUnread')}</>;
      break;
  }
  return (
    <li data-testid="preset-step" data-kind={step.kind}>
      {body}
    </li>
  );
}
