/** #5123 — the loans and offers of the accounts the connected wallet manages:
 *  accounts moved to it, or sent to it as their recovery address. Their
 *  positions stay in the account, so the wallet's own lists never show them.
 *  Each loan opens the ordinary loan page, which offers what a manager may
 *  do. Nothing renders for a wallet that manages only itself. */
import { copy } from '../content/copy';
import { useMyLoansFull, useMyOffersFull } from '../data/hooks';
import { useRetiredAccountsOf } from '../data/protectedAccount';
import { shortAddress } from '../lib/format';
import { WindowedRowList } from '../lib/visibleWindow';
import { UnavailableState } from './EmptyState';
import { LoanRow } from './LoanRow';
import { OfferRow } from './OfferRow';

function ManagedAccount({ account }: { account: `0x${string}` }) {
  const m = copy.positions.managed;
  const loans = useMyLoansFull(account);
  const offers = useMyOffersFull(account);
  const loading = loans.isLoading || offers.isLoading;
  const unread = !loading && (loans.data == null || offers.data == null);
  const loanRows = loans.data?.rows ?? [];
  const offerRows = offers.data?.rows ?? [];
  const partial =
    !loading &&
    !unread &&
    !(loans.data!.chainOk && loans.data!.indexerOk && offers.data!.chainOk && offers.data!.indexerOk);
  return (
    <section style={{ marginBottom: 24 }} data-testid="managed-account">
      <h2>{m.title(shortAddress(account))}</h2>
      <p className="muted" style={{ overflowWrap: 'anywhere' }}>{m.body(account)}</p>
      {loading ? <p className="muted">{copy.positions.loading}</p> : null}
      {unread ? (
        <UnavailableState
          body={m.unread}
          failed={[loans.failedRead, offers.failedRead]}
          onRetry={() => {
            void loans.refetch();
            void offers.refetch();
          }}
        />
      ) : null}
      {partial ? (
        <div className="banner banner-warn" role="alert">
          <span className="banner-body">{copy.positions.sourcesDegraded}</span>
        </div>
      ) : null}
      {offerRows.length > 0 ? (
        <WindowedRowList
          rows={offerRows}
          resetKey={`${account}|offers`}
          render={(o) => <OfferRow key={o.offerId} offer={o} />}
        />
      ) : null}
      {loanRows.length > 0 ? (
        <WindowedRowList
          rows={loanRows}
          resetKey={`${account}|loans`}
          render={(l) => <LoanRow key={`${l.loanId}-${l.role}`} loan={l} />}
        />
      ) : null}
      {!loading && !unread && !partial && loanRows.length === 0 && offerRows.length === 0 ? (
        <p className="muted">{m.none}</p>
      ) : null}
    </section>
  );
}

export function ManagedAccounts() {
  const accounts = useRetiredAccountsOf();
  if (accounts.isError) return <UnavailableState body={copy.protection.managedAccountUnknown} />;
  return (
    <>
      {(accounts.data ?? []).map((a) => (
        <ManagedAccount key={a.toLowerCase()} account={a} />
      ))}
    </>
  );
}
