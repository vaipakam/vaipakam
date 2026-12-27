import { useState, type FormEvent } from 'react';
import { useMode } from '../../app/ModeContext';
import { SUPPORTED_CHAINS, type SupportedChain } from '../../chain/chains';
import { useOwnStateClient } from '../../chain/ownRail';
import { AGENT } from '../../shared/alerts/agentClient';
import type { AlertSettingsChange } from '@vaipakam/lib/alertsMessage';
import type { AlertSettingPart } from '@vaipakam/lib/alertSettingsWaiting';
import { bandsProblem, DEFAULT_BANDS, parseBand, pushChannelUrl, pushNotOffered, type AlertAction, type Bands } from '../../shared/alerts/alerts';
import { type KnownAlerts } from '../../shared/alerts/known';
import { pendingExpiresAt, PENDING_MAX_AGE_S, type PendingAlert } from '../../shared/alerts/pendingRequest';
import { useKnown } from '../../shared/alerts/useKnown';
import { useAlertAction, type AlertRun, type LinkStatusRead } from '../../shared/alerts/useAlertAction';
import { usePushStatus } from '../../shared/alerts/usePushStatus';
import { useSettingsFields } from '../../shared/alerts/useSettingsFields';
import { useCopy, type CopyAccess, type CopyKey } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { TermsPrompt } from '../../shared/terms/TermsPrompt';
import { useTerms } from '../../shared/terms/useTerms';
import { useTermsGate } from '../../shared/terms/useTermsGate';
import { formatUtc, shortAddress } from '../../shared/ui/format';
import { useStoredValue } from '../../shared/tx/txStore';
import { Notice } from '../../shared/ui/Notice';
import { ServiceReference } from '../../shared/ui/ServiceReference';
import { useNow } from '../../shared/ui/useNow';

type Hex = `0x${string}`;


/** The sign-ups the Terms gate holds: linking Telegram and switching push on.
 *  Switching anything off is never gated (ACC-15). */
/** What the Terms prompt was opened for: a new link, a Push opt-in, or
 *  finishing a kept request that enrols (a link or a Push opt-in). */
type GatedAction = 'link' | 'push' | 'finish';

/**
 * Alerts › Channels and preferences (#3180 Alerts slice 2, ACC-50 / ACC-52;
 * RB-ALERT-CHANNELS). Telegram is linked with a one-time code, proven by a
 * test alert, and unlinked; push is offered only when the alert service says
 * it can send now; health warnings are always on once a channel is set up,
 * with their three lines fixed in Basic and editable in Advanced; payment
 * due-date reminders switch on and off. Every change is signed in the
 * wallet, costs nothing, and carries only what it changes.
 *
 * The service does not say what it has stored, so each card states what
 * this browser has done and that a link or setting made elsewhere may
 * exist. Mounted per wallet and network (the page keys it), so nothing
 * shown belongs to another identity.
 */
export function AlertChannels({ chain, account }: { chain: SupportedChain; account: Hex }) {
  const { text } = useCopy();
  if (AGENT.origin === null) {
    return (
      <section className="home-section" aria-labelledby="alert-channels" data-testid="alert-channels">
        <h2 id="alert-channels">{text('alertChannels.title')}</h2>
        <p className="tier-a" data-testid="alert-channels-off">
          {text('alertChannels.notSetUp')}
        </p>
      </section>
    );
  }
  return <ChannelsBody chain={chain} account={account} />;
}

