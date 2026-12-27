/**
 * Alerts card (#1033) — Telegram + Push rails with naive-user
 * OUTCOME toggles, in Settings.
 *
 * Design decisions this card encodes:
 *  - Outcomes, not numbers: "before a repayment is due" and "if my
 *    loan gets risky" — the raw HF bands live behind the existing
 *    advanced-mode reveal with the same 1.5/1.2/1.05 defaults
 *    apps/defi exposes directly.
 *  - No claim-ready toggle: the backend has no claim-ready detector
 *    yet, and this surface never promises what won't arrive.
 *  - Fail-closed: without VITE_AGENT_ORIGIN the card says so and
 *    fires nothing.
 *  - One honest privacy sentence + a working Unlink (the agent's
 *    /unlink/telegram, added with this feature).
 *  - The link's status is the agent's answer to a signed read (#3573):
 *    linked, not linked, or a removal or chat change waiting until a
 *    stated time. This browser's own record is shown only as unconfirmed
 *    before a read, a read that fails says the status is not known, and
 *    Unlink always works regardless.
 *  - Push is offered only when the agent says its rail can send
 *    (#2251), and the subscribe link opens the channel the agent posts
 *    as. An unavailable rail, or one the card could not ask about, is
 *    stated instead of offering an opt-in that would do nothing.
 *  - The on-chain consent to be charged for paid Push (#2723) sits below
 *    the rail, in `PaidPushConsent`, read from the chain and offered only
 *    where the agent says Push is billed; withdrawing it always works.
 *  - Every request names a key only this browser holds (#3836), and a
 *    request a multi-signature wallet is still approving is kept here: the
 *    card says so, states how long it can wait, and offers to finish or
 *    discard it.
 */
import { useLayoutEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BellRing } from 'lucide-react';
import { useAccount, useConfig } from 'wagmi';
import { useMode } from '../app/ModeContext';
import { chainDisplayName } from '../chain/chains';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import { useTermsBlockNonExitWrites } from '../contracts/diamond';
import { PaidPushConsent } from './PaidPushConsent';
import { createShownScope, scopeKey } from '../lib/shownScope';
import { WalletMovedWhileWaiting, signAccountMessage } from '../lib/accountMessageSigner';
import {
  addsAlertOptIn,
  alertsConfigured,
  bandsValid,
  fetchTelegramLinkStatus,
  telegramStartMessage,
  issueTelegramLink,
  loadAlertPrefs,
  prefsAfterSave,
  fetchPushStatus,
  saveAlertPrefs,
  sendTestTelegramAlert,
  storeAlertPrefs,
  unlinkTelegram,
  type AlertPrefs,
  type TelegramLink,
  type TelegramLinkStatus,
  type TelegramLinkedChat,
} from '../data/alerts';
import {
  ALERT_REQUEST_MAX_AGE_SECONDS,
  clearPendingAlertRequest,
  loadPendingAlertRequest,
  pendingExpiresAt,
  pendingRequestObsolete,
  type PendingAlertRequest,
} from '../data/alertRequest';
import type { WaitingSettings } from '@vaipakam/lib/alertSettingsWaiting';
import { AlertPhraseSection } from './AlertPhraseSection';
import { ServiceReference } from './ServiceReference';
import { referenceOf } from '../lib/serviceRequest';
import { isUserRejection } from '../lib/errors';

