import { WhyLink } from '../../shared/help/WhyLink';
import { SettingsTopic } from './SettingsTopic';
import { useState, type FormEvent } from 'react';
import { newRequestKey } from '@vaipakam/lib/alertsMessage';
import { VIEW_LINK_EXPIRY_DAYS, newViewLinkSecret, viewLinkLabelProblem, type ViewLinkRow } from '@vaipakam/lib/viewLinkMessage';
import type { OwnStateClient } from '../../chain/ownRail';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { AGENT, type AgentClient } from '../../shared/alerts/agentClient';
import { useSignedRequest, type SignedRoute, type SignedRun } from '../../shared/alerts/useSignedRequest';
import { useCopy } from '../../shared/copy/useCopy';
import { formatUtc } from '../../shared/ui/format';
import { ServiceReference } from '../../shared/ui/ServiceReference';
import {
  expiryFor,
  readViewLinkAnswer,
  viewLinkBody,
  viewLinkMessage,
  viewLinkPath,
  viewLinkUrl,
  type ViewLinkAction,
  type ViewLinkAnswer,
} from '../../shared/viewLinks/viewLinks';

type Hex = `0x${string}`;

const ROUTE: SignedRoute<ViewLinkAction, ViewLinkAnswer> = { message: viewLinkMessage, path: viewLinkPath, body: viewLinkBody, read: readViewLinkAnswer };

/** The clock, read when the form is sent (outside render). */
const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * #4207 — the owner's read-only links. A link shows this address on the
 * network the wallet is on now, read-only, to whoever opens it, until it
 * expires or the owner withdraws it. The limit is stated before anything
 * else: the account's activity is public anyway, and withdrawing cannot make
 * a person forget an address already seen. Every step is a signed message,
 * never a transaction. The link itself is shown once, right after it is
 * made: the service keeps only its hash and cannot show it again.
 */
