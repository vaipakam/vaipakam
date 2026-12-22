/**
 * #3346 — the alert phrase: a short phrase only the owner knows, which our
 * Telegram messages to the owner's private chat lead with, so a message
 * without it (or with another one) is visibly not ours. Telegram only: Push
 * notifications never show it.
 *
 * What this section knows and says:
 *  - whether a phrase is set and since when (the service never returns the
 *    phrase), or that it could not check;
 *  - a phrase is accepted or refused as typed, never cleaned, and a refusal
 *    names the rule it broke;
 *  - setting needs a private Telegram chat linked (the phrase is confirmed
 *    there), and a linked group chat is never shown it;
 *  - where the phrase applies: a wallet's own key sets it for every network,
 *    a contract wallet's approval only for the network it is given on (the
 *    service decides from how the wallet signed and says which applied). For
 *    the latter the card names the network and offers each other network
 *    where this browser has Telegram linked, one approval each.
 *
 * #4888 — beside the phrase the owner may pick a marker, an emoji from one
 * fixed list, shown before the phrase on the same messages. It is a
 * recognition aid, never proof, and the card says so. The service never says
 * which marker is set, only whether one is, so the picker starts at "no
 * marker" and setting the phrase sets the marker with it.
 *
 * The wallet signs one fingerprint of the phrase and the marker, never
 * either, so a contract wallet's approval shows neither. A request waiting
 * for such an approval is kept in this browser without them; finishing it
 * asks the owner to type the phrase and pick the marker again, checked
 * against what was signed.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSwitchChain } from 'wagmi';
import { ALERT_MARKER_NONE, ALERT_MARKERS } from '@vaipakam/lib/alertsMessage';
import { chainDisplayName, SUPPORTED_CHAINS } from '../chain/chains';
import { copy } from '../content/copy';
import {
  alertPhraseProblem,
  clearAlertPhrase,
  fetchAlertPhraseStatus,
  loadAlertPrefs,
  pendingPhraseMatches,
  setAlertPhrase,
  type AlertPhraseScope,
} from '../data/alerts';
import type { PendingAlertRequest } from '../data/alertRequest';
import { ServiceReference } from './ServiceReference';
import { referenceOf } from '../lib/serviceRequest';

interface Props {
  address: `0x${string}`;
  chainId: number;
  signMessage: (message: string) => Promise<string>;
  /** A kept phrase request the owner chose to finish, or null. */
  resume: PendingAlertRequest | null;
  /** Called when a request was answered, kept or dropped. */
  onSettled: () => void;
  /** True while another of the card's requests is running. */
  cardBusy: boolean;
  /** Told when this section's own request starts and ends, so the card's
   *  other signed requests wait for it (they share one pending slot). */
  onBusyChange: (busy: boolean) => void;
}

/** The refusal copy for a phrase rule. */
function problemText(problem: NonNullable<ReturnType<typeof alertPhraseProblem>>): string {
  switch (problem) {
    case 'too-short':
      return copy.alerts.phraseTooShort;
    case 'too-long':
      return copy.alerts.phraseTooLong;
    case 'bad-characters':
      return copy.alerts.phraseBadCharacters;
    case 'not-normalised':
      return copy.alerts.phraseNotNormalised;
  }
}