export function AlertsCard() {
  const { address } = useAccount();
  const wagmiConfig = useConfig();
  const termsVerdict = useTermsBlockNonExitWrites();
  const { readChain } = useActiveChain();
  const { isAdvanced } = useMode();
  const chainId = readChain.chainId;

  const initial = useMemo(
    () => (address ? loadAlertPrefs(chainId, address) : null),
    [address, chainId],
  );
  const [prefs, setPrefs] = useState<AlertPrefs | null>(initial);
  const [link, setLink] = useState<TelegramLink | null>(null);
  // #3573 — the link's status as the alert service last answered here, or
  // why it could not be read. In memory only: a reload reads it again.
  const [linkRead, setLinkRead] = useState<LinkRead>({ kind: 'unread' });
  const [statusChecking, setStatusChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  // The phrase section's own request (a signature, then the service's
  // answer). Every signed request here shares one pending-request slot,
  // so the card's controls wait for it too.
  const [phraseBusy, setPhraseBusy] = useState(false);
  const anyBusy = busy || phraseBusy;
  const [notice, setNoticeText] = useState<string | null>(null);
  // #3922 — a notice can report a refusal the agent answered (Push not
  // saved); its reference rides beside it and is cleared with it.
  const [noticeRef, setNoticeRef] = useState<string | null>(null);
  const setNotice = (text: string | null, reference: string | null = null) => {
    setNoticeText(text);
    setNoticeRef(text === null ? null : reference);
  };
  const [error, setErrorText] = useState<string | null>(null);
  // #3922 — the agent's request reference for the failure shown, if it came
  // from the agent; cleared with the message.
  const [errorRef, setErrorRef] = useState<string | null>(null);
  // Where the last action's notice or refusal is shown: beside the Telegram
  // link controls for a link, status, test or unlink, beside the alert
  // switches for a settings save. A refusal shown far from the button that
  // caused it reads as "nothing happened".
  const [feedbackAt, setFeedbackAt] = useState<'telegram' | 'settings'>('settings');
  const setError = (text: string | null, reference: string | null = null) => {
    setErrorText(text);
    setErrorRef(text === null ? null : reference);
  };
  // #3836 — a request this browser started and the wallet has not answered
  // yet (a multi-signature wallet's owners may take days). Re-read after
  // every request, since sending one keeps or drops it.
  const [pending, setPending] = useState<PendingAlertRequest | null>(() =>
    address ? loadPendingAlertRequest(chainId, address) : null,
  );
  // #3346 — a kept phrase request the owner chose to finish; the phrase
  // section finishes it (a set needs the phrase typed again).
  const [phraseResume, setPhraseResume] = useState<PendingAlertRequest | null>(null);
  // Re-derive when the wallet/chain changes (state init runs once).
  const currentScope = scopeKey(chainId, address);
  const [scope, setScope] = useState(currentScope);
  // An action's answer can arrive after the wallet or network changed (a
  // multi-signature wallet may take days): it is written to the card only
  // while the card still shows the wallet and network that signed it.
  const [shown] = useState(() => createShownScope(currentScope));
  useLayoutEffect(() => shown.show(currentScope), [shown, currentScope]);
  /** Re-reads the kept request of the scope an action started under, and
   *  shows it only if the card still shows that scope. */
  const refreshPending = (forScope = currentScope, forChain = chainId, forWallet = address) =>
    shown.ifShowing(forScope, () =>
      setPending(forWallet ? loadPendingAlertRequest(forChain, forWallet) : null),
    );
  if (scope !== currentScope) {
    setScope(currentScope);
    setPrefs(address ? loadAlertPrefs(chainId, address) : null);
    setPending(address ? loadPendingAlertRequest(chainId, address) : null);
    setPhraseResume(null);
    setLink(null);
    setLinkRead({ kind: 'unread' });
    setNotice(null);
    setError(null);
  }

  const configured = alertsConfigured();
  // #2251 — whether Push can be sent is the AGENT's answer, read before the
  // opt-in is offered, and the channel the subscribe link opens is the one
  // the agent posts as. Never inferred from a build-time address.
  const pushStatus = useQuery({
    queryKey: ['pushStatus'],
    queryFn: fetchPushStatus,
    enabled: configured,
    staleTime: 60_000,
  });
  const pushRail = pushStatus.data?.rail;


  /**
   * #1961 review round 8 P1 — enrolment is gated, opting out is not.
   *
   * `/settings` is exempt so a held user can revoke a token allowance,
   * which also exposed every control on this card. None of them reaches
   * `useDiamondWrite` — linking signs and posts to the agent, saving
   * writes the agent's threshold record — so the write gate cannot see
   * them, and neither the agent nor the indexer carries a Terms check.
   *
   * The direction decides: turning something ON, or linking a channel,
   * is enrolment and waits for acceptance. Turning something OFF, or
   * unlinking, is an opt-out and must always work — the same rule as
   * keeper and fee-consent revocation, applied to a surface that never
   * touches the chain.
   */
  async function termsBlockEnrolment(): Promise<string | null> {
    const v = await termsVerdict();
    if (v === 'ok') return null;
    return v === 'unknown'
      ? copy.errors.termsCheckUnavailable
      : copy.errors.termsNotAccepted;
  }

  // #3836 — every alert request is signed through this: a Safe App's
  // proposal is waited on until its owners approve, the request kept in
  // this browser meanwhile, so the page can also be closed and the request
  // finished later.
  async function signForRequest(message: string): Promise<string> {
    try {
      return await signAccountMessage(wagmiConfig, message, () => setNotice(copy.alerts.awaitingOwners));
    } catch (e) {
      if (e instanceof WalletMovedWhileWaiting) throw new Error(copy.alerts.walletMovedWhileAwaiting);
      throw e;
    }
  }

  async function persist(
    next: AlertPrefs,
    opts?: { dueDateChanged?: boolean; bandsChanged?: boolean },
    resume?: PendingAlertRequest,
  ) {
    // `prefs` is the direction baseline and is required, not optional —
    // every caller below is inside the branch that renders only once it
    // is loaded, and the guard makes that reachability explicit rather
    // than papering over it with a nullable comparison.
    if (!address || !prefs) return;
    // Only an ENROLMENT is held — a save that ADDS an opt-in. Turning
    // one off, or tuning bands, goes through whatever the Terms say.
    // The direction is compared per field against what is stored now;
    // see `addsAlertOptIn` for why the round-8 "is anything still on
    // afterwards" test was the wrong question.
    //
    // #4240 — scope and busy are taken BEFORE the Terms check: it can
    // wait for a read that has not landed yet, and neither a second click
    // nor a wallet switch in that wait may change what this save is for.
    const mine = currentScope;
    setBusy(true);
    setFeedbackAt('settings');
    setError(null);
    setNotice(null);
    if (addsAlertOptIn(prefs, next)) {
      const blocked = await termsBlockEnrolment();
      if (blocked) {
        setError(blocked);
        setBusy(false);
        return;
      }
    }
    try {
      // dueDateChanged rides through so the field is sent ONLY when
      // this save is the user flipping that toggle — any other save
      // omits it and the agent preserves the stored value (a fresh
      // device's defaults must not undo an opt-out made elsewhere).
      // Every save is signed by the wallet over a message naming what it
      // changes (#2754); the agent stores nothing unsigned.
      // bandsChanged mirrors it for the risky lane (#2000): the bands
      // carry that lane's state, so they are sent only when this save
      // is the user touching the toggle or the advanced numbers — any
      // other save omits them and the agent preserves what is stored.
      const { push, pushRefusalReference, waiting } = await saveAlertPrefs(address, chainId, next, {
        dueDateChanged: opts?.dueDateChanged,
        bandsChanged: opts?.bandsChanged,
        signMessage: signForRequest,
        resume,
      });
      // #2251 — the agent stores a NEW Push opt-in only where it can send,
      // and keeps one already stored. `unavailable` therefore means Push is
      // not stored for this wallet (the rest of the save landed): it shows
      // off here too, and the card re-reads the rail's status.
      const refusedEnable = push === 'unavailable';
      // A part that waits on a protected account has not changed yet, so the
      // card keeps its old value and says when the change takes effect
      // (`waitingLine`).
      const applied = prefsAfterSave(prefs, next, waiting);
      const saved = refusedEnable ? { ...applied, pushEnabled: false } : applied;
      storeAlertPrefs(chainId, address, saved);
      shown.ifShowing(mine, () => {
        setPrefs(saved);
        if (refusedEnable) {
          void pushStatus.refetch();
          setNotice(copy.alerts.pushNotSaved, pushRefusalReference);
        } else {
          // With a part waiting, the line below the switches says what was saved.
          setNotice(waiting ? null : copy.alerts.saved);
        }
      });
    } catch (e) {
      shown.ifShowing(mine, () => setError(e instanceof Error ? e.message : String(e), referenceOf(e)));
    } finally {
      setBusy(false);
      refreshPending(mine, chainId, address);
    }
  }

  async function startLink(resume?: PendingAlertRequest) {
    // #4240 — scope and busy before the Terms check, as in `persist`.
    if (!address) return;
    const mine = currentScope;
    setBusy(true);
    setFeedbackAt('telegram');
    setError(null);
    setNotice(null);
    const blockedLink = await termsBlockEnrolment();
    if (blockedLink) {
      setError(blockedLink);
      setBusy(false);
      return;
    }
    try {
      // Deliberately NO pre-save here: on a fresh device the local
      // prefs are the DEFAULTS, and writing them before the handshake
      // would clobber whatever the wallet already configured
      // elsewhere. The agent tolerates a missing row during the
      // handshake (locale falls back to 'en'), so linking alone must
      // never write settings.
      //
      // The wallet signs a free ownership proof first — the agent
      // refuses to issue a link code without it, so nobody can point
      // another wallet's alerts at their own Telegram.
      const issued = await issueTelegramLink(address, chainId, signForRequest, resume);
      shown.ifShowing(mine, () => setLink(issued));
    } catch (e) {
      shown.ifShowing(mine, () => setError(e instanceof Error ? e.message : String(e), referenceOf(e)));
    } finally {
      setBusy(false);
      refreshPending(mine, chainId, address);
    }
  }

  // UX-012 — a REAL round-trip replaces the old self-attested "I've
  // done it" button: the agent pushes a test message to the linked
  // chat, and we only record "linked" once that send succeeds. A
  // fumbled handshake (code never sent to the bot) now surfaces as an
  // honest "we couldn't find your chat" instead of silently dropping
  // every future alert.
  async function sendTest(resume?: PendingAlertRequest) {
    if (!address || !prefs) return;
    const mine = currentScope;
    setBusy(true);
    setFeedbackAt('telegram');
    setError(null);
    setNotice(null);
    try {
      const result = await sendTestTelegramAlert(
        address,
        chainId,
        signForRequest,
        resume,
      );
      if (result.kind === 'sent') {
        const next = { ...prefs, telegramLinked: true };
        storeAlertPrefs(chainId, address, next);
        shown.ifShowing(mine, () => {
          setPrefs(next);
          setLink(null);
          // The service found the chat and sent to it: that much it has
          // said. Whether a change waits there is the status read's.
          // A status already read says more, so it stays.
          setLinkRead((known) =>
            known.kind === 'read' && known.status.kind === 'linked'
              ? known
              : {
                  kind: 'read',
                  status: { kind: 'linked', linkedAt: null, pending: null, chat: null },
                  at: Math.floor(Date.now() / 1000),
                  source: 'test',
                },
          );
          setNotice(copy.alerts.testAlertSent);
        });
      } else if (link) {
        shown.ifShowing(mine, () => setError(copy.alerts.testAlertNotLinked, result.reference));
      } else {
        // No code is waiting for the bot: the service has simply said that
        // it holds no chat, which is the status itself.
        const next = { ...prefs, telegramLinked: false };
        storeAlertPrefs(chainId, address, next);
        shown.ifShowing(mine, () => {
          setPrefs(next);
          setLinkRead({ kind: 'read', status: { kind: 'not-linked' }, at: Math.floor(Date.now() / 1000), source: 'test' });
        });
      }
    } catch (e) {
      shown.ifShowing(mine, () => setError(e instanceof Error ? e.message : String(e), referenceOf(e)));
    } finally {
      setBusy(false);
      refreshPending(mine, chainId, address);
    }
  }

  /** #3573 — ask the alert service for the link's status on this network:
   *  a signed read (free). Its answer is what the card states, and this
   *  browser's record follows it. A read that fails is stated as such,
   *  never replaced by that record. */
  async function checkStatus(resume?: PendingAlertRequest) {
    if (!address || !prefs) return;
    const mine = currentScope;
    const forChain = chainId;
    setBusy(true);
    setFeedbackAt('telegram');
    setStatusChecking(true);
    setError(null);
    setNotice(null);
    try {
      const status = await fetchTelegramLinkStatus(address, forChain, signForRequest, resume);
      const next = { ...loadAlertPrefs(forChain, address), telegramLinked: status.kind === 'linked' };
      storeAlertPrefs(forChain, address, next);
      shown.ifShowing(mine, () => {
        setPrefs(next);
        setLinkRead({ kind: 'read', status, at: Math.floor(Date.now() / 1000), source: 'service' });
      });
    } catch (e) {
      shown.ifShowing(mine, () => {
        // A refusal in the wallet asked nothing: the card's state stands.
        if (isUserRejection(e)) setError(e instanceof Error ? e.message : String(e));
        else setLinkRead({ kind: 'unreachable', message: e instanceof Error ? e.message : String(e), reference: referenceOf(e) });
      });
    } finally {
      setBusy(false);
      setStatusChecking(false);
      refreshPending(mine, chainId, address);
    }
  }

  // UX-012 / Codex #1175 — abandon the issued (possibly expired, 10-min
  // TTL) code and return to the Link step, so a stale code isn't a dead
  // end: "send the code above" can't succeed once it's expired, and the
  // start-link button is hidden while `link` is set.
  function startOver() {
    setLink(null);
    setError(null);
    setNotice(null);
  }

  async function doUnlink(resume?: PendingAlertRequest) {
    if (!address || !prefs) return;
    // Captured at the click (#2013 r6): the completion can land after
    // a network switch, and the chain-scoped notice must name the
    // network the unlink actually covered — never "this network".
    const forChain = chainId;
    const mine = currentScope;
    setBusy(true);
    setFeedbackAt('telegram');
    setError(null);
    setNotice(null);
    try {
      // Signed like linking — otherwise anyone could silently switch
      // off another wallet's risk alerts.
      const outcome = await unlinkTelegram(
        address,
        forChain,
        signForRequest,
        resume,
      );
      if (outcome.protectionUnknown) {
        shown.ifShowing(mine, () => setError(copy.alerts.unlinkProtectionUnknown, outcome.reference));
        return;
      }
      // #3246 — under protected mode a chat is not removed at once: it
      // keeps getting alerts for the account's delay, which starts only
      // once that chat has received our notice. The card is about
      // `forChain`, so it reads that chain's entry: still pending there →
      // the card stays linked; cleared here but pending elsewhere → it
      // says unlinked here and names the networks still waiting.
      const here = outcome.pending.find((p) => p.chainId === forChain);
      if (here) {
        shown.ifShowing(mine, () => {
          setLinkRead({
            kind: 'read',
            status: { kind: 'linked', linkedAt: null, pending: { kind: 'unlink', effectiveAt: here.effectiveAt, delaySeconds: null }, chat: null },
            at: Math.floor(Date.now() / 1000),
            source: 'unlink',
          });
          setNotice(
            here.effectiveAt === null
              ? copy.alerts.unlinkPendingUntold
              : copy.alerts.unlinkPending(new Date(here.effectiveAt * 1000).toLocaleString()),
          );
        });
        return;
      }
      const next = { ...prefs, telegramLinked: false };
      storeAlertPrefs(forChain, address, next);
      shown.ifShowing(mine, () => {
        setPrefs(next);
        setLinkRead({ kind: 'read', status: { kind: 'not-linked' }, at: Math.floor(Date.now() / 1000), source: 'unlink' });
        setNotice(
          outcome.pending.length > 0
            ? copy.alerts.unlinkedOthersPending(
                outcome.pending.map((p) => chainDisplayName(p.chainId) ?? String(p.chainId)).join(', '),
              )
            : outcome.scope === 'chain'
              ? copy.alerts.unlinkedChainOnly(chainDisplayName(forChain) ?? String(forChain))
              : copy.alerts.unlinked,
        );
      });
    } catch (e) {
      shown.ifShowing(mine, () => setError(e instanceof Error ? e.message : String(e), referenceOf(e)));
    } finally {
      setBusy(false);
      refreshPending(mine, chainId, address);
    }
  }

  /** #3836 — finish this browser's pending request: the wallet is asked for
   *  the same approval again, and the request is sent as it was made. */
  function finishPending(req: PendingAlertRequest) {
    // #4888 — an older signed text can never be finished; only discarded.
    if (pendingRequestObsolete(req)) return;
    if (req.kind === 'link') void startLink(req);
    else if (req.kind === 'unlink') void doUnlink(req);
    else if (req.kind === 'test-alert') void sendTest(req);
    else if (req.kind === 'link-status') void checkStatus(req);
    else if (req.kind === 'set-phrase' || req.kind === 'clear-phrase') setPhraseResume(req);
    else {
      const ctx = req.context as
        | { prefs?: AlertPrefs; dueDateChanged?: boolean; bandsChanged?: boolean }
        | undefined;
      if (!ctx?.prefs) {
        // A kept save without the settings it was for cannot be finished.
        discardPending();
        return;
      }
      void persist(ctx.prefs, { dueDateChanged: ctx.dueDateChanged, bandsChanged: ctx.bandsChanged }, req);
    }
  }

  function discardPending() {
    if (!address) return;
    clearPendingAlertRequest(chainId, address);
    setPhraseResume(null);
    refreshPending();
  }

  // What waits under protected mode, and the parts of it this card can save again.
  const waiting = prefs?.waiting ?? null;
  const keepParts = waiting ? waitsHere(waiting) : undefined;

  // The last action's notice and refusal, shown where that action was taken.
  const feedback = (
    <>
      {notice ? (
        <p className="muted" style={{ margin: 0 }} data-testid="alerts-notice">
          {notice}
          <ServiceReference reference={noticeRef} />
        </p>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert" data-testid="alerts-error">
          <span className="banner-body">
            {error}
            <ServiceReference reference={errorRef} />
          </span>
        </div>
      ) : null}
    </>
  );

  const confirmedLinked = linkRead.kind === 'read' && linkRead.status.kind === 'linked';
  const confirmedUnlinked = linkRead.kind === 'read' && linkRead.status.kind === 'not-linked';
  const statusUnknown = linkRead.kind === 'unread' || linkRead.kind === 'unreachable';
  // Linking is offered unless the service has said a chat is linked here.
  const showLinkButton = !confirmedLinked;

  return (
    <section className="card">
      <div className="card-title">
        <BellRing aria-hidden />
        <h2 style={{ margin: 0 }}>{copy.alerts.title}</h2>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>{copy.alerts.lede}</p>

      {!configured ? (
        <div className="stack" style={{ gap: 12 }}>
          <p className="muted" style={{ margin: 0 }}>{copy.alerts.notConfigured}</p>
          {/* #2723 — a consent stored on chain stays withdrawable even from a
              deployment with no alert service; with no service to ask, the
              billing posture is unknown and nothing is offered but that. */}
          {address ? <PaidPushConsent billing={undefined} offered /> : null}
        </div>
      ) : !address || !prefs ? (
        <p className="muted">{copy.alerts.connectFirst}</p>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          <p className="muted" style={{ margin: 0 }}>{copy.alerts.privacy} {copy.alerts.privacyChatName}</p>
          <p className="muted" style={{ margin: 0 }}>
            {copy.alerts.multisigNote(ALERT_REQUEST_MAX_AGE_SECONDS / 86_400)}
          </p>

          {pending ? (
            <div className="banner banner-info" role="status">
              <div className="banner-body stack" style={{ gap: 8 }}>
                <strong>{copy.alerts.pendingTitle}</strong>
                <span>
                  {copy.alerts.pendingBody(
                    pendingKindLabel(pending),
                    new Date(pending.issuedAt * 1000).toLocaleString(),
                    new Date(pendingExpiresAt(pending) * 1000).toLocaleString(),
                  )}
                </span>
                {pendingRequestObsolete(pending) ? (
                  <span data-testid="alert-pending-obsolete">{copy.alerts.pendingObsolete}</span>
                ) : null}
                <div className="cluster">
                  {pendingRequestObsolete(pending) ? null : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => finishPending(pending)}
                      disabled={anyBusy}
                    >
                      {copy.alerts.pendingFinish}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={discardPending}
                    disabled={anyBusy}
                  >
                    {copy.alerts.pendingDiscard}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {link ? (
            <div className="stack" style={{ gap: 8 }}>
              <p style={{ margin: 0 }}>{copy.alerts.linkIssued}</p>
              <pre className="mono" style={{ fontSize: 18, margin: 0 }}>{link.code}</pre>
              {/* Which Telegram account this links: the one that sends the
                  code. The bot link sends it from whichever account is open
                  on this device, without asking, so another account sends
                  the message below itself. */}
              <p className="muted" style={{ margin: 0 }} data-testid="telegram-link-which-account">
                {copy.alerts.linkIssuedAccount}{' '}
                {link.botName ? copy.alerts.linkIssuedBotName(link.botName) : ''}
              </p>
              <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }} data-testid="telegram-link-start-message">
                {telegramStartMessage(link.code)}
              </pre>
              <div className="cluster">
                {link.botUrl ? (
                  <a
                    className="btn btn-primary"
                    href={link.botUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {copy.alerts.openBot}
                  </a>
                ) : null}
                {/* UX-012 — prove the link with a real message instead
                    of the old self-attested confirm. */}
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void sendTest()}
                  disabled={anyBusy}
                >
                  {busy
                    ? copy.alerts.testAlertSending
                    : copy.alerts.testAlertButton}
                </button>
                {/* UX-012 — recover from an expired code (10-min TTL):
                    abandon it and return to the Link step for a fresh
                    one, instead of being stuck showing a dead code. */}
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={startOver}
                  disabled={anyBusy}
                >
                  {copy.alerts.startOver}
                </button>
              </div>
              <span className="muted">{copy.alerts.testAlertNote}</span>
            </div>
          ) : (
            <div className="stack" style={{ gap: 12 }} data-testid="telegram-link-status">
              {/* #3573 — the link's status is the alert service's answer to a
                  signed read. Before one is made, this browser's own record
                  is only the optimistic state after a handshake; a read that
                  could not be made says so, and nothing stands in for it. */}
              <TelegramStatusLines read={linkRead} locallyLinked={prefs.telegramLinked} />
              {showLinkButton ? (
                <p style={{ margin: 0 }} data-testid="telegram-link-effect">{copy.alerts.linkSignEffect}</p>
              ) : null}
              <div className="cluster" style={{ alignItems: 'center' }}>
                {showLinkButton ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void startLink()}
                    disabled={anyBusy}
                    title={copy.alerts.linkSignNote}
                  >
                    {copy.alerts.linkButton}
                  </button>
                ) : null}
                {confirmedLinked ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void doUnlink()}
                    disabled={anyBusy}
                  >
                    {copy.alerts.unlink}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void checkStatus()}
                  disabled={anyBusy}
                  data-testid="telegram-link-status-check"
                >
                  {statusChecking
                    ? copy.alerts.linkStatusChecking
                    : linkRead.kind === 'unread'
                      ? copy.alerts.linkStatusCheck
                      : copy.alerts.linkStatusCheckAgain}
                </button>
                {confirmedLinked ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void sendTest()}
                    disabled={anyBusy}
                    data-testid="telegram-test-alert"
                  >
                    {copy.alerts.testAlertButton}
                  </button>
                ) : null}
                <span className="muted" style={{ flexBasis: '100%' }}>
                  {showLinkButton ? `${copy.alerts.linkSignNote} ` : ''}
                  {copy.alerts.linkStatusSignNote}
                  {confirmedLinked ? ` ${copy.alerts.testAlertLinkedNote}` : ''}
                </span>
              </div>
              {/* UX-043 — while the status is not known (not read yet, or the
                  read failed), a wallet linked from another device still
                  needs its privacy control. A clearly-labelled block with its
                  own explanation, not an ambiguous centered link (server-side
                  unlink is idempotent). */}
              {statusUnknown ? (
                <div className="stack" style={{ gap: 4 }}>
                  <strong>{copy.alerts.unlinkElsewhereTitle}</strong>
                  <span className="muted">{copy.alerts.unlinkElsewhereBody}</span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void doUnlink()}
                    disabled={anyBusy}
                    style={{ alignSelf: 'flex-start' }}
                  >
                    {copy.alerts.unlinkElsewhere}
                  </button>
                </div>
              ) : null}
            </div>
          )}

          {feedbackAt === 'telegram' ? feedback : null}

          <AlertPhraseSection
            // Per network and wallet: a switch starts empty, so the owner
            // types the phrase again and nothing typed is carried over.
            key={`${chainId}:${address}`}
            address={address}
            chainId={chainId}
            signMessage={signForRequest}
            resume={phraseResume}
            onSettled={() => {
              setPhraseResume(null);
              refreshPending();
            }}
            cardBusy={busy}
            onBusyChange={setPhraseBusy}
          />

          <label className="cluster" style={{ alignItems: 'flex-start' }}>
            <input
              type="checkbox"
              checked={prefs.repayDue}
              disabled={anyBusy}
              onChange={(e) =>
                void persist(
                  { ...prefs, repayDue: e.target.checked },
                  { dueDateChanged: true },
                )
              }
              style={{ marginTop: 3 }}
            />
            <span style={{ flex: 1 }}>{copy.alerts.toggleRepayDue}</span>
          </label>
          <label className="cluster" style={{ alignItems: 'flex-start' }}>
            <input
              type="checkbox"
              checked={prefs.risky}
              disabled={anyBusy}
              onChange={(e) =>
                void persist(
                  { ...prefs, risky: e.target.checked },
                  { bandsChanged: true },
                )
              }
              style={{ marginTop: 3 }}
            />
            <span style={{ flex: 1 }}>
              {copy.alerts.toggleRisky}
              {!prefs.risky ? (
                <>
                  <br />
                  <span className="muted">{copy.alerts.riskyOffNote}</span>
                </>
              ) : null}
            </span>
          </label>

          {isAdvanced && prefs.risky ? (
            // Keyed by scope so a wallet/chain switch can never leave
            // the previous scope's numbers in the inputs and write
            // them to the new scope on Save.
            <AdvancedBands
              key={scope}
              prefs={prefs}
              busy={anyBusy}
              onSave={(b) => void persist({ ...prefs, ...b }, { bandsChanged: true })}
            />
          ) : null}

          {waiting ? (
            <div className="banner banner-info" role="status" data-testid="alerts-waiting">
              <span className="banner-body">{waitingLine(waiting)}</span>
              {keepParts ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={anyBusy}
                  // The values in force, saved again: a later save replaces
                  // what waits, and it lessens nothing, so it applies at once.
                  onClick={() => void persist(prefs, keepParts)}
                >
                  {copy.alerts.waitingKeep}
                </button>
              ) : null}
            </div>
          ) : null}

          {pushRail?.kind === 'not-offered' ? (
            // The service does not offer Push alerts: stated as that, with
            // nothing to switch on and no fault named.
            <div data-testid="push-not-offered">
              <h3 style={{ marginBottom: 4 }}>{copy.alerts.pushNotOfferedTitle}</h3>
              <p className="muted" role="status" style={{ margin: 0 }}>
                {copy.alerts.pushNotOffered}
                {prefs.pushEnabled ? ` ${copy.alerts.pushNotOfferedKept}` : ''}
                {/* Said only on the service's own answer: a link made in another
                    browser is not known here. */}
                {confirmedUnlinked ? ` ${copy.alerts.pushNotOfferedLink}` : ''}
              </p>
            </div>
          ) : (
          <div>
            <h3 style={{ marginBottom: 4 }}>{copy.alerts.pushTitle}</h3>
            <p className="muted" style={{ marginTop: 0 }}>{copy.alerts.pushBody}</p>
            {pushRail?.kind === 'available' ? (
              <div className="cluster">
                {/* Delivery needs BOTH halves: the service-side flag
                    (push_channel, written here) AND the wallet-side
                    channel subscription (done on app.push.org). */}
                {!prefs.pushEnabled ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={anyBusy}
                    onClick={() => void persist({ ...prefs, pushEnabled: true })}
                  >
                    {copy.alerts.pushEnable}
                  </button>
                ) : (
                  <span className="muted">{copy.alerts.pushEnabled}</span>
                )}
                <a
                  className="btn btn-secondary"
                  href={pushRail.channelUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {copy.alerts.pushButton}
                </a>
                {/* Codex #2665 r1 — the answer covers the agent's rail only
                    (payment reminders); the risky-loan warnings come from
                    the keeper, which this check cannot see. Said, not
                    implied, until a combined answer exists. */}
                {pushRail.scope === 'agent' ? (
                  <p className="muted" style={{ margin: 0, flexBasis: '100%' }}>
                    {copy.alerts.pushScopeAgent}
                  </p>
                ) : null}
              </div>
            ) : (
              // Not offered unless the agent says the rail can send: an
              // unavailable rail and one we could not ask about are both
              // stated, never shown as an option that would do nothing.
              <p className="muted" role="status" style={{ margin: 0 }}>
                {pushRail === undefined
                  ? copy.alerts.pushChecking
                  : pushRail.kind === 'unavailable'
                    ? copy.alerts.pushUnavailable
                    : copy.alerts.pushUnknown}
                {pushRail !== undefined && prefs.pushEnabled
                  ? ` ${copy.alerts.pushKeptNote}`
                  : ''}
              </p>
            )}
          </div>
          )}

          {/* #2723 — the on-chain consent to be charged for paid Push. It is
              read whenever the billing posture is known or not, because a
              stored consent must always be withdrawable. While Push alerts are
              not offered it shows a stored consent and its withdrawal only. */}
          {pushStatus.data !== undefined ? (
            <PaidPushConsent
              billing={pushStatus.data.billing}
              offered={pushRail?.kind !== 'not-offered'}
            />
          ) : null}

          {feedbackAt === 'settings' ? feedback : null}
        </div>
      )}
    </section>
  );
}

