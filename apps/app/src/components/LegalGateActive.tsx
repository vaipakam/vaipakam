/**
 * The connected half of the Terms gate (#1961, review round 2 P2).
 *
 * Split out of `LegalGate` and loaded LAZILY. The gate wraps the routed
 * `<Outlet />`, so it sits in the shell's entry graph; importing the
 * Terms hook from there dragged `DIAMOND_ABI_VIEM` — a 1.59 MB chunk —
 * into the modulepreload of every first paint, including a disconnected
 * visit to Home or Help. That undid the adjacent lazy-`SanctionsBanner`
 * optimisation, whose whole purpose is avoiding exactly that download.
 *
 * Nothing here is needed for a visitor with no wallet, which is the only
 * case that matters for first paint: the gate passes them through
 * without reading anything. So the contract-touching half loads when a
 * wallet is connected and a decision is actually required.
 */
import { ExternalLink, FileText, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useTosAcceptance } from '../contracts/useTosAcceptance';
import { tosGateVerdict } from '../contracts/tosGate';
import { LEGAL_URLS } from '../lib/legalUrls';
import { copyTermsRefusal, copyTermsVerdictFor, termsHref } from '../chainOnly/copyTerms';
import { TermsStatusCard } from './TermsStatusCard';
import { TosNoticeBanner } from './TosNoticeBanner';
import { LanguagePicker } from './LanguagePicker';