export function AlertPhraseSection({ address, chainId, signMessage, resume, onSettled, cardBusy, onBusyChange }: Props) {
  const queryClient = useQueryClient();
  const statusKey = ['alertPhraseStatus', address.toLowerCase(), chainId];
  const status = useQuery({ queryKey: statusKey, queryFn: () => fetchAlertPhraseStatus(address, chainId), staleTime: 30_000 });
  const switcher = useSwitchChain();
  const network = chainDisplayName(chainId) ?? String(chainId);
  // The scope the last request here reported, until the status read says.
  const [lastScope, setLastScope] = useState<AlertPhraseScope | null>(null);
  const [phrase, setPhrase] = useState('');
  const [marker, setMarker] = useState<number>(ALERT_MARKER_NONE);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setErrorText] = useState<string | null>(null);
  // #3922 — the agent's request reference for the failure shown, if any.
  const [errorRef, setErrorRef] = useState<string | null>(null);
  const setError = (text: string | null, reference: string | null = null) => {
    setErrorText(text);
    setErrorRef(text === null ? null : reference);
  };
  const problem = phrase === '' ? null : alertPhraseProblem(phrase);
  const retyping = resume?.kind === 'set-phrase';

  async function run(work: () => Promise<void>) {
    setBusy(true);
    onBusyChange(true);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e), referenceOf(e));
    } finally {
      setBusy(false);
      onBusyChange(false);
      // A kept removal may be finished again after a failed attempt.
      finished.current = null;
      onSettled();
      void queryClient.invalidateQueries({ queryKey: statusKey });
    }
  }

  function submit() {
    if (problem) return;
    if (retyping && resume && !pendingPhraseMatches(resume, phrase, marker)) {
      setError(copy.alerts.phraseMismatch);
      return;
    }
    void run(async () => {
      const outcome = await setAlertPhrase(address, chainId, phrase, marker, signMessage, retyping ? (resume ?? undefined) : undefined);
      if (outcome.kind === 'no-private-chat') {
        setError(copy.alerts.phraseLinkFirst, outcome.reference);
        return;
      }
      setPhrase('');
      setMarker(ALERT_MARKER_NONE);
      setLastScope(outcome.scope);
      const saved = outcome.scope === 'network' ? copy.alerts.phraseSavedNetwork(network) : copy.alerts.phraseSaved;
      setNotice(outcome.groupLinked ? `${saved} ${copy.alerts.phraseGroupNote}` : saved);
    });
  }

  function clear(from?: PendingAlertRequest) {
    void run(async () => {
      const scope = await clearAlertPhrase(address, chainId, signMessage, from);
      setLastScope(scope);
      setNotice(scope === 'network' ? copy.alerts.phraseClearedNetwork(network) : copy.alerts.phraseCleared);
    });
  }

  // A kept removal is finished as it was made, once per attempt: the guard
  // holds only while that attempt runs, so a failed one can be retried.
  const finished = useRef<string | null>(null);
  useEffect(() => {
    if (resume?.kind === 'clear-phrase' && finished.current !== resume.requestKey) {
      finished.current = resume.requestKey;
      clear(resume);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume]);

  const disabled = busy || cardBusy || switcher.isPending;
  const isSet = status.data?.kind === 'set';
  // A phrase that applies on this network only: offer each other network
  // where this browser has Telegram linked for the wallet.
  const networkScoped = (status.data?.kind === 'set' && status.data.scope === 'network') || lastScope === 'network';
  const otherLinked = networkScoped
    ? SUPPORTED_CHAINS.filter((c) => c.chainId !== chainId && loadAlertPrefs(c.chainId, address).telegramLinked)
    : [];

  return (
    <div className="stack" style={{ gap: 8 }} data-testid="alert-phrase">
      <strong>{copy.alerts.phraseTitle}</strong>
      <span className="muted">{copy.alerts.phraseBody}</span>
      <span className="muted">{copy.alerts.phraseTelegramOnly}</span>
      <span className="muted">{copy.alerts.phraseScopeNote}</span>
      <span>
        {status.data?.kind === 'set'
          ? status.data.scope === 'all'
            ? copy.alerts.phraseStatusSetAll(new Date(status.data.setAt * 1000).toLocaleString())
            : status.data.scope === 'network'
              ? copy.alerts.phraseStatusSetNetwork(network, new Date(status.data.setAt * 1000).toLocaleString())
              : copy.alerts.phraseStatusSet(new Date(status.data.setAt * 1000).toLocaleString())
          : status.data?.kind === 'none'
            ? copy.alerts.phraseStatusNone
            : status.isLoading
              ? null
              : copy.alerts.phraseStatusUnknown}
      </span>
      {status.data?.kind === 'set' ? (
        <span className="muted" data-testid="alert-phrase-marker-status">
          {status.data.markerSet ? copy.alerts.phraseStatusMarkerSet : copy.alerts.phraseStatusMarkerNone}
        </span>
      ) : null}
      {retyping ? <span role="status">{copy.alerts.phraseRetype}</span> : null}
      <label className="stack" style={{ gap: 4 }}>
        <span>{copy.alerts.phraseLabel}</span>
        <input
          className="input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          aria-invalid={problem !== null}
          disabled={disabled}
        />
      </label>
      <span className="muted" role={problem ? 'alert' : undefined}>{problem ? problemText(problem) : copy.alerts.phraseRules}</span>
      <div className="stack" style={{ gap: 4 }}>
        <span id="alert-marker-title">{copy.alerts.markerTitle}</span>
        <span className="muted">{copy.alerts.markerBody}</span>
        <div className="cluster" role="group" aria-labelledby="alert-marker-title" data-testid="alert-marker-picker">
          <button
            type="button"
            className={marker === ALERT_MARKER_NONE ? 'btn btn-primary' : 'btn btn-secondary'}
            aria-pressed={marker === ALERT_MARKER_NONE}
            onClick={() => setMarker(ALERT_MARKER_NONE)}
            disabled={disabled}
          >
            {copy.alerts.markerNone}
          </button>
          {ALERT_MARKERS.map((m) => (
            <button
              key={m.id}
              type="button"
              className={marker === m.id ? 'btn btn-primary' : 'btn btn-secondary'}
              aria-pressed={marker === m.id}
              data-marker-id={m.id}
              onClick={() => setMarker(m.id)}
              disabled={disabled}
            >
              {m.emoji}
            </button>
          ))}
        </div>
        <span className="muted">{copy.alerts.markerRepick}</span>
      </div>
      <div className="cluster" style={{ alignItems: 'center' }}>
        <button type="button" className="btn btn-primary" onClick={submit} disabled={disabled || phrase === '' || problem !== null}>
          {isSet ? copy.alerts.phraseChangeButton : copy.alerts.phraseSetButton}
        </button>
        {isSet ? (
          <button type="button" className="btn btn-secondary" onClick={() => clear()} disabled={disabled}>
            {copy.alerts.phraseClearButton}
          </button>
        ) : null}
      </div>
      <span className="muted">{copy.alerts.phraseSignNote}</span>
      {notice ? <span role="status">{notice}</span> : null}
      {otherLinked.length > 0 ? (
        <div className="stack" style={{ gap: 4 }} data-testid="alert-phrase-other-networks">
          <span className="muted">{copy.alerts.phraseOtherNetworks}</span>
          <div className="cluster">
            {otherLinked.map((c) => (
              <button
                key={c.chainId}
                type="button"
                className="btn btn-secondary"
                disabled={disabled}
                onClick={() => switcher.switchChain({ chainId: c.chainId })}
              >
                {copy.alerts.phraseSwitchTo(chainDisplayName(c.chainId) ?? c.name)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-body">
            {error}
            <ServiceReference reference={errorRef} />
          </span>
        </div>
      ) : null}
    </div>
  );
}
