import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { getSupportedChain } from '../../chain/chains';
import { useOwnStateClient } from '../../chain/ownRail';
import { useKnown } from '../../shared/alerts/useKnown';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { presetMet, PRESETS, stepsToward, type Preset } from '../../shared/protection/preset';
import { countingReady, postureFacts, readReadyPosture, waitingChanges, waitingComplete } from '../../shared/protection/presetRead';
import { PRESET_NAME as NAME, levelLine } from '../../shared/protection/presetText';
import { readDestinationFacts } from '../../shared/protection/destinations';
import { readSafetyFacts } from '../../shared/protection/safety';
import { tokenAmount, useTokenMeta } from '../../shared/reads/tokens';
import { readSignerFacts } from '../../shared/protection/signers';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { formatUtc } from '../../shared/ui/format';
import { OwnStamp } from '../../shared/ui/OwnStamp';

type Hex = `0x${string}`;
const NONE = '0x0000000000000000000000000000000000000000' as Hex;

/** One checkup row: its state and where it is changed. `unknown` is a fact
 *  the app could not read, never shown as set or unset. */
type RowState = 'good' | 'todo' | 'unknown' | 'info';
const STATE: Record<RowState, CopyKey> = { good: 'checkup.stateGood', todo: 'checkup.stateTodo', unknown: 'checkup.stateUnknown', info: 'checkup.stateInfo' };

/**
 * Security checkup (#3345): one screen that rates the account by the
 * protection level it meets on the chain and names the next step, then lists
 * what makes up that rating, each with where it is changed: the recovery
 * address, the signers, an alert channel, the anti-phishing phrase, open token
 * approvals and the changes still waiting. Every row states what the app
 * knows and what it does not: the alert link is what THIS browser saw (the
 * alert service does not tell the app what it stores), and the anti-phishing
 * phrase is not built yet (#3346).
 */