/** What a change that waits is doing now. Once its time has passed only the
 *  service knows whether it took effect or was cancelled from the chat. */
function waitingLine(w: WaitingSettings): string {
  if (w.effectiveAt === null) return copy.alerts.waitingUntold;
  const date = new Date(w.effectiveAt * 1000).toLocaleString();
  return w.effectiveAt * 1000 > Date.now() ? copy.alerts.waitingUntil(date) : copy.alerts.waitingPast(date);
}

/** The waiting parts this card can save again, or undefined for none. */
function waitsHere(w: WaitingSettings): { dueDateChanged: boolean; bandsChanged: boolean } | undefined {
  const dueDateChanged = w.parts.includes('due-date-reminders');
  const bandsChanged = w.parts.includes('health-levels');
  return dueDateChanged || bandsChanged ? { dueDateChanged, bandsChanged } : undefined;
}

/** What a pending request was for, in the card's words. */
function pendingKindLabel(req: PendingAlertRequest): string {
  switch (req.kind) {
    case 'link':
      return copy.alerts.pendingKindLink;
    case 'unlink':
      return copy.alerts.pendingKindUnlink;
    case 'test-alert':
      return copy.alerts.pendingKindTest;
    case 'set-phrase':
      return copy.alerts.pendingKindSetPhrase;
    case 'clear-phrase':
      return copy.alerts.pendingKindClearPhrase;
    case 'link-status':
      return copy.alerts.pendingKindStatus;
    default:
      return copy.alerts.pendingKindSave;
  }
}