function ChannelsBody({ chain, account }: { chain: SupportedChain; account: Hex }) {
  const copy = useCopy();
  const { text, format } = copy;
  const { isAdvanced } = useMode();
  const own = useOwnStateClient();
  const terms = useTerms();
  const termsGate = useTermsGate('alerts.channels.terms', chain, own);
  // The action the Terms prompt was opened for, kept in the app's
  // transaction store beside the prompt's own session, so a reader who
  // leaves the page mid-acceptance comes back to the same action.
  const [follow, setFollow] = useStoredValue<GatedAction>(`alerts.channels.follow:${chain.chainId}:${account.toLowerCase()}`);
  const known = useKnown(chain.chainId, account);
  const action = useAlertAction(chain.chainId, account);
  const nowS = Math.floor(useNow(5_000) / 1000);

  const push = usePushStatus();
  const pushNow = push.current;
  // #3434 — the outflow choice is offered only where the service keeps it.
  const fields = useSettingsFields();
  const outflowKept = fields.current?.fields.includes('vault-outflow') === true;
  const outflowSending = fields.current?.sending['vault-outflow'] ?? null;

  const run = async (a: AlertAction) => {
    await action.start(a);
  };
  const code = action.code;

  const gated = (g: GatedAction) => {
    if (terms.data?.kind === 'needed') {
      setFollow(g);
      termsGate.start(terms.data);
      return;
    }
    runGated(g);
  };
  // Runs the gated action once the Terms allow it.
  const runGated = (g: GatedAction) => {
    if (g === 'finish') void action.finish();
    else void run(g === 'link' ? 'link' : { save: { pushAlerts: true } });
  };
  // #3836 — finishing a kept request is held by the Terms exactly when
  // starting it would be: a link or a Push opt-in enrols; an unlink, a
  // test alert or any other save goes through whatever the Terms say.
  const pendingEnrols = (() => {
    const a = action.pending?.action;
    if (a === 'link') return true;
    return typeof a === 'object' && a.save.pushAlerts === true;
  })();
  const finishPending = () => {
    if (pendingEnrols) gated('finish');
    else void action.finish();
  };
  const termsUnknown = terms.state === 'failed';
  const signUpBlocked = action.busy || terms.state !== 'ready' || termsGate.session !== null;

  const codeLive = code !== null && code.expiresAt > nowS;
  const tg = known.telegram;
  const held = known.held?.pending ?? [];
  const bands: Bands = known.bands ?? DEFAULT_BANDS;

  return (
    <section className="home-section alert-channels" aria-labelledby="alert-channels" data-testid="alert-channels">
      <h2 id="alert-channels">{text('alertChannels.title')}</h2>
      <p className="tier-b">{text('alertChannels.lead')}</p>
      <p className="tier-a">{text('alertChannels.stored')}</p>
      <p className="tier-b">{text('alertChannels.thisBrowser')}</p>
      {termsUnknown && (
        <Notice tone="warn" tier="A">
          {format('consent.termsUnknown', { chain: chain.name, reason: terms.error ?? 'no answer' })}{' '}
          <button type="button" className="btn" onClick={terms.refetch}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      {termsGate.session && own && (
        <TermsPrompt
          asker={text(follow === 'push' ? 'alertChannels.askerPush' : 'alertChannels.askerLink')}
          gate={termsGate}
          session={termsGate.session}
          chain={chain}
          own={own}
          onAccepted={() => {
            termsGate.end();
            const f = follow;
            setFollow(null);
            if (f) runGated(f);
          }}
          onClose={() => {
            termsGate.end();
            setFollow(null);
          }}
        />
      )}
      <RunLine run={action.run} chain={chain} copy={copy} />
      {action.pending && !action.busy && <PendingRequest pending={action.pending} nowS={nowS} busy={action.busy} finishBlocked={pendingEnrols && signUpBlocked} onFinish={finishPending} onDiscard={action.discard} copy={copy} />}

      {known.waiting && (
        <div className="card alert-channel" data-testid="alert-waiting">
          <p className="tier-a">
            {known.waiting.effectiveAt === null
              ? text('alertChannels.waitingUntold')
              : format(known.waiting.effectiveAt > nowS ? 'alertChannels.waitingUntil' : 'alertChannels.waitingPast', { time: formatUtc(known.waiting.effectiveAt) })}
          </p>
          <button type="button" className="btn" disabled={action.busy} onClick={() => void run({ save: keepWaiting(known, bands) })} data-testid="alert-waiting-keep">
            {text('alertChannels.waitingKeep')}
          </button>
        </div>
      )}

      <div className="card alert-channel" data-testid="alert-telegram">
        <h3>{text('alertChannels.telegramTitle')}</h3>
        {codeLive ? (
          <div data-testid="alert-telegram-code">
            <p className="tier-b">{format('alertChannels.codeLead', { time: formatUtc(code.expiresAt) })}</p>
            <p className="alert-code">
              <code data-testid="alert-telegram-code-value">{code.code}</code>
            </p>
            {code.botUrl ? (
              <p>
                <a className="btn btn-primary" href={code.botUrl} target="_blank" rel="noreferrer" data-testid="alert-telegram-bot">
                  {text('alertChannels.openBot')}
                </a>
              </p>
            ) : (
              <p className="tier-b">{text('alertChannels.noBotLink')}</p>
            )}
            <p className="tier-b">{text('alertChannels.thenTest')}</p>
          </div>
        ) : (
          action.status?.kind !== 'read' && (
            <p className="tier-b" data-testid="alert-telegram-state">
              {telegramLine(tg, held.length > 0, chain, nowS, copy)}
            </p>
          )
        )}
        {/* #3573 — the link as the alert service holds it, from the owner's
            signed read, shown whether or not a link code is live (a code
            does not change what the service holds). Before a read, or when
            it failed, the browser's own line above stands, labelled as only
            that. */}
        <LinkStatus status={action.status} chain={chain} nowS={nowS} copy={copy} />
        {held.map((p) => (
            <p key={p.chainId} className="tier-a" data-testid="alert-telegram-pending">
              {p.effectiveAt === null
                ? format('alertChannels.unlinkPendingUntold', { chain: chainName(p.chainId) })
                : format('alertChannels.unlinkPending', { chain: chainName(p.chainId), time: formatUtc(p.effectiveAt) })}
            </p>
          ))}
        <div className="form-actions">
          {!codeLive && (
            <button type="button" className="btn btn-primary" disabled={signUpBlocked} onClick={() => gated('link')} data-testid="alert-telegram-link">
              {text(tg?.state === 'confirmed' ? 'alertChannels.linkAgain' : 'alertChannels.link')}
            </button>
          )}
          <button type="button" className={codeLive ? 'btn btn-primary' : 'btn'} disabled={action.busy} onClick={() => void run('test-alert')} data-testid="alert-telegram-test">
            {text('alertChannels.test')}
          </button>
          <button type="button" className="btn" disabled={action.busy} onClick={() => void run('unlink')} data-testid="alert-telegram-unlink">
            {text('alertChannels.unlink')}
          </button>
          <button type="button" className="btn" disabled={action.busy} onClick={() => void run('link-status')} data-testid="alert-telegram-status-check">
            {text('alertChannels.statusCheck')}
          </button>
        </div>
        <p className="tier-b">{text('alertChannels.statusNote')}</p>
      </div>

      <div className="card alert-channel" data-testid="alert-push">
        <h3>{text('alertChannels.pushTitle')}</h3>
        {push.state === 'pending' && <p className="tier-b">{text('alertChannels.pushChecking')}</p>}
        {push.state === 'error' && (
          <p className="tier-b" data-testid="alert-push-unknown">
            {format('alertChannels.pushUnknown', { reason: push.error ?? '' })}
          </p>
        )}
        {pushNow?.kind === 'available' && (
          <>
            <p className="tier-b" data-testid="alert-push-available">
              {format('alertChannels.pushAvailable', { channel: shortAddress(pushNow.channel) })}
            </p>
            {pushNow.scope === 'agent' && (
              <p className="tier-a" data-testid="alert-push-scope">
                {text('alertChannels.pushRemindersOnly')}
              </p>
            )}
            {known.push ? (
              <p className="tier-b" data-testid="alert-push-on">
                {format('alertChannels.pushOnHere', { time: formatUtc(known.push.at) })}
              </p>
            ) : (
              <button type="button" className="btn btn-primary" disabled={signUpBlocked} onClick={() => gated('push')} data-testid="alert-push-enable">
                {text('alertChannels.pushEnable')}
              </button>
            )}
            <p className="tier-b">
              {text('alertChannels.pushSubscribe')}{' '}
              <a href={pushChannelUrl(pushNow.channel)} target="_blank" rel="noreferrer" data-testid="alert-push-channel">
                {text('alertChannels.pushChannelLink')}
              </a>
            </p>
            <p className="tier-b">{text('alertChannels.pushOff')}</p>
          </>
        )}
        {pushNotOffered(pushNow) && (
          <p className="tier-b" data-testid="alert-push-not-offered">
            {text('alertChannels.pushNotOffered')}
          </p>
        )}
        {pushNow?.kind === 'unavailable' && !pushNotOffered(pushNow) && (
          <>
            <p className="tier-b" data-testid="alert-push-unavailable" data-reason={pushNow.reason}>
              {text('alertChannels.pushUnavailable')} {pushReason(pushNow.reason, copy)}
              {pushNow.rail && ` ${text(pushNow.rail === 'agent' ? 'alertChannels.pushRailAgent' : 'alertChannels.pushRailKeeper')}`}
            </p>
            {PUSH_SETUP_REASONS[pushNow.reason] && <p className="tier-b">{text('alertChannels.pushSetup')}</p>}
            {known.push && <p className="tier-b">{text('alertChannels.pushKept')}</p>}
          </>
        )}
      </div>

      <div className="card alert-channel" data-testid="alert-health">
        <h3>{text('alertChannels.healthTitle')}</h3>
        <p className="tier-b">{text('alertChannels.healthAlways')}</p>
        <p className="tier-b" data-testid="alert-health-bands">
          {format('alertChannels.healthBands', { warn: String(bands.warnHf), alert: String(bands.alertHf), critical: String(bands.criticalHf) })}{' '}
          {known.bands ? format('alertChannels.savedHere', { time: formatUtc(known.bands.at) }) : text('alertChannels.healthDefault')}
        </p>
        <p className="tier-a">{text('alertChannels.healthNoPromise')}</p>
        {isAdvanced && <BandsForm initial={bands} busy={action.busy} onSave={(b) => void run({ save: { bands: b } })} copy={copy} />}
      </div>

      <div className="card alert-channel" data-testid="alert-due">
        <h3>{text('alertChannels.dueTitle')}</h3>
        <p className="tier-b" data-testid="alert-due-state">
          {known.dueDate
            ? format(known.dueDate.on ? 'alertChannels.dueOnHere' : 'alertChannels.dueOffHere', { time: formatUtc(known.dueDate.at) })
            : text('alertChannels.dueDefault')}
        </p>
        <p className="tier-b" data-testid="alert-due-borrowing">
          {text('alertChannels.dueBorrowing')}
        </p>
        <button
          type="button"
          className="btn"
          disabled={action.busy}
          onClick={() => void run({ save: { dueDateReminders: known.dueDate?.on === false } })}
          data-testid="alert-due-toggle"
        >
          {text(known.dueDate?.on === false ? 'alertChannels.dueSwitchOn' : 'alertChannels.dueSwitchOff')}
        </button>
      </div>

      <div className="card alert-channel" data-testid="alert-outflow">
        <h3>{text('alertChannels.outflowTitle')}</h3>
        <p className="tier-b">{text('alertChannels.outflowLead')}</p>
        <p className="tier-b" data-testid="alert-outflow-state">
          {known.outflow ? format(OUTFLOW_SAVED[known.outflow.choice], { time: formatUtc(known.outflow.at) }) : text('alertChannels.outflowUnknown')}
        </p>
        {outflowKept && outflowSending === false && (
          <p className="tier-a" data-testid="alert-outflow-not-sending">
            {text(known.outflow ? 'alertChannels.outflowSavedNotSending' : 'alertChannels.outflowNotSending')}
          </p>
        )}
        {outflowKept && outflowSending === null && (
          <p className="tier-a" data-testid="alert-outflow-sending-unknown">
            {text('alertChannels.outflowSendingUnknown')}
          </p>
        )}
        {fields.state === 'error' && (
          <p className="tier-a" data-testid="alert-outflow-unread">
            {format('alertChannels.outflowServiceUnread', { reason: fields.error ?? '' })}
          </p>
        )}
        {fields.current !== null && !outflowKept && (
          <p className="tier-a" data-testid="alert-outflow-not-kept">
            {text('alertChannels.outflowNotKept')}
          </p>
        )}
        {outflowKept && (
        <div className="row-actions">
          {OUTFLOW_CHOICES.map((c) => (
            <button
              key={c}
              type="button"
              className="btn"
              aria-pressed={known.outflow?.choice === c}
              disabled={action.busy || known.outflow?.choice === c}
              onClick={() => void run({ save: { vaultOutflowAlerts: c } })}
              data-testid={`alert-outflow-${c}`}
            >
              {text(OUTFLOW_LABEL[c])}
            </button>
          ))}
        </div>
        )}
      </div>
      <WhyLink summaryKey="alertChannels.whySummary" detailKey="alertChannels.why" />
    </section>
  );
}

/** The save that keeps the alerts in force: the parts that wait, as they are
 *  now. A later save replaces what waits, and one that lessens nothing
 *  applies at once. */
function keepWaiting(known: KnownAlerts, bands: Bands): AlertSettingsChange {
  const waits = (part: AlertSettingPart) => known.waiting?.parts.includes(part) === true;
  return {
    ...(waits('health-levels') ? { bands } : {}),
    ...(waits('due-date-reminders') ? { dueDateReminders: true } : {}),
    // A choice made elsewhere is not known here; "always" keeps those alerts.
    ...(waits('vault-outflow') || waits('vault-outflow-default') ? { vaultOutflowAlerts: known.outflow?.choice ?? 'on' } : {}),
  };
}

/** #3434 — the vault outflow alert choices, in the order they are offered. */
const OUTFLOW_CHOICES = ['default', 'on', 'off'] as const;
const OUTFLOW_LABEL: Record<(typeof OUTFLOW_CHOICES)[number], CopyKey> = {
  default: 'alertChannels.outflowDefault',
  on: 'alertChannels.outflowAlways',
  off: 'alertChannels.outflowNever',
};
const OUTFLOW_SAVED: Record<(typeof OUTFLOW_CHOICES)[number], CopyKey> = {
  default: 'alertChannels.outflowDefaultHere',
  on: 'alertChannels.outflowAlwaysHere',
  off: 'alertChannels.outflowNeverHere',
};

/** The configuration problems the alert service names when push cannot be
 *  offered (the service's own reason codes); each is a setting of this
 *  deployment, said as such, never shown as a passing outage. */
const PUSH_SETUP_REASONS: Readonly<Record<string, CopyKey>> = {
  'signer-unset': 'alertChannels.pushReasonSignerUnset',
  'signer-malformed': 'alertChannels.pushReasonSignerMalformed',
  'signer-unsupported': 'alertChannels.pushReasonSignerUnsupported',
  'channel-malformed': 'alertChannels.pushReasonChannelMalformed',
  'channel-mismatch': 'alertChannels.pushReasonChannelMismatch',
};

function pushReason(reason: string, { text, format }: CopyAccess): string {
  const key = PUSH_SETUP_REASONS[reason];
  return key ? text(key) : format('alertChannels.pushReasonOther', { reason });
}

function chainName(id: number): string {
  return SUPPORTED_CHAINS.find((c) => c.chainId === id)?.name ?? `network ${id}`;
}

function telegramLine(tg: KnownAlerts['telegram'], holds: boolean, chain: SupportedChain, nowS: number, { text, format }: CopyAccess): string {
  if (!tg) return format('alertChannels.telegramNone', { chain: chain.name });
  if (tg.state === 'confirmed') return format('alertChannels.telegramConfirmed', { time: formatUtc(tg.at) });
  if (tg.state === 'code') return format(tg.expiresAt > nowS ? 'alertChannels.telegramCodeHere' : 'alertChannels.telegramCodeOld', { time: formatUtc(tg.at) });
  if (tg.scope === 'wallet') return format(holds ? 'alertChannels.telegramUnlinkedWalletHeld' : 'alertChannels.telegramUnlinkedWallet', { time: formatUtc(tg.at) });
  return text('alertChannels.telegramUnlinkedChain') + ' ' + format('alertChannels.unlinkedAt', { chain: chain.name, time: formatUtc(tg.at) });
}

/** #3573 — the Telegram link as the alert service last answered the
 *  owner's signed read in this tab: linked or not, with any removal or chat
 *  move waiting; or that the read failed; or, before any read, that the
 *  link's status is the service's answer and not this browser's record. */
function LinkStatus({ status, chain, nowS, copy }: { status: LinkStatusRead | null; chain: SupportedChain; nowS: number; copy: CopyAccess }) {
  const { text, format } = copy;
  if (status === null) {
    return (
      <p className="tier-b" data-testid="alert-telegram-status" data-status="unread">
        {text('alertChannels.statusUnread')}
      </p>
    );
  }
  if (status.kind === 'failed') {
    return (
      <p className="tier-a" data-testid="alert-telegram-status" data-status="failed">
        {format('alertChannels.statusFailed', { time: formatUtc(status.at), chain: chain.name })}
      </p>
    );
  }
  const a = status.answer;
  if (!a.linked) {
    return (
      <p className="tier-b" data-testid="alert-telegram-status" data-status="not-linked">
        {format('alertChannels.statusNotLinked', { chain: chain.name, time: formatUtc(status.at) })}
      </p>
    );
  }
  const p = a.pending;
  return (
    <>
      <p className="tier-b" data-testid="alert-telegram-status" data-status="linked">
        {format('alertChannels.statusLinked', { chain: chain.name, time: formatUtc(status.at) })}
      </p>
      {p && (
        <p className="tier-a" data-testid="alert-telegram-status-pending" data-kind={p.kind}>
          {p.effectiveAt === null
            ? text(p.kind === 'unlink' ? 'alertChannels.statusRemovalPendingUntold' : 'alertChannels.statusMovePendingUntold')
            : format(p.kind === 'unlink' ? 'alertChannels.statusRemovalPending' : 'alertChannels.statusMovePending', { time: formatUtc(p.effectiveAt) })}
          {p.effectiveAt !== null && p.effectiveAt <= nowS && ` ${text('alertChannels.statusDue')}`}
        </p>
      )}
    </>
  );
}

function BandsForm({ initial, busy, onSave, copy }: { initial: Bands; busy: boolean; onSave: (b: Bands) => void; copy: CopyAccess }) {
  const { text } = copy;
  const [warn, setWarn] = useState(String(initial.warnHf));
  const [alert, setAlert] = useState(String(initial.alertHf));
  const [critical, setCritical] = useState(String(initial.criticalHf));
  const bands: Bands = { warnHf: parseBand(warn), alertHf: parseBand(alert), criticalHf: parseBand(critical) };
  const problem = bandsProblem(bands);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (problem === null) onSave(bands);
  };
  return (
    <form className="alert-bands" onSubmit={submit} data-testid="alert-bands-form">
      <p className="tier-b">{text('alertChannels.bandsLead')}</p>
      <div className="alert-bands-row">
        <label>
          {text('alertChannels.bandWarn')}
          <input inputMode="decimal" value={warn} onChange={(e) => setWarn(e.target.value)} data-testid="alert-band-warn" />
        </label>
        <label>
          {text('alertChannels.bandAlert')}
          <input inputMode="decimal" value={alert} onChange={(e) => setAlert(e.target.value)} data-testid="alert-band-alert" />
        </label>
        <label>
          {text('alertChannels.bandCritical')}
          <input inputMode="decimal" value={critical} onChange={(e) => setCritical(e.target.value)} data-testid="alert-band-critical" />
        </label>
      </div>
      {problem !== null && (
        <p className="tier-b" data-testid="alert-bands-problem">
          {text(`alertChannels.bands_${problem}` as CopyKey)}
        </p>
      )}
      <button type="submit" className="btn" disabled={busy || problem !== null} data-testid="alert-bands-save">
        {text('alertChannels.bandsSave')}
      </button>
    </form>
  );
}

/** The name of a kept request's action, as the reader knows it. */
function pendingActionKey(a: AlertAction): CopyKey {
  if (a === 'link') return 'alertChannels.pendingLink';
  if (a === 'unlink') return 'alertChannels.pendingUnlink';
  if (a === 'test-alert') return 'alertChannels.pendingTest';
  if (a === 'link-status') return 'alertChannels.pendingStatus';
  return 'alertChannels.pendingSave';
}

/** #3836 — a request this browser started and the alert service has not
 *  answered: what it is, when it started, until when only this browser can
 *  finish it, and Finish or Discard. One past its limit offers Discard
 *  only. */
function PendingRequest({ pending, nowS, busy, finishBlocked, onFinish, onDiscard, copy }: { pending: PendingAlert; nowS: number; busy: boolean; finishBlocked: boolean; onFinish: () => void; onDiscard: () => void; copy: CopyAccess }) {
  const { text, format } = copy;
  const expiresAt = pendingExpiresAt(pending);
  const expired = expiresAt < nowS;
  const days = String(PENDING_MAX_AGE_S / 86_400);
  return (
    <div className="card alert-channel" data-testid="alert-pending" data-expired={expired ? 'true' : 'false'}>
      <h3>{text('alertChannels.pendingTitle')}</h3>
      <p className="tier-a">
        {format('alertChannels.pendingWhat', { action: text(pendingActionKey(pending.action)), started: formatUtc(pending.issuedAt) })}
      </p>
      {expired ? (
        <p className="tier-a">{format('alertChannels.pendingExpired', { days })}</p>
      ) : (
        <>
          <p className="tier-a">{format('alertChannels.pendingUntil', { time: formatUtc(expiresAt) })}</p>
          <p className="tier-b">{text('alertChannels.pendingKey')}</p>
          <p className="tier-b">{format('alertChannels.pendingHow', { days })}</p>
        </>
      )}
      <div className="form-actions">
        {!expired && (
          <button type="button" className="btn btn-primary" disabled={busy || finishBlocked} onClick={onFinish} data-testid="alert-pending-finish">
            {text('alertChannels.pendingFinish')}
          </button>
        )}
        <button type="button" className="btn" disabled={busy} onClick={onDiscard} data-testid="alert-pending-discard">
          {text('alertChannels.pendingDiscard')}
        </button>
      </div>
    </div>
  );
}

/** What the last signed action did, in words: the run's phase, or the
 *  service's answer, or why nothing changed. */
function RunLine({ run, chain, copy }: { run: AlertRun; chain: SupportedChain; copy: CopyAccess }) {
  if (run.phase === 'idle') return null;
  const [tone, line] = runWords(run, chain, copy);
  // The reference names the request that failed (#3922); a success needs none.
  const reference = run.phase === 'unreachable' || (run.phase === 'answered' && !run.answer.ok) ? run.reference : null;
  return (
    <div data-testid="alert-run" data-phase={run.phase} data-problem={run.phase === 'answered' && !run.answer.ok ? run.answer.problem : ''}>
      <Notice tone={tone} tier={tone === 'warn' ? 'A' : 'B'}>
        {line}
        <ServiceReference reference={reference} />
      </Notice>
    </div>
  );
}

function runWords(run: Exclude<AlertRun, { phase: 'idle' }>, chain: SupportedChain, { text, format }: CopyAccess): ['info' | 'ok' | 'warn', string] {
  switch (run.phase) {
    case 'signing':
      return ['info', text('alertChannels.signing')];
    case 'sending':
      return ['info', text('alertChannels.sending')];
    case 'declined':
      return ['warn', text('alertChannels.declined')];
    case 'unreachable':
      return ['warn', format('alertChannels.unreachable', { reason: run.message })];
    case 'answered': {
      const a = run.answer;
      if (!a.ok) {
        return [
          'warn',
          a.problem === 'other'
            ? format('alertChannels.problem_other', { status: String(a.status) })
            : format(`alertChannels.problem_${a.problem}` as CopyKey, { chain: chain.name }),
        ];
      }
      if (a.action === 'link') return ['ok', text('alertChannels.doneLink')];
      if (a.action === 'test-alert') return ['ok', text('alertChannels.doneTest')];
      if (a.action === 'link-status') return ['ok', text('alertChannels.doneStatus')];
      if (a.action === 'unlink') {
        if (a.pending.length > 0) return ['ok', text(a.scope === 'wallet' ? 'alertChannels.doneUnlinkWalletHeld' : 'alertChannels.doneUnlinkChainHeld')];
        return ['ok', a.scope === 'wallet' ? text('alertChannels.doneUnlinkWallet') : format('alertChannels.doneUnlinkChain', { chain: chain.name })];
      }
      if (a.waiting) return ['ok', text('alertChannels.doneSaveWaiting')];
      return ['ok', text(a.push === 'kept' ? 'alertChannels.doneSaveKept' : 'alertChannels.doneSave')];
    }
  }
}