export function CheckupPage() {
  const copy = useCopy();
  const { text, format } = copy;
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const chain = connected ? getSupportedChain(chainId) : null;
  const own = useOwnStateClient();
  const ready = chain !== null && own !== null;
  const diamond = chain?.diamondAddress ?? NONE;
  const account = own?.account ?? NONE;
  const safety = useOwnRead(['protection', 'safety', diamond], (c) => readSafetyFacts(c, diamond, account), { enabled: ready });
  const signers = useOwnRead(['protection', 'signers', diamond], (c) => readSignerFacts(c, diamond, account), { enabled: ready });
  const dests = useOwnRead(['protection', 'destinations', diamond], (c) => readDestinationFacts(c, diamond, account), { enabled: ready });
  const readyRead = useOwnRead(['protection', 'ready', diamond], (c) => readReadyPosture(c, diamond, account), { enabled: ready });
  const known = useKnown(chain?.chainId ?? 0, account);

  const facts = postureFacts(safety.data, signers.data, readyRead.data);
  const met = presetMet(facts);
  // At Maximum the next steps are the ones still open there (a Ready
  // balance to move back, or one that could not be read), as on the
  // Protection page.
  const next: Preset | null = met.kind === 'retired' ? null : met.kind === 'preset' ? (met.preset === 'maximum' ? 'maximum' : PRESETS[PRESETS.indexOf(met.preset) + 1]) : 'basic';
  const nextSteps = next === null ? [] : stepsToward(next, facts);
  const waiting = waitingChanges(safety.data, readyRead.data, signers.data, dests.data);
  const held = countingReady(readyRead.data?.held ?? null) ?? [];
  const meta = useTokenMeta(held.map((h) => h.asset)).data;
  const rating = levelLine(met, readyRead.data, held.map((h) => tokenAmount(h.amount + h.pending, h.asset, meta, format)).join(', '), copy);

  const recovery = safety.data?.recovery ?? null;
  const recoveryRow: [RowState, string] =
    recovery === null
      ? ['unknown', text('checkup.recoveryUnread')]
      : recovery.inForce !== null
        ? ['good', text('checkup.recoverySet')]
        : recovery.pending !== null
          ? ['todo', format('checkup.recoveryWaiting', { at: formatUtc(recovery.pendingAt) })]
          : ['todo', text('checkup.recoveryNone')];
  const signerRow: [RowState, string] =
    facts.signers === null
      ? ['unknown', text('checkup.signersUnread')]
      : facts.signers === 0
        ? ['todo', facts.pendingSigners ? format('checkup.signersAsked', { count: String(facts.pendingSigners) }) : text('checkup.signersNone')]
        : ['good', format(facts.signers === 1 ? 'checkup.signersOne' : 'checkup.signersMany', { count: String(facts.signers) })];
  const alertRow: [RowState, string] = known.telegram?.state === 'confirmed' ? ['good', text('checkup.alertSeen')] : ['info', text('checkup.alertNotSeen')];
  const waitingRow: [RowState, string] =
    // Every source of a waiting change must have been read, or "none
    // waiting" would be a guess.
    !waitingComplete(safety.data, readyRead.data, signers.data, dests.data)
      ? ['unknown', text('checkup.waitingUnread')]
      : waiting.length === 0
        ? ['good', text('checkup.waitingNone')]
        : ['info', format('checkup.waitingSome', { count: String(waiting.length), at: formatUtc(waiting[0].at) })];

  return (
    <main className="page checkup" aria-labelledby="checkup-title">
      <h1 id="checkup-title">{text('checkup.title')}</h1>
      <p className="tier-b">{text('checkup.lead')}</p>
      {!connected && <p className="tier-b">{text('checkup.connectPrompt')}</p>}
      {connected && chain === null && <p className="tier-b">{text('positions.unsupportedChain')}</p>}
      {ready && (
        <>
          <OwnStamp reads={[safety, signers, readyRead, dests]} />
          <section className="home-section" aria-labelledby="checkup-rating" data-testid="checkup-rating">
            <h2 id="checkup-rating">{text('checkup.ratingTitle')}</h2>
            <p className="row-head" data-testid="checkup-level" data-kind={met.kind} data-preset={met.kind === 'preset' ? met.preset : ''}>
              {rating}
            </p>
            {next !== null && nextSteps.length > 0 && (
              <p className="tier-b" data-testid="checkup-next" data-kind={nextSteps[0].kind}>
                {format(met.kind === 'preset' && met.preset === next ? 'checkup.nextFinish' : 'checkup.nextStep', { preset: text(NAME[next]) })}{' '}
                <Link to={`/protection?preset=${next}#preset-title`}>{text('checkup.openLevel')}</Link>
              </p>
            )}
          </section>
          <section className="home-section" aria-labelledby="checkup-rows">
            <h2 id="checkup-rows">{text('checkup.rowsTitle')}</h2>
            <ul className="checkup-rows">
              <Row id="recovery" label="checkup.rowRecovery" state={recoveryRow} link={{ to: "/vault#vault-safety", label: "checkup.manageRecovery" }} />
              <Row id="signers" label="checkup.rowSigners" state={signerRow} link={{ to: "/protection#signer-title", label: "checkup.manageSigners" }} />
              <Row id="alerts" label="checkup.rowAlerts" state={alertRow} link={{ to: "/alerts", label: "checkup.openAlerts" }} />
              <Row id="phrase" label="checkup.rowPhrase" state={['info', text('checkup.phraseNotYet')]} />
              <Row id="approvals" label="checkup.rowApprovals" state={['info', text('checkup.approvalsReview')]} link={{ to: "/settings#settings-approvals", label: "checkup.openApprovals" }} />
              <Row id="waiting" label="checkup.rowWaiting" state={waitingRow} link={{ to: "/protection#preset-title", label: "checkup.openProtection" }} />
            </ul>
          </section>
        </>
      )}
    </main>
  );
}

function Row({ id, label, state, link }: {
  id: string;
  label: CopyKey;
  state: [RowState, string];
  link?: { to: string; label: CopyKey };
}) {
  const { text } = useCopy();
  return (
    <li data-testid={`checkup-${id}`} data-state={state[0]}>
      <p className="row-head">
        {text(label)}: <span className={`state-${state[0]}`}>{text(STATE[state[0]])}</span>
      </p>
      <p className="tier-b">
        {state[1]}
        {link && (
          <>
            {' '}
            <Link to={link.to}>{text(link.label)}</Link>
          </>
        )}
      </p>
    </li>
  );
}
