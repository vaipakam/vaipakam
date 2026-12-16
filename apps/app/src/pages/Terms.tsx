/**
 * #4431 ruling C — the chain-only copy's own Terms page. It shows the text
 * the copy carries for a version (`/terms/v<N>`, or the newest it carries
 * at `/terms`), with the version, the date it took effect and the full
 * fingerprint, so a reader can compare it with the one the chain records.
 * Only the copy routes here; the hosted app links the marketing site.
 */
import { Fragment } from 'react';
import { Link, useParams } from 'react-router-dom';
import { FileText } from 'lucide-react';
import { copy } from '../content/copy';
import { BUNDLED_TERMS, newestBundledVersion } from '../chainOnly/copyTerms';
import { termsBlocks, type TermsSpan } from '../chainOnly/termsMarkdown';

function Spans({ spans }: { spans: TermsSpan[] }) {
  return (
    <>
      {spans.map((s, i) =>
        s.kind === 'strong' ? (
          <strong key={i}>{s.text}</strong>
        ) : s.kind === 'em' ? (
          <em key={i}>{s.text}</em>
        ) : s.kind === 'code' ? (
          <code key={i}>{s.text}</code>
        ) : (
          <Fragment key={i}>{s.text}</Fragment>
        ),
      )}
    </>
  );
}

export function Terms() {
  const { version: param } = useParams();
  const asked = param ? Number(/^v(\d+)$/.exec(param)?.[1] ?? NaN) : newestBundledVersion();
  const terms = BUNDLED_TERMS.find((t) => t.version === asked);
  return (
    <div className="stack terms-page">
      <div className="page-header">
        <h1 className="page-title">{copy.copyTerms.pageTitle}</h1>
      </div>
      {terms ? (
        <div className="card" data-testid="copy-terms">
          <dl className="legal-gate-detail">
            <div className="legal-gate-row">
              <dt>{copy.legalGate.currentVersion}</dt>
              <dd>{copy.copyTerms.versionLine(String(terms.version), terms.effective)}</dd>
            </div>
            <div className="legal-gate-row">
              <dt>{copy.legalGate.contentHash}</dt>
              <dd className="mono terms-hash" data-testid="copy-terms-hash">
                {terms.hash}
              </dd>
            </div>
          </dl>
          <p className="legal-gate-body">{copy.copyTerms.carriedNote}</p>
          <div className="terms-text">
            {termsBlocks(terms.text).map((b, i) =>
              b.kind === 'heading' ? (
                b.level === 1 ? (
                  <h2 key={i}>
                    <Spans spans={b.spans} />
                  </h2>
                ) : (
                  <h3 key={i}>
                    <Spans spans={b.spans} />
                  </h3>
                )
              ) : b.kind === 'list' ? (
                <ul key={i}>
                  {b.items.map((item, j) => (
                    <li key={j}>
                      <Spans spans={item} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p key={i}>
                  <Spans spans={b.spans} />
                </p>
              ),
            )}
          </div>
        </div>
      ) : (
        <div className="banner banner-warn" role="status">
          {BUNDLED_TERMS.length === 0
            ? copy.copyTerms.noneCarried
            : copy.copyTerms.notCarried(Number.isFinite(asked) ? String(asked) : String(param ?? ''))}
        </div>
      )}
      {BUNDLED_TERMS.length > 1 || !terms ? (
        <div className="card">
          <div className="card-title">{copy.copyTerms.otherVersions}</div>
          <ul>
            {BUNDLED_TERMS.map((t) => (
              <li key={t.version}>
                <Link to={`/terms/v${t.version}`} className="legal-gate-link">
                  <FileText size={14} aria-hidden="true" />
                  {copy.copyTerms.versionLink(String(t.version))}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