export function ViewLinks({ chain, own, client = AGENT }: { chain: SupportedChain; own: OwnStateClient; client?: AgentClient }) {
  const { text, format } = useCopy();
  const { run, busy, send, off, who } = useSignedRequest(ROUTE, chain.chainId, own.account, client);
  // What was listed, and the link just made, belong to the identity they
  // were asked under; another wallet or network hides them at once.
  type Held = { who: string; links: ViewLinkRow[] | null; scope: 'wallet' | 'chain' | null; made: string | null };
  const [held, setHeld] = useState<Held>({ who, links: null, scope: null, made: null });
  const mine: Held = held.who === who ? held : { who, links: null, scope: null, made: null };
  // Each answer updates only what it answered, on the latest state and only
  // under the identity it was asked for, so a list read after a create never
  // drops the link just shown.
  const update = (asked: string, change: (h: Held) => Partial<Held>) =>
    setHeld((h) => {
      const base: Held = h.who === asked ? h : { who: asked, links: null, scope: null, made: null };
      return { ...base, ...change(base) };
    });
  const [label, setLabel] = useState('');
  const [days, setDays] = useState<number>(7);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const list = async () => {
    const asked = who;
    const a = await send({ kind: 'list', requestKey: newRequestKey() });
    if (a?.ok && a.kind === 'list') update(asked, () => ({ links: a.links, scope: a.scope }));
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const problem = viewLinkLabelProblem(label.trim());
    if (problem !== null) return setLabelError(problem);
    setLabelError(null);
    setCopied(false);
    const secret = newViewLinkSecret();
    const asked = who;
    const a = await send({ kind: 'create', secret, label: label.trim(), expiresAt: expiryFor(days, nowSec()), requestKey: newRequestKey() });
    if (a?.ok && a.kind === 'create') {
      update(asked, () => ({ made: viewLinkUrl(window.location.origin, secret) }));
      setLabel('');
      if (mine.links !== null) await list();
    }
  };

  const withdraw = async (id: Hex | 'all') => {
    const asked = who;
    const a = await send(id === 'all' ? { kind: 'withdraw-all', requestKey: newRequestKey() } : { kind: 'withdraw', id, requestKey: newRequestKey() });
    if (a?.ok && a.kind === 'withdraw') {
      update(asked, (h) => ({
        links: h.links === null ? null : id === 'all' ? h.links.filter((l) => a.scope === 'chain' && l.chainId !== chain.chainId) : h.links.filter((l) => l.id !== id),
        scope: a.scope,
      }));
    }
  };

  const copyLink = (url: string) => {
    const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    void clip?.writeText(url).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  const now = nowSec();
  return (
    <section className="settings-row" aria-labelledby="settings-view-links" data-testid="settings-view-links">
      <header className="settings-card-heading">
        <h3 id="settings-view-links" tabIndex={-1}><SettingsTopic icon="sharing">{text('viewLinks.title')}</SettingsTopic></h3>
        <WhyLink summaryKey="viewLinks.title" detailKey="viewLinks.why" contextId="settings-view-links" />
      </header>
      <p className="tier-a">{text('viewLinks.lead')}</p>
      <p className="tier-a" data-testid="view-links-limit">
        {text('viewLinks.limit')}
      </p>
      {off ? (
        <p className="tier-a" data-testid="view-links-off">
          {text('viewLinks.notSetUp')}
        </p>
      ) : (
        <>
          <p className="tier-b">{text('viewLinks.private')}</p>
          <form onSubmit={(e) => void create(e)} data-testid="view-links-new">
            <p className="tier-a" data-testid="view-links-scope">
              {format('viewLinks.scopeNote', { network: chain.name })}
            </p>
            <div className="settings-controls">
              <label>
                <span id="view-links-label-title">{text('viewLinks.label')}</span>
                <input type="text" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} data-testid="view-links-label" />
              </label>
              <WhyLink summaryKey="viewLinks.label" detailKey="viewLinks.labelWhy" contextId="view-links-label-title" />
            </div>
            <label>
              {text('viewLinks.expiry')}
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} data-testid="view-links-expiry">
                {VIEW_LINK_EXPIRY_DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? text('viewLinks.oneDay') : format('viewLinks.days', { count: String(d) })}
                  </option>
                ))}
              </select>
            </label>
            {labelError !== null && (
              <p className="tier-a" role="alert" data-testid="view-links-label-error">
                {format('viewLinks.labelProblem', { reason: labelError })}
              </p>
            )}
            <button type="submit" className="btn btn-primary" disabled={busy} data-testid="view-links-create">
              {text('viewLinks.create')}
            </button>
          </form>
          {mine.made !== null && (
            <div className="card" data-testid="view-links-made">
              <p className="tier-a">{text('viewLinks.created')}</p>
              <p>
                <code data-testid="view-links-url">{mine.made}</code>
              </p>
              <button type="button" className="btn" onClick={() => copyLink(mine.made!)} data-testid="view-links-copy">
                {text('viewLinks.copy')}
              </button>
              {copied && (
                <span className="tier-b" role="status">
                  {' '}
                  {text('viewLinks.copied')}
                </span>
              )}
            </div>
          )}
          <div className="position-action-row">
            <button type="button" className="btn" disabled={busy} onClick={() => void list()} data-testid="view-links-show">
              {text(mine.links === null ? 'viewLinks.show' : 'viewLinks.showAgain')}
            </button>
          </div>
          <RunLine run={run} />
          {mine.links !== null && (
            <div data-testid="view-links-list">
              {mine.scope === 'chain' && <p className="tier-a">{text('viewLinks.scopeChain')}</p>}
              {mine.links.length === 0 ? (
                <p className="tier-b">{text('viewLinks.none')}</p>
              ) : (
                <>
                  <ul className="rows">
                    {mine.links.map((l) => (
                      <li key={l.id} className="card" data-testid="view-link-row" data-link={l.id} data-chain={l.chainId}>
                        <p className="row-head">
                          {format('viewLinks.row', { label: l.label === '' ? text('viewLinks.unlabelled') : l.label, network: getSupportedChain(l.chainId)?.name ?? String(l.chainId) })}
                        </p>
                        <p className="tier-b">{format('viewLinks.rowDates', { created: formatUtc(l.createdAt), expires: formatUtc(l.expiresAt) })}</p>
                        <p className="tier-b">{l.lastOpenedAt === null ? text('viewLinks.rowNeverOpened') : format('viewLinks.rowOpened', { date: formatUtc(l.lastOpenedAt) })}</p>
                        {l.expiresAt <= now && <p className="tier-b">{text('viewLinks.rowExpired')}</p>}
                        <button type="button" className="btn" disabled={busy} onClick={() => void withdraw(l.id)} data-testid="view-link-withdraw">
                          {text('viewLinks.withdraw')}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="btn" disabled={busy} onClick={() => void withdraw('all')} data-testid="view-links-withdraw-all">
                    {text('viewLinks.withdrawAll')}
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function RunLine({ run }: { run: SignedRun<ViewLinkAnswer> }) {
  const { text, format } = useCopy();
  if (run.phase === 'idle') return null;
  if (run.phase === 'checking' || run.phase === 'signing' || run.phase === 'sending') {
    return (
      <p className="tier-b" role="status" data-testid="view-links-run">
        {text(run.phase === 'sending' ? 'viewLinks.sending' : 'viewLinks.signing')}
      </p>
    );
  }
  if (run.phase === 'declined') return <p className="tier-b" data-testid="view-links-run">{text('viewLinks.declined')}</p>;
  if (run.phase === 'not-offered') return <p className="tier-a" data-testid="view-links-run" data-offered="false">{text('viewLinks.notOffered')}</p>;
  if (run.phase === 'unreachable')
    return (
      <p className="tier-a" data-testid="view-links-run">
        {format('viewLinks.unreachable', { reason: run.message })}
        <ServiceReference reference={run.reference} />
      </p>
    );
  if (run.phase !== 'answered') return null;
  const a = run.answer;
  if (a.ok) {
    if (a.kind !== 'withdraw') return null;
    return (
      <p className="tier-b" data-testid="view-links-run" data-outcome="withdraw">
        {format('viewLinks.withdrawn', { count: String(a.withdrawn) })}
      </p>
    );
  }
  const line = (() => {
    switch (a.problem) {
      case 'used':
        return text('viewLinks.used');
      case 'refused':
        return text('viewLinks.refused');
      case 'verify-down':
        return text('viewLinks.verifyDown');
      case 'limit':
        return text('viewLinks.limitReached');
      case 'storage-down':
        return text('viewLinks.storageDown');
      case 'rate-limited':
        return text('viewLinks.rateLimited');
      default:
        return format('viewLinks.other', { status: String(a.status) });
    }
  })();
  return (
    <p className="tier-a" data-testid="view-links-run" data-outcome={a.problem}>
      {line}
      <ServiceReference reference={run.reference} />
    </p>
  );
}