/** Advanced-mode reveal: the raw HF bands behind the "risky" toggle.
 *  Same semantics as apps/defi's three-number form, same defaults. */
function AdvancedBands({
  prefs,
  busy,
  onSave,
}: {
  prefs: AlertPrefs;
  busy: boolean;
  onSave: (bands: { warnHf: number; alertHf: number; criticalHf: number }) => void;
}) {
  const [warn, setWarn] = useState(String(prefs.warnHf));
  const [alert, setAlert] = useState(String(prefs.alertHf));
  const [critical, setCritical] = useState(String(prefs.criticalHf));
  const bands = {
    warnHf: Number(warn),
    alertHf: Number(alert),
    criticalHf: Number(critical),
  };
  const valid =
    [bands.warnHf, bands.alertHf, bands.criticalHf].every(Number.isFinite) &&
    bandsValid(bands);
  const field = (
    label: string,
    value: string,
    set: (v: string) => void,
  ) => (
    <label className="field" style={{ flex: 1, minWidth: 90 }}>
      <span className="field-hint">{label}</span>
      <input
        className="input"
        type="number"
        step="0.01"
        min="1.01"
        max="5"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  return (
    <div>
      <p className="muted" style={{ marginBottom: 8 }}>{copy.alerts.advancedBands}</p>
      <div className="cluster">
        {field(copy.alerts.bandWarn, warn, setWarn)}
        {field(copy.alerts.bandAlert, alert, setAlert)}
        {field(copy.alerts.bandCritical, critical, setCritical)}
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy || !valid}
          onClick={() => onSave(bands)}
        >
          {copy.alerts.bandsSave}
        </button>
      </div>
      {!valid ? (
        <p className="muted" style={{ marginTop: 8 }}>{copy.alerts.bandsInvalid}</p>
      ) : null}
    </div>
  );
}