export function LegalGateActive({
  children,
  exempt = false,
}: {
  children: ReactNode;
  /** Exempt route: render NOTHING and exist only to run the read, so
   *  the write gate can tell "accepted" from "never checked". The page
   *  itself is rendered as this component's SIBLING — see `LegalGate`
   *  for why that placement matters. */
  exempt?: boolean;
}) {
  const { address, onSupportedChain } = useActiveChain();
  const {
    hasAccepted,
    readOk,
    currentVersion,
    currentHash,
    loading,
    error,
    accept,
    reload,
    submitting,
    reconciling,
  } = useTosAcceptance();

  // One decision, taken in `tosGate.ts` and exhaustively tested there —
  // the branches below only render it. Deciding inline is how a gate
  // acquires an untested fifth case.
  const verdict = tosGateVerdict({
    connected: Boolean(address),
    readOk,
    loading,
    accepted: hasAccepted,
  });

  // The read above has mounted by now, which is the whole point of
  // coming here at all on an exempt route. Nothing to render: the page
  // is a sibling, so that it mounts once instead of being torn down and
  // rebuilt when this chunk resolves.
  if (exempt) return null;

  // #3734: a wallet that passes may still be told about a change — an
  // announced material change it has not accepted, or a newer small one.
  // One tree for both pass verdicts, so connecting never remounts the
  // page beneath it; the notice slot is simply empty while unconnected.
  if (verdict === 'pass-unconnected' || verdict === 'pass') {
    return (
      <>
        {verdict === 'pass' ? <TosNoticeBanner /> : null}
        {children}
      </>
    );
  }

  if (verdict === 'checking') return <TermsStatusCard />;

  if (verdict === 'unavailable') {
    return (
      <div className="legal-gate">
        <div className="card legal-gate-card">
          <h2 className="card-title">
            <ShieldCheck size={18} aria-hidden="true" />
            {copy.legalGate.readErrorTitle}
          </h2>
          <p className="legal-gate-body">{copy.legalGate.readErrorBody}</p>
          {error ? (
            <div className="banner banner-danger" role="alert">
              {error}
            </div>
          ) : null}
          <div className="legal-gate-actions">
            <button type="button" className="btn btn-primary" onClick={() => void reload()}>
              {copy.legalGate.retry}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // #4431 ruling C — the chain-only copy offers the accept only for Terms
  // it carries, byte for byte; otherwise it says why. (The write path
  // refuses the same case: `assertCopyCarriesTerms`.)
  const copyRefusal = copyTermsRefusal(
    copyTermsVerdictFor({ version: currentVersion, hash: currentHash }),
    currentVersion,
    'gate',
  );

  return (
    <div className="legal-gate">
      <div className="card legal-gate-card">
        <h2 className="card-title">
          <ShieldCheck size={18} aria-hidden="true" />
          {copy.legalGate.title}
        </h2>
        <p className="legal-gate-body">{copy.legalGate.body}</p>

        {/* The version and hash the acceptance will be signed against,
            shown so the user can tell that a re-prompt is a NEW version
            rather than the same one asking twice. */}
        <dl className="legal-gate-detail">
          <div className="legal-gate-row">
            <dt>{copy.legalGate.currentVersion}</dt>
            <dd>v{currentVersion}</dd>
          </div>
          <div className="legal-gate-row">
            <dt>{copy.legalGate.contentHash}</dt>
            {/* The COMPLETE hash, never truncated (#1998 / #2010 r5):
                the pinned Terms page publishes its full canonical
                fingerprint precisely so a reader can compare the two,
                and a prefix…suffix display makes that check
                impossible — two different hashes can share both ends.
                break-all keeps the 66 chars from widening the card. */}
            <dd className="mono" style={{ wordBreak: 'break-all' }}>
              {currentHash}
            </dd>
          </div>
        </dl>

        {/* The terms live on the marketing site, which is a separate
            origin — so these are external links, not routes. A gated
            user must be able to READ what they are accepting without
            first getting past the gate. The Terms link is PINNED to
            the version read from chain (#1998): during a rollout the
            mutable /terms already serves the next text while this
            gate still asks for the current version — only the
            version-pinned route shows the exact text the acceptance
            will record. */}
        <div className="legal-gate-links">
          <a
            href={termsHref(currentVersion)}
            target="_blank"
            rel="noreferrer"
            className="legal-gate-link"
          >
            <FileText size={14} aria-hidden="true" />
            {copy.legalGate.readTerms}
            <ExternalLink size={12} aria-hidden="true" />
          </a>
          <a
            href={LEGAL_URLS.privacy}
            target="_blank"
            rel="noreferrer"
            className="legal-gate-link"
          >
            <FileText size={14} aria-hidden="true" />
            {copy.legalGate.privacyPolicy}
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        </div>

        {error ? (
          <div className="banner banner-danger" role="alert">
            {error}
          </div>
        ) : null}

        {/* Disabled off a supported chain. `NetworkBanner` already sits
            ABOVE this card (outside the gate, so a held user still sees
            it) and carries the switch action; leaving the button live
            would send that user into `useDiamondWrite`'s "connect a
            wallet" error, which names the wrong problem. The remedy is
            one banner up, not in a second copy here.
            Also disabled while `reconciling` (#2004 round 37 P1):
            evidence arrived that an acceptance already happened — from
            another tab, or this tab's own long-pending transaction —
            and until the re-reads it triggered land, offering the
            button risks charging the wallet for a redundant second
            acceptance. The hold is bounded to seconds; `accept()`
            itself carries the racing-click backstop. */}
        {copyRefusal ? (
          <div className="banner banner-warn" role="status" data-testid="copy-terms-refusal">
            {copyRefusal}
          </div>
        ) : (
          <div className="legal-gate-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void accept()}
              disabled={submitting || reconciling || !onSupportedChain}
            >
              {submitting ? copy.legalGate.signing : copy.legalGate.signAccept}
            </button>
          </div>
        )}

        <p className="legal-gate-footnote">{copy.legalGate.footnote}</p>

        {/* Review round 3 P2 — the picker is rendered HERE, not merely
            assumed reachable. It lives only on `/settings`, which this
            gate holds, so a user shown a consent prompt in a language
            they cannot read had no way to change it before deciding.
            Asking someone to accept terms they cannot read, with the
            remedy behind the same gate, is the one place in the app
            where a missing language control is a consent problem
            rather than an inconvenience. */}
        <div className="legal-gate-language">
          <LanguagePicker />
        </div>
      </div>
    </div>
  );
}
