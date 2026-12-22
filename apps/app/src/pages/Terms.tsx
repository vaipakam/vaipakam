/**
 * #4431 ruling C — the chain-only copy's own Terms page. It shows the text
 * the copy carries for a version (`/terms/v<N>`, or the newest it carries
 * at `/terms`), with the version, the date it took effect and the full
 * fingerprint, so a reader can compare it with the one the chain records.
 * Only the copy routes here; the hosted app links the marketing site.
 */
import { Fragment } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { FileText } from 'lucide-react';
import { copy } from '../content/copy';
import { BUNDLED_TERMS, newestBundledVersion } from '../chainOnly/copyTerms';
import { copyTermsVerdict } from '../chainOnly/terms';
import type { BundledTerms } from '../chainOnly/termsBundle';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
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

/**
 * The version and fingerprint the chain records now, read like every other
 * figure in the copy (through the wallet first), beside the carried text's
 * own (Security note on #4639). The match is decided by hashing the carried
 * bytes again here, the same rule the accept step uses.
 */
function ChainRecord({ terms }: { terms: BundledTerms }) {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const record = useQuery({
    queryKey: ['copyTerms', 'chainRecord', readChain.chainId, readChain.diamondAddress],
    enabled: Boolean(publicClient && readChain.diamondAddress),
    retry: false,
    // Codex #4639: the record can change while the page stays open (a new
    // version published, an announcement taking effect), so it is read again
    // on the same cadence as the other chain figures, never held as current.
    refetchInterval: signalAware(60_000),
    queryFn: async () => {
      const [version, hash] = (await publicClient!.readContract({
        address: readChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getCurrentTos',
      })) as readonly [number, `0x${string}`];
      return { version: Number(version), hash };
    },
  });
  const t = copy.copyTerms;
  if (record.isError) {
    return <p className="legal-gate-body" data-testid="copy-terms-chain">{t.chainRecordUnread}</p>;
  }
  if (!record.data) return null;
  const { version, hash } = record.data;
  const same = version === terms.version;
  const matches = same && copyTermsVerdict([terms], record.data).kind === 'match';
  return (
    <>
      <dl className="legal-gate-detail">
        <div className="legal-gate-row">
          <dt>{t.chainRecord(readChain.name)}</dt>
          <dd>
            {copy.legalGate.currentVersion}: {String(version)}
            <span className="mono terms-hash" data-testid="copy-terms-chain-hash">
              {hash}
            </span>
          </dd>
        </div>
      </dl>
      <p className="legal-gate-body" data-testid="copy-terms-chain">
        {!same ? t.chainOtherVersion(String(version), String(terms.version)) : matches ? t.chainMatches : t.chainDiffers}
      </p>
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
              {/* The carried text's version, not the one in force: only the
                  chain record below says that (Codex #4639 r12). */}
              <dt>{copy.copyTerms.versionShown}</dt>
              <dd>{copy.copyTerms.versionLine(String(terms.version), terms.effective)}</dd>
            </div>
            <div className="legal-gate-row">
              <dt>{copy.legalGate.contentHash}</dt>
              <dd className="mono terms-hash" data-testid="copy-terms-hash">
                {terms.hash}
              </dd>
            </div>
          </dl>
          <ChainRecord terms={terms} />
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
