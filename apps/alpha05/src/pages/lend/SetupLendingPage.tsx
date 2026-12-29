import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { getSupportedChain } from '../../chain/chains';
import { useOwnStateClient } from '../../chain/ownRail';
import { useCopy } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { suggestedAssets } from '../../shared/offers/assets';
import { useTokenMeta } from '../../shared/reads/tokens';
import type { SetupInput } from '../../shared/setupLending/plan';
import { SetupFlow } from '../../shared/setupLending/SetupFlow';
import { SetupForm } from '../../shared/setupLending/SetupForm';
import type { SetupDraft } from '../../shared/setupLending/setupReview';
import { TermsPrompt } from '../../shared/terms/TermsPrompt';
import { useTerms } from '../../shared/terms/useTerms';
import { useTermsGate } from '../../shared/terms/useTermsGate';
import { holdsFlow, useStoredValue, useTxEntry } from '../../shared/tx/txStore';
import { Notice } from '../../shared/ui/Notice';

const KEY = 'lend.setup';

/**
 * #4102 — "Set up lending": one lending token, the balance to lend from, and
 * limits for each collateral accepted, reviewed and signed as one
 * transaction. The Terms are accepted first, as for any new exposure.
 */
export function SetupLendingPage() {
  const { text, format } = useCopy();
  const { status, chainId } = useAccount();
  const own = useOwnStateClient();
  const chain = getSupportedChain(chainId);
  const terms = useTerms();
  const gate = useTermsGate(`${KEY}.terms`, chain, own);
  const entry = useTxEntry(KEY);
  const [draft, setDraft] = useStoredValue<SetupDraft>(`${KEY}:draft`);
  const [pending, setPending] = useStoredValue<SetupDraft>(`${KEY}:pending`);
  const [input, setInput] = useStoredValue<SetupInput>(`${KEY}:input`);
  const picked = [input?.lending, draft?.lending, ...(input?.rows ?? []).map((r) => r.collateral), ...(draft?.rows ?? []).map((r) => r.draft.collateral)];
  const meta = useTokenMeta([...(chain ? suggestedAssets(chain).map((a) => a.address) : []), ...picked.flatMap((a) => (a ? [a] : []))]).data ?? null;

  const review = (d: SetupDraft) => {
    if (terms.data?.kind === 'needed') {
      setPending(d);
      gate.start(terms.data);
      return;
    }
    setDraft(d);
  };
  const termsOpen = gate.session !== null;

  return (
    <main className="page" aria-labelledby="setup-title">
      <h1 id="setup-title">{text('setupLend.pageTitle')}</h1>
      <p className="tier-b">{text('setupLend.lead')}</p>
      <WhyLink summaryKey="setupLend.whySummary" detailKey="setupLend.why" contextId="setup-title" />
      {status !== 'connected' && <p className="tier-b">{text('lend.connect')}</p>}
      {status === 'connected' && chain === null && <p className="tier-b">{text('lend.unsupported')}</p>}
      {own && chain && (
        <>
          {terms.state === 'failed' && (
            <Notice tone="warn" tier="A">
              {format('consent.termsUnknown', { chain: chain.name, reason: terms.error ?? 'no answer' })}{' '}
              <button type="button" className="btn" onClick={terms.refetch}>
                {text('consent.retry')}
              </button>
            </Notice>
          )}
          {gate.session !== null ? (
            <TermsPrompt
              asker={text('setupLend.asker')}
              gate={gate}
              session={gate.session}
              chain={chain}
              own={own}
              onAccepted={() => {
                gate.end();
                setDraft(pending);
                setPending(null);
              }}
              onClose={() => {
                setPending(null);
                gate.end();
              }}
            />
          ) : draft !== null ? (
            <SetupFlow
              flowKey={KEY}
              draft={draft}
              chain={chain}
              own={own}
              meta={meta}
              terms={terms.data}
              onEdit={() => setDraft(null)}
              onClose={(recorded) => {
                setDraft(null);
                if (recorded) setInput(null);
              }}
            />
          ) : (
            !holdsFlow(entry.phase) && <SetupForm key={`${chain.chainId}:${own.account}`} flowKey={KEY} own={own} chain={chain} meta={meta} disabled={terms.state !== 'ready' || termsOpen} onReview={review} />
          )}
          <p>
            <Link to="/lend">{text('setupLend.back')}</Link>
          </p>
        </>
      )}
    </main>
  );
}