/** #3573 — what the card knows of the Telegram link on this network. `read`
 *  is an answer from the alert service: its status read (`service`), a test
 *  alert it delivered or had no chat for (`test`) or an unlink it applied (`unlink`).
 *  `unreachable` is a status read that could not be made. */
type LinkRead =
  | { kind: 'unread' }
  | { kind: 'read'; status: TelegramLinkStatus; at: number; source: 'service' | 'test' | 'unlink' }
  | { kind: 'unreachable'; message: string; reference: string | null };

/** The status lines: the service's answer when there is one, the read's
 *  failure when it failed, and before any read what this browser did. */
function TelegramStatusLines({ read, locallyLinked }: { read: LinkRead; locallyLinked: boolean }) {
  if (read.kind === 'unreachable') {
    return (
      <div className="banner banner-warn" role="status" data-testid="telegram-link-status-unknown">
        <div className="banner-body stack" style={{ gap: 4 }}>
          <span>{read.message}</span>
          <span>{copy.alerts.linkStatusUnknown}</span>
          <ServiceReference reference={read.reference} />
        </div>
      </div>
    );
  }
  if (read.kind === 'unread') {
    return (
      <p style={{ margin: 0 }} data-testid="telegram-link-status-unread">
        {locallyLinked ? copy.alerts.linkStatusUnconfirmed : copy.alerts.linkStatusNotLinkedHere}
      </p>
    );
  }
  const checked = new Date(read.at * 1000).toLocaleString();
  if (read.status.kind === 'not-linked') {
    return (
      <p style={{ margin: 0 }} data-testid="telegram-link-status-not-linked">
        {copy.alerts.linkStatusNotLinked(checked)}
      </p>
    );
  }
  const { linkedAt, pending, chat } = read.status;
  return (
    <div className="stack" style={{ gap: 4 }} data-testid="telegram-link-status-linked">
      <span>{read.source === 'test' ? copy.alerts.linkStatusLinkedByTest : copy.alerts.linkStatusLinked(checked)}</span>
      {/* The date is the service's; a test alert it accepted carries none. */}
      {read.source === 'service' ? (
        <span data-testid="telegram-link-status-since">
          {linkedAt === null
            ? copy.alerts.linkStatusSinceUnknown
            : copy.alerts.linkStatusSince(new Date(linkedAt * 1000).toLocaleString())}
        </span>
      ) : null}
      {chat ? (
        <span data-testid="telegram-link-status-chat" data-kind={chat.kind}>
          {linkedChatLine(chat)} {copy.alerts.linkStatusWrongAccount}
        </span>
      ) : null}
      {pending ? (
        <span className="muted" data-testid="telegram-link-status-pending" data-kind={pending.kind}>
          {pendingLine(pending)}
        </span>
      ) : null}
    </div>
  );
}

/** Which Telegram account or group the alerts go to, as the service's last
 *  handshake with it saw it. */
function linkedChatLine(chat: TelegramLinkedChat): string {
  if (chat.kind === 'unknown') return copy.alerts.linkStatusChatUnknown;
  if (chat.kind === 'group') return chat.label ? copy.alerts.linkStatusChatGroup(chat.label) : copy.alerts.linkStatusChatGroupUnnamed;
  return chat.label ? copy.alerts.linkStatusChatPrivate(chat.label) : copy.alerts.linkStatusChatPrivateUnnamed;
}

function pendingLine(p: NonNullable<Extract<TelegramLinkStatus, { kind: 'linked' }>['pending']>): string {
  if (p.effectiveAt === null) {
    return p.kind === 'unlink' ? copy.alerts.linkStatusRemovalPendingUntold : copy.alerts.linkStatusMovePendingUntold;
  }
  const when = new Date(p.effectiveAt * 1000).toLocaleString();
  const line = p.kind === 'unlink' ? copy.alerts.linkStatusRemovalPending(when) : copy.alerts.linkStatusMovePending(when);
  return p.effectiveAt <= Math.floor(Date.now() / 1000) ? `${line} ${copy.alerts.linkStatusDue}` : line;
}
